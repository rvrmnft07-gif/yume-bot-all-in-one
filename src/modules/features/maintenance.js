import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import {
  appendAuditLog,
  loadMaintenanceStatus,
  loadState,
  saveMaintenanceStatus,
} from '../../storage.js';
import { getModuleChannelId, getModuleConfig, isModuleEnabled } from '../registry.js';
import { upsertSystemMessagesAcrossScope } from '../core/singleMessage.js';
import { isBotAdmin } from './setupWizard.js';

export const MAINTENANCE_MODES = {
  normal: {
    id: 'normal',
    label: '🟢 ระบบทำงานปกติ',
    color: 0x22c55e,
    presenceStatus: 'online',
  },
  maintenance: {
    id: 'maintenance',
    label: '🔧 ปิดปรับปรุงระบบ (Maintenance)',
    color: 0xef4444,
    presenceStatus: 'dnd',
  },
  updating: {
    id: 'updating',
    label: '🔄 กำลังอัปเดต / เพิ่มระบบใหม่',
    color: 0xf59e0b,
    presenceStatus: 'idle',
  },
  updated: {
    id: 'updated',
    label: '✨ อัปเดตระบบใหม่เรียบร้อยแล้ว',
    color: 0x06b6d4,
    presenceStatus: 'online',
  },
};

export function normalizeMaintenanceInput(input = {}) {
  const mode = MAINTENANCE_MODES[input.mode] ? input.mode : 'normal';
  const title = String(input.title || '').trim().slice(0, 120);
  const message = String(input.message || '').trim().slice(0, 600);
  const version = String(input.version || '').trim().slice(0, 40);
  const blockCommands = mode === 'maintenance'
    ? (typeof input.blockCommands === 'boolean' ? input.blockCommands : true)
    : false;
  return { mode, title, message, version, blockCommands };
}

export function buildMaintenanceEmbed(status, guild) {
  const meta = MAINTENANCE_MODES[status?.mode] || MAINTENANCE_MODES.normal;
  const icon = guild?.iconURL?.({ size: 128 }) || undefined;
  const lines = [
    `**สถานะ:** ${meta.label}`,
    status?.version ? `**เวอร์ชัน / แพตช์:** \`${status.version}\`` : null,
    status?.title ? `**หัวข้อ:** ${status.title}` : null,
    status?.message ? `**รายละเอียด:**\n> ${status.message}` : null,
    status?.mode === 'maintenance'
      ? `**การใช้งานคำสั่งสมาชิก:** ${status.blockCommands ? '⛔ ระงับชั่วคราวระหว่างปิดปรับปรุง' : '🟡 เปิดใช้งานได้ตามปกติ'}`
      : null,
    status?.updatedBy ? `**อัปเดตโดย:** ${status.updatedBy}` : null,
  ].filter(Boolean);

  return new EmbedBuilder()
    .setAuthor({ name: `${guild?.name || 'Yume Network'} • สถานะระบบบอท`, ...(icon ? { iconURL: icon } : {}) })
    .setTitle(meta.label)
    .setDescription(lines.join('\n'))
    .setColor(meta.color)
    .setFooter({ text: 'BOARD:MAINTENANCE_STATUS', ...(icon ? { iconURL: icon } : {}) })
    .setTimestamp(status?.updatedAt ? new Date(status.updatedAt) : new Date());
}

export async function shouldBlockInteractionForMaintenance(interaction, state, commandName = null) {
  if (!isModuleEnabled(state, 'maintenance_status')) return { blocked: false };
  const status = loadMaintenanceStatus(interaction.guildId || interaction.guild?.id);
  if (status.mode !== 'maintenance' || !status.blockCommands) {
    return { blocked: false };
  }

  const bypassCommands = new Set(['maintenance', 'health', 'bot-setup', 'backup', 'modules', 'shield']);
  if (commandName && bypassCommands.has(commandName)) {
    return { blocked: false };
  }

  const isAdmin =
    interaction.member?.permissions?.has(PermissionFlagsBits.Administrator) ||
    isBotAdmin(interaction, state);
  if (isAdmin) return { blocked: false };

  const details = [
    status.title ? `**${status.title}**` : null,
    status.message || 'บอทกำลังปิดปรับปรุงระบบชั่วคราว กรุณาลองใหม่อีกครั้งภายหลัง',
    status.version ? `เวอร์ชัน: \`${status.version}\`` : null,
  ].filter(Boolean).join('\n');

  return {
    blocked: true,
    replyText: `🔧 **ระบบกำลังปิดปรับปรุงชั่วคราว**\n${details}`,
  };
}

export async function updateMaintenanceAndNotify({ guild, state, input, actorTag, announce = false }) {
  const normalized = normalizeMaintenanceInput(input);
  const saved = saveMaintenanceStatus(
    {
      ...normalized,
      updatedBy: actorTag || 'System',
    },
    guild?.id,
  );

  await appendAuditLog({
    guildId: guild?.id,
    type: 'maintenance',
    moduleId: 'maintenance_status',
    actor: actorTag || 'System',
    detail: `${MAINTENANCE_MODES[saved.mode].label}${saved.title ? `: ${saved.title}` : ''}`,
  }).catch(() => {});

  if (announce && guild) {
    const cfg = getModuleConfig(state, 'maintenance_status');
    const modBinding = state?.modules?.maintenance_status || {};
    const channelId =
      String(cfg.announceChannelId || '').trim() ||
      modBinding.channelId ||
      getModuleChannelId(state, 'maintenance_status', 'announce') ||
      state.channels?.chat_general ||
      state.channels?.mod_logs;
    await upsertSystemMessagesAcrossScope({
      guild,
      systemKey: 'board:maintenance_status',
      channelId: cfg.announceChannelId ? channelId : (modBinding.categoryScope ? null : channelId),
      categoryId: modBinding.categoryId || '',
      fallbackChannelId: channelId,
      applyToCategoryAll: Boolean(!cfg.announceChannelId && modBinding.categoryScope && modBinding.categoryId),
      buildPayload: () => ({ embeds: [buildMaintenanceEmbed(saved, guild)] }),
      markerFooterText: 'BOARD:MAINTENANCE_STATUS',
    }).catch(() => {});
  }

  return saved;
}

export async function handleMaintenanceCommand(interaction, { onUpdated = null } = {}) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'maintenance_status')) {
    return interaction.reply({ content: '🔴 ระบบแจ้งสถานะปิดปรับปรุง/อัปเดตถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  if (sub === 'status') {
    const current = loadMaintenanceStatus(interaction.guildId || interaction.guild?.id);
    return interaction.reply({
      embeds: [buildMaintenanceEmbed(current, interaction.guild)],
      ephemeral: true,
    });
  }

  if (sub === 'set') {
    const isAdmin =
      interaction.member?.permissions?.has(PermissionFlagsBits.Administrator) ||
      isBotAdmin(interaction, state);
    if (!isAdmin) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator หรือ Admin ID ที่ตั้งไว้เท่านั้น', ephemeral: true });
    }

    const mode = interaction.options.getString('mode', true);
    const title = interaction.options.getString('title', false) || '';
    const message = interaction.options.getString('message', false) || '';
    const version = interaction.options.getString('version', false) || '';
    const blockCommands = interaction.options.getBoolean('block_commands', false);
    const announce = interaction.options.getBoolean('announce', false) ?? false;

    const saved = await updateMaintenanceAndNotify({
      guild: interaction.guild,
      state,
      input: {
        mode,
        title,
        message,
        version,
        blockCommands: typeof blockCommands === 'boolean' ? blockCommands : mode === 'maintenance',
      },
      actorTag: interaction.user.tag,
      announce,
    });

    if (onUpdated) await onUpdated(saved).catch(() => {});

    return interaction.reply({
      content: `✅ อัปเดตสถานะระบบเป็น **${MAINTENANCE_MODES[saved.mode].label}** เรียบร้อยแล้ว`,
      embeds: [buildMaintenanceEmbed(saved, interaction.guild)],
      ephemeral: true,
    });
  }
}
