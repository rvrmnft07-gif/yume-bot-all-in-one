import {
  ActionRowBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  appendAuditLog,
  getTrackedRoleInfo,
  isBotCreatedRole,
  listTrackedRolesForGuild,
  loadState,
  removeTrackedChannel,
  removeTrackedRole,
  saveState,
  saveTrackedRole,
} from '../../storage.js';
import { getModule, isModuleEnabled } from '../registry.js';
import {
  getGuildChannelInventory,
  markProtectedChannel,
  syncGuildChannelsInventory,
} from './channelGuard.js';
import { isBotAdmin } from './setupWizard.js';
import { recordDashboardSystemEvent } from './systemChangelog.js';

const SCAN_SESSION_TTL_MS = 15 * 60_000;
const ITEMS_PER_PAGE = 25;
const MAX_BATCH_DELETE = 100;

const scanSessions = new Map();

const CHANNEL_TYPE_LABELS = {
  [ChannelType.GuildText]: 'Text',
  [ChannelType.GuildVoice]: 'Voice',
  [ChannelType.GuildCategory]: 'Category',
  [ChannelType.GuildAnnouncement]: 'Announcement',
  [ChannelType.AnnouncementThread]: 'Announcement Thread',
  [ChannelType.PublicThread]: 'Public Thread',
  [ChannelType.PrivateThread]: 'Private Thread',
  [ChannelType.GuildStageVoice]: 'Stage Voice',
  [ChannelType.GuildForum]: 'Forum',
  [ChannelType.GuildMedia]: 'Media',
};

function selectionKey(kind, id) {
  return `${kind}:${id}`;
}

function getSessionKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [k, session] of scanSessions.entries()) {
    if (now - (session.updatedAt || 0) > SCAN_SESSION_TTL_MS) {
      scanSessions.delete(k);
    }
  }
}

export function clearScanSessions() {
  scanSessions.clear();
}

export function markBotCreatedRole(guild, role, moduleTag = '') {
  if (!guild?.id || !role?.id) return null;
  return saveTrackedRole(
    {
      roleId: role.id,
      guildId: guild.id,
      name: role.name || '',
      color: Number(role.color ?? 0),
      position: Number(role.position ?? 0),
      source: 'bot',
      creatorId: guild.client?.user?.id || 'bot',
      moduleTag: String(moduleTag || ''),
      protected: false,
    },
    guild.id,
  );
}

export function markProtectedRole(guild, role, source = 'owner', creatorId = '') {
  if (!guild?.id || !role?.id) return null;
  const existing = getTrackedRoleInfo(role.id);
  if (existing && existing.source === 'bot' && !existing.protected) {
    return existing;
  }
  return saveTrackedRole(
    {
      roleId: role.id,
      guildId: guild.id,
      name: role.name || '',
      color: Number(role.color ?? 0),
      position: Number(role.position ?? 0),
      source,
      creatorId: String(creatorId || existing?.creatorId || ''),
      moduleTag: existing?.moduleTag || '',
      protected: true,
    },
    guild.id,
  );
}

export async function trackObservedRoleCreate(role) {
  if (!role?.guild || !role?.id) return null;
  await new Promise((resolve) => setTimeout(resolve, 120));

  const existing = getTrackedRoleInfo(role.id);
  if (existing) return existing;

  const guild = role.guild;
  const botId = guild.client?.user?.id || '';
  let executorId = '';
  try {
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.RoleCreate,
      limit: 5,
    });
    const entry = logs?.entries?.find((e) => e?.target?.id === role.id);
    if (entry?.executor?.id) executorId = entry.executor.id;
  } catch {
    // Missing Audit Log permission or mock guild: protect safely.
  }

  if (botId && executorId === botId) {
    return markBotCreatedRole(guild, role, 'observed_bot');
  }
  const source = executorId && executorId === guild.ownerId ? 'owner' : 'manual';
  return markProtectedRole(guild, role, source, executorId);
}

export function trackObservedRoleDelete(role) {
  if (!role?.id) return;
  removeTrackedRole(role.id);
}

export function canBotDeleteRole(guildId, roleId) {
  return isBotCreatedRole(guildId, roleId);
}

export function syncGuildRolesInventory(guild) {
  if (!guild?.id || !guild.roles?.cache) return [];
  const synced = [];
  for (const role of guild.roles.cache.values()) {
    if (!role?.id) continue;
    const existing = getTrackedRoleInfo(role.id);
    if (existing) {
      synced.push(
        saveTrackedRole(
          {
            ...existing,
            name: role.name || existing.name,
            color: Number(role.color ?? existing.color),
            position: Number(role.position ?? existing.position),
          },
          guild.id,
        ),
      );
    } else {
      synced.push(markProtectedRole(guild, role, 'manual'));
    }
  }
  return synced;
}

function collectBoundUsageMaps(state) {
  const channelUsage = new Map();
  const roleUsage = new Map();

  const addUsage = (map, id, label) => {
    if (!id || !label) return;
    if (!map.has(id)) map.set(id, []);
    const arr = map.get(id);
    if (!arr.includes(label)) arr.push(label);
  };

  for (const [key, chId] of Object.entries(state?.channels || {})) {
    addUsage(channelUsage, chId, `channel:${key}`);
  }
  for (const [key, catId] of Object.entries(state?.categories || {})) {
    addUsage(channelUsage, catId, `category:${key}`);
  }
  for (const [modId, modCfg] of Object.entries(state?.modules || {})) {
    if (modCfg?.channelId) addUsage(channelUsage, modCfg.channelId, modId);
    if (modCfg?.categoryId) addUsage(channelUsage, modCfg.categoryId, modId);
    if (modCfg?.config?.roleId) addUsage(roleUsage, modCfg.config.roleId, modId);
  }
  if (state?.roles?.staff) addUsage(roleUsage, state.roles.staff, 'staff');
  if (state?.roles?.gang) addUsage(roleUsage, state.roles.gang, 'gang');
  if (state?.roles?.botStatusManager) addUsage(roleUsage, state.roles.botStatusManager, 'botStatusManager');
  for (const [k, rId] of Object.entries(state?.roles?.selfRoles || {})) {
    addUsage(roleUsage, rId, `selfRole:${k}`);
  }
  return { channelUsage, roleUsage };
}

function getBotAbilityFlags(guild) {
  const botMember = guild?.members?.me || null;
  const perms = botMember?.permissions || null;
  const hasManageChannels = perms ? Boolean(perms.has?.(PermissionFlagsBits.ManageChannels)) : true;
  const hasManageRoles = perms ? Boolean(perms.has?.(PermissionFlagsBits.ManageRoles)) : true;
  const botHighestPos = Number(botMember?.roles?.highest?.position ?? Number.MAX_SAFE_INTEGER);
  return { hasManageChannels, hasManageRoles, botHighestPos };
}

/**
 * สแกนโครงสร้างเซิร์ฟเวอร์ทั้งหมด (หมวดหมู่ + แชนแนล + ยศ) พร้อมสถานะป้องกันและสิทธิ์ลบตามนโยบาย A
 */
export function scanGuildStructure(guild, state = null) {
  if (!guild?.id) {
    return {
      categories: [],
      channels: [],
      roles: [],
      counts: {
        categoriesTotal: 0,
        categoriesBot: 0,
        categoriesProtected: 0,
        categoriesEmpty: 0,
        channelsTotal: 0,
        channelsBot: 0,
        channelsProtected: 0,
        rolesTotal: 0,
        rolesBot: 0,
        rolesProtected: 0,
        rolesDeletableByBot: 0,
        rolesManagedOrSystem: 0,
      },
      botPermissions: { hasManageChannels: false, hasManageRoles: false },
    };
  }

  syncGuildChannelsInventory(guild);
  syncGuildRolesInventory(guild);

  const channelInv = getGuildChannelInventory(guild);
  const trackedRolesById = new Map(listTrackedRolesForGuild(guild.id).map((r) => [r.roleId, r]));
  const { channelUsage, roleUsage } = collectBoundUsageMaps(state || {});
  const { hasManageChannels, hasManageRoles, botHighestPos } = getBotAbilityFlags(guild);

  const childCounts = new Map();
  for (const ch of channelInv.channels) {
    if (ch.parentId) {
      childCounts.set(ch.parentId, (childCounts.get(ch.parentId) || 0) + 1);
    }
  }

  const categories = channelInv.categories.map((cat) => {
    const isProtected = Boolean(cat.protected);
    const lockReason = !hasManageChannels
      ? 'บอทยังไม่มีสิทธิ์ Manage Channels'
      : isProtected
        ? 'หมวดหมู่ของเจ้าของ/เดิม (ต้องให้เจ้าของปลดล็อกก่อนลบ)'
        : '';
    return {
      ...cat,
      kind: 'category',
      typeLabel: 'Category',
      childCount: childCounts.get(cat.id) || 0,
      empty: (childCounts.get(cat.id) || 0) === 0,
      boundTo: channelUsage.get(cat.id) || [],
      canBotDelete: hasManageChannels && !isProtected,
      canOwnerDelete: hasManageChannels,
      lockReason,
    };
  });

  const channels = channelInv.channels.map((ch) => {
    const isProtected = Boolean(ch.protected);
    const lockReason = !hasManageChannels
      ? 'บอทยังไม่มีสิทธิ์ Manage Channels'
      : isProtected
        ? 'ห้องของเจ้าของ/เดิม (ต้องให้เจ้าของปลดล็อกก่อนลบ)'
        : '';
    return {
      ...ch,
      kind: 'channel',
      typeLabel: CHANNEL_TYPE_LABELS[ch.type] || (ch.isVoice ? 'Voice' : 'Text'),
      empty: false,
      boundTo: channelUsage.get(ch.id) || [],
      canBotDelete: hasManageChannels && !isProtected,
      canOwnerDelete: hasManageChannels,
      lockReason,
    };
  });

  const everyoneId = guild.roles?.everyone?.id || guild.id;
  const rawRoles = guild.roles?.cache
    ? [...guild.roles.cache.values()].sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
    : [];

  const roles = rawRoles.map((role) => {
    const tracked = trackedRolesById.get(role.id);
    const source = tracked?.source || 'manual';
    const isProtected = tracked ? Boolean(tracked.protected) : true;
    const isEveryone = role.id === everyoneId || role.name === '@everyone';
    const managed = Boolean(role.managed);
    const pos = Number(role.position ?? 0);
    const memberCount = Number(role.members?.size ?? 0);
    const botCanManage = Boolean(hasManageRoles && !isEveryone && !managed && pos < botHighestPos);

    let lockReason = '';
    if (isEveryone) lockReason = 'ยศระบบ @everyone ห้ามลบ';
    else if (managed) lockReason = 'ยศระบบอัตโนมัติของแอป/บอท (Managed)';
    else if (!hasManageRoles) lockReason = 'บอทยังไม่มีสิทธิ์ Manage Roles';
    else if (pos >= botHighestPos) lockReason = 'ยศนี้อยู่สูงกว่าหรือเท่ากับยศสูงสุดของบอท';
    else if (isProtected) lockReason = 'ยศของเจ้าของ/เดิม (ต้องให้เจ้าของปลดล็อกก่อนลบ)';

    const hexColor = Number(role.color || 0).toString(16).padStart(6, '0');
    return {
      id: role.id,
      name: role.name,
      kind: 'role',
      color: Number(role.color || 0),
      colorHex: `#${hexColor}`,
      position: pos,
      memberCount,
      empty: memberCount === 0 && !isEveryone && !managed,
      managed,
      isEveryone,
      hoist: Boolean(role.hoist),
      mentionable: Boolean(role.mentionable),
      source,
      protected: isProtected,
      moduleTag: tracked?.moduleTag || '',
      boundTo: roleUsage.get(role.id) || [],
      botCanManage,
      canBotDelete: botCanManage && !isProtected,
      canOwnerDelete: botCanManage,
      lockReason,
    };
  });

  const deletableRoles = roles.filter((r) => !r.isEveryone && !r.managed);
  return {
    categories,
    channels,
    roles,
    counts: {
      categoriesTotal: categories.length,
      categoriesBot: categories.filter((c) => !c.protected).length,
      categoriesProtected: categories.filter((c) => c.protected).length,
      categoriesEmpty: categories.filter((c) => c.empty).length,
      channelsTotal: channels.length,
      channelsBot: channels.filter((c) => !c.protected).length,
      channelsProtected: channels.filter((c) => c.protected).length,
      rolesTotal: roles.length,
      rolesBot: deletableRoles.filter((r) => !r.protected).length,
      rolesProtected: deletableRoles.filter((r) => r.protected).length,
      rolesDeletableByBot: roles.filter((r) => r.canBotDelete).length,
      rolesManagedOrSystem: roles.filter((r) => r.isEveryone || r.managed).length,
    },
    botPermissions: { hasManageChannels, hasManageRoles },
  };
}

function getFilteredItems(scan, tab, filter) {
  const list = tab === 'categories' ? scan.categories : tab === 'roles' ? scan.roles : scan.channels;
  if (filter === 'bot') return list.filter((item) => !item.protected);
  if (filter === 'unused') return list.filter((item) => item.empty && !item.boundTo?.length);
  return list;
}

function isItemSelectable(item, allowOwnerOverride) {
  if (!item) return false;
  return allowOwnerOverride ? Boolean(item.canOwnerDelete) : Boolean(item.canBotDelete);
}

function cleanupStateReferences(state, deletedChannelIds, deletedRoleIds) {
  if (!state) return false;
  let dirty = false;

  for (const [key, id] of Object.entries(state.categories || {})) {
    if (deletedChannelIds.has(id)) {
      delete state.categories[key];
      dirty = true;
    }
  }
  for (const [key, id] of Object.entries(state.channels || {})) {
    if (deletedChannelIds.has(id)) {
      delete state.channels[key];
      dirty = true;
    }
  }
  for (const modCfg of Object.values(state.modules || {})) {
    if (!modCfg) continue;
    if (modCfg.channelId && deletedChannelIds.has(modCfg.channelId)) {
      modCfg.channelId = null;
      dirty = true;
    }
    if (modCfg.categoryId && deletedChannelIds.has(modCfg.categoryId)) {
      modCfg.categoryId = null;
      dirty = true;
    }
    if (modCfg.config?.roleId && deletedRoleIds.has(modCfg.config.roleId)) {
      modCfg.config.roleId = '';
      dirty = true;
    }
  }
  if (state.roles) {
    if (deletedRoleIds.has(state.roles.staff)) {
      state.roles.staff = null;
      dirty = true;
    }
    if (deletedRoleIds.has(state.roles.gang)) {
      state.roles.gang = null;
      dirty = true;
    }
    if (deletedRoleIds.has(state.roles.botStatusManager)) {
      state.roles.botStatusManager = null;
      dirty = true;
    }
    for (const [k, rId] of Object.entries(state.roles.selfRoles || {})) {
      if (deletedRoleIds.has(rId)) {
        delete state.roles.selfRoles[k];
        dirty = true;
      }
    }
  }
  return dirty;
}

/**
 * ลบรายการที่ผู้ใช้ติ๊กเลือกแบบ Batch พร้อมบังคับกฎความปลอดภัย Policy A
 */
export async function executeBatchDelete({
  guild,
  items = [],
  allowOwnerOverride = false,
  deleteCategoryChildren = false,
  currentChannelId = '',
  actorTag = 'System',
  state = null,
}) {
  if (!guild?.id) {
    return { ok: false, error: 'ไม่พบข้อมูลเซิร์ฟเวอร์', deleted: [], skipped: [], failed: [] };
  }

  const normalizedItems = [];
  const seenKeys = new Set();
  for (const raw of Array.isArray(items) ? items : []) {
    const kind = String(raw?.kind || '').trim().toLowerCase();
    const id = String(raw?.id || '').trim();
    if (!['category', 'channel', 'role'].includes(kind) || !id) continue;
    const key = selectionKey(kind, id);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    normalizedItems.push({ kind, id });
  }

  if (!normalizedItems.length) {
    return { ok: false, error: 'กรุณาติ๊กเลือกอย่างน้อย 1 รายการ', deleted: [], skipped: [], failed: [] };
  }
  if (normalizedItems.length > MAX_BATCH_DELETE) {
    return {
      ok: false,
      error: `สั่งลบต่อครั้งได้สูงสุด ${MAX_BATCH_DELETE} รายการ`,
      deleted: [],
      skipped: [],
      failed: [],
    };
  }

  const workingState = state || (await loadState(guild.id));
  const scan = scanGuildStructure(guild, workingState);
  const categoryMap = new Map(scan.categories.map((c) => [c.id, c]));
  const channelMap = new Map(scan.channels.map((c) => [c.id, c]));
  const roleMap = new Map(scan.roles.map((r) => [r.id, r]));

  // ลำดับปลอดภัย: ลบแชนแนล -> หมวดหมู่ -> ยศ
  const orderWeight = { channel: 0, category: 1, role: 2 };
  normalizedItems.sort((a, b) => orderWeight[a.kind] - orderWeight[b.kind]);

  const deleted = [];
  const skipped = [];
  const failed = [];
  const deletedChannelIds = new Set();
  const deletedRoleIds = new Set();

  for (const reqItem of normalizedItems) {
    if (reqItem.kind === 'channel') {
      const meta = channelMap.get(reqItem.id);
      const chObj = guild.channels.cache.get(reqItem.id);
      if (!meta || !chObj) {
        skipped.push({ ...reqItem, name: meta?.name || reqItem.id, reason: 'ไม่พบห้องนี้แล้ว' });
        continue;
      }
      if (deletedChannelIds.has(reqItem.id)) continue;
      if (currentChannelId && reqItem.id === currentChannelId) {
        skipped.push({
          ...reqItem,
          name: meta.name,
          reason: 'ข้ามห้องที่กำลังรันคำสั่ง (ลบผ่านห้องอื่นหรือ Web Dashboard ได้)',
        });
        continue;
      }
      if (!isItemSelectable(meta, allowOwnerOverride)) {
        skipped.push({ ...reqItem, name: meta.name, reason: meta.lockReason || 'ถูกป้องกันไว้ห้ามลบ' });
        continue;
      }
      try {
        await chObj.delete(`Server Scanner delete by ${actorTag}`);
        removeTrackedChannel(chObj.id);
        deletedChannelIds.add(chObj.id);
        deleted.push({ kind: 'channel', id: chObj.id, name: meta.name, protected: meta.protected });
      } catch (err) {
        failed.push({ kind: 'channel', id: reqItem.id, name: meta.name, reason: err.message });
      }
      continue;
    }

    if (reqItem.kind === 'category') {
      const meta = categoryMap.get(reqItem.id);
      const catObj = guild.channels.cache.get(reqItem.id);
      if (!meta || !catObj) {
        skipped.push({ ...reqItem, name: meta?.name || reqItem.id, reason: 'ไม่พบหมวดหมู่นี้แล้ว' });
        continue;
      }
      if (!isItemSelectable(meta, allowOwnerOverride)) {
        skipped.push({ ...reqItem, name: meta.name, reason: meta.lockReason || 'ถูกป้องกันไว้ห้ามลบ' });
        continue;
      }

      const children = [...guild.channels.cache.values()].filter(
        (c) => c.parentId === catObj.id && !deletedChannelIds.has(c.id),
      );
      if (deleteCategoryChildren) {
        for (const child of children) {
          const childMeta = channelMap.get(child.id);
          if (currentChannelId && child.id === currentChannelId) {
            skipped.push({
              kind: 'channel',
              id: child.id,
              name: child.name,
              reason: 'ข้ามห้องลูกที่กำลังรันคำสั่งอยู่',
            });
            continue;
          }
          if (childMeta && !isItemSelectable(childMeta, allowOwnerOverride)) {
            skipped.push({
              kind: 'channel',
              id: child.id,
              name: child.name,
              reason: childMeta.lockReason || 'ห้องลูกถูกป้องกันไว้ห้ามลบ',
            });
            if (typeof child.setParent === 'function') {
              await child.setParent(null, { lockPermissions: false }).catch(() => {});
            }
            continue;
          }
          try {
            await child.delete(`Category cascade delete (${meta.name}) by ${actorTag}`);
            removeTrackedChannel(child.id);
            deletedChannelIds.add(child.id);
            deleted.push({
              kind: 'channel',
              id: child.id,
              name: child.name,
              protected: Boolean(childMeta?.protected),
            });
          } catch (err) {
            failed.push({ kind: 'channel', id: child.id, name: child.name, reason: err.message });
          }
        }
      } else {
        for (const child of children) {
          if (typeof child.setParent === 'function') {
            await child.setParent(null, { lockPermissions: false }).catch(() => {});
          }
        }
      }

      try {
        await catObj.delete(`Server Scanner category delete by ${actorTag}`);
        removeTrackedChannel(catObj.id);
        deletedChannelIds.add(catObj.id);
        deleted.push({ kind: 'category', id: catObj.id, name: meta.name, protected: meta.protected });
      } catch (err) {
        failed.push({ kind: 'category', id: reqItem.id, name: meta.name, reason: err.message });
      }
      continue;
    }

    if (reqItem.kind === 'role') {
      const meta = roleMap.get(reqItem.id);
      const roleObj = guild.roles.cache.get(reqItem.id);
      if (!meta || !roleObj) {
        skipped.push({ ...reqItem, name: meta?.name || reqItem.id, reason: 'ไม่พบยศนี้แล้ว' });
        continue;
      }
      if (!isItemSelectable(meta, allowOwnerOverride)) {
        skipped.push({ ...reqItem, name: meta.name, reason: meta.lockReason || 'ถูกป้องกันไว้ห้ามลบ' });
        continue;
      }
      try {
        await roleObj.delete(`Server Scanner role delete by ${actorTag}`);
        removeTrackedRole(roleObj.id);
        deletedRoleIds.add(roleObj.id);
        deleted.push({ kind: 'role', id: roleObj.id, name: meta.name, protected: meta.protected });
      } catch (err) {
        failed.push({ kind: 'role', id: reqItem.id, name: meta.name, reason: err.message });
      }
    }
  }

  if (cleanupStateReferences(workingState, deletedChannelIds, deletedRoleIds)) {
    await saveState(workingState, guild.id);
  }

  if (deleted.length > 0) {
    const mod = getModule('server_scanner');
    const summaryText = deleted
      .slice(0, 6)
      .map((d) => `${d.kind === 'role' ? '@' : d.kind === 'category' ? '📂' : '#'}${d.name}`)
      .join(', ')
      + (deleted.length > 6 ? ` และอีก ${deleted.length - 6} รายการ` : '');

    recordDashboardSystemEvent(
      {
        eventType: 'module_removed',
        moduleId: 'server_scanner',
        title: `สแกนและลบโครงสร้าง (${actorTag}): ${deleted.length} รายการ`,
        detail: summaryText,
        version: mod?.version || '2.6.0',
      },
      guild.id,
    );
    await appendAuditLog(
      {
        type: 'server_scanner_delete',
        moduleId: 'server_scanner',
        actor: actorTag,
        detail: `ลบ ${deleted.length} รายการ (ข้าม ${skipped.length}, ผิดพลาด ${failed.length}): ${summaryText}`,
      },
      guild.id,
    ).catch(() => {});
  }

  return {
    ok: true,
    deleted,
    skipped,
    failed,
    allowOwnerOverride,
  };
}

function getOrCreateScanSession(guildId, userId, init = {}) {
  pruneExpiredSessions();
  const key = getSessionKey(guildId, userId);
  let session = scanSessions.get(key);
  if (!session || init.reset) {
    session = {
      guildId,
      userId,
      tab: init.tab || 'channels',
      filter: init.filter || 'all',
      page: 0,
      ownerMode: false,
      deleteChildren: false,
      selected: new Map(),
      updatedAt: Date.now(),
    };
    scanSessions.set(key, session);
  }
  session.updatedAt = Date.now();
  return session;
}

export function buildServerScanPayload(guild, state, session, isOwnerUser) {
  const scan = scanGuildStructure(guild, state);
  const allowOwner = Boolean(isOwnerUser && session.ownerMode);
  const list = getFilteredItems(scan, session.tab, session.filter);
  const totalPages = Math.max(1, Math.ceil(list.length / ITEMS_PER_PAGE));
  session.page = Math.max(0, Math.min(session.page, totalPages - 1));
  const slice = list.slice(session.page * ITEMS_PER_PAGE, (session.page + 1) * ITEMS_PER_PAGE);

  const tabMeta = {
    categories: { emoji: '📂', label: 'หมวดหมู่' },
    channels: { emoji: '💬', label: 'แชนแนล' },
    roles: { emoji: '🎭', label: 'ยศ' },
  }[session.tab];

  const lines = slice.map((item) => {
    const key = selectionKey(item.kind, item.id);
    const checked = session.selected.has(key) ? '☑️' : '⬜';
    const selectable = isItemSelectable(item, allowOwner);
    const badge = !item.botCanManage && item.kind === 'role'
      ? '⛔'
      : item.protected
        ? '🛡️'
        : '🤖';
    const extra = item.kind === 'category'
      ? ` (${item.childCount} ห้อง)`
      : item.kind === 'role'
        ? ` (${item.memberCount} คน)`
        : item.parentName
          ? ` • *${item.parentName}*`
          : '';
    const warn = item.boundTo?.length ? ` ⚠️ \`${item.boundTo[0]}\`` : '';
    const lockTag = !selectable ? ' 🔒' : '';
    return `${checked} ${badge}${lockTag} **${item.name}** (\`${item.id}\`)${extra}${warn}`;
  });

  const selectedCount = session.selected.size;
  const selectableInSlice = slice.filter((item) => isItemSelectable(item, allowOwner));

  const embed = new EmbedBuilder()
    .setTitle(`🔎 สแกนเซิร์ฟเวอร์: ${tabMeta.emoji} ${tabMeta.label} (${list.length} รายการ)`)
    .setDescription(
      [
        `• 📂 หมวดหมู่: **${scan.counts.categoriesTotal}** (🤖 บอท ${scan.counts.categoriesBot} / 🛡️ เจ้าของ ${scan.counts.categoriesProtected})`,
        `• 💬 แชนแนล: **${scan.counts.channelsTotal}** (🤖 บอท ${scan.counts.channelsBot} / 🛡️ เจ้าของ ${scan.counts.channelsProtected})`,
        `• 🎭 ยศ: **${scan.counts.rolesTotal}** (🤖 บอท ${scan.counts.rolesBot} / 🛡️ เจ้าของ ${scan.counts.rolesProtected} / ⛔ ระบบ ${scan.counts.rolesManagedOrSystem})`,
        `• โหมด Policy A: ${allowOwner ? '🔓 **ปลดล็อกเจ้าของเซิร์ฟ (ติ๊กลบของเดิมได้)**' : '🛡️ **โหมดปลอดภัย (ติ๊กได้เฉพาะที่บอทสร้าง)**'}`,
        `• ☑️ รายการที่ติ๊กเลือกไว้ทั้งหมด (ข้ามแท็บ/หน้าได้): **${selectedCount}** รายการ`,
        '',
        lines.length ? lines.join('\n').slice(0, 2600) : '*ไม่พบรายการในตัวกรองนี้*',
      ].join('\n'),
    )
    .setColor(allowOwner ? 0xf59e0b : 0x38bdf8)
    .setFooter({
      text: `หน้า ${session.page + 1}/${totalPages} • ตัวกรอง: ${session.filter} • ติ๊กจากเมนูด้านล่างแล้วกด "ลบที่เลือก"`,
    })
    .setTimestamp();

  const components = [];
  if (selectableInSlice.length > 0) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(`scan:select:${session.tab}:${session.page}`)
      .setPlaceholder(`☑️ ติ๊กเลือก${tabMeta.label}ที่จะลบ (หน้านี้เลือกได้ ${selectableInSlice.length} รายการ)...`)
      .setMinValues(0)
      .setMaxValues(Math.min(ITEMS_PER_PAGE, selectableInSlice.length))
      .addOptions(
        selectableInSlice.slice(0, ITEMS_PER_PAGE).map((item) => {
          const key = selectionKey(item.kind, item.id);
          const desc = [
            item.protected ? '🛡️ เจ้าของสร้าง/เดิม' : '🤖 บอทสร้าง',
            item.kind === 'category' ? `${item.childCount} ห้องลูก` : null,
            item.kind === 'role' ? `${item.memberCount} สมาชิก` : null,
            item.boundTo?.length ? `ผูก: ${item.boundTo.join(', ')}` : null,
          ]
            .filter(Boolean)
            .join(' • ')
            .slice(0, 100);
          return {
            label: `${item.name} (${item.id})`.slice(0, 100),
            value: key,
            description: desc || undefined,
            default: session.selected.has(key),
          };
        }),
      );
    components.push(new ActionRowBuilder().addComponents(selectMenu));
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('scan:tab:categories')
        .setLabel('📂 หมวดหมู่')
        .setStyle(session.tab === 'categories' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('scan:tab:channels')
        .setLabel('💬 แชนแนล')
        .setStyle(session.tab === 'channels' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('scan:tab:roles')
        .setLabel('🎭 ยศ')
        .setStyle(session.tab === 'roles' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('scan:page:prev')
        .setLabel('◀️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(session.page <= 0),
      new ButtonBuilder()
        .setCustomId('scan:page:next')
        .setLabel('▶️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(session.page >= totalPages - 1),
    ),
  );

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('scan:filter:cycle')
        .setLabel(`🔍 กรอง: ${session.filter === 'all' ? 'ทั้งหมด' : session.filter === 'bot' ? 'เฉพาะบอทสร้าง' : 'ว่าง/ไม่ผูกโมดูล'}`)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('scan:owner_mode')
        .setLabel(allowOwner ? '🔓 โหมดเจ้าของ: เปิด' : '🔒 ปลดล็อกเจ้าของ')
        .setStyle(allowOwner ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setDisabled(!isOwnerUser),
      new ButtonBuilder()
        .setCustomId('scan:clear')
        .setLabel('ล้างที่ติ๊ก')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(selectedCount === 0),
      new ButtonBuilder()
        .setCustomId('scan:review')
        .setLabel(`🗑️ ลบที่เลือก (${selectedCount})`)
        .setStyle(ButtonStyle.Danger)
        .setDisabled(selectedCount === 0),
    ),
  );

  return { embeds: [embed], components };
}

function buildReviewEmbedPayload(session) {
  const picked = [...session.selected.values()];
  const previewLines = picked.slice(0, 20).map((item) => {
    const icon = item.kind === 'category' ? '📂' : item.kind === 'role' ? '🎭' : '#';
    const badge = item.protected ? '🛡️' : '🤖';
    return `• ${badge} ${icon} **${item.name}** (\`${item.id}\`)`;
  });
  if (picked.length > 20) {
    previewLines.push(`*...และอีก ${picked.length - 20} รายการ*`);
  }

  const hasCategory = picked.some((p) => p.kind === 'category');
  const embed = new EmbedBuilder()
    .setTitle(`⚠️ ยืนยันการลบรายการที่เลือก (${picked.length} รายการ)`)
    .setDescription(
      [
        session.ownerMode
          ? '🔓 **โหมด Policy A (เจ้าของเซิร์ฟปลดล็อก):** สามารถลบรายการของเดิมที่ติ๊กเลือกได้'
          : '🛡️ **โหมดปลอดภัย:** จะลบเฉพาะรายการที่บอทสร้างขึ้นเท่านั้น',
        hasCategory
          ? `📂 **ตัวเลือกหมวดหมู่:** ${session.deleteChildren ? '🔥 ลบหมวดหมู่พร้อมห้องลูกข้างใน' : '📤 ลบเฉพาะตัวหมวดหมู่ (ย้ายห้องลูกออกมาข้างนอก)'}`
          : null,
        '',
        previewLines.join('\n'),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .setColor(0xef4444)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('scan:confirm')
      .setLabel(`✅ ยืนยันลบถาวร (${picked.length})`)
      .setStyle(ButtonStyle.Danger),
    ...(hasCategory
      ? [
          new ButtonBuilder()
            .setCustomId('scan:toggle_children')
            .setLabel(session.deleteChildren ? '🔥 ลบห้องลูกด้วย: เปิด' : '📤 ย้ายห้องลูกออก: เปิด')
            .setStyle(ButtonStyle.Secondary),
        ]
      : []),
    new ButtonBuilder()
      .setCustomId('scan:back')
      .setLabel('↩️ กลับไปเลือกเพิ่ม')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('scan:cancel')
      .setLabel('✖️ ยกเลิก')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

export async function handleScanCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState(guild?.id);
  if (!isModuleEnabled(state, 'server_scanner')) {
    return interaction.reply({ content: '🔴 ระบบสแกนเซิร์ฟเวอร์ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({
      content: '❌ เฉพาะเจ้าของเซิร์ฟเวอร์หรือแอดมินที่ได้รับอนุญาตเท่านั้น',
      ephemeral: true,
    });
  }

  const sub = interaction.options.getSubcommand();
  const isOwnerUser = Boolean(guild?.ownerId && guild.ownerId === user.id);

  if (sub === 'server') {
    const initialTab = interaction.options.getString('view') || 'channels';
    const initialFilter = interaction.options.getString('filter') || 'all';
    const session = getOrCreateScanSession(guild.id, user.id, {
      reset: true,
      tab: initialTab,
      filter: initialFilter,
    });
    const payload = buildServerScanPayload(guild, state, session, isOwnerUser);
    return interaction.reply({ ...payload, ephemeral: true });
  }

  if (sub === 'delete') {
    const kind = interaction.options.getString('type', true);
    const targetId = interaction.options.getString('target_id', true).trim();
    const deleteChildren = Boolean(interaction.options.getBoolean('delete_children'));
    const scan = scanGuildStructure(guild, state);
    const pool = kind === 'category' ? scan.categories : kind === 'role' ? scan.roles : scan.channels;
    const item = pool.find((entry) => entry.id === targetId);
    if (!item) {
      return interaction.reply({
        content: `❌ ไม่พบ${kind === 'role' ? 'ยศ' : kind === 'category' ? 'หมวดหมู่' : 'แชนแนล'} ID \`${targetId}\` ในเซิร์ฟเวอร์นี้`,
        ephemeral: true,
      });
    }

    const canDeleteNow = isOwnerUser ? item.canOwnerDelete : item.canBotDelete;
    if (!canDeleteNow) {
      return interaction.reply({
        content: `🛡️ ป้องกันการลบ **${item.name}** (\`${item.id}\`): ${item.lockReason}`,
        ephemeral: true,
      });
    }

    const session = getOrCreateScanSession(guild.id, user.id, { reset: true, tab: kind === 'role' ? 'roles' : kind === 'category' ? 'categories' : 'channels' });
    session.ownerMode = Boolean(item.protected && isOwnerUser);
    session.deleteChildren = deleteChildren;
    session.selected.set(selectionKey(item.kind, item.id), {
      kind: item.kind,
      id: item.id,
      name: item.name,
      protected: Boolean(item.protected),
    });

    const payload = buildReviewEmbedPayload(session);
    return interaction.reply({ ...payload, ephemeral: true });
  }
}

export async function handleScanSelectMenu(interaction) {
  const { guild, user } = interaction;
  const state = await loadState(guild?.id);
  if (!isModuleEnabled(state, 'server_scanner')) {
    return interaction.reply({ content: '🔴 ระบบสแกนเซิร์ฟเวอร์ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้น', ephemeral: true });
  }

  const isOwnerUser = Boolean(guild?.ownerId && guild.ownerId === user.id);
  const session = getOrCreateScanSession(guild.id, user.id);
  const allowOwner = Boolean(isOwnerUser && session.ownerMode);
  const scan = scanGuildStructure(guild, state);
  const list = getFilteredItems(scan, session.tab, session.filter);
  const slice = list.slice(session.page * ITEMS_PER_PAGE, (session.page + 1) * ITEMS_PER_PAGE);
  const sliceMap = new Map(slice.map((item) => [selectionKey(item.kind, item.id), item]));

  for (const item of slice) {
    session.selected.delete(selectionKey(item.kind, item.id));
  }
  for (const val of interaction.values || []) {
    const item = sliceMap.get(val);
    if (item && isItemSelectable(item, allowOwner)) {
      session.selected.set(val, {
        kind: item.kind,
        id: item.id,
        name: item.name,
        protected: Boolean(item.protected),
      });
    }
  }

  return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
}

export async function handleScanButton(interaction, action, extra = null) {
  const { guild, user } = interaction;
  const state = await loadState(guild?.id);
  if (!isModuleEnabled(state, 'server_scanner')) {
    return interaction.reply({ content: '🔴 ระบบสแกนเซิร์ฟเวอร์ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้น', ephemeral: true });
  }

  const isOwnerUser = Boolean(guild?.ownerId && guild.ownerId === user.id);
  const session = getOrCreateScanSession(guild.id, user.id);

  if (action === 'cancel') {
    scanSessions.delete(getSessionKey(guild.id, user.id));
    return interaction.update({ content: '❎ ยกเลิกรายการสแกน/ลบแล้ว', embeds: [], components: [] });
  }

  if (action === 'tab' && ['categories', 'channels', 'roles'].includes(extra)) {
    session.tab = extra;
    session.page = 0;
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'page') {
    session.page = Math.max(0, session.page + (extra === 'next' ? 1 : -1));
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'filter') {
    const order = ['all', 'bot', 'unused'];
    session.filter = order[(order.indexOf(session.filter) + 1) % order.length];
    session.page = 0;
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'owner_mode') {
    if (!isOwnerUser) {
      return interaction.reply({
        content: '🔒 เฉพาะ **เจ้าของเซิร์ฟเวอร์ตัวจริง** เท่านั้นที่ปลดล็อกลบรายการของเดิมได้',
        ephemeral: true,
      });
    }
    session.ownerMode = !session.ownerMode;
    if (!session.ownerMode) {
      for (const [k, item] of session.selected.entries()) {
        if (item.protected) session.selected.delete(k);
      }
    }
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'clear') {
    session.selected.clear();
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'review') {
    if (!session.selected.size) {
      return interaction.reply({ content: '⚠️ กรุณาติ๊กเลือกอย่างน้อย 1 รายการก่อน', ephemeral: true });
    }
    return interaction.update(buildReviewEmbedPayload(session));
  }

  if (action === 'back') {
    return interaction.update(buildServerScanPayload(guild, state, session, isOwnerUser));
  }

  if (action === 'toggle_children') {
    session.deleteChildren = !session.deleteChildren;
    return interaction.update(buildReviewEmbedPayload(session));
  }

  if (action === 'confirm') {
    if (!session.selected.size) {
      return interaction.update({ content: '⚠️ ไม่มีรายการที่เลือกไว้', embeds: [], components: [] });
    }
    await interaction.deferUpdate();
    const res = await executeBatchDelete({
      guild,
      items: [...session.selected.values()],
      allowOwnerOverride: Boolean(isOwnerUser && session.ownerMode),
      deleteCategoryChildren: session.deleteChildren,
      currentChannelId: interaction.channelId || '',
      actorTag: user.tag,
      state,
    });
    scanSessions.delete(getSessionKey(guild.id, user.id));

    const summaryLines = [
      `✅ ลบสำเร็จ: **${res.deleted.length}** รายการ`,
      `🛡️ ข้าม/ถูกป้องกัน: **${res.skipped.length}** รายการ`,
      `❌ ผิดพลาด: **${res.failed.length}** รายการ`,
    ];
    if (res.deleted.length) {
      summaryLines.push(
        '',
        '**รายการที่ลบแล้ว:**',
        ...res.deleted.slice(0, 15).map((d) => `• ${d.kind === 'role' ? '🎭' : d.kind === 'category' ? '📂' : '#'} ${d.name}`),
      );
    }
    if (res.skipped.length) {
      summaryLines.push(
        '',
        '**รายการที่ข้าม:**',
        ...res.skipped.slice(0, 10).map((s) => `• ${s.name}: ${s.reason}`),
      );
    }
    if (res.failed.length) {
      summaryLines.push(
        '',
        '**รายการที่ลบไม่สำเร็จ:**',
        ...res.failed.slice(0, 10).map((f) => `• ${f.name}: ${f.reason}`),
      );
    }

    const doneEmbed = new EmbedBuilder()
      .setTitle('🧹 ผลการลบรายการที่เลือก (Server Scanner)')
      .setDescription(summaryLines.join('\n').slice(0, 4000))
      .setColor(res.failed.length ? 0xf59e0b : 0x57f287)
      .setTimestamp();

    return interaction.editReply({ embeds: [doneEmbed], components: [] });
  }
}
