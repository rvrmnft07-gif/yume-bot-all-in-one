import fs from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getBotProfile } from './botProfiles.js';
import {
  closeAllDatabases,
  deleteChannelSystemMessage,
  deleteChannelSystemMessagesBySystem,
  deleteSnapshotRecord,
  deleteTrackedChannel,
  deleteTrackedRole,
  deleteMusicPlaylist,
  deleteMusicRadioStation,
  getChannelSystemMessage,
  getJsonStoreRow,
  getMaintenanceRow,
  getMusicPlaylistByName,
  getSecuritySnapshot,
  getSnapshotRecord,
  getSystemRegistrySnapshot,
  getTrackedChannel,
  getTrackedRole,
  incrementMusicPlayStat,
  insertOpenSourceDelivery,
  insertSecurityEvent,
  insertSystemUpdate,
  isBotCreatedChannelRow,
  isBotCreatedRoleRow,
  listChannelSystemMessages,
  listGuildStateRows,
  listMusicPlaylists,
  listMusicRadioStations,
  listOpenSourceDeliveries,
  listSecurityEvents,
  listSnapshotRecords,
  listSystemUpdates,
  listTopMusicStats,
  listTrackedChannels,
  listTrackedRoles,
  upsertChannelSystemMessage,
  upsertGuildStateRow,
  upsertJsonStoreRow,
  upsertMaintenanceRow,
  upsertMusicPlaylist,
  upsertMusicRadioStation,
  upsertSecuritySnapshot,
  upsertSnapshotRecord,
  upsertSystemRegistrySnapshot,
  upsertTrackedChannel,
  upsertTrackedRole,
} from './db/sqlite.js';

export function getDataDir() {
  if (process.env.YUME_DATA_DIR) {
    return path.resolve(process.env.YUME_DATA_DIR);
  }
  const profile = getBotProfile(process.env.BOT_PROFILE);
  return path.resolve(process.cwd(), profile.defaultDataDirRelative);
}

const writeQueues = new Map();
const guildDataSaveQueues = new Map();
const stateListeners = new Set();
const guildContext = new AsyncLocalStorage();
const cachedStates = new Map();
const cachedJsonStores = new Map();
const pendingBufferedWrites = new Map(); // key: `${dataDir}:${filename}` -> { dataDir, filename, data, timer }
let stateSaveQueue = Promise.resolve();
let moduleDataSaveQueue = Promise.resolve();
let defaultGuildId = process.env.GUILD_ID || 'default';

function resolveGuildId(guildId) {
  const value = guildId || guildContext.getStore() || process.env.GUILD_ID || defaultGuildId;
  return String(value || 'default');
}

export function setDefaultGuildId(guildId) {
  if (guildId) defaultGuildId = String(guildId);
}

export function withGuildContext(guildId, callback) {
  if (!guildId) return callback();
  return guildContext.run(String(guildId), callback);
}

function defaultState(guildId = resolveGuildId()) {
  return {
    guildId,
    roles: {},
    categories: {},
    channels: {},
    webhooks: {},
    tickets: {},
    roomOwners: {},
    modules: {},
    guildConfigs: {},
    lockdown: { active: false, savedOverwrites: {} },
  };
}

function defaultModuleData() {
  return {
    polls: {},
    suggestions: {},
    giveaways: {},
    auditLogs: [],
  };
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

function parseJsonSafe(raw, fallback) {
  const text = String(raw || '').trim();
  if (!text) return structuredClone(fallback);
  try {
    return JSON.parse(text);
  } catch {
    return structuredClone(fallback);
  }
}

function syncGuildStateRows(dataDir, filename, data) {
  if (filename !== 'state.json' || !data?.guilds || typeof data.guilds !== 'object') return;
  for (const [guildId, guildState] of Object.entries(data.guilds)) {
    if (guildState && typeof guildState === 'object') {
      upsertGuildStateRow(dataDir, guildId, guildState);
    }
  }
}

export async function readJsonStore(filename, fallback) {
  const dataDir = getDataDir();
  const cacheKey = `${dataDir}:${filename}`;
  if (cachedJsonStores.has(cacheKey)) {
    return structuredClone(cachedJsonStores.get(cacheKey));
  }

  const row = getJsonStoreRow(dataDir, filename);
  if (row) {
    const parsed = parseJsonSafe(row.payloadJson, fallback);
    cachedJsonStores.set(cacheKey, parsed);
    return structuredClone(parsed);
  }

  await ensureDir(dataDir);
  const filePath = path.join(dataDir, filename);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = parseJsonSafe(raw, fallback);
    upsertJsonStoreRow(dataDir, filename, parsed);
    syncGuildStateRows(dataDir, filename, parsed);
    cachedJsonStores.set(cacheKey, parsed);
    return structuredClone(parsed);
  } catch (err) {
    if (err.code === 'ENOENT') return structuredClone(fallback);
    throw err;
  }
}

export async function writeJsonStore(filename, data) {
  const dataDir = getDataDir();
  await ensureDir(dataDir);
  const cacheKey = `${dataDir}:${filename}`;
  const cloned = structuredClone(data);
  cachedJsonStores.set(cacheKey, cloned);
  const queueKey = path.join(dataDir, filename);
  const prev = writeQueues.get(queueKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      upsertJsonStoreRow(dataDir, filename, cloned);
      syncGuildStateRows(dataDir, filename, cloned);
    });
  writeQueues.set(queueKey, next);
  return next;
}

export async function flushPendingStorageWrites() {
  const entries = [...pendingBufferedWrites.values()];
  for (const item of entries) {
    if (item.timer) clearTimeout(item.timer);
    pendingBufferedWrites.delete(`${item.dataDir}:${item.filename}`);
    await item.flushFn();
  }
  await Promise.allSettled([...writeQueues.values(), ...guildDataSaveQueues.values(), stateSaveQueue, moduleDataSaveQueue]);
}

export function onStateSaved(listener) {
  if (typeof listener !== 'function') return () => {};
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function invalidateStorageCache() {
  for (const item of pendingBufferedWrites.values()) {
    if (item.timer) clearTimeout(item.timer);
  }
  pendingBufferedWrites.clear();
  cachedStates.clear();
  cachedJsonStores.clear();
  closeAllDatabases();
}

// --- Guild State (เก็บ ID ห้อง, หมวดหมู่, ยศ, Webhook, โมดูล) ---
function normalizeGuildState(loaded, guildId) {
  return {
    ...defaultState(guildId),
    ...(loaded || {}),
    guildId,
    modules: loaded?.modules || {},
    lockdown: { active: false, savedOverwrites: {}, ...(loaded?.lockdown || {}) },
  };
}

function readGuildState(root, guildId) {
  if (root?.guilds && typeof root.guilds === 'object') {
    if (root.guilds[guildId]) return root.guilds[guildId];
    const legacyGuildId = String(process.env.GUILD_ID || defaultGuildId);
    if (guildId === legacyGuildId && root.modules && !root.guildId) return root;
    return null;
  }
  const legacyGuildId = String(process.env.GUILD_ID || defaultGuildId);
  return guildId === legacyGuildId ? root : null;
}

export function ensureGuildBucket(root, guildId, factory) {
  if (!root[guildId]) {
    root[guildId] = factory();
  }
  return root[guildId];
}

export async function getReadOnlyState(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  const dataDir = getDataDir();
  const cacheKey = `${dataDir}:${guildId}`;
  if (cachedStates.has(cacheKey)) return cachedStates.get(cacheKey);
  const root = await readJsonStore('state.json', { schemaVersion: 2, guilds: {} });
  const normalized = normalizeGuildState(readGuildState(root, guildId), guildId);
  cachedStates.set(cacheKey, normalized);
  return normalized;
}

export async function loadState(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  const dataDir = getDataDir();
  const cacheKey = `${dataDir}:${guildId}`;
  if (cachedStates.has(cacheKey)) return structuredClone(cachedStates.get(cacheKey));
  const root = await readJsonStore('state.json', { schemaVersion: 2, guilds: {} });
  const normalized = normalizeGuildState(readGuildState(root, guildId), guildId);
  cachedStates.set(cacheKey, normalized);
  return structuredClone(normalized);
}

export async function saveState(state, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue || state?.guildId);
  const dataDir = getDataDir();
  const next = stateSaveQueue.catch(() => {}).then(async () => {
    const root = await readJsonStore('state.json', { schemaVersion: 2, guilds: {} });
    const guilds = root?.guilds && typeof root.guilds === 'object' ? { ...root.guilds } : {};
    if (!root?.guilds && root && typeof root === 'object' && root.modules) {
      const legacyGuildId = String(process.env.GUILD_ID || defaultGuildId);
      guilds[legacyGuildId] = normalizeGuildState(root, legacyGuildId);
    }
    guilds[guildId] = normalizeGuildState(state, guildId);
    const persisted = {
      schemaVersion: 2,
      guilds,
      guildConfigs: root?.guildConfigs || {},
    };
    await writeJsonStore('state.json', persisted);
    const cacheKey = `${dataDir}:${guildId}`;
    cachedStates.set(cacheKey, guilds[guildId]);
    for (const listener of stateListeners) {
      try {
        listener(structuredClone(guilds[guildId]), guildId);
      } catch {
        // ignore listener failures
      }
    }
  });
  stateSaveQueue = next;
  return next;
}

// --- Role Save System ---
export async function loadSavedRoles() {
  return readJsonStore('saved-roles.json', {});
}

export async function saveUserRoles(guildId, userId, roleIds, username) {
  const all = await loadSavedRoles();
  if (!all[guildId]) all[guildId] = {};
  all[guildId][userId] = {
    username,
    roleIds,
    savedAt: new Date().toISOString(),
  };
  await writeJsonStore('saved-roles.json', all);
  return all[guildId][userId];
}

export async function getUserSavedRoles(guildId, userId) {
  const all = await loadSavedRoles();
  return all[guildId]?.[userId] || null;
}

// --- Invite Tracker ---
export async function loadInviteStats() {
  return readJsonStore('invites.json', {});
}

export async function recordInviteJoin(guildId, inviterId, memberId) {
  const all = await loadInviteStats();
  if (!all[guildId]) all[guildId] = { counts: {}, invitedBy: {} };

  if (inviterId) {
    all[guildId].counts[inviterId] = (all[guildId].counts[inviterId] || 0) + 1;
    all[guildId].invitedBy[memberId] = inviterId;
  }
  await writeJsonStore('invites.json', all);
  return all[guildId].counts[inviterId] || 0;
}

export async function getInviteCount(guildId, userId) {
  const all = await loadInviteStats();
  return all[guildId]?.counts?.[userId] || 0;
}

export async function getInviterOf(guildId, memberId) {
  const all = await loadInviteStats();
  return all[guildId]?.invitedBy?.[memberId] || null;
}

export async function getTopInviters(guildId, limit = 10) {
  const all = await loadInviteStats();
  const counts = all[guildId]?.counts || {};
  return Object.entries(counts)
    .map(([userId, count]) => ({ userId, count: Number(count) || 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

// --- Interactive Module Runtime Data (Polls, Suggestions, Giveaways, Audit Logs) ---
export async function loadModuleData() {
  const loaded = await readJsonStore('modules-data.json', defaultModuleData());
  return {
    polls: loaded?.polls || {},
    suggestions: loaded?.suggestions || {},
    giveaways: loaded?.giveaways || {},
    auditLogs: Array.isArray(loaded?.auditLogs) ? loaded.auditLogs : [],
  };
}

export async function saveModuleData(data) {
  const next = moduleDataSaveQueue.catch(() => {}).then(() => writeJsonStore('modules-data.json', data));
  moduleDataSaveQueue = next;
  await next;
}

async function mutateModuleData(mutator) {
  const next = moduleDataSaveQueue.catch(() => {}).then(async () => {
    const data = await loadModuleData();
    const result = await mutator(data);
    await writeJsonStore('modules-data.json', data);
    return result;
  });
  moduleDataSaveQueue = next;
  return next;
}

export async function appendAuditLog(entry) {
  const guildId = resolveGuildId(entry?.guildId);
  return mutateModuleData((data) => {
    data.auditLogs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      ...entry,
      guildId,
    });
    data.auditLogs = data.auditLogs.slice(0, 1000);
    return data.auditLogs[0];
  });
}

export async function getRecentAuditLogs(limit = 20, guildIdValue) {
  const data = await loadModuleData();
  const guildId = resolveGuildId(guildIdValue);
  return data.auditLogs.filter((entry) => String(entry.guildId || process.env.GUILD_ID || defaultGuildId) === guildId).slice(0, limit);
}

export async function savePollRecord(messageId, record) {
  return mutateModuleData((data) => {
    data.polls[messageId] = { ...record, guildId: resolveGuildId(record?.guildId) };
    return data.polls[messageId];
  });
}

export async function getPollRecord(messageId) {
  const data = await loadModuleData();
  return data.polls[messageId] || null;
}

export async function saveSuggestionRecord(messageId, record) {
  return mutateModuleData((data) => {
    data.suggestions[messageId] = { ...record, guildId: resolveGuildId(record?.guildId) };
    return data.suggestions[messageId];
  });
}

export async function getSuggestionRecord(messageId) {
  const data = await loadModuleData();
  return data.suggestions[messageId] || null;
}

export async function saveGiveawayRecord(messageId, record) {
  return mutateModuleData((data) => {
    data.giveaways[messageId] = { ...record, guildId: resolveGuildId(record?.guildId) };
    return data.giveaways[messageId];
  });
}

export async function getGiveawayRecord(messageId) {
  const data = await loadModuleData();
  return data.giveaways[messageId] || null;
}

export async function getActiveGiveaways() {
  const data = await loadModuleData();
  return Object.values(data.giveaways).filter((g) => g && !g.ended);
}

// --- Domain Data Stores for Extended Modules ---
export async function loadEconomyData() {
  return readJsonStore('economy.json', {});
}
export async function saveEconomyData(data, guildId) {
  return saveGuildScopedData('economy.json', data, guildId);
}

export async function loadCommunityData() {
  return readJsonStore('community.json', {});
}
export async function saveCommunityData(data, guildId) {
  return saveGuildScopedData('community.json', data, guildId);
}

export async function loadGangData() {
  return readJsonStore('gangs.json', {});
}
export async function saveGangData(data, guildId) {
  return saveGuildScopedData('gangs.json', data, guildId);
}

export async function loadModerationData() {
  return readJsonStore('moderation.json', {});
}
export async function saveModerationData(data, guildId) {
  return saveGuildScopedData('moderation.json', data, guildId);
}

export async function loadAutomationData() {
  return readJsonStore('automation.json', {});
}
export async function saveAutomationData(data, guildId) {
  return saveGuildScopedData('automation.json', data, guildId);
}
export function saveAutomationDataBuffered(data, guildId, delayMs = 1500) {
  return scheduleGuildScopedBufferedSave('automation.json', data, guildId, delayMs);
}
export function saveCommunityDataBuffered(data, guildId, delayMs = 1500) {
  return scheduleGuildScopedBufferedSave('community.json', data, guildId, delayMs);
}

function scheduleGuildScopedBufferedSave(filename, data, guildIdValue, delayMs = 1500) {
  const dataDir = getDataDir();
  const cacheKey = `${dataDir}:${filename}`;
  const current = cachedJsonStores.get(cacheKey) || {};
  const merged = { ...current };
  const preferredGuildId = guildIdValue ? String(guildIdValue) : resolveGuildId();
  for (const key of Object.keys(data || {})) {
    if (key === preferredGuildId || JSON.stringify(current?.[key]) !== JSON.stringify(data[key])) {
      merged[key] = structuredClone(data[key]);
    }
  }
  cachedJsonStores.set(cacheKey, merged);

  const existing = pendingBufferedWrites.get(cacheKey);
  if (existing?.timer) clearTimeout(existing.timer);
  const flushFn = async () => {
    const latestCached = cachedJsonStores.get(cacheKey) || merged;
    await saveGuildScopedData(filename, latestCached, preferredGuildId);
  };
  const timer = setTimeout(() => {
    pendingBufferedWrites.delete(cacheKey);
    void flushFn().catch(() => {});
  }, delayMs);
  timer.unref?.();
  pendingBufferedWrites.set(cacheKey, { dataDir, filename, flushFn, timer });
}

async function saveGuildScopedData(filename, data, guildIdValue) {
  const previous = guildDataSaveQueues.get(filename) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const latest = await readJsonStore(filename, {});
    const merged = { ...latest };
    const preferredGuildId = guildIdValue ? String(guildIdValue) : resolveGuildId();
    const keys = new Set([
      ...Object.keys(latest || {}),
      ...Object.keys(data || {}),
    ]);
    for (const key of keys) {
      if (!Object.hasOwn(data || {}, key)) continue;
      const changed = JSON.stringify(latest?.[key]) !== JSON.stringify(data[key]);
      if (changed || key === preferredGuildId) merged[key] = structuredClone(data[key]);
    }
    await writeJsonStore(filename, merged);
  });
  guildDataSaveQueues.set(filename, next);
  return next;
}

// --- Backup Snapshots & Retention Cleanup ---
const STORE_FILES = [
  'state.json',
  'saved-roles.json',
  'invites.json',
  'modules-data.json',
  'economy.json',
  'community.json',
  'gangs.json',
  'moderation.json',
  'automation.json',
];

export async function createBackupSnapshot(actorTag = 'System', maxKeep = 15) {
  await flushPendingStorageWrites();
  const dataDir = getDataDir();
  const backupDir = path.join(dataDir, 'backups');
  await ensureDir(backupDir);

  const files = {};
  for (const fname of STORE_FILES) {
    const row = getJsonStoreRow(dataDir, fname);
    if (row) {
      files[fname] = parseJsonSafe(row.payloadJson, {});
      continue;
    }
    try {
      const raw = await fs.readFile(path.join(dataDir, fname), 'utf8');
      const parsed = parseJsonSafe(raw, {});
      files[fname] = parsed;
      upsertJsonStoreRow(dataDir, fname, parsed);
      syncGuildStateRows(dataDir, fname, parsed);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  if (!files['state.json']) {
    files['state.json'] = { schemaVersion: 2, guilds: {} };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `snapshot-${stamp}.json`;
  const snapshot = {
    createdAt: new Date().toISOString(),
    createdBy: actorTag,
    version: '2.3.0',
    fileCount: Object.keys(files).length,
    files,
  };
  const snapshotJson = JSON.stringify(snapshot, null, 2);
  await fs.writeFile(path.join(backupDir, filename), snapshotJson, 'utf8');
  upsertSnapshotRecord(dataDir, {
    filename,
    createdAt: snapshot.createdAt,
    createdBy: String(actorTag),
    fileCount: snapshot.fileCount,
    sizeBytes: Buffer.byteLength(snapshotJson, 'utf8'),
    payloadJson: snapshotJson,
  });

  const keepLimit = Math.max(1, Number(maxKeep) || 15);
  const existingDisk = (await fs.readdir(backupDir))
    .filter((f) => f.startsWith('snapshot-') && f.endsWith('.json'));
  const existingDb = listSnapshotRecords(dataDir).map((r) => r.filename);
  const allOrdered = [...new Set([...existingDisk, ...existingDb])].sort().reverse();

  for (const stale of allOrdered.slice(keepLimit)) {
    await fs.unlink(path.join(backupDir, stale)).catch(() => {});
    deleteSnapshotRecord(dataDir, stale);
  }

  return { filename, createdAt: snapshot.createdAt, fileCount: snapshot.fileCount };
}

export async function listBackupSnapshots() {
  const dataDir = getDataDir();
  const backupDir = path.join(dataDir, 'backups');
  const byName = new Map();

  for (const row of listSnapshotRecords(dataDir)) {
    byName.set(row.filename, row);
  }

  try {
    const entries = await fs.readdir(backupDir);
    for (const fname of entries.filter((f) => f.startsWith('snapshot-') && f.endsWith('.json'))) {
      const stat = await fs.stat(path.join(backupDir, fname)).catch(() => null);
      if (stat) {
        byName.set(fname, {
          filename: fname,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  return [...byName.values()].sort((a, b) => b.filename.localeCompare(a.filename));
}

export async function restoreBackupSnapshot(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName.startsWith('snapshot-') || !safeName.endsWith('.json')) {
    throw new Error('ชื่อไฟล์สำรองไม่ถูกต้อง');
  }
  const dataDir = getDataDir();
  const fullPath = path.join(dataDir, 'backups', safeName);
  let raw = '';
  try {
    raw = await fs.readFile(fullPath, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const dbRow = getSnapshotRecord(dataDir, safeName);
    if (!dbRow) throw err;
    raw = dbRow.payload_json;
  }
  const snapshot = parseJsonSafe(raw, null);
  if (!snapshot?.files || typeof snapshot.files !== 'object') {
    throw new Error('โครงสร้างไฟล์สำรองไม่ถูกต้อง');
  }

  const restored = [];
  for (const [fname, content] of Object.entries(snapshot.files)) {
    if (!STORE_FILES.includes(fname)) continue;
    await writeJsonStore(fname, content);
    restored.push(fname);
  }
  cachedStates.clear();
  return { filename: safeName, restored };
}

export function recordOpenSourceDelivery(entry) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(entry?.guildId);
  return insertOpenSourceDelivery(dataDir, {
    guildId,
    userId: entry?.userId || '',
    moduleId: entry?.moduleId || '',
    developerCredit: entry?.developerCredit || 'Yume Network',
    status: entry?.status || 'sent',
    detail: entry?.detail || '',
  });
}

export function getOpenSourceDeliveries(limit = 20, guildIdValue) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(guildIdValue);
  return listOpenSourceDeliveries(dataDir, guildId, limit);
}

export function loadMaintenanceStatus(guildIdValue) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(guildIdValue);
  return (
    getMaintenanceRow(dataDir, guildId) || {
      guildId,
      mode: 'normal',
      title: '',
      message: '',
      version: '',
      blockCommands: false,
      updatedBy: '',
      updatedAt: null,
    }
  );
}

export function saveMaintenanceStatus(record, guildIdValue) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(guildIdValue || record?.guildId);
  const next = {
    guildId,
    mode: String(record?.mode || 'normal'),
    title: String(record?.title || ''),
    message: String(record?.message || ''),
    version: String(record?.version || ''),
    blockCommands: Boolean(record?.blockCommands),
    updatedBy: String(record?.updatedBy || 'System'),
    updatedAt: new Date().toISOString(),
  };
  upsertMaintenanceRow(dataDir, guildId, next);
  return next;
}

export function saveTrackedChannel(entry, guildIdValue) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(guildIdValue || entry?.guildId);
  return upsertTrackedChannel(dataDir, { ...entry, guildId });
}

export function getTrackedChannelInfo(channelId) {
  return getTrackedChannel(getDataDir(), channelId);
}

export function listTrackedChannelsForGuild(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listTrackedChannels(getDataDir(), guildId);
}

export function removeTrackedChannel(channelId) {
  return deleteTrackedChannel(getDataDir(), channelId);
}

export function isBotCreatedChannel(guildIdValue, channelId) {
  const guildId = resolveGuildId(guildIdValue);
  return isBotCreatedChannelRow(getDataDir(), guildId, channelId);
}

export function saveTrackedRole(entry, guildIdValue) {
  const dataDir = getDataDir();
  const guildId = resolveGuildId(guildIdValue || entry?.guildId);
  return upsertTrackedRole(dataDir, { ...entry, guildId });
}

export function getTrackedRoleInfo(roleId) {
  return getTrackedRole(getDataDir(), roleId);
}

export function listTrackedRolesForGuild(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listTrackedRoles(getDataDir(), guildId);
}

export function removeTrackedRole(roleId) {
  return deleteTrackedRole(getDataDir(), roleId);
}

export function isBotCreatedRole(guildIdValue, roleId) {
  const guildId = resolveGuildId(guildIdValue);
  return isBotCreatedRoleRow(getDataDir(), guildId, roleId);
}

export function appendSystemUpdate(entry) {
  return insertSystemUpdate(getDataDir(), entry);
}

export function getRecentSystemUpdates(limit = 30) {
  return listSystemUpdates(getDataDir(), limit);
}

export function loadRegistrySnapshot() {
  return getSystemRegistrySnapshot(getDataDir());
}

export function saveRegistrySnapshot(snapshot) {
  return upsertSystemRegistrySnapshot(getDataDir(), snapshot);
}

export function saveMusicPlaylist(entry, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue || entry?.guildId);
  return upsertMusicPlaylist(getDataDir(), { ...entry, guildId });
}

export function findMusicPlaylist(name, ownerId = '', guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return getMusicPlaylistByName(getDataDir(), guildId, ownerId, name);
}

export function getMusicPlaylists(ownerId = null, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listMusicPlaylists(getDataDir(), guildId, ownerId);
}

export function removeMusicPlaylist(name, ownerId = null, allowSharedOverride = false, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return deleteMusicPlaylist(getDataDir(), guildId, name, ownerId, allowSharedOverride);
}

export function recordMusicPlay(track, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return incrementMusicPlayStat(getDataDir(), guildId, track);
}

export function getTopMusicStats(limit = 10, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listTopMusicStats(getDataDir(), guildId, limit);
}

export function saveCustomRadioStation(station, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return upsertMusicRadioStation(getDataDir(), guildId, station);
}

export function getCustomRadioStations(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listMusicRadioStations(getDataDir(), guildId);
}

export function removeCustomRadioStation(stationKey, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return deleteMusicRadioStation(getDataDir(), guildId, stationKey);
}

export function appendSecurityEvent(entry, guildIdValue) {
  const guildId = entry?.guildId === 'global' ? 'global' : resolveGuildId(guildIdValue || entry?.guildId);
  return insertSecurityEvent(getDataDir(), { ...entry, guildId });
}

export function getRecentSecurityEvents(limit = 40, guildIdValue = null) {
  const guildId = guildIdValue === null ? null : resolveGuildId(guildIdValue);
  return listSecurityEvents(getDataDir(), guildId, limit);
}

export function saveSecuritySnapshot(snapshotObj, capturedBy = 'System', guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return upsertSecuritySnapshot(getDataDir(), guildId, snapshotObj, capturedBy);
}

export function loadSecuritySnapshot(guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return getSecuritySnapshot(getDataDir(), guildId);
}

export async function pruneExpiredModuleData(retentionDays = 30, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  const legacyGuildId = String(process.env.GUILD_ID || defaultGuildId);
  const cutoffMs = Date.now() - Math.max(1, retentionDays) * 86_400_000;
  const data = await loadModuleData();
  let removedPolls = 0;
  let removedSuggestions = 0;
  let removedGiveaways = 0;

  for (const [id, p] of Object.entries(data.polls)) {
    const ts = Date.parse(p?.closedAt || p?.createdAt || '');
    if (String(p?.guildId || legacyGuildId) === guildId && p?.closed && Number.isFinite(ts) && ts < cutoffMs) {
      delete data.polls[id];
      removedPolls += 1;
    }
  }
  for (const [id, s] of Object.entries(data.suggestions)) {
    const ts = Date.parse(s?.reviewedAt || s?.createdAt || '');
    if (String(s?.guildId || legacyGuildId) === guildId && s?.status !== 'pending' && Number.isFinite(ts) && ts < cutoffMs) {
      delete data.suggestions[id];
      removedSuggestions += 1;
    }
  }
  for (const [id, g] of Object.entries(data.giveaways)) {
    const ts = Date.parse(g?.endedAt || g?.endsAt || '');
    if (String(g?.guildId || legacyGuildId) === guildId && g?.ended && Number.isFinite(ts) && ts < cutoffMs) {
      delete data.giveaways[id];
      removedGiveaways += 1;
    }
  }

  const beforeAudit = data.auditLogs.length;
  data.auditLogs = data.auditLogs.filter((entry) => {
    const ts = Date.parse(entry?.ts || '');
    return !Number.isFinite(ts) || ts >= cutoffMs;
  });
  const removedAudit = beforeAudit - data.auditLogs.length;

  await saveModuleData(data);
  return { removedPolls, removedSuggestions, removedGiveaways, removedAudit };
}

export function getTrackedSystemMessage(channelId, systemKey, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return getChannelSystemMessage(getDataDir(), guildId, channelId, systemKey);
}

export function upsertTrackedSystemMessage(entry, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue || entry?.guildId);
  return upsertChannelSystemMessage(getDataDir(), { ...entry, guildId });
}

export function deleteTrackedSystemMessage(channelId, systemKey, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return deleteChannelSystemMessage(getDataDir(), guildId, channelId, systemKey);
}

export function listTrackedSystemMessages(filters = {}, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return listChannelSystemMessages(getDataDir(), guildId, filters);
}

export function clearTrackedSystemMessages(systemKey, guildIdValue) {
  const guildId = resolveGuildId(guildIdValue);
  return deleteChannelSystemMessagesBySystem(getDataDir(), guildId, systemKey);
}
