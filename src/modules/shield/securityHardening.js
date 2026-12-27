import {
  AuditLogEvent,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import {
  appendAuditLog,
  appendSecurityEvent,
  getReadOnlyState,
  getRecentSecurityEvents,
  loadSecuritySnapshot,
  saveSecuritySnapshot,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { updateRollingBoardAcrossScope } from '../core/singleMessage.js';

const nukeActionHistory = new Map(); // `${guildId}:${executorId}` -> Array<ts>
const securityAlertCooldown = new Map();

export const ALL_DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
];

const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;
const MARKDOWN_LINK_REGEX = /\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi;
const RAW_URL_REGEX = /https?:\/\/[^\s<>()]+/gi;
const SHORTENER_DOMAINS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'is.gd',
  'rb.gy',
  'cutt.ly',
  'shorturl.at',
  'tiny.cc',
  'ow.ly',
]);
const INVITE_PATTERNS = /(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite|dsc\.gg|discord\.me)\/[a-z0-9-]+/i;
const EXPANDED_PHISHING_REGEX = /(nitro[-\s.]?free|steamcommun[il]ty|dlscord|discrod|disc0rd|discorcl|free-?nitro|gift-?discord|steamcommunity-?gift)/i;

const HOMOGLYPH_MAP = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's', ј: 'j', к: 'k', м: 'm', н: 'h', т: 't', в: 'b',
  α: 'a', ε: 'e', ο: 'o', ρ: 'p', τ: 't', υ: 'u', ι: 'i', κ: 'k', ν: 'v', χ: 'x',
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4', '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
};

export function clearSecurityHardeningCaches() {
  nukeActionHistory.clear();
  securityAlertCooldown.clear();
}

function parseIdCsv(raw) {
  return new Set(
    String(raw || '')
      .split(/[\s,]+/)
      .map((s) => s.replace(/[<@!&>#]/g, '').trim())
      .filter((s) => /^\d{15,22}$/.test(s)),
  );
}

/**
 * Normalize message text to prevent Zero-Width / NFKC / Homoglyph obfuscation bypasses.
 */
export function normalizeShieldText(text) {
  const nfkc = String(text || '')
    .replace(ZERO_WIDTH_REGEX, '')
    .normalize('NFKC')
    .toLowerCase();

  let mapped = '';
  for (const ch of nfkc) {
    mapped += HOMOGLYPH_MAP[ch] || ch;
  }
  return mapped;
}

export function extractUrlsFromText(text) {
  const urls = new Set();
  const str = String(text || '');
  for (const m of str.matchAll(MARKDOWN_LINK_REGEX)) {
    if (m[2]) urls.add(m[2]);
  }
  for (const m of str.matchAll(RAW_URL_REGEX)) {
    if (m[0]) urls.add(m[0]);
  }
  return [...urls];
}

export function detectBypassContent(rawContent, cfg = {}) {
  const normalized = normalizeShieldText(rawContent);
  const compact = normalized.replace(/\s+/g, '');

  const bannedWords = String(cfg.bannedWords || '')
    .split(',')
    .map((w) => normalizeShieldText(w).trim())
    .filter(Boolean);

  for (const word of bannedWords) {
    if (normalized.includes(word) || (word.length >= 3 && compact.includes(word.replace(/\s+/g, '')))) {
      return { blocked: true, type: 'banned_word', reason: `ใช้คำต้องห้ามในระบบ (\`${word}\`)` };
    }
  }

  const urls = extractUrlsFromText(normalized);
  if (cfg.blockPhishingLinks !== false) {
    if (EXPANDED_PHISHING_REGEX.test(normalized) || urls.some((u) => EXPANDED_PHISHING_REGEX.test(normalizeShieldText(u)))) {
      return { blocked: true, type: 'phishing', reason: 'ตรวจพบลิงก์ฟิชชิงหรือโดเมนปลอม (ป้องกันแล้ว)' };
    }
  }

  if (cfg.blockShorteners) {
    for (const u of urls) {
      try {
        const host = new URL(u).hostname.toLowerCase().replace(/^www\./, '');
        if (SHORTENER_DOMAINS.has(host)) {
          return { blocked: true, type: 'shortener', reason: `บล็อกลิงก์ย่อ URL ต้องสงสัย (${host})` };
        }
      } catch {
        // ignore invalid url
      }
    }
  }

  if (cfg.blockInvites) {
    if (INVITE_PATTERNS.test(compact) || urls.some((u) => INVITE_PATTERNS.test(normalizeShieldText(u)))) {
      return { blocked: true, type: 'invite', reason: 'ตรวจพบลิงก์เชิญ Discord ภายนอก (รวมรูปแบบเลี่ยงคำ)' };
    }
  }

  return { blocked: false, type: null, reason: null };
}

export function isTrustedExecutor(guild, memberOrUserId, state) {
  const userId = typeof memberOrUserId === 'string' ? memberOrUserId : memberOrUserId?.id;
  if (!userId) return false;
  if (guild?.ownerId && userId === guild.ownerId) return true;
  if (guild?.client?.user?.id && userId === guild.client.user.id) return true;
  if (Array.isArray(state?.adminUserIds) && state.adminUserIds.includes(userId)) return true;

  const nukeCfg = getModuleConfig(state, 'anti_nuke');
  const trustedRoles = parseIdCsv(nukeCfg.trustedRoleIds);
  const trustedUsers = parseIdCsv(nukeCfg.trustedUserIds);
  if (trustedUsers.has(userId)) return true;

  const member = typeof memberOrUserId === 'object'
    ? memberOrUserId
    : guild?.members?.cache?.get?.(userId);
  if (member?.roles?.cache && trustedRoles.size > 0) {
    for (const roleId of trustedRoles) {
      if (member.roles.cache.has(roleId)) return true;
    }
  }
  return false;
}

export async function sendGuildSecurityLog(guild, embed, stateOverride = null) {
  if (!guild) return false;
  const state = stateOverride || (await getReadOnlyState(guild.id));
  if (!isModuleEnabled(state, 'intercept_logging')) return false;
  const chId = getModuleChannelId(state, 'intercept_logging', 'mod_logs') || state.channels?.mod_logs;
  const ch = chId ? guild.channels?.cache?.get?.(chId) : null;
  if (!ch && !state?.modules?.intercept_logging?.categoryId) return false;
  const title = embed?.data?.title || '🛡️ Security Alert';
  const desc = String(embed?.data?.description || '').replace(/\n+/g, ' ').slice(0, 220);
  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId: 'intercept_logging',
    explicitChannel: ch?.isTextBased?.() ? ch : null,
    fallbackKey: 'mod_logs',
    systemKey: 'board:intercept_logging',
    title: '🛡️ Raid Shield: บันทึกการสกัดกั้นความปลอดภัย',
    color: embed?.data?.color || 0xef4444,
    entryText: `**${title}**${desc ? ` — ${desc}` : ''}`,
    footerMarker: 'BOARD:INTERCEPT_LOG',
    maxEntries: 10,
  }).catch(() => {});
  return true;
}

export async function recordSecurityIncident({
  guild = null,
  guildId = null,
  eventType = 'shield',
  severity = 'high',
  actorId = '',
  actorTag = '',
  ipAddress = '',
  title = '🚨 Security Incident Detected',
  detail = '',
  actionTaken = '',
  stateOverride = null,
}) {
  const gid = guild?.id || guildId || 'global';
  const entry = appendSecurityEvent(
    { guildId: gid, eventType, severity, actorId, actorTag, ipAddress, detail, actionTaken },
    gid,
  );

  await appendAuditLog({
    type: 'security',
    moduleId: eventType,
    actor: actorTag || ipAddress || 'Security Shield',
    detail: `${title}: ${detail}`.slice(0, 200),
  }, gid).catch(() => {});

  if (guild) {
    const colorMap = { critical: 0xdc2626, high: 0xed4245, warn: 0xf59e0b, info: 0x38bdf8 };
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(colorMap[severity] || 0xed4245)
      .addFields(
        ...(actorTag || actorId ? [{ name: 'ผู้ดำเนินการ/เป้าหมาย', value: `${actorTag || 'ไม่ทราบ'} (\`${actorId || '-'}\`)`, inline: true }] : []),
        ...(ipAddress ? [{ name: 'IP Address', value: `\`${ipAddress}\``, inline: true }] : []),
        { name: 'รายละเอียด', value: String(detail || '-').slice(0, 1024), inline: false },
        ...(actionTaken ? [{ name: 'มาตรการที่ทำงาน', value: String(actionTaken).slice(0, 1024), inline: false }] : []),
      )
      .setTimestamp();
    await sendGuildSecurityLog(guild, embed, stateOverride);
  }
  return entry;
}

export async function stripDangerousRolesFromMember(guild, member, reason = 'Security Shield triggered', state = null) {
  if (!guild || !member) return { strippedCount: 0, quarantined: false };
  const botHighest = guild.members?.me?.roles?.highest?.position ?? Number.MAX_SAFE_INTEGER;
  const removable = member.roles?.cache?.filter?.(
    (r) =>
      r.id !== guild.roles?.everyone?.id &&
      !r.managed &&
      r.position < botHighest &&
      ALL_DANGEROUS_PERMISSIONS.some((perm) => r.permissions?.has?.(perm)),
  );

  let strippedCount = 0;
  if (removable?.size) {
    await member.roles.remove(removable, reason).catch(() => {});
    strippedCount = removable.size;
  }

  let quarantined = false;
  const nukeCfg = state ? getModuleConfig(state, 'anti_nuke') : {};
  const qRoleId = String(nukeCfg.quarantineRoleId || '').trim();
  if (qRoleId && guild.roles?.cache?.has?.(qRoleId) && member.roles?.add) {
    await member.roles.add(qRoleId, reason).catch(() => {});
    quarantined = true;
  }
  return { strippedCount, quarantined };
}

export async function handleExtraAntiNukeAudit(guild, auditType, targetId = null, onAutoLockdown = null) {
  if (!guild) return false;
  const state = await getReadOnlyState(guild.id);
  if (!isModuleEnabled(state, 'anti_nuke')) return false;
  const cfg = getModuleConfig(state, 'anti_nuke');

  const logs = await guild.fetchAuditLogs({ type: auditType, limit: 3 }).catch(() => null);
  const entries = logs?.entries ? [...logs.entries.values()] : [];
  const entry = (targetId ? entries.find((e) => e?.target?.id === targetId) : null) || entries[0];
  if (!entry?.executor) return false;
  if (Date.now() - entry.createdTimestamp > 12_000) return false;

  const execMember = guild.members?.cache?.get?.(entry.executor.id)
    || (await guild.members?.fetch?.(entry.executor.id).catch(() => null));
  if (isTrustedExecutor(guild, execMember || entry.executor.id, state)) {
    return false;
  }

  const key = `${guild.id}:${entry.executor.id}`;
  const now = Date.now();
  const windowMs = Math.max(5, Number(cfg.windowSeconds) || 15) * 1000;
  if (nukeActionHistory.size > 500) {
    for (const [k, arr] of nukeActionHistory) {
      const fresh = arr.filter((ts) => now - ts <= windowMs);
      if (fresh.length) nukeActionHistory.set(k, fresh);
      else nukeActionHistory.delete(k);
    }
  }

  const list = (nukeActionHistory.get(key) || []).filter((ts) => now - ts <= windowMs);
  list.push(now);
  nukeActionHistory.set(key, list);

  if (list.length < (cfg.actionThreshold || 3)) return false;
  nukeActionHistory.delete(key);

  const actions = [];
  if (cfg.stripDangerousRoles !== false && execMember) {
    const res = await stripDangerousRolesFromMember(guild, execMember, `Anti-Nuke (${AuditLogEvent[auditType] || auditType})`, state);
    if (res.strippedCount) actions.push(`ถอดยศสิทธิ์อันตราย ${res.strippedCount} ยศ`);
    if (res.quarantined) actions.push('ย้ายเข้า Quarantine Role');
    if (execMember.moderatable) {
      await execMember.timeout(60 * 60_000, 'Anti-Nuke automatic isolation').catch(() => {});
      actions.push('Timeout 60 นาที');
    }
  }

  if (cfg.autoLockdownOnNuke && typeof onAutoLockdown === 'function' && !state.lockdown?.active) {
    await onAutoLockdown(guild, { tag: 'Anti-Nuke Auto-Lockdown' }).catch(() => {});
    actions.push('เปิด Emergency Lockdown อัตโนมัติ');
  }

  await recordSecurityIncident({
    guild,
    eventType: 'anti_nuke',
    severity: 'critical',
    actorId: entry.executor.id,
    actorTag: entry.executor.tag || entry.executor.username || entry.executor.id,
    title: '☢️ Extra Anti-Nuke: สกัดการทำลายเซิร์ฟเวอร์!',
    detail: `ตรวจพบเหตุการณ์ ${AuditLogEvent[auditType] || auditType} ต่อเนื่อง ${list.length} ครั้ง ใน ${cfg.windowSeconds || 15} วินาที`,
    actionTaken: actions.join(' • ') || 'บันทึกแจ้งเตือนทีมงาน',
    stateOverride: state,
  });

  return true;
}

export async function handleRogueBotJoin(member) {
  if (!member?.guild || !member.user?.bot) return { blocked: false };
  const guild = member.guild;
  const state = await getReadOnlyState(guild.id);
  if (!isModuleEnabled(state, 'anti_rogue_bot')) return { blocked: false };

  const cfg = getModuleConfig(state, 'anti_rogue_bot');
  const whitelist = new Set([
    ...parseIdCsv(cfg.botWhitelistIds),
    ...parseIdCsv(process.env.PEER_BOT_IDS),
  ]);
  if (whitelist.has(member.id) || member.id === guild.client?.user?.id) {
    return { blocked: false, reason: 'whitelisted' };
  }

  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 3 }).catch(() => null);
  const entry = logs?.entries ? [...logs.entries.values()].find((e) => e?.target?.id === member.id) : null;
  const inviterId = entry?.executor?.id || '';
  const inviterTag = entry?.executor?.tag || inviterId || 'ไม่ทราบผู้เชิญ';

  if (inviterId && guild.ownerId && inviterId === guild.ownerId && cfg.allowOwnerAdd !== false) {
    return { blocked: false, reason: 'owner_invited' };
  }

  const actions = [];
  if (cfg.action === 'ban' && member.bannable) {
    await member.ban({ reason: `Anti-Rogue Bot: unauthorized bot added by ${inviterTag}` }).catch(() => {});
    actions.push('แบนบอทแปลกปลอมทันที');
  } else if (member.kickable) {
    await member.kick(`Anti-Rogue Bot: unauthorized bot added by ${inviterTag}`).catch(() => {});
    actions.push('เตะบอทแปลกปลอมออกทันที');
  }

  if (cfg.stripInviterRoles !== false && inviterId && inviterId !== guild.ownerId) {
    const inviterMember = guild.members?.cache?.get?.(inviterId)
      || (await guild.members?.fetch?.(inviterId).catch(() => null));
    if (inviterMember) {
      const stripRes = await stripDangerousRolesFromMember(guild, inviterMember, 'Anti-Rogue Bot: unauthorized bot invite', state);
      if (stripRes.strippedCount) actions.push(`ถอดยศสิทธิ์สูงจากผู้เชิญ (${inviterTag}) ${stripRes.strippedCount} ยศ`);
    }
  }

  await recordSecurityIncident({
    guild,
    eventType: 'anti_rogue_bot',
    severity: 'critical',
    actorId: member.id,
    actorTag: member.user.tag || member.id,
    title: '🤖🚫 Anti-Rogue Bot: บล็อกบอทที่ไม่ได้รับอนุญาต!',
    detail: `พบการเชิญบอท ${member.user.tag} (\`${member.id}\`) โดย ${inviterTag} (ไม่อยู่ใน Whitelist)`,
    actionTaken: actions.join(' • ') || 'ตรวจพบและบันทึกเตือนทีมงาน',
    stateOverride: state,
  });

  return { blocked: true, inviterId, actions };
}

export async function captureSecuritySnapshot(guild, capturedBy = 'System') {
  if (!guild) return null;
  const roles = [];
  for (const role of guild.roles?.cache?.values?.() || []) {
    if (role.managed) continue;
    roles.push({
      id: role.id,
      name: role.name,
      permissions: String(role.permissions?.bitfield ?? 0n),
    });
  }
  const snapshotObj = {
    roles,
    guildName: guild.name,
    capturedAt: new Date().toISOString(),
  };
  return saveSecuritySnapshot(snapshotObj, capturedBy, guild.id);
}

export async function handleSelfHealingRoleUpdate(oldRole, newRole) {
  const guild = newRole?.guild;
  if (!guild) return false;
  const state = await getReadOnlyState(guild.id);
  if (!isModuleEnabled(state, 'anti_nuke')) return false;
  const cfg = getModuleConfig(state, 'anti_nuke');
  if (!cfg.autoRollbackPerms) return false;

  const addedDangerous = ALL_DANGEROUS_PERMISSIONS.filter(
    (p) => !oldRole.permissions?.has?.(p) && newRole.permissions?.has?.(p),
  );
  if (!addedDangerous.length) return false;

  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.RoleUpdate, limit: 3 }).catch(() => null);
  const entry = logs?.entries ? [...logs.entries.values()].find((e) => e?.target?.id === newRole.id) : null;
  if (!entry?.executor) return false;
  if (isTrustedExecutor(guild, entry.executor.id, state)) return false;

  const snap = loadSecuritySnapshot(guild.id);
  const savedRole = snap?.snapshot?.roles?.find((r) => r.id === newRole.id);
  const rollbackBitfield = savedRole ? BigInt(savedRole.permissions) : oldRole.permissions?.bitfield;
  const actions = [];
  if (typeof newRole.setPermissions === 'function' && rollbackBitfield !== undefined) {
    await newRole.setPermissions(rollbackBitfield, 'Security Auto-Rollback unauthorized role escalation').catch(() => {});
    actions.push(`คืนค่า Permissions ยศ ${newRole.name} กลับเป็นค่าปลอดภัยเดิมอัตโนมัติ`);
  }

  const execMember = guild.members?.cache?.get?.(entry.executor.id)
    || (await guild.members?.fetch?.(entry.executor.id).catch(() => null));
  if (execMember && cfg.stripDangerousRoles !== false) {
    const res = await stripDangerousRolesFromMember(guild, execMember, 'Unauthorized role permission escalation', state);
    if (res.strippedCount) actions.push(`ถอดยศสิทธิ์สูงผู้แก้ไข ${res.strippedCount} ยศ`);
  }

  await recordSecurityIncident({
    guild,
    eventType: 'self_healing_rollback',
    severity: 'critical',
    actorId: entry.executor.id,
    actorTag: entry.executor.tag || entry.executor.id,
    title: '🛡️ Self-Healing Rollback: คืนค่าสิทธิ์ยศที่ถูกแอบแก้ไข!',
    detail: `พบการเพิ่มสิทธิ์อันตรายในยศ ${newRole.name} โดย ${entry.executor.tag}`,
    actionTaken: actions.join(' • ') || 'บันทึกเหตุการณ์',
    stateOverride: state,
  });
  return true;
}

export function getSecurityDashboardSummary(guildId) {
  return {
    events: getRecentSecurityEvents(40, guildId || null),
    snapshot: guildId ? loadSecuritySnapshot(guildId) : null,
  };
}
