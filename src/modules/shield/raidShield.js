import {
  AuditLogEvent,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { appendAuditLog, loadState, saveState } from '../../storage.js';
import { updateRollingBoardAcrossScope, upsertSystemMessagesAcrossScope } from '../core/singleMessage.js';
import { getModuleChannelId, getModuleConfig, isModuleEnabled } from '../registry.js';
import { applyPanicLockExtras } from './advancedShield.js';
import { detectBypassContent, recordSecurityIncident } from './securityHardening.js';

// เก็บประวัติชั่วคราวในหน่วยความจำ (เคลียร์ตอน Graceful Shutdown)
const userMessageHistory = new Map(); // key: `${guildId}:${userId}` -> Array<{ content, ts }>
const userWarnCounts = new Map(); // key: `${guildId}:${userId}` -> { count, ts }
const joinHistory = new Map(); // key: guildId -> Array<ts>
const lastRaidAlertAt = new Map(); // key: guildId -> ts

const INVITE_REGEX = /(discord\.gg\/|discord\.com\/invite\/)/i;

const DANGEROUS_PERMS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
];

export function clearShieldCaches() {
  userMessageHistory.clear();
  userWarnCounts.clear();
  joinHistory.clear();
  lastRaidAlertAt.clear();
}

function pruneShieldCaches(now = Date.now(), maxWindowMs = 60_000) {
  if (userMessageHistory.size > 500) {
    for (const [k, list] of userMessageHistory) {
      const fresh = list.filter((e) => now - e.ts <= maxWindowMs);
      if (fresh.length) userMessageHistory.set(k, fresh);
      else userMessageHistory.delete(k);
    }
  }
  if (userWarnCounts.size > 500) {
    for (const [k, w] of userWarnCounts) {
      if (now - w.ts >= 60_000) userWarnCounts.delete(k);
    }
  }
}

function isStaffMember(member, state) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (state?.roles?.staff && member.roles?.cache?.has(state.roles.staff)) return true;
  return false;
}

export async function fetchRecentAuditExecutor(
  guild,
  auditType,
  targetId,
  fallbackText = 'ไม่ทราบ',
  maxAgeMs = 10_000,
) {
  const logs = await guild.fetchAuditLogs({ type: auditType, limit: 1 }).catch(() => null);
  const entry = logs?.entries?.first();
  if (entry && entry.target?.id === targetId && Date.now() - entry.createdTimestamp < maxAgeMs) {
    return `${entry.executor?.tag || 'ไม่ทราบ'} (\`${entry.executor?.id || '-'}\`)`;
  }
  return fallbackText;
}

export async function logIntercept(guild, embed, stateOverride = null) {
  const state = stateOverride || (await loadState());
  if (!isModuleEnabled(state, 'intercept_logging')) return false;

  const channelId =
    getModuleChannelId(state, 'intercept_logging', 'mod_logs') ||
    state.channels?.mod_logs;
  const channel = channelId ? guild.channels.cache.get(channelId) : null;
  if (!channel && !state?.modules?.intercept_logging?.categoryId) return false;

  const rawTitle = embed?.data?.title || '🚫 Security Intercept';
  const rawDesc = embed?.data?.description ? ` — ${embed.data.description}` : '';
  const fieldParts = (embed?.data?.fields || [])
    .slice(0, 3)
    .map((f) => `${f.name}: ${String(f.value || '').replace(/\n+/g, ' ')}`);
  const summary = `**${rawTitle}**${rawDesc}${fieldParts.length ? ` (${fieldParts.join(' • ')})` : ''}`;

  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId: 'intercept_logging',
    explicitChannel: channel?.isTextBased?.() ? channel : null,
    fallbackKey: 'mod_logs',
    systemKey: 'board:intercept_logging',
    title: '🛡️ Raid Shield: บันทึกการสกัดกั้นความปลอดภัย',
    color: embed?.data?.color || 0xed4245,
    entryText: summary.slice(0, 380),
    footerMarker: 'BOARD:INTERCEPT_LOG',
    maxEntries: 10,
  }).catch(() => {});
  return true;
}

export async function handleSpamCheck(message, preloadedState = null) {
  if (!message.guild || message.author.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'spam_protection')) return false;
  if (isStaffMember(message.member, state)) return false;

  const cfg = getModuleConfig(state, 'spam_protection');
  const interceptCfg = getModuleConfig(state, 'intercept_logging');
  const windowMs = cfg.windowSeconds * 1000;

  const key = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  pruneShieldCaches(now, windowMs);
  const normalized = (message.content || '').trim().toLowerCase();

  const history = (userMessageHistory.get(key) || []).filter(
    (entry) => now - entry.ts <= windowMs,
  );
  history.push({ content: normalized, ts: now });
  userMessageHistory.set(key, history);

  let reason = null;
  if (history.length >= cfg.maxMessages) {
    reason = `ส่งข้อความถี่เกินกำหนด (${history.length} ข้อความภายใน ${cfg.windowSeconds} วินาที)`;
  } else if (
    normalized.length > 0 &&
    history.filter((h) => h.content === normalized).length >= cfg.duplicateThreshold
  ) {
    reason = `ส่งข้อความซ้ำกัน ${cfg.duplicateThreshold} ครั้งติดกัน`;
  } else if (cfg.blockEveryonePing && message.mentions?.everyone) {
    reason = 'พยายามแท็ก @everyone / @here โดยไม่ได้รับอนุญาต';
  } else if ((message.mentions?.users?.size || 0) >= cfg.maxMentions) {
    reason = `แท็กผู้ใช้จำนวนมากผิดปกติ (${message.mentions.users.size} คน)`;
  } else if (cfg.blockInvites) {
    const bypass = detectBypassContent(message.content || '', { blockInvites: true, blockPhishingLinks: false });
    if (bypass.blocked) reason = bypass.reason;
    else if (INVITE_REGEX.test(message.content || '')) reason = 'ตรวจพบลิงก์เชิญ Discord ภายนอก';
  }

  if (!reason) return false;

  await message.delete().catch(() => {});

  const prevWarn = userWarnCounts.get(key);
  const count = prevWarn && now - prevWarn.ts < 60_000 ? prevWarn.count + 1 : 1;
  userWarnCounts.set(key, { count, ts: now });

  let actionText = `ลบข้อความและแจ้งเตือน (${count}/${cfg.warnBeforeTimeout})`;
  if (count >= cfg.warnBeforeTimeout && message.member?.moderatable) {
    await message.member
      .timeout(cfg.autoTimeoutMinutes * 60_000, `Raid Shield Spam Protection: ${reason}`)
      .catch(() => {});
    actionText = `ลบข้อความและ Timeout ${cfg.autoTimeoutMinutes} นาที`;
    userWarnCounts.delete(key);
  }

  const fields = [
    { name: 'ผู้ใช้', value: `${message.author.tag} (\`${message.author.id}\`)`, inline: true },
    { name: 'ห้อง', value: `${message.channel}`, inline: true },
    { name: 'สาเหตุ', value: reason, inline: false },
    { name: 'การดำเนินการ', value: actionText, inline: true },
  ];
  if (interceptCfg.includeMessagePreview) {
    fields.push({
      name: 'ข้อความ',
      value: (message.content || '(ไม่มีข้อความ)').slice(0, 500),
      inline: false,
    });
  }

  const embed = new EmbedBuilder()
    .setTitle('🚫 Intercept: ตรวจพบพฤติกรรมสแปม')
    .addFields(fields)
    .setColor(0xed4245)
    .setTimestamp();

  await logIntercept(message.guild, embed, state);

  await message.channel
    .send({ content: `⚠️ ${message.author} กรุณาอย่าสแปม: ${reason}` })
    .then((m) => setTimeout(() => m.delete().catch(() => {}), 5_000))
    .catch(() => {});

  return true;
}

export async function handleAntiRaidJoin(member) {
  const { guild } = member;
  const state = await loadState();
  if (!isModuleEnabled(state, 'anti_raid')) return;

  const cfg = getModuleConfig(state, 'anti_raid');
  const now = Date.now();
  const windowMs = cfg.windowSeconds * 1000;

  // ตรวจสอบอายุบัญชีใหม่ (ถ้าตั้งค่า minAccountAgeHours > 0)
  if (cfg.minAccountAgeHours > 0 && member.user?.createdTimestamp) {
    const ageHours = (now - member.user.createdTimestamp) / 3_600_000;
    if (ageHours < cfg.minAccountAgeHours) {
      const ageEmbed = new EmbedBuilder()
        .setTitle('🕵️ Anti-Raid: พบสมาชิกใหม่ที่มีอายุบัญชีน้อย')
        .addFields(
          { name: 'ผู้ใช้', value: `${member.user.tag} (\`${member.id}\`)`, inline: true },
          { name: 'อายุบัญชี', value: `${ageHours.toFixed(1)} ชม. (เกณฑ์ขั้นต่ำ ${cfg.minAccountAgeHours} ชม.)`, inline: true },
        )
        .setColor(0xf59e0b)
        .setTimestamp();
      await logIntercept(guild, ageEmbed, state);
    }
  }

  const list = (joinHistory.get(guild.id) || []).filter((ts) => now - ts <= windowMs);
  list.push(now);
  joinHistory.set(guild.id, list);

  if (list.length >= cfg.joinThreshold) {
    const lastAlert = lastRaidAlertAt.get(guild.id) || 0;
    if (now - lastAlert < cfg.alertCooldownSeconds * 1000) return;
    lastRaidAlertAt.set(guild.id, now);

    const embed = new EmbedBuilder()
      .setTitle('⚔️ Intercept: ตรวจพบการบุกเซิร์ฟเวอร์ (Raid Burst)')
      .setDescription(
        `มีสมาชิกใหม่เข้าร่วม **${list.length} คน** ภายใน **${cfg.windowSeconds} วินาที**\n` +
          (cfg.autoLockdownOnRaid
            ? '🚨 ระบบกำลังเปิดใช้ **Auto-Lockdown** ให้อัตโนมัติ'
            : 'แนะนำให้ตรวจสอบหรือกดปุ่ม **ล็อกเซิร์ฟเวอร์ฉุกเฉิน** หากพบความผิดปกติ'),
      )
      .addFields({ name: 'สมาชิกล่าสุด', value: `${member.user.tag} (\`${member.id}\`)` })
      .setColor(0xed4245)
      .setTimestamp();
    await logIntercept(guild, embed, state);

    if (cfg.autoLockdownOnRaid && !state.lockdown?.active) {
      await activateServerLockdown(guild, { tag: 'Anti-Raid Auto-Lockdown' });
    }
    await recordSecurityIncident({
      guildId: guild.id,
      eventType: 'anti_raid',
      severity: 'critical',
      actorId: member.id,
      actorTag: member.user.tag,
      title: '⚔️ Anti-Raid: ตรวจพบ Raid Burst',
      detail: `มีผู้ใช้เข้าร่วม ${list.length} คนภายใน ${cfg.windowSeconds} วินาที`,
      actionTaken: cfg.autoLockdownOnRaid ? 'เปิด Emergency Auto-Lockdown' : 'แจ้งเตือนใน mod-logs',
    }).catch(() => {});
  }
}

export async function handleAdminRoleUpdate(oldRole, newRole) {
  const guild = newRole.guild;
  const state = await loadState();
  if (!isModuleEnabled(state, 'admin_management')) return;
  const cfg = getModuleConfig(state, 'admin_management');
  if (!cfg.watchRoleUpdates) return;

  const added = DANGEROUS_PERMS.filter(
    (p) => !oldRole.permissions.has(p) && newRole.permissions.has(p),
  );
  if (!added.length) return;

  const permNames = added
    .map((bit) => Object.keys(PermissionFlagsBits).find((k) => PermissionFlagsBits[k] === bit))
    .filter(Boolean);

  const executorText = await fetchRecentAuditExecutor(
    guild,
    AuditLogEvent.RoleUpdate,
    newRole.id,
    'ไม่ทราบ (ตรวจสอบสิทธิ์ View Audit Log)',
  );

  const embed = new EmbedBuilder()
    .setTitle('👁️ Admin Watch: ตรวจพบการเพิ่มสิทธิ์ระดับสูงในยศ')
    .addFields(
      { name: 'ยศที่ถูกแก้ไข', value: `${newRole.name} (\`${newRole.id}\`)`, inline: true },
      { name: 'ผู้ดำเนินการ', value: executorText, inline: true },
      { name: 'สิทธิ์ที่เพิ่มเข้ามา', value: permNames.map((p) => `\`${p}\``).join(', '), inline: false },
    )
    .setColor(0xe67e22)
    .setTimestamp();

  await logIntercept(guild, embed, state);
}

export async function handleAdminMemberUpdate(oldMember, newMember) {
  const guild = newMember.guild;
  const state = await loadState();
  if (!isModuleEnabled(state, 'admin_management')) return;
  const cfg = getModuleConfig(state, 'admin_management');
  if (!cfg.watchMemberRoleEscalation) return;

  const addedRoles = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
  const dangerousRoles = addedRoles.filter((r) =>
    DANGEROUS_PERMS.some((p) => r.permissions.has(p)),
  );
  if (!dangerousRoles.size) return;

  const executorText = await fetchRecentAuditExecutor(
    guild,
    AuditLogEvent.MemberRoleUpdate,
    newMember.id,
  );

  const embed = new EmbedBuilder()
    .setTitle('👁️ Admin Watch: มีการมอบยศสิทธิ์สูงให้สมาชิก')
    .addFields(
      { name: 'สมาชิก', value: `${newMember.user.tag} (\`${newMember.id}\`)`, inline: true },
      { name: 'ผู้ดำเนินการ', value: executorText, inline: true },
      {
        name: 'ยศสิทธิ์สูงที่เพิ่ม',
        value: dangerousRoles.map((r) => `${r.name} (\`${r.id}\`)`).join('\n'),
        inline: false,
      },
    )
    .setColor(0xe67e22)
    .setTimestamp();

  await logIntercept(guild, embed, state);
}

export async function handleAdminChannelDelete(channel) {
  if (!channel.guild) return;
  const state = await loadState();
  if (!isModuleEnabled(state, 'admin_management')) return;
  const cfg = getModuleConfig(state, 'admin_management');
  if (!cfg.watchChannelDeletes) return;

  const executorText = await fetchRecentAuditExecutor(
    channel.guild,
    AuditLogEvent.ChannelDelete,
    channel.id,
  );

  const embed = new EmbedBuilder()
    .setTitle('👁️ Admin Watch: มีการลบแชนแนล')
    .addFields(
      { name: 'แชนแนลที่ถูกลบ', value: `${channel.name} (\`${channel.id}\`)`, inline: true },
      { name: 'ผู้ดำเนินการ', value: executorText, inline: true },
    )
    .setColor(0xed4245)
    .setTimestamp();

  await logIntercept(channel.guild, embed, state);
}

export async function handleAdminBanAdd(ban) {
  const guild = ban.guild;
  const state = await loadState();
  if (!isModuleEnabled(state, 'admin_management')) return;
  const cfg = getModuleConfig(state, 'admin_management');
  if (!cfg.watchBans) return;

  const executorText = await fetchRecentAuditExecutor(
    guild,
    AuditLogEvent.MemberBanAdd,
    ban.user.id,
  );

  const embed = new EmbedBuilder()
    .setTitle('👁️ Admin Watch: มีการแบนสมาชิก')
    .addFields(
      { name: 'สมาชิกที่ถูกแบน', value: `${ban.user.tag} (\`${ban.user.id}\`)`, inline: true },
      { name: 'ผู้ดำเนินการ', value: executorText, inline: true },
      ...(ban.reason ? [{ name: 'เหตุผล', value: ban.reason, inline: false }] : []),
    )
    .setColor(0xed4245)
    .setTimestamp();

  await logIntercept(guild, embed, state);
}

export async function activateServerLockdown(guild, actor) {
  const state = await loadState();
  state.lockdown ??= { active: false, savedOverwrites: {} };
  if (state.lockdown.active) {
    return { alreadyActive: true, lockedCount: 0 };
  }

  const lockdownCfg = getModuleConfig(state, 'server_lockdown');
  const interceptCfg = getModuleConfig(state, 'intercept_logging');
  const everyoneId = guild.roles.everyone.id;
  const savedOverwrites = {};
  let lockedCount = 0;

  const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
  for (const ch of channels.values()) {
    if (!ch || (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.GuildAnnouncement)) {
      continue;
    }
    const existing = ch.permissionOverwrites.cache.get(everyoneId);
    const prevState = existing
      ? existing.allow.has(PermissionFlagsBits.SendMessages)
        ? true
        : existing.deny.has(PermissionFlagsBits.SendMessages)
          ? false
          : null
      : null;

    savedOverwrites[ch.id] = prevState;

    try {
      await ch.permissionOverwrites.edit(
        everyoneId,
        { SendMessages: false },
        { reason: `Emergency Lockdown by ${actor?.tag || 'Yume Network'}` },
      );
      lockedCount += 1;
    } catch {
      // ข้ามห้องที่บอทไม่มีสิทธิ์แก้ไข
    }
  }

  state.lockdown = {
    active: true,
    savedOverwrites,
    activatedBy: actor?.tag || 'system',
    activatedAt: new Date().toISOString(),
    reason: lockdownCfg.lockReason,
  };
  await saveState(state);
  await applyPanicLockExtras(guild, true, actor?.tag || 'system').catch(() => {});

  await appendAuditLog({
    type: 'lockdown',
    moduleId: 'server_lockdown',
    actor: actor?.tag || 'system',
    detail: `เปิดโหมด Lockdown (${lockedCount} ห้อง): ${lockdownCfg.lockReason}`,
  }).catch(() => {});

  if (interceptCfg.logLockdownEvents) {
    const embed = new EmbedBuilder()
      .setTitle('🚨 เปิดใช้งานล็อกเซิร์ฟเวอร์ฉุกเฉิน (LOCKDOWN)')
      .setDescription(
        `ดำเนินการโดย **${actor?.tag || 'ระบบ'}**\n` +
          `• เหตุผล: ${lockdownCfg.lockReason}\n` +
          `• ล็อกห้องข้อความทั้งหมด: **${lockedCount}** ห้อง\n` +
          '• สามารถกดปุ่มหรือใช้คำสั่ง `/shield unlock` เพื่อปลดล็อกและคืนค่าสิทธิ์เดิมได้',
      )
      .setColor(0xed4245)
      .setTimestamp();
    await logIntercept(guild, embed, state);
  }

  if (lockdownCfg.notifyGeneralChat && state.channels?.chat_general) {
    const generalCh = guild.channels.cache.get(state.channels.chat_general);
    if (generalCh?.isTextBased()) {
      await upsertSystemMessagesAcrossScope({
        guild,
        systemKey: 'panel:server_lockdown_notice',
        channelId: generalCh.id,
        categoryId: generalCh.parentId || '',
        buildPayload: () => ({
          embeds: [
            new EmbedBuilder()
              .setTitle('🚨 ประกาศ: เซิร์ฟเวอร์เข้าสู่โหมด Lockdown ชั่วคราว')
              .setDescription(`> ${lockdownCfg.lockReason}\n> โปรดรอทีมงานปลดล็อกเมื่อสถานการณ์ปกติ`)
              .setColor(0xed4245)
              .setFooter({ text: 'BOARD:LOCKDOWN_STATUS' })
              .setTimestamp(),
          ],
        }),
        markerFooterText: 'BOARD:LOCKDOWN_STATUS',
      }).catch(() => {});
    }
  }

  return { alreadyActive: false, lockedCount };
}

export async function deactivateServerLockdown(guild, actor) {
  const state = await loadState();
  if (!state.lockdown?.active) {
    return { alreadyInactive: true, unlockedCount: 0 };
  }

  const lockdownCfg = getModuleConfig(state, 'server_lockdown');
  const interceptCfg = getModuleConfig(state, 'intercept_logging');
  const everyoneId = guild.roles.everyone.id;
  const savedOverwrites = state.lockdown.savedOverwrites || {};
  let unlockedCount = 0;

  for (const [channelId, prevSendMessages] of Object.entries(savedOverwrites)) {
    const ch = guild.channels.cache.get(channelId);
    if (!ch) continue;
    try {
      await ch.permissionOverwrites.edit(
        everyoneId,
        { SendMessages: prevSendMessages },
        { reason: `Emergency Lockdown lifted by ${actor?.tag || 'Yume Network'}` },
      );
      unlockedCount += 1;
    } catch {
      // ข้ามห้องที่ถูกลบหรือไม่มีสิทธิ์
    }
  }

  state.lockdown = {
    active: false,
    savedOverwrites: {},
    deactivatedBy: actor?.tag || 'system',
    deactivatedAt: new Date().toISOString(),
  };
  await saveState(state);
  await applyPanicLockExtras(guild, false, actor?.tag || 'system').catch(() => {});

  await appendAuditLog({
    type: 'unlock',
    moduleId: 'server_lockdown',
    actor: actor?.tag || 'system',
    detail: `ปลดล็อกเซิร์ฟเวอร์แล้ว (${unlockedCount} ห้อง)`,
  }).catch(() => {});

  if (interceptCfg.logLockdownEvents) {
    const embed = new EmbedBuilder()
      .setTitle('🔓 ปลดล็อกเซิร์ฟเวอร์เรียบร้อยแล้ว')
      .setDescription(
        `ดำเนินการโดย **${actor?.tag || 'ระบบ'}**\n` +
          `• คืนค่าสิทธิ์ห้องข้อความ: **${unlockedCount}** ห้อง`,
      )
      .setColor(0x57f287)
      .setTimestamp();
    await logIntercept(guild, embed, state);
  }

  if (lockdownCfg.notifyGeneralChat && state.channels?.chat_general) {
    const generalCh = guild.channels.cache.get(state.channels.chat_general);
    if (generalCh?.isTextBased()) {
      await upsertSystemMessagesAcrossScope({
        guild,
        systemKey: 'panel:server_lockdown_notice',
        channelId: generalCh.id,
        categoryId: generalCh.parentId || '',
        buildPayload: () => ({
          embeds: [
            new EmbedBuilder()
              .setTitle('🔓 เซิร์ฟเวอร์ปลดล็อกเรียบร้อยแล้ว')
              .setDescription('> กลับสู่โหมดการใช้งานปกติ สามารถพูดคุยได้ตามเดิมค่ะ')
              .setColor(0x57f287)
              .setFooter({ text: 'BOARD:LOCKDOWN_STATUS' })
              .setTimestamp(),
          ],
        }),
        markerFooterText: 'BOARD:LOCKDOWN_STATUS',
      }).catch(() => {});
    }
  }

  return { alreadyInactive: false, unlockedCount };
}
