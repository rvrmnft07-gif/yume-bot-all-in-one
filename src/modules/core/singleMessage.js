import { ChannelType, EmbedBuilder } from 'discord.js';
import {
  clearTrackedSystemMessages,
  deleteTrackedSystemMessage,
  getTrackedSystemMessage,
  listTrackedSystemMessages,
  upsertTrackedSystemMessage,
} from '../../storage.js';

const channelSystemLocks = new Map(); // `${guildId}:${channelId}:${systemKey}` -> Promise

async function withSingleMessageLock(guildId, channelId, systemKey, fn) {
  const key = `${guildId || 'default'}:${channelId}:${systemKey}`;
  const previous = channelSystemLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(fn);
  channelSystemLocks.set(key, current);
  try {
    return await current;
  } finally {
    if (channelSystemLocks.get(key) === current) channelSystemLocks.delete(key);
  }
}

async function resolveGuildChannel(guild, channelId) {
  if (!guild || !channelId) return null;
  const cached = guild.channels?.cache?.get?.(channelId);
  if (cached) return cached;
  if (typeof guild.channels?.fetch === 'function') {
    return guild.channels.fetch(channelId).catch(() => null);
  }
  return null;
}

/**
 * แปลง channelId / categoryId ให้เป็นรายการห้องข้อความปลายทางตามหมวดหมู่หรือห้องที่ผูกไว้
 */
export function resolveScopedTextChannels(
  guild,
  { channelId = null, categoryId = null, fallbackChannelId = null, applyToCategoryAll = false } = {},
) {
  if (!guild) return [];
  const cachedList = [...(guild.channels?.cache?.values?.() || [])].filter(Boolean);

  if (categoryId && applyToCategoryAll) {
    const inCategory = cachedList
      .filter((ch) => ch.parentId === categoryId && ch.isTextBased?.())
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
    if (inCategory.length) return inCategory;
  }

  if (channelId) {
    const ch = guild.channels?.cache?.get?.(channelId);
    if (ch?.isTextBased?.()) return [ch];
  }

  if (categoryId) {
    const firstInCat = cachedList
      .filter((ch) => ch.parentId === categoryId && ch.isTextBased?.())
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))[0];
    if (firstInCat) return [firstInCat];
  }

  if (fallbackChannelId) {
    const fb = guild.channels?.cache?.get?.(fallbackChannelId);
    if (fb?.isTextBased?.()) return [fb];
  }

  return [];
}

/**
 * อัปเดตข้อความเดิมที่มีอยู่แล้วในห้อง (Edit In-Place) หรือสร้างใหม่เพียง 1 ข้อความต่อ (guild, channel, systemKey)
 */
export async function upsertSingleChannelMessage({
  guild,
  channel,
  categoryId = null,
  systemKey,
  payload,
  markerFooterText = null,
  preservePin = false,
  metadata = {},
}) {
  if (!guild || !channel?.isTextBased?.() || !channel.send || !systemKey) {
    return { ok: false, message: null, created: false, edited: false };
  }

  const channelId = String(channel.id || 'default-ch');
  const resolvedCatId = String(categoryId || channel.parentId || '');
  const guildId = String(guild.id || 'default');
  const botId = String(guild.client?.user?.id || '');

  return withSingleMessageLock(guildId, channelId, systemKey, async () => {
    const tracked = getTrackedSystemMessage(channelId, systemKey, guildId);
    let existingMsg = null;

    if (tracked?.messageId && typeof channel.messages?.fetch === 'function') {
      existingMsg = await channel.messages.fetch(tracked.messageId).catch(() => null);
      if (existingMsg && botId && existingMsg.author?.id && existingMsg.author.id !== botId) {
        existingMsg = null;
      }
    }

    if (!existingMsg && markerFooterText && typeof channel.messages?.fetch === 'function') {
      const candidates = [];
      if (preservePin && typeof channel.messages?.fetchPinned === 'function') {
        const pinned = await channel.messages.fetchPinned().catch(() => null);
        if (pinned && typeof pinned.values === 'function') {
          candidates.push(...pinned.values());
        }
      }
      const recent = await channel.messages.fetch({ limit: 25 }).catch(() => null);
      if (recent && typeof recent.values === 'function') {
        candidates.push(...recent.values());
      }
      const seen = new Set();
      const matched = [];
      for (const msg of candidates) {
        if (!msg?.id || seen.has(msg.id)) continue;
        seen.add(msg.id);
        if (botId && msg.author?.id !== botId) continue;
        const footerText = msg.embeds?.[0]?.footer?.text || msg.embeds?.[0]?.data?.footer?.text || '';
        if (footerText === markerFooterText) matched.push(msg);
      }
      if (matched.length > 0) {
        existingMsg = matched[0];
        // ลบข้อความซ้ำที่หลงเหลือจากการส่งรอบเก่าให้เหลือเพียงอันเดียว
        for (const dup of matched.slice(1)) {
          await dup.delete?.().catch(() => {});
        }
      }
    }

    if (existingMsg?.edit) {
      try {
        const edited = await existingMsg.edit(payload);
        if (preservePin && !edited?.pinned && typeof edited?.pin === 'function') {
          await edited.pin().catch(() => {});
        }
        const savedMsg = edited || existingMsg;
        upsertTrackedSystemMessage({
          guildId,
          channelId,
          categoryId: resolvedCatId,
          systemKey,
          messageId: savedMsg.id,
          botId,
          mode: 'panel',
          metadata: { ...(tracked?.metadata || {}), ...(metadata || {}) },
        }, guildId);
        return { ok: true, message: savedMsg, created: false, edited: true };
      } catch {
        existingMsg = null;
      }
    }

    const sent = await channel.send(payload);
    if (preservePin && typeof sent?.pin === 'function') {
      await sent.pin().catch(() => {});
    }
    if (sent?.id) {
      upsertTrackedSystemMessage({
        guildId,
        channelId,
        categoryId: resolvedCatId,
        systemKey,
        messageId: sent.id,
        botId,
        mode: 'panel',
        metadata: { ...(tracked?.metadata || {}), ...(metadata || {}) },
      }, guildId);
    }
    return { ok: true, message: sent, created: true, edited: false };
  });
}

/**
 * อัปเดต 1 ข้อความต่อ 1 ช่อง สำหรับระบบที่ผูกกับห้องเดียวหรือทั้งหมวดหมู่ และล้างห้องเก่าที่หลุดขอบเขตออก
 */
export async function upsertSystemMessagesAcrossScope({
  guild,
  systemKey,
  channelId = null,
  categoryId = null,
  fallbackChannelId = null,
  applyToCategoryAll = false,
  buildPayload,
  markerFooterText = null,
  preservePin = false,
  cleanupStale = true,
}) {
  if (!guild || !systemKey || typeof buildPayload !== 'function') return [];
  const targets = resolveScopedTextChannels(guild, {
    channelId,
    categoryId,
    fallbackChannelId,
    applyToCategoryAll,
  });

  if (cleanupStale) {
    const activeIds = new Set(targets.map((c) => c.id));
    const oldRows = listTrackedSystemMessages({ systemKey }, guild.id);
    for (const row of oldRows) {
      if (activeIds.has(row.channelId)) continue;
      const oldCh = await resolveGuildChannel(guild, row.channelId);
      if (oldCh?.messages?.fetch && row.messageId) {
        const oldMsg = await oldCh.messages.fetch(row.messageId).catch(() => null);
        if (oldMsg && (!guild.client?.user?.id || oldMsg.author?.id === guild.client.user.id)) {
          await oldMsg.delete?.().catch(() => {});
        }
      }
      deleteTrackedSystemMessage(row.channelId, systemKey, guild.id);
    }
  }

  const results = [];
  for (const targetCh of targets) {
    const payload = await buildPayload(targetCh);
    if (!payload) continue;
    const res = await upsertSingleChannelMessage({
      guild,
      channel: targetCh,
      categoryId: categoryId || targetCh.parentId || '',
      systemKey,
      payload,
      markerFooterText,
      preservePin,
    }).catch(() => null);
    if (res?.ok && res.message) results.push(res);
  }
  return results;
}

/**
 * ลบข้อความที่ระบบติดตามไว้ของ systemKey นั้น (เมื่อถอดโมดูลหรือปิดใช้งาน)
 */
export async function cleanupTrackedSystemMessages({ guild, systemKey, channelId = null }) {
  if (!guild || !systemKey) return 0;
  const rows = listTrackedSystemMessages({ systemKey, ...(channelId ? { channelId } : {}) }, guild.id);
  let removed = 0;
  for (const row of rows) {
    const ch = await resolveGuildChannel(guild, row.channelId);
    if (ch?.messages?.fetch && row.messageId) {
      const msg = await ch.messages.fetch(row.messageId).catch(() => null);
      if (msg && (!guild.client?.user?.id || msg.author?.id === guild.client.user.id)) {
        await msg.delete?.().catch(() => {});
        removed += 1;
      }
    }
    deleteTrackedSystemMessage(row.channelId, systemKey, guild.id);
  }
  if (!channelId) clearTrackedSystemMessages(systemKey, guild.id);
  return removed;
}

/**
 * กระดานอัปเดตเหตุการณ์ล่าสุดแบบ Rolling ในข้อความเดียวต่อ (ช่อง, ระบบ, หมวดหมู่) ไม่ส่งข้อความซ้ำซ้อน
 */
export async function upsertRollingBoardMessage({
  guild,
  channel,
  categoryId = null,
  systemKey,
  title,
  color = 0x5865f2,
  entryText,
  content = undefined,
  maxEntries = 8,
  footerMarker = null,
  components = [],
  files = [],
}) {
  if (!guild || !channel?.isTextBased?.() || !channel.send || !systemKey) {
    return { ok: false, message: null };
  }

  const guildId = String(guild.id || 'default');
  const channelId = String(channel.id || 'default-ch');
  const resolvedCatId = String(categoryId || channel.parentId || '');

  return withSingleMessageLock(guildId, channelId, `rolling:${systemKey}`, async () => {
    const existing = getTrackedSystemMessage(channelId, systemKey, guildId);
    const prevEntries = Array.isArray(existing?.metadata?.entries) ? existing.metadata.entries : [];
    const totalCount = Number(existing?.metadata?.totalCount || 0) + 1;
    const unixTs = Math.floor(Date.now() / 1000);
    const nextLine = `• <t:${unixTs}:t> ${String(entryText || '').trim()}`.slice(0, 420);
    const entries = [nextLine, ...prevEntries].slice(0, Math.max(1, maxEntries));
    const description = entries.join('\n').slice(0, 4000);
    const catName = resolvedCatId ? guild.channels?.cache?.get?.(resolvedCatId)?.name : '';
    const scopeText = catName ? `หมวดหมู่ ${catName} • ช่อง #${channel.name || 'channel'}` : `ช่อง #${channel.name || 'channel'}`;

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setDescription(description || 'ยังไม่มีรายการ')
      .setColor(color)
      .setFooter({
        text: `${footerMarker || systemKey} • ${scopeText} • รวม ${totalCount} รายการ`,
      })
      .setTimestamp();

    const payload = {
      ...(content !== undefined ? { content } : {}),
      embeds: [embed],
      ...(components?.length ? { components } : {}),
      ...(files?.length ? { files } : {}),
    };

    const botId = String(guild.client?.user?.id || '');
    let msg = null;
    if (existing?.messageId && typeof channel.messages?.fetch === 'function') {
      msg = await channel.messages.fetch(existing.messageId).catch(() => null);
      if (msg && botId && msg.author?.id && msg.author.id !== botId) {
        msg = null;
      }
    }

    if (msg?.edit) {
      try {
        const edited = await msg.edit(payload);
        const savedMsg = edited || msg;
        upsertTrackedSystemMessage({
          guildId,
          channelId,
          categoryId: resolvedCatId,
          systemKey,
          messageId: savedMsg.id,
          botId,
          mode: 'rolling',
          metadata: { entries, totalCount },
        }, guildId);
        return { ok: true, message: savedMsg, created: false, edited: true };
      } catch {
        msg = null;
      }
    }

    const sent = await channel.send(payload);
    if (sent?.id) {
      upsertTrackedSystemMessage({
        guildId,
        channelId,
        categoryId: resolvedCatId,
        systemKey,
        messageId: sent.id,
        botId,
        mode: 'rolling',
        metadata: { entries, totalCount },
      }, guildId);
    }
    return { ok: true, message: sent, created: true, edited: false };
  });
}

/**
 * ตัวช่วยอัปเดต Rolling Board ครอบคลุมทั้งกรณีผูกห้องเดียวและผูกทั้งหมวดหมู่
 */
export async function updateRollingBoardAcrossScope({
  guild,
  state,
  moduleId,
  fallbackKey = null,
  explicitChannel = null,
  systemKey = `board:${moduleId}`,
  title,
  color = 0x5865f2,
  entryText,
  content = undefined,
  maxEntries = 8,
  footerMarker = null,
  components = [],
  files = [],
}) {
  if (!guild) return [];
  const modBinding = state?.modules?.[moduleId] || {};
  const categoryId = modBinding.categoryId || explicitChannel?.parentId || '';
  const channelId = explicitChannel?.id || modBinding.channelId || (fallbackKey ? state?.channels?.[fallbackKey] : null);
  const targets = explicitChannel
    ? [explicitChannel]
    : resolveScopedTextChannels(guild, {
        channelId,
        categoryId,
        fallbackChannelId: fallbackKey ? state?.channels?.[fallbackKey] : null,
        applyToCategoryAll: Boolean(categoryId && !modBinding.channelId),
      });

  const results = [];
  for (const ch of targets) {
    const res = await upsertRollingBoardMessage({
      guild,
      channel: ch,
      categoryId: categoryId || ch.parentId || '',
      systemKey,
      title,
      color,
      entryText,
      content,
      maxEntries,
      footerMarker,
      components,
      files,
    }).catch(() => null);
    if (res?.ok) results.push(res);
  }
  return results;
}
