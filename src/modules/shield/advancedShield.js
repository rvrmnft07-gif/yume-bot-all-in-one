import {
  ActionRowBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { appendAuditLog, loadState } from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import {
  clearSecurityHardeningCaches,
  detectBypassContent,
  handleExtraAntiNukeAudit,
} from './securityHardening.js';
import { activateServerLockdown, logIntercept } from './raidShield.js';

const nukeActionHistory = new Map(); // `${guildId}:${executorId}` -> Array<ts>
const channelVelocity = new Map(); // channelId -> Array<ts>
const activeSlowmodeTimers = new Map(); // channelId -> timeout
const pendingCaptchas = new Map(); // userId -> { answer, expiresAt }

const PHISHING_REGEX = /(nitro[-\s.]?free|steamcommun[il]ty|dlscord|discrod|free-?nitro|gift-?discord)/i;

export function clearAdvancedShieldCaches() {
  nukeActionHistory.clear();
  channelVelocity.clear();
  pendingCaptchas.clear();
  clearSecurityHardeningCaches();
  for (const t of activeSlowmodeTimers.values()) clearTimeout(t);
  activeSlowmodeTimers.clear();
}

// ==========================================
// 1. Anti-Nuke (ตรวจจับแอดมิน/บอทลบห้องหรือแบนรัวผิดปกติ)
// ==========================================
export async function handleAntiNukeAudit(guild, auditType, targetId = null) {
  return handleExtraAntiNukeAudit(guild, auditType, targetId, activateServerLockdown);
}

// ==========================================
// 2. Webhook Guard
// ==========================================
export async function handleWebhookGuardUpdate(channel) {
  const guild = channel?.guild;
  if (!guild) return false;
  const state = await loadState();
  if (!isModuleEnabled(state, 'webhook_guard')) return false;
  const cfg = getModuleConfig(state, 'webhook_guard');

  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.WebhookCreate, limit: 1 }).catch(() => null);
  const entry = logs?.entries?.first();
  if (!entry || Date.now() - entry.createdTimestamp > 10_000) return false;
  if (entry.executor?.id === guild.client.user?.id) return false;

  let deletedCount = 0;
  if (cfg.autoDeleteUnauthorized && entry.target?.id) {
    const webhooks = await channel.fetchWebhooks().catch(() => null);
    const createdWh = webhooks?.get(entry.target.id);
    if (createdWh && createdWh.name !== 'TaskNotifier') {
      await createdWh.delete('Webhook Guard: unauthorized webhook').catch(() => {});
      deletedCount += 1;
    }
  }

  const embed = new EmbedBuilder()
    .setTitle('🪝 Webhook Guard: ตรวจพบการสร้าง/แก้ไข Webhook')
    .addFields(
      { name: 'ห้อง', value: `${channel}`, inline: true },
      { name: 'ผู้ดำเนินการ', value: `${entry.executor?.tag || 'ไม่ทราบ'} (\`${entry.executor?.id || '-'}\`)`, inline: true },
      { name: 'การดำเนินการ', value: deletedCount ? 'ลบ Webhook ที่ไม่ได้รับอนุญาตแล้ว' : 'บันทึกแจ้งเตือน', inline: false },
    )
    .setColor(0xf59e0b)
    .setTimestamp();
  await logIntercept(guild, embed, state);
  return true;
}

// ==========================================
// 3. Word & Link Filter
// ==========================================
export async function handleWordLinkFilter(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'word_link_filter')) return false;
  if (message.member?.permissions?.has(PermissionFlagsBits.Administrator)) return false;

  const cfg = getModuleConfig(state, 'word_link_filter');
  const raw = message.content || '';
  if (!raw) return false;

  const detected = detectBypassContent(raw, cfg);
  let reason = detected.reason;
  if (!reason && cfg.blockPhishingLinks && PHISHING_REGEX.test(raw.toLowerCase())) {
    reason = 'ตรวจพบลิงก์ฟิชชิงหรือลิงก์อันตรายต้องสงสัย';
  }

  if (!reason) return false;

  await message.delete().catch(() => {});
  const embed = new EmbedBuilder()
    .setTitle('🤬 Word & Link Filter: ลบข้อความต้องห้าม')
    .addFields(
      { name: 'ผู้ใช้', value: `${message.author.tag} (\`${message.author.id}\`)`, inline: true },
      { name: 'ห้อง', value: `${message.channel}`, inline: true },
      { name: 'สาเหตุ', value: reason, inline: false },
    )
    .setColor(0xef4444)
    .setTimestamp();
  await logIntercept(message.guild, embed, state);

  await message.channel
    .send({ content: `⚠️ ${message.author} ข้อความของคุณถูกลบ: ${reason}` })
    .then((m) => setTimeout(() => m.delete().catch(() => {}), 5_000))
    .catch(() => {});

  return true;
}

// ==========================================
// 4. Captcha Verification
// ==========================================
export async function handleCaptchaVerifyStart(interaction) {
  const a = Math.floor(Math.random() * 9) + 1;
  const b = Math.floor(Math.random() * 9) + 1;
  pendingCaptchas.set(interaction.user.id, {
    answer: String(a + b),
    expiresAt: Date.now() + 180_000,
  });

  const modal = new ModalBuilder()
    .setCustomId('verify:captcha_modal')
    .setTitle('ยืนยันตัวตน (Captcha Verification)');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('captcha_answer')
        .setLabel(`กรุณาตอบคำถามเพื่อยืนยันตัวตน: ${a} + ${b} = ?`)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleCaptchaVerifyModal(interaction) {
  const entry = pendingCaptchas.get(interaction.user.id);
  pendingCaptchas.delete(interaction.user.id);
  if (!entry || Date.now() > entry.expiresAt) {
    return interaction.reply({ content: '⏰ รหัสยืนยันหมดอายุแล้ว กรุณากดปุ่มยืนยันตัวตนใหม่อีกครั้ง', ephemeral: true });
  }
  const userAns = interaction.fields.getTextInputValue('captcha_answer').trim();
  if (userAns !== entry.answer) {
    return interaction.reply({ content: '❌ คำตอบไม่ถูกต้อง กรุณาลองใหม่อีกครั้งค่ะ', ephemeral: true });
  }

  const state = await loadState();
  const memberRoleId = state.roles?.selfRoles?.member;
  const role = memberRoleId ? interaction.guild.roles.cache.get(memberRoleId) : null;
  if (role) {
    await interaction.member.roles.add(role.id).catch(() => {});
  }
  return interaction.reply({
    content: '✅ ผ่านการตรวจสอบ Captcha และได้รับยศสมาชิกเรียบร้อยแล้วค่ะ!',
    ephemeral: true,
  });
}

// ==========================================
// 5. Alt Detector
// ==========================================
export async function handleAltDetectorJoin(member) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'alt_detector')) return false;
  const cfg = getModuleConfig(state, 'alt_detector');

  const ageHours = (Date.now() - (member.user?.createdTimestamp || Date.now())) / 3_600_000;
  const hasDefaultAvatar = !member.user?.avatar;
  let riskScore = 0;
  const reasons = [];

  if (ageHours < (cfg.suspiciousAgeHours || 24)) {
    riskScore += 60;
    reasons.push(`บัญชีสร้างใหม่ (${ageHours.toFixed(1)} ชม.)`);
  }
  if (hasDefaultAvatar) {
    riskScore += 25;
    reasons.push('ใช้รูปโปรไฟล์เริ่มต้น');
  }
  if (/\d{4,}$/.test(member.user?.username || '')) {
    riskScore += 20;
    reasons.push('ชื่อผู้ใช้ลงท้ายด้วยตัวเลขจำนวนมาก');
  }

  if (riskScore < (cfg.alertScoreThreshold || 60)) return false;

  const chId = getModuleChannelId(state, 'alt_detector', 'mod_logs');
  const logCh = chId ? member.guild.channels.cache.get(chId) : null;
  if (!logCh?.isTextBased()) return false;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`alt:allow:${member.id}`).setLabel('อนุญาต').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`alt:kick:${member.id}`).setLabel('เตะ').setEmoji('👢').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`alt:ban:${member.id}`).setLabel('แบน').setEmoji('🔨').setStyle(ButtonStyle.Danger),
  );
  const embed = new EmbedBuilder()
    .setTitle('🕵️ Alt Detector: พบบัญชีต้องสงสัย')
    .addFields(
      { name: 'สมาชิก', value: `${member.user.tag} (\`${member.id}\`)`, inline: true },
      { name: 'คะแนนความเสี่ยง', value: `**${riskScore}/105**`, inline: true },
      { name: 'สัญญาณที่พบ', value: reasons.join(', '), inline: false },
    )
    .setColor(0xf59e0b)
    .setTimestamp();
  await logCh.send({ embeds: [embed], components: [row] }).catch(() => {});
  return true;
}

export async function handleAltActionButton(interaction, action, targetUserId) {
  if (!interaction.member.permissions.has(PermissionFlagsBits.KickMembers)) {
    return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้น', ephemeral: true });
  }
  if (action === 'allow') {
    return interaction.update({ content: `✅ อนุมัติ <@${targetUserId}> โดย ${interaction.user.tag}`, components: [] });
  }
  const targetMember = await interaction.guild.members.fetch(targetUserId).catch(() => null);
  if (action === 'kick' && targetMember?.kickable) {
    await targetMember.kick(`Alt Detector action by ${interaction.user.tag}`).catch(() => {});
    return interaction.update({ content: `👢 เตะ <@${targetUserId}> แล้ว โดย ${interaction.user.tag}`, components: [] });
  }
  if (action === 'ban' && targetMember?.bannable) {
    await targetMember.ban({ reason: `Alt Detector action by ${interaction.user.tag}` }).catch(() => {});
    return interaction.update({ content: `🔨 แบน <@${targetUserId}> แล้ว โดย ${interaction.user.tag}`, components: [] });
  }
  return interaction.reply({ content: '⚠️ ไม่สามารถดำเนินการกับบัญชีนี้ได้', ephemeral: true });
}

// ==========================================
// 6. Dynamic Auto-Slowmode
// ==========================================
export async function handleAutoSlowmodeMessage(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'slowmode_auto')) return false;
  const cfg = getModuleConfig(state, 'slowmode_auto');

  const ch = message.channel;
  if (typeof ch.setRateLimitPerUser !== 'function') return false;

  const now = Date.now();
  const windowMs = (cfg.windowSeconds || 10) * 1000;
  const history = (channelVelocity.get(ch.id) || []).filter((ts) => now - ts <= windowMs);
  history.push(now);
  channelVelocity.set(ch.id, history);

  if (history.length >= (cfg.triggerMessages || 15) && ch.rateLimitPerUser === 0) {
    channelVelocity.delete(ch.id);
    const secs = cfg.slowmodeSeconds || 5;
    await ch.setRateLimitPerUser(secs, 'Auto-Slowmode: high chat velocity').catch(() => {});

    const existing = activeSlowmodeTimers.get(ch.id);
    if (existing) clearTimeout(existing);
    activeSlowmodeTimers.set(
      ch.id,
      setTimeout(async () => {
        activeSlowmodeTimers.delete(ch.id);
        await ch.setRateLimitPerUser(0, 'Auto-Slowmode restored').catch(() => {});
      }, (cfg.restoreAfterSeconds || 60) * 1000),
    );
    return true;
  }
  return false;
}

// ==========================================
// 7. Raid Panic Lock Extensions
// ==========================================
export async function applyPanicLockExtras(guild, enable, actorTag = 'System') {
  const state = await loadState();
  if (!isModuleEnabled(state, 'raid_panic_lock')) return false;

  if (typeof guild.disableInvites === 'function') {
    await guild.disableInvites(enable).catch(() => {});
  }
  const everyoneId = guild.roles.everyone.id;
  for (const ch of guild.channels.cache.values()) {
    if (ch.type !== ChannelType.GuildText) continue;
    await ch.permissionOverwrites
      .edit(
        everyoneId,
        {
          AddReactions: enable ? false : null,
          CreatePublicThreads: enable ? false : null,
        },
        { reason: `Raid Panic Lock (${enable ? 'ON' : 'OFF'}) by ${actorTag}` },
      )
      .catch(() => {});
  }
  return true;
}
