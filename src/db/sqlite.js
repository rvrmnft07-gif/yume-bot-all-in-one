import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbConnections = new Map();

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS json_stores (
      store_name TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS guild_states (
      guild_id TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshot_records (
      filename TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      file_count INTEGER NOT NULL,
      size_bytes INTEGER NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS opensource_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      module_id TEXT NOT NULL,
      developer_credit TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      delivered_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maintenance_status (
      guild_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      version TEXT NOT NULL,
      block_commands INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dashboard_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',
      discord_id TEXT,
      discord_tag TEXT NOT NULL DEFAULT '',
      google_sub TEXT,
      avatar_url TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_users_username ON dashboard_users(lower(username));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_users_discord ON dashboard_users(discord_id) WHERE discord_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_users_google ON dashboard_users(google_sub) WHERE google_sub IS NOT NULL;

    CREATE TABLE IF NOT EXISTS dashboard_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      module_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      version TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_registry_snapshot (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      snapshot_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tracked_channels (
      channel_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      channel_type INTEGER NOT NULL DEFAULT 0,
      parent_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'owner',
      creator_id TEXT NOT NULL DEFAULT '',
      module_tag TEXT NOT NULL DEFAULT '',
      protected INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tracked_channels_guild ON tracked_channels(guild_id);

    CREATE TABLE IF NOT EXISTS tracked_roles (
      role_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'owner',
      creator_id TEXT NOT NULL DEFAULT '',
      module_tag TEXT NOT NULL DEFAULT '',
      protected INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tracked_roles_guild ON tracked_roles(guild_id);

    CREATE TABLE IF NOT EXISTS music_playlists (
      id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      is_guild_shared INTEGER NOT NULL DEFAULT 0,
      tracks_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_music_playlists_guild ON music_playlists(guild_id, owner_id);

    CREATE TABLE IF NOT EXISTS music_play_stats (
      guild_id TEXT NOT NULL,
      track_key TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      last_requested_by TEXT NOT NULL DEFAULT '',
      play_count INTEGER NOT NULL DEFAULT 1,
      last_played_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, track_key)
    );
    CREATE INDEX IF NOT EXISTS idx_music_stats_rank ON music_play_stats(guild_id, play_count DESC);

    CREATE TABLE IF NOT EXISTS music_radio_stations (
      guild_id TEXT NOT NULL,
      station_key TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, station_key)
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warn',
      actor_id TEXT NOT NULL DEFAULT '',
      actor_tag TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      action_taken TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_workers (
      worker_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      preset_id TEXT NOT NULL DEFAULT 'custom',
      token_enc TEXT NOT NULL DEFAULT '',
      bot_id TEXT NOT NULL DEFAULT '',
      bot_tag TEXT NOT NULL DEFAULT '',
      allowed_modules_json TEXT NOT NULL DEFAULT '[]',
      auto_offload INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_security_events_guild ON security_events(guild_id, id DESC);

    CREATE TABLE IF NOT EXISTS security_snapshots (
      guild_id TEXT PRIMARY KEY,
      snapshot_json TEXT NOT NULL,
      captured_by TEXT NOT NULL DEFAULT '',
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channel_system_messages (
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      system_key TEXT NOT NULL,
      category_id TEXT NOT NULL DEFAULT '',
      message_id TEXT NOT NULL,
      bot_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'panel',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_id, system_key)
    );
    CREATE INDEX IF NOT EXISTS idx_channel_sys_msgs_cat ON channel_system_messages(guild_id, category_id, system_key);
    CREATE INDEX IF NOT EXISTS idx_channel_sys_msgs_sys ON channel_system_messages(guild_id, system_key);
  `);
}

export function getDatabase(dataDir) {
  const resolvedDir = path.resolve(dataDir);
  const dbPath = path.join(resolvedDir, 'yume.db');
  const existing = dbConnections.get(dbPath);
  if (existing) return existing;

  fs.mkdirSync(resolvedDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  initSchema(db);
  dbConnections.set(dbPath, db);
  return db;
}

export function closeAllDatabases() {
  for (const [dbPath, db] of dbConnections.entries()) {
    try {
      db.close();
    } catch {
      // Ignore close errors during cleanup or test teardown.
    }
    dbConnections.delete(dbPath);
  }
}

export function getJsonStoreRow(dataDir, storeName) {
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT payload_json, updated_at FROM json_stores WHERE store_name = ?')
    .get(String(storeName));
  return row ? { payloadJson: row.payload_json, updatedAt: row.updated_at } : null;
}

export function upsertJsonStoreRow(dataDir, storeName, payload) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const payloadJson = JSON.stringify(payload);
  db.prepare(`
    INSERT INTO json_stores (store_name, payload_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(store_name) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `).run(String(storeName), payloadJson, now);
}

export function upsertGuildStateRow(dataDir, guildId, stateObj) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO guild_states (guild_id, state_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      state_json = excluded.state_json,
      updated_at = excluded.updated_at
  `).run(String(guildId), JSON.stringify(stateObj), now);
}

export function listGuildStateRows(dataDir) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT guild_id, state_json, updated_at FROM guild_states ORDER BY guild_id ASC')
    .all()
    .map((row) => {
      let stateObj = null;
      try {
        stateObj = JSON.parse(row.state_json || '{}');
      } catch {
        stateObj = null;
      }
      return {
        guildId: row.guild_id,
        stateObj,
        updatedAt: row.updated_at,
      };
    })
    .filter((entry) => entry.stateObj && typeof entry.stateObj === 'object');
}

export function upsertSnapshotRecord(dataDir, { filename, createdAt, createdBy, fileCount, sizeBytes, payloadJson }) {
  const db = getDatabase(dataDir);
  db.prepare(`
    INSERT INTO snapshot_records (filename, created_at, created_by, file_count, size_bytes, payload_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(filename) DO UPDATE SET
      created_at = excluded.created_at,
      created_by = excluded.created_by,
      file_count = excluded.file_count,
      size_bytes = excluded.size_bytes,
      payload_json = excluded.payload_json
  `).run(filename, createdAt, createdBy, fileCount, sizeBytes, payloadJson);
}

export function getSnapshotRecord(dataDir, filename) {
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT filename, created_at, created_by, file_count, size_bytes, payload_json FROM snapshot_records WHERE filename = ?')
    .get(String(filename));
  return row ? { ...row } : null;
}

export function listSnapshotRecords(dataDir) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT filename, created_at, created_by, file_count, size_bytes FROM snapshot_records ORDER BY filename DESC')
    .all()
    .map((row) => ({
      filename: row.filename,
      sizeBytes: Number(row.size_bytes) || 0,
      modifiedAt: row.created_at,
      createdBy: row.created_by,
      fileCount: Number(row.file_count) || 0,
    }));
}

export function deleteSnapshotRecord(dataDir, filename) {
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM snapshot_records WHERE filename = ?').run(String(filename));
}

export function insertOpenSourceDelivery(dataDir, { guildId, userId, moduleId, developerCredit, status, detail = '' }) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const res = db
    .prepare(`
      INSERT INTO opensource_deliveries (guild_id, user_id, module_id, developer_credit, status, detail, delivered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(String(guildId), String(userId), String(moduleId), String(developerCredit), String(status), String(detail), now);
  return { id: Number(res.lastInsertRowid), deliveredAt: now };
}

export function listOpenSourceDeliveries(dataDir, guildId, limit = 20) {
  const db = getDatabase(dataDir);
  return db
    .prepare(`
      SELECT id, guild_id, user_id, module_id, developer_credit, status, detail, delivered_at
      FROM opensource_deliveries
      WHERE guild_id = ?
      ORDER BY id DESC
      LIMIT ?
    `)
    .all(String(guildId), Math.max(1, Math.min(100, Number(limit) || 20)))
    .map((row) => ({
      id: Number(row.id),
      guildId: row.guild_id,
      userId: row.user_id,
      moduleId: row.module_id,
      developerCredit: row.developer_credit,
      status: row.status,
      detail: row.detail,
      deliveredAt: row.delivered_at,
    }));
}

export function getMaintenanceRow(dataDir, guildId) {
  const db = getDatabase(dataDir);
  const row = db
    .prepare(`
      SELECT guild_id, mode, title, message, version, block_commands, updated_by, updated_at
      FROM maintenance_status
      WHERE guild_id = ?
    `)
    .get(String(guildId));
  if (!row) return null;
  return {
    guildId: row.guild_id,
    mode: row.mode,
    title: row.title,
    message: row.message,
    version: row.version,
    blockCommands: Boolean(row.block_commands),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function upsertMaintenanceRow(dataDir, guildId, record) {
  const db = getDatabase(dataDir);
  db.prepare(`
    INSERT INTO maintenance_status (guild_id, mode, title, message, version, block_commands, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      mode = excluded.mode,
      title = excluded.title,
      message = excluded.message,
      version = excluded.version,
      block_commands = excluded.block_commands,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(
    String(guildId),
    String(record.mode || 'normal'),
    String(record.title || ''),
    String(record.message || ''),
    String(record.version || ''),
    record.blockCommands ? 1 : 0,
    String(record.updatedBy || 'System'),
    String(record.updatedAt || new Date().toISOString()),
  );
}

function mapDashboardUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    passwordHash: row.password_hash,
    discordId: row.discord_id || null,
    discordTag: row.discord_tag || '',
    googleSub: row.google_sub || null,
    avatarUrl: row.avatar_url || '',
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at || null,
  };
}

export function createDashboardUser(dataDir, user) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO dashboard_users (
      id, username, display_name, email, password_hash, discord_id, discord_tag,
      google_sub, avatar_url, role, status, created_at, updated_at, last_login_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(user.id),
    String(user.username),
    String(user.displayName || user.username),
    String(user.email || ''),
    String(user.passwordHash || ''),
    user.discordId ? String(user.discordId) : null,
    String(user.discordTag || ''),
    user.googleSub ? String(user.googleSub) : null,
    String(user.avatarUrl || ''),
    String(user.role || 'member'),
    String(user.status || 'pending'),
    String(user.createdAt || now),
    String(user.updatedAt || now),
    user.lastLoginAt || null,
  );
  return getDashboardUserById(dataDir, user.id);
}

export function getDashboardUserById(dataDir, id) {
  const db = getDatabase(dataDir);
  return mapDashboardUserRow(
    db.prepare('SELECT * FROM dashboard_users WHERE id = ?').get(String(id)),
  );
}

export function getDashboardUserByUsername(dataDir, username) {
  const db = getDatabase(dataDir);
  return mapDashboardUserRow(
    db.prepare('SELECT * FROM dashboard_users WHERE lower(username) = lower(?)').get(String(username || '').trim()),
  );
}

export function getDashboardUserByDiscordId(dataDir, discordId) {
  if (!discordId) return null;
  const db = getDatabase(dataDir);
  return mapDashboardUserRow(
    db.prepare('SELECT * FROM dashboard_users WHERE discord_id = ?').get(String(discordId)),
  );
}

export function getDashboardUserByGoogleSub(dataDir, googleSub) {
  if (!googleSub) return null;
  const db = getDatabase(dataDir);
  return mapDashboardUserRow(
    db.prepare('SELECT * FROM dashboard_users WHERE google_sub = ?').get(String(googleSub)),
  );
}

export function getDashboardUserByEmail(dataDir, email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  const db = getDatabase(dataDir);
  return mapDashboardUserRow(
    db.prepare('SELECT * FROM dashboard_users WHERE lower(email) = ?').get(clean),
  );
}

export function listDashboardUsers(dataDir) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM dashboard_users ORDER BY created_at ASC')
    .all()
    .map(mapDashboardUserRow);
}

export function updateDashboardUser(dataDir, id, patch) {
  const existing = getDashboardUserById(dataDir, id);
  if (!existing) return null;
  const db = getDatabase(dataDir);
  const next = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  db.prepare(`
    UPDATE dashboard_users SET
      username = ?,
      display_name = ?,
      email = ?,
      password_hash = ?,
      discord_id = ?,
      discord_tag = ?,
      google_sub = ?,
      avatar_url = ?,
      role = ?,
      status = ?,
      updated_at = ?,
      last_login_at = ?
    WHERE id = ?
  `).run(
    String(next.username),
    String(next.displayName),
    String(next.email || ''),
    String(next.passwordHash || ''),
    next.discordId ? String(next.discordId) : null,
    String(next.discordTag || ''),
    next.googleSub ? String(next.googleSub) : null,
    String(next.avatarUrl || ''),
    String(next.role || 'member'),
    String(next.status || 'pending'),
    next.updatedAt,
    next.lastLoginAt || null,
    String(id),
  );
  return getDashboardUserById(dataDir, id);
}

export function deleteDashboardUser(dataDir, id) {
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM dashboard_sessions WHERE user_id = ?').run(String(id));
  db.prepare('DELETE FROM dashboard_users WHERE id = ?').run(String(id));
}

export function upsertDashboardSession(dataDir, { tokenHash, userId, provider, expiresAt }) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO dashboard_sessions (token_hash, user_id, provider, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(token_hash) DO UPDATE SET
      user_id = excluded.user_id,
      provider = excluded.provider,
      expires_at = excluded.expires_at
  `).run(String(tokenHash), String(userId), String(provider || 'local'), Number(expiresAt), now);
}

export function getDashboardSessionByTokenHash(dataDir, tokenHash) {
  if (!tokenHash) return null;
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT token_hash, user_id, provider, expires_at, created_at FROM dashboard_sessions WHERE token_hash = ?')
    .get(String(tokenHash));
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    deleteDashboardSession(dataDir, tokenHash);
    return null;
  }
  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    provider: row.provider,
    expiresAt: Number(row.expires_at),
    createdAt: row.created_at,
  };
}

export function deleteDashboardSession(dataDir, tokenHash) {
  if (!tokenHash) return;
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM dashboard_sessions WHERE token_hash = ?').run(String(tokenHash));
}

export function deleteDashboardSessionsForUser(dataDir, userId) {
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM dashboard_sessions WHERE user_id = ?').run(String(userId));
}

export function deleteAllDashboardSessions(dataDir) {
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM dashboard_sessions').run();
}

export function pruneExpiredDashboardSessions(dataDir) {
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM dashboard_sessions WHERE expires_at <= ?').run(Date.now());
}

export function insertSystemUpdate(dataDir, { eventType, moduleId = '', title, detail = '', version = '' }) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const res = db
    .prepare(`
      INSERT INTO system_updates (event_type, module_id, title, detail, version, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(String(eventType), String(moduleId), String(title), String(detail), String(version), now);
  return { id: Number(res.lastInsertRowid), createdAt: now };
}

export function listSystemUpdates(dataDir, limit = 30) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT id, event_type, module_id, title, detail, version, created_at FROM system_updates ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, Number(limit) || 30)))
    .map((row) => ({
      id: Number(row.id),
      eventType: row.event_type,
      moduleId: row.module_id,
      title: row.title,
      detail: row.detail,
      version: row.version,
      createdAt: row.created_at,
    }));
}

export function getSystemRegistrySnapshot(dataDir) {
  const db = getDatabase(dataDir);
  const row = db.prepare('SELECT snapshot_json, updated_at FROM system_registry_snapshot WHERE id = 1').get();
  if (!row) return null;
  return {
    snapshot: JSON.parse(row.snapshot_json),
    updatedAt: row.updated_at,
  };
}

export function upsertSystemRegistrySnapshot(dataDir, snapshotObj) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO system_registry_snapshot (id, snapshot_json, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      snapshot_json = excluded.snapshot_json,
      updated_at = excluded.updated_at
  `).run(JSON.stringify(snapshotObj), now);
}

function mapTrackedChannelRow(row) {
  if (!row) return null;
  return {
    channelId: row.channel_id,
    guildId: row.guild_id,
    name: row.name,
    channelType: Number(row.channel_type),
    parentId: row.parent_id || '',
    source: row.source,
    creatorId: row.creator_id || '',
    moduleTag: row.module_tag || '',
    protected: Boolean(row.protected),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertTrackedChannel(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const isBot = entry.source === 'bot' && entry.protected === false;
  db.prepare(`
    INSERT INTO tracked_channels (
      channel_id, guild_id, name, channel_type, parent_id, source, creator_id, module_tag, protected, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET
      guild_id = excluded.guild_id,
      name = excluded.name,
      channel_type = excluded.channel_type,
      parent_id = excluded.parent_id,
      source = CASE WHEN tracked_channels.protected = 1 AND excluded.source = 'bot' THEN tracked_channels.source ELSE excluded.source END,
      creator_id = CASE WHEN tracked_channels.creator_id != '' THEN tracked_channels.creator_id ELSE excluded.creator_id END,
      module_tag = CASE WHEN excluded.module_tag != '' THEN excluded.module_tag ELSE tracked_channels.module_tag END,
      protected = CASE WHEN tracked_channels.protected = 1 AND excluded.source = 'bot' THEN 1 ELSE excluded.protected END,
      updated_at = excluded.updated_at
  `).run(
    String(entry.channelId),
    String(entry.guildId),
    String(entry.name || ''),
    Number(entry.channelType ?? 0),
    String(entry.parentId || ''),
    String(entry.source || 'owner'),
    String(entry.creatorId || ''),
    String(entry.moduleTag || ''),
    isBot ? 0 : 1,
    String(entry.createdAt || now),
    now,
  );
  return getTrackedChannel(dataDir, entry.channelId);
}

export function getTrackedChannel(dataDir, channelId) {
  if (!channelId) return null;
  const db = getDatabase(dataDir);
  return mapTrackedChannelRow(
    db.prepare('SELECT * FROM tracked_channels WHERE channel_id = ?').get(String(channelId)),
  );
}

export function listTrackedChannels(dataDir, guildId) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM tracked_channels WHERE guild_id = ? ORDER BY name ASC')
    .all(String(guildId))
    .map(mapTrackedChannelRow);
}

export function deleteTrackedChannel(dataDir, channelId) {
  if (!channelId) return;
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM tracked_channels WHERE channel_id = ?').run(String(channelId));
}

export function isBotCreatedChannelRow(dataDir, guildId, channelId) {
  if (!guildId || !channelId) return false;
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT source, protected FROM tracked_channels WHERE channel_id = ? AND guild_id = ?')
    .get(String(channelId), String(guildId));
  return Boolean(row && row.source === 'bot' && Number(row.protected) === 0);
}

function mapTrackedRoleRow(row) {
  if (!row) return null;
  return {
    roleId: row.role_id,
    guildId: row.guild_id,
    name: row.name,
    color: Number(row.color ?? 0),
    position: Number(row.position ?? 0),
    source: row.source,
    creatorId: row.creator_id || '',
    moduleTag: row.module_tag || '',
    protected: Boolean(row.protected),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * บันทึกหรืออัปเดตสถานะยศที่ติดตามใน SQLite (รักษา protected = 1 ไม่ให้ถูกทับเป็น bot)
 */
export function upsertTrackedRole(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const isBot = entry.source === 'bot' && entry.protected === false;
  db.prepare(`
    INSERT INTO tracked_roles (
      role_id, guild_id, name, color, position, source, creator_id, module_tag, protected, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(role_id) DO UPDATE SET
      guild_id = excluded.guild_id,
      name = excluded.name,
      color = excluded.color,
      position = excluded.position,
      source = CASE WHEN tracked_roles.protected = 1 AND excluded.source = 'bot' THEN tracked_roles.source ELSE excluded.source END,
      creator_id = CASE WHEN tracked_roles.creator_id != '' THEN tracked_roles.creator_id ELSE excluded.creator_id END,
      module_tag = CASE WHEN excluded.module_tag != '' THEN excluded.module_tag ELSE tracked_roles.module_tag END,
      protected = CASE WHEN tracked_roles.protected = 1 AND excluded.source = 'bot' THEN 1 ELSE excluded.protected END,
      updated_at = excluded.updated_at
  `).run(
    String(entry.roleId),
    String(entry.guildId),
    String(entry.name || ''),
    Number(entry.color ?? 0),
    Number(entry.position ?? 0),
    String(entry.source || 'owner'),
    String(entry.creatorId || ''),
    String(entry.moduleTag || ''),
    isBot ? 0 : 1,
    String(entry.createdAt || now),
    now,
  );
  return getTrackedRole(dataDir, entry.roleId);
}

export function getTrackedRole(dataDir, roleId) {
  if (!roleId) return null;
  const db = getDatabase(dataDir);
  return mapTrackedRoleRow(
    db.prepare('SELECT * FROM tracked_roles WHERE role_id = ?').get(String(roleId)),
  );
}

export function listTrackedRoles(dataDir, guildId) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM tracked_roles WHERE guild_id = ? ORDER BY position DESC, name ASC')
    .all(String(guildId))
    .map(mapTrackedRoleRow);
}

export function deleteTrackedRole(dataDir, roleId) {
  if (!roleId) return;
  const db = getDatabase(dataDir);
  db.prepare('DELETE FROM tracked_roles WHERE role_id = ?').run(String(roleId));
}

export function isBotCreatedRoleRow(dataDir, guildId, roleId) {
  if (!guildId || !roleId) return false;
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT source, protected FROM tracked_roles WHERE role_id = ? AND guild_id = ?')
    .get(String(roleId), String(guildId));
  return Boolean(row && row.source === 'bot' && Number(row.protected) === 0);
}

// --- Music Playlists, Play Stats & Custom Radio Stations ---
function mapPlaylistRow(row) {
  if (!row) return null;
  let tracks = [];
  try {
    tracks = JSON.parse(row.tracks_json || '[]');
  } catch {
    tracks = [];
  }
  return {
    id: row.id,
    guildId: row.guild_id,
    ownerId: row.owner_id,
    name: row.name,
    isGuildShared: Boolean(row.is_guild_shared),
    tracks: Array.isArray(tracks) ? tracks : [],
    updatedAt: row.updated_at,
  };
}

export function upsertMusicPlaylist(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const id = String(entry.id || `${entry.guildId}:${entry.isGuildShared ? 'guild' : entry.ownerId}:${String(entry.name || '').toLowerCase()}`);
  db.prepare(`
    INSERT INTO music_playlists (id, guild_id, owner_id, name, is_guild_shared, tracks_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      is_guild_shared = excluded.is_guild_shared,
      tracks_json = excluded.tracks_json,
      updated_at = excluded.updated_at
  `).run(
    id,
    String(entry.guildId),
    String(entry.ownerId || ''),
    String(entry.name || 'My Playlist').slice(0, 80),
    entry.isGuildShared ? 1 : 0,
    JSON.stringify(Array.isArray(entry.tracks) ? entry.tracks.slice(0, 150) : []),
    now,
  );
  return mapPlaylistRow(db.prepare('SELECT * FROM music_playlists WHERE id = ?').get(id));
}

export function getMusicPlaylistByName(dataDir, guildId, ownerId, name) {
  const db = getDatabase(dataDir);
  const cleanName = String(name || '').trim().toLowerCase();
  if (!cleanName) return null;
  const row = db
    .prepare(`
      SELECT * FROM music_playlists
      WHERE guild_id = ? AND lower(name) = ? AND (owner_id = ? OR is_guild_shared = 1)
      ORDER BY CASE WHEN owner_id = ? THEN 0 ELSE 1 END
      LIMIT 1
    `)
    .get(String(guildId), cleanName, String(ownerId || ''), String(ownerId || ''));
  return mapPlaylistRow(row);
}

export function listMusicPlaylists(dataDir, guildId, ownerId = null) {
  const db = getDatabase(dataDir);
  if (ownerId) {
    return db
      .prepare('SELECT * FROM music_playlists WHERE guild_id = ? AND (owner_id = ? OR is_guild_shared = 1) ORDER BY updated_at DESC LIMIT 40')
      .all(String(guildId), String(ownerId))
      .map(mapPlaylistRow);
  }
  return db
    .prepare('SELECT * FROM music_playlists WHERE guild_id = ? ORDER BY updated_at DESC LIMIT 40')
    .all(String(guildId))
    .map(mapPlaylistRow);
}

export function deleteMusicPlaylist(dataDir, guildId, name, ownerId = null, allowSharedOverride = false) {
  const db = getDatabase(dataDir);
  const clean = String(name || '').trim().toLowerCase();
  if (!clean) return false;
  const row = db
    .prepare('SELECT * FROM music_playlists WHERE guild_id = ? AND lower(name) = ? LIMIT 1')
    .get(String(guildId), clean);
  if (!row) return false;
  if (ownerId && row.owner_id !== String(ownerId) && !allowSharedOverride) return false;
  db.prepare('DELETE FROM music_playlists WHERE id = ?').run(row.id);
  return true;
}

export function incrementMusicPlayStat(dataDir, guildId, track) {
  if (!guildId || !track) return null;
  const db = getDatabase(dataDir);
  const trackKey = String(track.url || track.title || '').trim().slice(0, 240);
  if (!trackKey) return null;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO music_play_stats (guild_id, track_key, title, artist, url, last_requested_by, play_count, last_played_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(guild_id, track_key) DO UPDATE SET
      title = excluded.title,
      artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE music_play_stats.artist END,
      url = CASE WHEN excluded.url != '' THEN excluded.url ELSE music_play_stats.url END,
      last_requested_by = excluded.last_requested_by,
      play_count = music_play_stats.play_count + 1,
      last_played_at = excluded.last_played_at
  `).run(
    String(guildId),
    trackKey,
    String(track.title || trackKey).slice(0, 160),
    String(track.artist || '').slice(0, 120),
    String(track.url || '').slice(0, 300),
    String(track.requestedBy || ''),
    now,
  );
  return db
    .prepare('SELECT * FROM music_play_stats WHERE guild_id = ? AND track_key = ?')
    .get(String(guildId), trackKey);
}

export function listTopMusicStats(dataDir, guildId, limit = 10) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM music_play_stats WHERE guild_id = ? ORDER BY play_count DESC, last_played_at DESC LIMIT ?')
    .all(String(guildId), Math.max(1, Number(limit) || 10))
    .map((r) => ({
      guildId: r.guild_id,
      trackKey: r.track_key,
      title: r.title,
      artist: r.artist,
      url: r.url,
      lastRequestedBy: r.last_requested_by,
      playCount: Number(r.play_count || 0),
      lastPlayedAt: r.last_played_at,
    }));
}

export function upsertMusicRadioStation(dataDir, guildId, station) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const cleanKey = String(station.stationKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  if (!cleanKey) throw new Error('รหัสสถานีวิทยุต้องเป็น a-z, 0-9, -, _');
  db.prepare(`
    INSERT INTO music_radio_stations (guild_id, station_key, title, artist, url, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, station_key) DO UPDATE SET
      title = excluded.title,
      artist = excluded.artist,
      url = excluded.url,
      created_by = excluded.created_by
  `).run(
    String(guildId),
    cleanKey,
    String(station.title || cleanKey).slice(0, 100),
    String(station.artist || 'Custom Radio').slice(0, 80),
    String(station.url || ''),
    String(station.createdBy || 'System'),
    now,
  );
  return db
    .prepare('SELECT * FROM music_radio_stations WHERE guild_id = ? AND station_key = ?')
    .get(String(guildId), cleanKey);
}

function mapBotWorkerRow(row) {
  if (!row) return null;
  let allowedModules = [];
  try {
    const parsed = JSON.parse(row.allowed_modules_json || '[]');
    if (Array.isArray(parsed)) allowedModules = parsed.map((id) => String(id));
  } catch {
    allowedModules = [];
  }
  return {
    workerId: row.worker_id,
    label: row.label,
    presetId: row.preset_id || 'custom',
    tokenEnc: row.token_enc || '',
    botId: row.bot_id || '',
    botTag: row.bot_tag || '',
    allowedModules,
    autoOffload: Boolean(row.auto_offload),
    enabled: Boolean(row.enabled),
    sortOrder: Number(row.sort_order ?? 0),
    updatedAt: row.updated_at,
  };
}

export function upsertBotWorker(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const allowedJson = JSON.stringify(Array.isArray(entry.allowedModules) ? entry.allowedModules : []);
  db.prepare(`
    INSERT INTO bot_workers (
      worker_id, label, preset_id, token_enc, bot_id, bot_tag,
      allowed_modules_json, auto_offload, enabled, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(worker_id) DO UPDATE SET
      label = excluded.label,
      preset_id = excluded.preset_id,
      token_enc = excluded.token_enc,
      bot_id = excluded.bot_id,
      bot_tag = excluded.bot_tag,
      allowed_modules_json = excluded.allowed_modules_json,
      auto_offload = excluded.auto_offload,
      enabled = excluded.enabled,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
  `).run(
    String(entry.workerId),
    String(entry.label || entry.workerId).slice(0, 80),
    String(entry.presetId || 'custom').slice(0, 40),
    String(entry.tokenEnc || ''),
    String(entry.botId || ''),
    String(entry.botTag || ''),
    allowedJson,
    entry.autoOffload === false ? 0 : 1,
    entry.enabled ? 1 : 0,
    Number(entry.sortOrder ?? 0),
    now,
  );
  return getBotWorker(dataDir, entry.workerId);
}

export function getBotWorker(dataDir, workerId) {
  if (!workerId) return null;
  const db = getDatabase(dataDir);
  return mapBotWorkerRow(
    db.prepare('SELECT * FROM bot_workers WHERE worker_id = ?').get(String(workerId)),
  );
}

export function listBotWorkers(dataDir) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM bot_workers ORDER BY sort_order ASC, worker_id ASC')
    .all()
    .map(mapBotWorkerRow);
}

export function deleteBotWorker(dataDir, workerId) {
  if (!workerId) return false;
  const db = getDatabase(dataDir);
  const res = db.prepare('DELETE FROM bot_workers WHERE worker_id = ?').run(String(workerId));
  return res.changes > 0;
}

export function listMusicRadioStations(dataDir, guildId) {
  const db = getDatabase(dataDir);
  return db
    .prepare('SELECT * FROM music_radio_stations WHERE guild_id = ? ORDER BY created_at ASC')
    .all(String(guildId))
    .map((r) => ({
      stationKey: r.station_key,
      title: r.title,
      artist: r.artist,
      url: r.url,
      sourceType: 'stream',
      isLive: true,
      custom: true,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));
}

export function deleteMusicRadioStation(dataDir, guildId, stationKey) {
  const db = getDatabase(dataDir);
  const res = db
    .prepare('DELETE FROM music_radio_stations WHERE guild_id = ? AND station_key = ?')
    .run(String(guildId), String(stationKey || '').toLowerCase());
  return res.changes > 0;
}

// --- Security Events & Permission Snapshots ---
export function insertSecurityEvent(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const res = db.prepare(`
    INSERT INTO security_events (guild_id, event_type, severity, actor_id, actor_tag, ip_address, detail, action_taken, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(entry.guildId || 'global'),
    String(entry.eventType || 'shield'),
    String(entry.severity || 'warn'),
    String(entry.actorId || ''),
    String(entry.actorTag || ''),
    String(entry.ipAddress || ''),
    String(entry.detail || '').slice(0, 600),
    String(entry.actionTaken || '').slice(0, 300),
    String(entry.createdAt || now),
  );
  return { id: Number(res.lastInsertRowid), ...entry, createdAt: String(entry.createdAt || now) };
}

export function listSecurityEvents(dataDir, guildId = null, limit = 40) {
  const db = getDatabase(dataDir);
  const cap = Math.max(1, Number(limit) || 40);
  const rows = guildId
    ? db
        .prepare("SELECT * FROM security_events WHERE guild_id IN (?, 'global') ORDER BY id DESC LIMIT ?")
        .all(String(guildId), cap)
    : db.prepare('SELECT * FROM security_events ORDER BY id DESC LIMIT ?').all(cap);
  return rows.map((r) => ({
    id: r.id,
    guildId: r.guild_id,
    eventType: r.event_type,
    severity: r.severity,
    actorId: r.actor_id,
    actorTag: r.actor_tag,
    ipAddress: r.ip_address,
    detail: r.detail,
    actionTaken: r.action_taken,
    createdAt: r.created_at,
  }));
}

export function upsertSecuritySnapshot(dataDir, guildId, snapshotObj, capturedBy = 'System') {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO security_snapshots (guild_id, snapshot_json, captured_by, captured_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      snapshot_json = excluded.snapshot_json,
      captured_by = excluded.captured_by,
      captured_at = excluded.captured_at
  `).run(String(guildId), JSON.stringify(snapshotObj), String(capturedBy || 'System'), now);
  return { guildId: String(guildId), snapshot: snapshotObj, capturedBy, capturedAt: now };
}

export function getSecuritySnapshot(dataDir, guildId) {
  const db = getDatabase(dataDir);
  const row = db
    .prepare('SELECT snapshot_json, captured_by, captured_at FROM security_snapshots WHERE guild_id = ?')
    .get(String(guildId));
  if (!row) return null;
  try {
    return {
      snapshot: JSON.parse(row.snapshot_json),
      capturedBy: row.captured_by,
      capturedAt: row.captured_at,
    };
  } catch {
    return null;
  }
}

// --- Single-Message Tracking per Channel / Category / System ---
function mapChannelSystemMessageRow(row) {
  if (!row) return null;
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata_json || '{}') || {};
  } catch {
    metadata = {};
  }
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    systemKey: row.system_key,
    categoryId: row.category_id || '',
    messageId: row.message_id,
    botId: row.bot_id || '',
    mode: row.mode || 'panel',
    metadata,
    updatedAt: row.updated_at,
  };
}

export function getChannelSystemMessage(dataDir, guildId, channelId, systemKey) {
  if (!guildId || !channelId || !systemKey) return null;
  const db = getDatabase(dataDir);
  return mapChannelSystemMessageRow(
    db
      .prepare('SELECT * FROM channel_system_messages WHERE guild_id = ? AND channel_id = ? AND system_key = ?')
      .get(String(guildId), String(channelId), String(systemKey)),
  );
}

export function upsertChannelSystemMessage(dataDir, entry) {
  const db = getDatabase(dataDir);
  const now = new Date().toISOString();
  const guildId = String(entry.guildId);
  const channelId = String(entry.channelId);
  const systemKey = String(entry.systemKey);
  db.prepare(`
    INSERT INTO channel_system_messages (
      guild_id, channel_id, system_key, category_id, message_id, bot_id, mode, metadata_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, channel_id, system_key) DO UPDATE SET
      category_id = excluded.category_id,
      message_id = excluded.message_id,
      bot_id = excluded.bot_id,
      mode = excluded.mode,
      metadata_json = excluded.metadata_json,
      updated_at = excluded.updated_at
  `).run(
    guildId,
    channelId,
    systemKey,
    String(entry.categoryId || ''),
    String(entry.messageId),
    String(entry.botId || ''),
    String(entry.mode || 'panel'),
    JSON.stringify(entry.metadata || {}),
    now,
  );
  return getChannelSystemMessage(dataDir, guildId, channelId, systemKey);
}

export function deleteChannelSystemMessage(dataDir, guildId, channelId, systemKey) {
  if (!guildId || !channelId || !systemKey) return false;
  const db = getDatabase(dataDir);
  const res = db
    .prepare('DELETE FROM channel_system_messages WHERE guild_id = ? AND channel_id = ? AND system_key = ?')
    .run(String(guildId), String(channelId), String(systemKey));
  return res.changes > 0;
}

export function deleteChannelSystemMessagesBySystem(dataDir, guildId, systemKey) {
  if (!guildId || !systemKey) return 0;
  const db = getDatabase(dataDir);
  const res = db
    .prepare('DELETE FROM channel_system_messages WHERE guild_id = ? AND system_key = ?')
    .run(String(guildId), String(systemKey));
  return res.changes;
}

export function listChannelSystemMessages(dataDir, guildId, filters = {}) {
  if (!guildId) return [];
  const db = getDatabase(dataDir);
  const clauses = ['guild_id = ?'];
  const params = [String(guildId)];
  if (filters.systemKey) {
    clauses.push('system_key = ?');
    params.push(String(filters.systemKey));
  }
  if (filters.categoryId !== undefined && filters.categoryId !== null && filters.categoryId !== '') {
    clauses.push('category_id = ?');
    params.push(String(filters.categoryId));
  }
  if (filters.channelId) {
    clauses.push('channel_id = ?');
    params.push(String(filters.channelId));
  }
  return db
    .prepare(`SELECT * FROM channel_system_messages WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`)
    .all(...params)
    .map(mapChannelSystemMessageRow);
}
