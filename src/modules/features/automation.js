import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import {
  ensureGuildBucket,
  loadAutomationData,
  loadState,
  saveAutomationData,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import {
  cleanupTrackedSystemMessages,
  upsertRollingBoardMessage,
  upsertSingleChannelMessage,
} from '../core/singleMessage.js';

const stickyDebounce = new Map();
const autoRespondCooldowns = new Map();
let automationTimer = null;

function getAutoBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    tempVoices: {},
    voiceMinutes: {},
    music: { queue: [], nowPlaying: null, paused: false, loop: false },
    schedules: [],
    stickies: {},
    autoResponders: [],
    feeds: [],
    tempRoles: [],
  }));
}

export function stopAutomationSchedulers() {
  if (automationTimer) {
    clearInterval(automationTimer);
    automationTimer = null;
  }
  for (const t of stickyDebounce.values()) clearTimeout(t);
  stickyDebounce.clear();
  autoRespondCooldowns.clear();
}

export function parseFeedItems(xmlText) {
  const xml = String(xmlText || '');
  const items = [];

  // Atom <entry>
  const entryMatches = xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi);
  for (const m of entryMatches) {
    const block = m[1];
    const id = (block.match(/<id>([\s\S]*?)<\/id>/i)?.[1] || '').trim();
    const title = (block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'อัปเดตใหม่').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
    const link = block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || '';
    items.push({ id: id || link || title, title, link });
  }

  if (items.length) return items;

  // RSS <item>
  const rssMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of rssMatches) {
    const block = m[1];
    const guid = (block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i)?.[1] || '').trim();
    const title = (block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'อัปเดตใหม่').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
    const link = (block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
    items.push({ id: guid || link || title, title, link });
  }

  return items;
}

export async function runAutomationTick(client) {
  const data = await loadAutomationData();
  const now = Date.now();

  for (const guild of client.guilds.cache.values()) {
    const state = await loadState(guild.id);
    const bucket = getAutoBucket(data, guild.id);
    let changed = false;

    // 1. Scheduled Messages
    if (isModuleEnabled(state, 'scheduled_messages')) {
      for (const job of bucket.schedules) {
        const intervalMs = Math.max(1, job.intervalMinutes || 60) * 60_000;
        if (now - (job.lastSentAt || 0) >= intervalMs) {
          const ch = guild.channels.cache.get(job.channelId);
          if (ch?.isTextBased()) {
            const ts = Math.floor(now / 1000);
            await upsertSingleChannelMessage({
              guild,
              channel: ch,
              categoryId: ch.parentId || '',
              systemKey: `job:schedule:${job.id || ch.id}`,
              payload: {
                embeds: [
                  new EmbedBuilder()
                    .setTitle('⏰ ประกาศ / ข้อความตั้งเวลาอัตโนมัติ')
                    .setDescription(`${job.message}\n\n> อัปเดตล่าสุด: <t:${ts}:R>`)
                    .setColor(0x0ea5e9)
                    .setFooter({ text: `BOARD:SCHEDULED:${job.id || ch.id}` })
                    .setTimestamp(),
                ],
              },
              markerFooterText: `BOARD:SCHEDULED:${job.id || ch.id}`,
            }).catch(() => {});
          }
          job.lastSentAt = now;
          changed = true;
        }
      }
    }

    // 2. Temp Role Expiry
    if (isModuleEnabled(state, 'temp_role_expiry') && bucket.tempRoles.length) {
      const remaining = [];
      for (const tr of bucket.tempRoles) {
        if (now >= tr.expiresAt) {
          const member = await guild.members.fetch(tr.userId).catch(() => null);
          if (member) await member.roles.remove(tr.roleId, 'Temporary role expired').catch(() => {});
          changed = true;
        } else {
          remaining.push(tr);
        }
      }
      bucket.tempRoles = remaining;
    }

    // 3. Social Feed Alerts
    if (isModuleEnabled(state, 'social_feed_alerts') && bucket.feeds.length) {
      for (const feed of bucket.feeds) {
        if (now - (feed.lastCheckedAt || 0) < 300_000) continue;
        feed.lastCheckedAt = now;
        changed = true;
        try {
          const res = await fetch(feed.url, { signal: AbortSignal.timeout(8_000) });
          if (!res.ok) continue;
          const items = parseFeedItems(await res.text());
          const latest = items[0];
          if (!latest || latest.id === feed.lastItemId) continue;
          feed.lastItemId = latest.id;
          const chId = feed.channelId || getModuleChannelId(state, 'social_feed_alerts', 'announce');
          const ch = chId ? guild.channels.cache.get(chId) : null;
          if (ch?.isTextBased()) {
            const feedUrlText = latest.link ? ` ([อ่านต่อ](${latest.link}))` : '';
            await upsertRollingBoardMessage({
              guild,
              channel: ch,
              categoryId: ch.parentId || '',
              systemKey: `board:feed:${feed.id || feed.name || ch.id}`,
              title: `📣 ฟีดอัปเดต: ${feed.name}`,
              color: 0xec4899,
              entryText: `**${latest.title.slice(0, 180)}**${feedUrlText}`,
              footerMarker: `BOARD:FEED:${feed.id || feed.name || 'rss'}`,
              maxEntries: 8,
            }).catch(() => {});
          }
        } catch {
          // ignore network errors during feed polling
        }
      }
    }
    if (changed) await saveAutomationData(data, guild.id);
  }
}

export function startAutomationSchedulers(client) {
  stopAutomationSchedulers();
  automationTimer = setInterval(() => {
    runAutomationTick(client).catch((err) => console.error('[AUTOMATION]', err));
  }, 60_000);
}

export function handleStickyMessage(message, preloadedState = null) {
  return handleStickyMessageInner(message, preloadedState);
}

async function handleStickyMessageInner(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'sticky_messages')) return false;

  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, message.guild.id);
  const sticky = bucket.stickies[message.channel.id];
  if (!sticky) return false;

  const existingTimer = stickyDebounce.get(message.channel.id);
  if (existingTimer) clearTimeout(existingTimer);

  stickyDebounce.set(
    message.channel.id,
    setTimeout(async () => {
      stickyDebounce.delete(message.channel.id);
      const res = await upsertSingleChannelMessage({
        guild: message.guild,
        channel: message.channel,
        categoryId: message.channel.parentId || '',
        systemKey: 'panel:sticky_message',
        payload: {
          embeds: [
            new EmbedBuilder()
              .setTitle('📌 ข้อความปักหมุด (Sticky Message)')
              .setDescription(sticky.content)
              .setColor(0xfbbf24)
              .setFooter({ text: 'BOARD:STICKY_MESSAGE' })
              .setTimestamp(),
          ],
        },
        markerFooterText: 'BOARD:STICKY_MESSAGE',
      }).catch(() => null);
      if (res?.message?.id) {
        const freshData = await loadAutomationData();
        const freshBucket = getAutoBucket(freshData, message.guild.id);
        if (freshBucket.stickies[message.channel.id]) {
          freshBucket.stickies[message.channel.id].lastMessageId = res.message.id;
          await saveAutomationData(freshData, message.guild.id);
        }
      }
    }, 1_500),
  );
  return true;
}

export async function handleAutoResponder(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'auto_responder')) return false;
  const cfg = getModuleConfig(state, 'auto_responder');

  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, message.guild.id);
  if (!bucket.autoResponders.length) return false;

  const content = (message.content || '').trim().toLowerCase();
  if (!content) return false;

  const matched = bucket.autoResponders.find((rule) => {
    const trig = rule.trigger.toLowerCase();
    if (rule.mode === 'exact') return content === trig;
    if (rule.mode === 'startsWith') return content.startsWith(trig);
    return content.includes(trig);
  });
  if (!matched) return false;

  const cdKey = `${message.channel.id}:${matched.id}`;
  const now = Date.now();
  if (autoRespondCooldowns.size > 500) {
    for (const [k, ts] of autoRespondCooldowns) {
      if (now - ts >= (cfg.cooldownSeconds || 5) * 1000) autoRespondCooldowns.delete(k);
    }
  }
  if (now - (autoRespondCooldowns.get(cdKey) || 0) < (cfg.cooldownSeconds || 5) * 1000) {
    return false;
  }
  autoRespondCooldowns.set(cdKey, now);

  await message.reply({ content: matched.reply }).catch(() => {});
  return true;
}

export async function handleAutoThreadMessage(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'auto_thread')) return false;
  const cfg = getModuleConfig(state, 'auto_thread');

  const configuredIds = String(cfg.channelIds || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const boundId = getModuleChannelId(state, 'auto_thread');
  if (boundId) configuredIds.push(boundId);

  if (!configuredIds.includes(message.channel.id)) return false;
  if (typeof message.startThread !== 'function') return false;

  const name = (cfg.threadNameTemplate || '💬 {user} - สนทนา')
    .replace('{user}', message.author.username)
    .slice(0, 60);
  await message.startThread({ name }).catch(() => {});
  return true;
}

// ==========================================
// Slash Command Handlers (/schedule, /sticky, /autorespond, /feed, /temprole)
// ==========================================
export async function handleScheduleCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'scheduled_messages')) {
    return interaction.reply({ content: '🔴 ระบบตั้งเวลาข้อความถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, guild.id);

  if (sub === 'add') {
    const channel = interaction.options.getChannel('channel', true);
    const intervalMinutes = interaction.options.getInteger('minutes', true);
    const message = interaction.options.getString('message', true);
    const job = {
      id: `SCH-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      channelId: channel.id,
      intervalMinutes,
      message,
      lastSentAt: 0,
    };
    bucket.schedules.push(job);
    await saveAutomationData(data);
    return interaction.reply({
      content: `⏰ ตั้งเวลาส่งข้อความ \`${job.id}\` ไปยัง ${channel} ทุก **${intervalMinutes}** นาทีแล้ว`,
      ephemeral: true,
    });
  }

  if (sub === 'list') {
    return interaction.reply({
      content: bucket.schedules.length
        ? bucket.schedules.map((j) => `• \`${j.id}\` → <#${j.channelId}> (ทุก ${j.intervalMinutes} นาที): ${j.message.slice(0, 50)}`).join('\n')
        : 'ยังไม่มีรายการตั้งเวลาข้อความ',
      ephemeral: true,
    });
  }

  if (sub === 'remove') {
    const id = interaction.options.getString('id', true).trim().toUpperCase();
    bucket.schedules = bucket.schedules.filter((j) => j.id !== id);
    await saveAutomationData(data);
    return interaction.reply({ content: `🗑️ ลบรายการตั้งเวลา \`${id}\` แล้ว`, ephemeral: true });
  }
}

export async function handleStickyCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'sticky_messages')) {
    return interaction.reply({ content: '🔴 ระบบข้อความปักหมุดท้ายห้องถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const channel = interaction.options.getChannel('channel') || interaction.channel;
  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, guild.id);

  if (sub === 'set') {
    const message = interaction.options.getString('message', true);
    const res = await upsertSingleChannelMessage({
      guild,
      channel,
      categoryId: channel.parentId || '',
      systemKey: 'panel:sticky_message',
      payload: {
        embeds: [
          new EmbedBuilder()
            .setTitle('📌 ข้อความปักหมุด (Sticky Message)')
            .setDescription(message)
            .setColor(0xfbbf24)
            .setFooter({ text: 'BOARD:STICKY_MESSAGE' })
            .setTimestamp(),
        ],
      },
      markerFooterText: 'BOARD:STICKY_MESSAGE',
    }).catch(() => null);
    bucket.stickies[channel.id] = { content: message, lastMessageId: res?.message?.id || null };
    await saveAutomationData(data);
    return interaction.reply({ content: `📌 ตั้งค่าและอัปเดต Sticky Message ข้อความเดียวให้ห้อง ${channel} เรียบร้อยแล้ว`, ephemeral: true });
  }

  if (sub === 'remove') {
    await cleanupTrackedSystemMessages({ guild, systemKey: 'panel:sticky_message', channelId: channel.id }).catch(() => {});
    delete bucket.stickies[channel.id];
    await saveAutomationData(data);
    return interaction.reply({ content: `🗑️ ลบ Sticky Message ของห้อง ${channel} แล้ว`, ephemeral: true });
  }
}

export async function handleAutoRespondCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'auto_responder')) {
    return interaction.reply({ content: '🔴 ระบบตอบกลับอัตโนมัติถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, guild.id);

  if (sub === 'add') {
    const trigger = interaction.options.getString('trigger', true).trim();
    const reply = interaction.options.getString('reply', true).trim();
    const mode = interaction.options.getString('mode') || 'contains';
    const rule = {
      id: `AR-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      trigger,
      reply,
      mode,
    };
    bucket.autoResponders.push(rule);
    await saveAutomationData(data);
    return interaction.reply({
      content: `💬 เพิ่มกฎตอบกลับอัตโนมัติ \`${rule.id}\` (${mode}: \`${trigger}\`) แล้ว`,
      ephemeral: true,
    });
  }

  if (sub === 'list') {
    return interaction.reply({
      content: bucket.autoResponders.length
        ? bucket.autoResponders.map((r) => `• \`${r.id}\` [${r.mode}] \`${r.trigger}\` → ${r.reply.slice(0, 60)}`).join('\n')
        : 'ยังไม่มีกฎตอบกลับอัตโนมัติ',
      ephemeral: true,
    });
  }

  if (sub === 'remove') {
    const id = interaction.options.getString('id', true).trim().toUpperCase();
    bucket.autoResponders = bucket.autoResponders.filter((r) => r.id !== id);
    await saveAutomationData(data);
    return interaction.reply({ content: `🗑️ ลบกฎ \`${id}\` แล้ว`, ephemeral: true });
  }
}

export async function handleFeedCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'social_feed_alerts')) {
    return interaction.reply({ content: '🔴 ระบบแจ้งเตือนฟีดโซเชียลถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, guild.id);

  if (sub === 'add') {
    const name = interaction.options.getString('name', true).trim();
    const url = interaction.options.getString('url', true).trim();
    const channel = interaction.options.getChannel('channel');
    if (!/^https?:\/\//i.test(url)) {
      return interaction.reply({ content: '❌ URL ต้องขึ้นต้นด้วย http:// หรือ https://', ephemeral: true });
    }
    const feed = {
      id: `FD-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      name,
      url,
      channelId: channel?.id || null,
      lastItemId: null,
      lastCheckedAt: 0,
    };
    bucket.feeds.push(feed);
    await saveAutomationData(data);
    return interaction.reply({ content: `📡 เพิ่มฟีด **${name}** (\`${feed.id}\`) เรียบร้อยแล้ว`, ephemeral: true });
  }

  if (sub === 'list') {
    return interaction.reply({
      content: bucket.feeds.length
        ? bucket.feeds.map((f) => `• \`${f.id}\` **${f.name}** — ${f.url}`).join('\n')
        : 'ยังไม่มีฟีดที่ติดตามอยู่',
      ephemeral: true,
    });
  }

  if (sub === 'remove') {
    const id = interaction.options.getString('id', true).trim().toUpperCase();
    bucket.feeds = bucket.feeds.filter((f) => f.id !== id);
    await saveAutomationData(data);
    return interaction.reply({ content: `🗑️ ลบฟีด \`${id}\` แล้ว`, ephemeral: true });
  }
}

export async function handleTempRoleCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'temp_role_expiry')) {
    return interaction.reply({ content: '🔴 ระบบยศชั่วคราวถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadAutomationData();
  const bucket = getAutoBucket(data, guild.id);

  if (sub === 'assign') {
    const targetUser = interaction.options.getUser('user', true);
    const role = interaction.options.getRole('role', true);
    const minutes = interaction.options.getInteger('minutes', true);
    const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) return interaction.reply({ content: '❌ ไม่พบสมาชิกในเซิร์ฟเวอร์', ephemeral: true });

    const botHighest = guild.members.me?.roles?.highest?.position ?? 0;
    if (role.managed || role.position >= botHighest) {
      return interaction.reply({ content: '❌ บอทไม่มีสิทธิ์มอบยศนี้', ephemeral: true });
    }
    await targetMember.roles.add(role.id, `Temp role for ${minutes} minutes`);
    const expiresAt = Date.now() + minutes * 60_000;
    bucket.tempRoles.push({ userId: targetUser.id, roleId: role.id, expiresAt });
    await saveAutomationData(data);
    return interaction.reply({
      content: `⏳ มอบยศ ${role} ให้ ${targetUser} (หมดอายุ <t:${Math.floor(expiresAt / 1000)}:R>)`,
      ephemeral: true,
    });
  }

  if (sub === 'list') {
    return interaction.reply({
      content: bucket.tempRoles.length
        ? bucket.tempRoles.map((t) => `• <@${t.userId}> — <@&${t.roleId}> (หมดอายุ <t:${Math.floor(t.expiresAt / 1000)}:R>)`).join('\n')
        : 'ไม่มียศชั่วคราวที่กำลังทำงานอยู่',
      ephemeral: true,
    });
  }
}
