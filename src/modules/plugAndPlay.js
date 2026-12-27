import { ChannelType, EmbedBuilder } from 'discord.js';
import { appendAuditLog, loadState, saveState } from '../storage.js';
import {
  cleanupTrackedSystemMessages,
  upsertSystemMessagesAcrossScope,
} from './core/singleMessage.js';
import { markProtectedChannel } from './features/channelGuard.js';
import { syncPinnedMusicPanel } from './features/musicPlayer.js';
import { getModule, getModuleChannelId } from './registry.js';

export const VOICE_BINDABLE_MODULES = new Set(['temp_voice_lobby', 'voice_time_tracker', 'afk_mover', 'server_stats']);
export const CATEGORY_BINDABLE_MODULES = new Set([
  'ticket',
  'ticket_categories',
  'private_room',
  'gang_zone',
  'gang_private_channels',
  'temp_voice_lobby',
  'voice_time_tracker',
  'server_stats',
]);

export function renderLoadingBar(percent, width = 12) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  const bar = '▰'.repeat(filled) + '▱'.repeat(width - filled);
  return `\`[${bar}]\` **${clamped}%**`;
}

function buildProgressEmbed(title, stepText, percent, color = 0x5865f2) {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(`${renderLoadingBar(percent)}\n\n> ${stepText}`)
    .setColor(color)
    .setTimestamp();
}

async function cleanupBotMessages(guild, channelId, messageIds) {
  if (!guild || !channelId || !Array.isArray(messageIds) || messageIds.length === 0) {
    return 0;
  }
  const ch =
    guild.channels.cache.get(channelId) ||
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!ch || !ch.isTextBased()) return 0;

  let removed = 0;
  for (const msgId of messageIds) {
    const msg = await ch.messages.fetch(msgId).catch(() => null);
    if (msg && msg.author.id === guild.client.user?.id) {
      await msg.delete().catch(() => {});
      removed += 1;
    }
  }
  return removed;
}

/**
 * Core Plug Service ใช้ร่วมกันทั้ง Discord (/plug) และ Web Dashboard (/api/plug)
 */
export async function plugModule({
  guild,
  moduleId,
  channelIdInput = '',
  categoryIdInput = '',
  actorTag = 'System',
  onProgress = null,
}) {
  const mod = getModule(moduleId);
  if (!mod) {
    return { ok: false, statusCode: 404, error: `ไม่พบโมดูล \`${moduleId}\` ในระบบ` };
  }

  const state = await loadState();
  state.modules ??= {};
  const prev = state.modules[mod.id] || {};

  let targetChannel = null;
  let targetCategory = null;
  let isCategoryScope = false;
  let cleanId = String(channelIdInput || categoryIdInput || '').replace(/[<#>]/g, '').trim();

  // หากไม่ระบุ channelIdInput ให้ลองใช้ category/channel เดิมหรือ defaultChannelKey ของโมดูลอัตโนมัติ
  if (!cleanId && mod.requiresChannel) {
    cleanId = (prev.categoryScope && prev.categoryId)
      ? prev.categoryId
      : (prev.channelId || getModuleChannelId(state, mod.id) || '');
  }

  if (cleanId) {
    if (!/^\d{15,22}$/.test(cleanId)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'รูปแบบ Channel/Category UID ไม่ถูกต้อง กรุณาคัดลอกตัวเลข UID ของห้องหรือหมวดหมู่ปลายทาง (เช่น `123456789012345678`)',
      };
    }
    const resolvedTarget =
      guild.channels.cache.get(cleanId) ||
      (await guild.channels.fetch(cleanId).catch(() => null));

    if (!resolvedTarget) {
      return {
        ok: false,
        statusCode: 404,
        error: `ไม่พบแชนแนลหรือหมวดหมู่ UID \`${cleanId}\` ในเซิร์ฟเวอร์นี้`,
      };
    }

    // รักษาสิทธิ์ป้องกันการลบหากเป็นห้อง/หมวดหมู่ที่เจ้าของสร้างเอง
    markProtectedChannel(guild, resolvedTarget, 'owner');

    if (resolvedTarget.type === ChannelType.GuildCategory) {
      targetCategory = resolvedTarget;
      isCategoryScope = true;
      const children = [...guild.channels.cache.values()]
        .filter((c) => c.parentId === resolvedTarget.id && c.isTextBased?.())
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
      targetChannel = children[0] || null;
      if (!targetChannel && mod.requiresChannel && !CATEGORY_BINDABLE_MODULES.has(mod.id)) {
        return {
          ok: false,
          statusCode: 400,
          error: `หมวดหมู่ **${resolvedTarget.name}** ยังไม่มีห้องข้อความข้างใน กรุณาสร้างห้องข้อความในหมวดหมู่นี้ก่อนแล้วนำ Channel ID มาผูก`,
        };
      }
    } else if (resolvedTarget.isTextBased()) {
      targetChannel = resolvedTarget;
      if (resolvedTarget.parentId) {
        targetCategory = guild.channels.cache.get(resolvedTarget.parentId) || null;
      }
    } else if (
      (resolvedTarget.type === ChannelType.GuildVoice || resolvedTarget.type === ChannelType.GuildStageVoice) &&
      VOICE_BINDABLE_MODULES.has(mod.id)
    ) {
      targetChannel = resolvedTarget;
      if (resolvedTarget.parentId) {
        targetCategory = guild.channels.cache.get(resolvedTarget.parentId) || null;
      }
    } else {
      return {
        ok: false,
        statusCode: 400,
        error: `แชนแนล ${resolvedTarget.name} ไม่ใช่ห้องข้อความหรือหมวดหมู่ที่รองรับกับโมดูลนี้`,
      };
    }
  } else if (mod.requiresChannel) {
    return {
      ok: false,
      statusCode: 400,
      error: `โมดูล **${mod.name}** จำเป็นต้องระบุ Channel/Category UID ปลายทาง (หรือรัน /setup ก่อน)`,
    };
  }

  if (onProgress) await onProgress(15, 'กำลังตรวจสอบโครงสร้างและสิทธิ์ของบอท...');
  if (onProgress) await onProgress(40, 'กำลังโหลดการตั้งค่าและเชื่อมโยงข้อความเดิมแบบอัปเดตจุดเดียว...');

  const nextBinding = {
    ...prev,
    enabled: true,
    channelId: targetChannel ? targetChannel.id : (targetCategory ? null : prev.channelId || null),
    categoryId: targetCategory ? targetCategory.id : (targetChannel?.parentId || prev.categoryId || null),
    categoryScope: Boolean(isCategoryScope && targetCategory),
    messageIds: Array.isArray(prev.messageIds) ? prev.messageIds : [],
    updatedAt: new Date().toISOString(),
    updatedBy: actorTag,
  };
  state.modules[mod.id] = nextBinding;
  await saveState(state);

  if (onProgress) {
    await onProgress(
      70,
      targetChannel
        ? `กำลังอัปเดตระบบในแชนแนล ${targetChannel} (\`${targetChannel.id}\`)...`
        : 'กำลังเปิดใช้งานโมดูลระดับเซิร์ฟเวอร์...',
    );
  }

  if (mod.id === 'music_radio_player' && targetChannel) {
    const pinnedMsg = await syncPinnedMusicPanel(guild, targetChannel).catch(() => null);
    if (pinnedMsg) {
      nextBinding.messageIds = [pinnedMsg.id];
      state.modules[mod.id] = nextBinding;
      await saveState(state);
    }
  } else if (!mod.panelLocked && typeof mod.panelBuilder === 'function' && (targetChannel?.isTextBased?.() || (isCategoryScope && targetCategory))) {
    const results = await upsertSystemMessagesAcrossScope({
      guild,
      systemKey: `mod:${mod.id}`,
      channelId: isCategoryScope ? null : targetChannel?.id || null,
      categoryId: targetCategory?.id || nextBinding.categoryId || '',
      applyToCategoryAll: Boolean(isCategoryScope && targetCategory),
      buildPayload: (ch) => mod.panelBuilder(guild, state, { ...nextBinding, channelId: ch.id }),
      cleanupStale: true,
    });
    nextBinding.messageIds = results.map((r) => r.message?.id).filter(Boolean);
    state.modules[mod.id] = nextBinding;
    await saveState(state);
  } else if (!mod.panelLocked && prev.channelId && targetChannel && prev.channelId !== targetChannel.id) {
    await cleanupBotMessages(guild, prev.channelId, prev.messageIds);
    await cleanupTrackedSystemMessages({ guild, systemKey: `mod:${mod.id}` });
    nextBinding.messageIds = [];
    state.modules[mod.id] = nextBinding;
    await saveState(state);
  }
  await appendAuditLog({
    type: 'plug',
    moduleId: mod.id,
    actor: actorTag,
    detail: targetChannel
      ? `เชื่อมโยง ${mod.name} → #${targetChannel.name}`
      : targetCategory
        ? `เชื่อมโยง ${mod.name} → หมวดหมู่ ${targetCategory.name}`
        : `เปิดใช้งาน ${mod.name} (ระดับเซิร์ฟเวอร์)`,
  }).catch(() => {});

  if (onProgress) await onProgress(92, 'กำลังบันทึกการตั้งค่าและยืนยันสถานะ...');

  return {
    ok: true,
    mod,
    targetChannel,
    targetCategory,
    binding: nextBinding,
    sentPanel: nextBinding.messageIds.length > 0,
  };
}

/**
 * Core Unplug Service: ลบเฉพาะข้อความ/ปุ่มของบอท — ไม่ลบแชนแนลเดิมของเซิร์ฟเวอร์เด็ดขาด
 */
export async function unplugModule({
  guild,
  moduleId,
  actorTag = 'System',
  onProgress = null,
}) {
  const mod = getModule(moduleId);
  if (!mod) {
    return { ok: false, statusCode: 404, error: `ไม่พบโมดูล \`${moduleId}\` ในระบบ` };
  }
  if (mod.panelLocked) {
    return {
      ok: false,
      statusCode: 403,
      error: `แผงควบคุมของ **${mod.name}** ถูกล็อกและปักหมุดถาวร ห้ามลบทิ้งหรือถอดออกค่ะ`,
    };
  }

  if (onProgress) await onProgress(30, 'กำลังตรวจสอบข้อความและปุ่มของบอทที่เคยติดตั้งไว้...');

  const state = await loadState();
  state.modules ??= {};
  const binding = state.modules[mod.id] || {};
  let removedMessages = await cleanupTrackedSystemMessages({ guild, systemKey: `mod:${mod.id}` });
  removedMessages += await cleanupBotMessages(guild, binding.channelId, binding.messageIds);

  if (onProgress) await onProgress(75, 'กำลังล้างการตั้งค่าโมดูล (คงแชนแนลเดิมของเซิร์ฟเวอร์ไว้)...');

  const preservedChannelId = binding.channelId || null;
  state.modules[mod.id] = {
    ...(binding.config ? { config: binding.config } : {}),
    enabled: false,
    channelId: null,
    categoryId: null,
    messageIds: [],
    updatedAt: new Date().toISOString(),
    updatedBy: actorTag,
  };
  await saveState(state);

  await appendAuditLog({
    type: 'unplug',
    moduleId: mod.id,
    actor: actorTag,
    detail: `ถอดการเชื่อมต่อ ${mod.name} (ลบข้อความบอท ${removedMessages} รายการ)`,
  }).catch(() => {});

  return {
    ok: true,
    mod,
    removedMessages,
    preservedChannelId,
  };
}

/**
 * Discord Slash Command Handler (/plug) พร้อม Loading Bar Real-time
 */
export async function enableModuleWithLoading(interaction, moduleId, channelIdInput) {
  const { guild, user } = interaction;
  const mod = getModule(moduleId);
  if (!mod) {
    return interaction.editReply({
      content: `❌ ไม่พบโมดูล \`${moduleId}\` ในระบบ`,
      embeds: [],
    });
  }

  const title = `${mod.emoji} กำลังติดตั้ง: ${mod.name}`;
  const result = await plugModule({
    guild,
    moduleId,
    channelIdInput,
    actorTag: user.tag,
    onProgress: async (percent, stepText) => {
      await interaction.editReply({
        embeds: [buildProgressEmbed(title, stepText, percent)],
      });
    },
  });

  if (!result.ok) {
    return interaction.editReply({
      content: `❌ ${result.error}`,
      embeds: [],
    });
  }

  const doneEmbed = new EmbedBuilder()
    .setTitle(`✅ เปิดใช้งานสำเร็จ: ${mod.emoji} ${mod.name}`)
    .setDescription(
      `${renderLoadingBar(100)}\n\n` +
        `• **รหัสโมดูล:** \`${mod.id}\` (v${mod.version})\n` +
        `• **หมวดหมู่ที่ผูกไว้:** ${result.targetCategory ? `📂 **${result.targetCategory.name}** (\`${result.targetCategory.id}\`)` : '`ตามแชนแนล / ค่าเริ่มต้น`'}\n` +
        `• **แชนแนลที่ผูกไว้:** ${result.targetChannel ? `${result.targetChannel} (\`${result.targetChannel.id}\`)` : '`ระดับเซิร์ฟเวอร์หรือหมวดหมู่`'}\n` +
        `• **สถานะแผงปุ่มกด:** ${result.sentPanel ? 'ส่งแผงควบคุมเข้าห้องเรียบร้อยแล้ว' : 'ทำงานอัตโนมัติในพื้นหลัง'}\n` +
        `• **ดำเนินการโดย:** ${user.tag}`,
    )
    .setColor(0x57f287)
    .setFooter({ text: 'Yume Network • Modular Plug and Play' })
    .setTimestamp();

  return interaction.editReply({ embeds: [doneEmbed] });
}

/**
 * Discord Slash Command Handler (/unplug) พร้อม Loading Bar Real-time
 */
export async function disableModuleSafely(interaction, moduleId) {
  const { guild, user } = interaction;
  const mod = getModule(moduleId);
  if (!mod) {
    return interaction.editReply({
      content: `❌ ไม่พบโมดูล \`${moduleId}\` ในระบบ`,
      embeds: [],
    });
  }

  const title = `${mod.emoji} กำลังปิดการใช้งาน: ${mod.name}`;
  const result = await unplugModule({
    guild,
    moduleId,
    actorTag: user.tag,
    onProgress: async (percent, stepText) => {
      await interaction.editReply({
        embeds: [buildProgressEmbed(title, stepText, percent, 0xe67e22)],
      });
    },
  });

  if (!result.ok) {
    return interaction.editReply({
      content: `❌ ${result.error}`,
      embeds: [],
    });
  }

  const doneEmbed = new EmbedBuilder()
    .setTitle(`⚪ ปิดใช้งานเรียบร้อย: ${mod.emoji} ${mod.name}`)
    .setDescription(
      `${renderLoadingBar(100)}\n\n` +
        `• **ลบข้อความ/ปุ่มของบอท:** **${result.removedMessages}** รายการ\n` +
        `• **ล้างการตั้งค่าโมดูล:** สำเร็จ\n` +
        `• **แชนแนลเดิมของเซิร์ฟเวอร์:** ${result.preservedChannelId ? `<#${result.preservedChannelId}> (ไม่ถูกลบ)` : 'ไม่ได้ถูกลบ'}\n` +
        `• **ดำเนินการโดย:** ${user.tag}`,
    )
    .setColor(0x95a5a6)
    .setFooter({ text: 'Yume Network • Safe Unplug' })
    .setTimestamp();

  return interaction.editReply({ embeds: [doneEmbed] });
}
