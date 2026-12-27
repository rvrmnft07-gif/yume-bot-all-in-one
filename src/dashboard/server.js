import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { EmbedBuilder } from 'discord.js';
import { getBotProfile } from '../botProfiles.js';
import { ENV } from '../config.js';
import { getProfileSlashCommands } from '../commands.js';
import {
  beginOAuthRedirect,
  checkApiRateLimit,
  checkAuthRateLimit,
  clearAuthFailures,
  clearInMemoryAuthCaches,
  clearSessionFromRequest,
  getClientIp,
  getDashboardUsersSummary,
  getOAuthProviderConfig,
  getSessionUserFromRequest,
  handleOAuthCallback,
  invalidateAllDashboardSessions,
  isRequestAuthorized,
  loginWithLocalCredentials,
  loginWithPasscode,
  manageDashboardUserAccess,
  recordAuthFailure,
  registerLocalDashboardUser,
  sanitizePublicUser,
} from './auth.js';
import {
  CATEGORY_BINDABLE_MODULES,
  VOICE_BINDABLE_MODULES,
  plugModule,
  unplugModule,
} from '../modules/plugAndPlay.js';
import {
  MODULE_GROUPS,
  applyModuleConfig,
  applyModuleToggle,
  getAllModules,
  getModule,
  getModuleChannelInfo,
  getModuleConfig,
  getProfileModuleCounts,
  isModuleEnabled,
  syncDefaultModuleChannels,
} from '../modules/registry.js';
import {
  activateServerLockdown,
  deactivateServerLockdown,
} from '../modules/shield/raidShield.js';
import {
  captureSecuritySnapshot,
  getSecurityDashboardSummary,
  recordSecurityIncident,
} from '../modules/shield/securityHardening.js';
import { syncShieldStatusMessage } from '../modules/shield/index.js';
import { refreshBotPresence } from '../modules/features/botPresence.js';
import { upsertSingleChannelMessage } from '../modules/core/singleMessage.js';
import { getGuildChannelInventory } from '../modules/features/channelGuard.js';
import {
  executeBatchDelete,
  scanGuildStructure,
} from '../modules/features/serverScanner.js';
import {
  getMasterBotTokenState,
  saveOrClearMasterToken,
} from '../modules/features/masterToken.js';
import { updateMaintenanceAndNotify } from '../modules/features/maintenance.js';
import {
  getMusicDashboardState,
  handleDashboardMusicAction,
} from '../modules/features/musicPlayer.js';
import {
  APP_VERSION,
  recordDashboardSystemEvent,
} from '../modules/features/systemChangelog.js';
import { updateServerStats } from '../stats.js';
import {
  appendAuditLog,
  createBackupSnapshot,
  getOpenSourceDeliveries,
  getRecentAuditLogs,
  getRecentSystemUpdates,
  listBackupSnapshots,
  loadMaintenanceStatus,
  loadState,
  onStateSaved,
  pruneExpiredModuleData,
  removeCustomRadioStation,
  restoreBackupSnapshot,
  saveCustomRadioStation,
  saveState,
  withGuildContext,
} from '../storage.js';

const gzipAsync = promisify(zlib.gzip);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_SSE_CLIENTS = 25;
const MAX_STATIC_CACHE_BYTES = 512 * 1024;

let server = null;
let unsubscribeState = null;
let activeBroadcast = null;
let broadcastDebounceTimer = null;
let liveRefreshTimer = null;
let eventLoopDelayMonitor = null;
const sseClients = new Set();
const staticFileCache = new Map();

export function notifyDashboardUpdate() {
  if (typeof activeBroadcast === 'function') {
    void activeBroadcast();
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

const STATIC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function verifySameOriginRequest(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const hostHeader = String(req.headers?.host || '').split(':')[0].toLowerCase();
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', ...(hostHeader ? [hostHeader] : [])]);
  const isAllowedUrl = (raw) => {
    try {
      const parsed = new URL(String(raw));
      return ['http:', 'https:'].includes(parsed.protocol) && allowedHosts.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  };
  if (req.headers?.origin) return isAllowedUrl(req.headers.origin);
  if (req.headers?.referer) return isAllowedUrl(req.headers.referer);
  return true;
}

function parseByteRange(rangeHeader, totalLength) {
  if (!rangeHeader || totalLength <= 0) return null;
  const match = String(rangeHeader).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { invalid: true };

  let start;
  let end;
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, totalLength - suffixLength);
    end = totalLength - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalLength - 1, Number(rawEnd)) : totalLength - 1;
  }

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalLength || start > end) {
    return { invalid: true };
  }
  return { start, end };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function sendCompressedJson(req, res, statusCode, payload, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '').toLowerCase();
  if (raw.length > 1024 && acceptEnc.includes('gzip')) {
    const gz = await gzipAsync(raw);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Encoding': 'gzip',
      'Content-Length': String(gz.length),
      ...SECURITY_HEADERS,
      ...extraHeaders,
    });
    res.end(gz);
    return;
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(raw);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_048_576) {
      const error = new Error('Request body too large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function isAuthorized(req, state) {
  return isRequestAuthorized(req, state);
}

function getSessionActorLabel(req) {
  const info = getSessionUserFromRequest(req);
  if (!info?.user) return 'Web Dashboard';
  return `${info.user.displayName || info.user.username} (Web)`;
}

function isUserGuildOwner(user, state, guild) {
  const authEnabled = isModuleEnabled(state, 'dashboard_auth');
  if (!authEnabled) {
    if (!user) return true;
    return user.role === 'owner' || Boolean(user.discordId && guild?.ownerId && user.discordId === guild.ownerId);
  }
  if (!user) return false;
  if (user.role === 'owner') return true;
  return Boolean(user.discordId && guild?.ownerId && user.discordId === guild.ownerId);
}

function canSessionUnlockOwnerDelete(req, state, guild) {
  const user = getSessionUserFromRequest(req)?.user || null;
  return isUserGuildOwner(user, state, guild);
}

export async function buildStatusPayload(client, guild, currentUser = null) {
  const activeProfile = getBotProfile(process.env.BOT_PROFILE || ENV.botProfile);
  const state = await loadState(guild?.id);
  const counts = getProfileModuleCounts(activeProfile.id);
  const allModules = getAllModules({ respectProfile: true, profileId: activeProfile.id });
  const auditLogs = await getRecentAuditLogs(20, guild?.id);
  const backups = await listBackupSnapshots();
  const systemUpdates = getRecentSystemUpdates(30, guild?.id);
  const fullRegistryModules = getAllModules();
  const mainBot = getMasterBotTokenState(client);
  const moduleEnabledMap = Object.fromEntries(
    fullRegistryModules.map((m) => [
      m.id,
      typeof state.modules?.[m.id]?.enabled === 'boolean'
        ? state.modules[m.id].enabled
        : Boolean(m.defaultEnabled),
    ]),
  );
  const serverScan = scanGuildStructure(guild, state);
  const channelInventory = {
    categories: serverScan.categories,
    channels: serverScan.channels,
    counts: {
      total: serverScan.counts.categoriesTotal + serverScan.counts.channelsTotal,
      botCreated: serverScan.counts.categoriesBot + serverScan.counts.channelsBot,
      protectedCount: serverScan.counts.categoriesProtected + serverScan.counts.channelsProtected,
    },
  };
  const trackedById = new Map(
    [...channelInventory.categories, ...channelInventory.channels].map((item) => [item.id, item]),
  );

  const modules = allModules.map((mod) => {
    const saved = state.modules?.[mod.id] || {};
    const enabled = isModuleEnabled(state, mod.id);
    const chInfo = getModuleChannelInfo(state, mod.id);
    const channelObj = chInfo.channelId && guild ? guild.channels.cache.get(chInfo.channelId) : null;
    const categoryId = saved.categoryId || channelObj?.parentId || null;
    const categoryObj = categoryId && guild ? guild.channels.cache.get(categoryId) : null;
    const trackedCh = chInfo.channelId ? trackedById.get(chInfo.channelId) : null;
    const trackedCat = categoryId ? trackedById.get(categoryId) : null;
    const config = getModuleConfig(state, mod.id);
    const hasCustomConfig = Boolean(saved.config && Object.keys(saved.config).length > 0);

    return {
      id: mod.id,
      name: mod.name,
      emoji: mod.emoji,
      version: mod.version,
      category: mod.category,
      group: mod.group,
      description: mod.description,
      capabilities: mod.capabilities || [],
      commands: mod.commands || [],
      enabled,
      requiresChannel: Boolean(mod.requiresChannel),
      acceptsCategory: CATEGORY_BINDABLE_MODULES.has(mod.id),
      acceptsVoice: VOICE_BINDABLE_MODULES.has(mod.id),
      defaultChannelKey: mod.defaultChannelKey || null,
      hasPanel: typeof mod.panelBuilder === 'function',
      panelLocked: Boolean(mod.panelLocked),
      channelId: chInfo.channelId || null,
      channelSource: chInfo.source,
      channelName: channelObj ? channelObj.name : null,
      channelProtected: trackedCh ? trackedCh.protected : null,
      categoryId,
      categoryName: categoryObj ? categoryObj.name : null,
      categoryProtected: trackedCat ? trackedCat.protected : null,
      hasTrackedMessages: Array.isArray(saved.messageIds) && saved.messageIds.length > 0,
      hasCustomConfig,
      config,
      configSchema: mod.configSchema || {},
      updatedAt: saved.updatedAt || null,
      updatedBy: saved.updatedBy || null,
    };
  });

  const coreEnabled = modules.filter((m) => m.category === 'core' && m.enabled).length;
  const shieldEnabled = modules.filter((m) => m.category === 'shield' && m.enabled).length;

  const textChannels = channelInventory.channels
    .filter((c) => !c.isVoice)
    .map((c) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId || null,
      parentName: c.parentName || null,
      source: c.source,
      protected: c.protected,
      type: c.type,
    }));

  let stats = {
    totalMembers: 0,
    humanCount: 0,
    botCount: 0,
    channelCount: 0,
    roleCount: 0,
  };

  if (guild) {
    const totalMembers = guild.memberCount || 0;
    const cachedBots = [...guild.members.cache.values()].filter((m) => m.user?.bot).length;
    stats = {
      totalMembers,
      botCount: cachedBots,
      humanCount: Math.max(0, totalMembers - cachedBots),
      channelCount: guild.channels.cache.size,
      roleCount: guild.roles.cache.size,
    };
  }

  const guilds = [...(client?.guilds?.cache?.values?.() || [])].map((g) => ({
    id: g.id,
    name: g.name,
    memberCount: g.memberCount || 0,
  }));

  const mem = process.memoryUsage();
  const usersSummary = getDashboardUsersSummary();
  const music = await getMusicDashboardState(guild);
  const security = getSecurityDashboardSummary(guild?.id);
  const lagMs = eventLoopDelayMonitor
    ? Number((eventLoopDelayMonitor.mean / 1_000_000).toFixed(2))
    : 0;

  return {
    appVersion: APP_VERSION,
    botProfile: {
      id: activeProfile.id,
      name: activeProfile.name,
      shortName: activeProfile.shortName,
      emoji: activeProfile.emoji,
      description: activeProfile.description,
      defaultPort: activeProfile.defaultPort,
      allTotalModules: counts.allTotal,
    },
    currentUser: currentUser ? sanitizePublicUser(currentUser) : null,
    viewerCanOwnerUnlock: isUserGuildOwner(currentUser, state, guild),
    mainBot,
    moduleEnabledMap,
    usersPendingCount: usersSummary.pendingCount,
    bot: {
      ready: Boolean(client?.isReady?.()),
      tag: client?.user?.tag || 'กำลังเชื่อมต่อ...',
      id: client?.user?.id || null,
      avatarUrl: client?.user?.displayAvatarURL?.({ size: 128 }) || null,
      ping: Number.isFinite(client?.ws?.ping) && client.ws.ping >= 0 ? Math.round(client.ws.ping) : null,
      uptimeMs: client?.uptime || 0,
    },
    health: {
      memoryRssMb: Number((mem.rss / 1_048_576).toFixed(1)),
      memoryHeapMb: Number((mem.heapUsed / 1_048_576).toFixed(1)),
      eventLoopLagMs: Number.isFinite(lagMs) ? lagMs : 0,
      dbWriteMode: 'sqlite-wal',
      authEnabled: isModuleEnabled(state, 'dashboard_auth'),
      multiGuildEnabled: isModuleEnabled(state, 'multi_guild_support'),
    },
    music,
    security,
    guild: guild
      ? {
          id: guild.id,
          name: guild.name,
          iconUrl: guild.iconURL?.({ size: 128 }) || null,
        }
      : null,
    guilds,
    stats,
    counts: {
      ...counts,
      totalEnabled: coreEnabled + shieldEnabled,
      coreEnabled,
      shieldEnabled,
    },
    lockdown: {
      active: Boolean(state.lockdown?.active),
      activatedBy: state.lockdown?.activatedBy || null,
      activatedAt: state.lockdown?.activatedAt || null,
    },
    maintenance: loadMaintenanceStatus(guild?.id),
    openSourceDeliveries: getOpenSourceDeliveries(10, guild?.id),
    systemUpdates,
    groups: Object.values(MODULE_GROUPS),
    modules,
    commands: getProfileSlashCommands(activeProfile.id).map((c) => {
      const json = c.toJSON();
      const subcommands = (json.options || [])
        .filter((o) => o.type === 1)
        .map((o) => o.name);
      return {
        name: json.name,
        description: json.description,
        subcommands,
      };
    }),
    channels: textChannels,
    categories: channelInventory.categories,
    channelInventory,
    serverScan,
    backups,
    auditLogs,
    timestamp: new Date().toISOString(),
  };
}

export function startDashboardServer({
  client,
  getTargetGuild,
  setTargetGuild = null,
  port = 3000,
  onDisconnectMasterClient = null,
  onRestartMasterProcess = null,
}) {
  if (server) return server;

  if (!eventLoopDelayMonitor) {
    eventLoopDelayMonitor = monitorEventLoopDelay({ resolution: 20 });
    eventLoopDelayMonitor.enable();
  }

  let broadcastPending = false;
  const runBroadcastSse = async () => {
    if (!sseClients.size || broadcastPending) return;
    broadcastPending = true;
    try {
      const payload = await buildStatusPayload(client, getTargetGuild?.() || null);
      const frame = `data: ${JSON.stringify(payload)}\n\n`;
      for (const res of sseClients) {
        if (!res.writableEnded) {
          res.write(frame);
        }
      }
    } catch {
      // ignore broadcast errors
    } finally {
      broadcastPending = false;
    }
  };

  const broadcastSse = () => {
    if (!sseClients.size) return;
    if (broadcastDebounceTimer) return;
    broadcastDebounceTimer = setTimeout(() => {
      broadcastDebounceTimer = null;
      void runBroadcastSse();
    }, 150);
    broadcastDebounceTimer.unref?.();
  };

  activeBroadcast = broadcastSse;
  liveRefreshTimer = setInterval(() => {
    if (sseClients.size) broadcastSse();
  }, 1_000);
  liveRefreshTimer.unref?.();
  unsubscribeState = onStateSaved(() => {
    broadcastSse();
  });

  server = http.createServer(async (req, res) => {
    const guild = getTargetGuild?.() || null;
    return withGuildContext(guild?.id, async () => {
    try {
      const clientIp = getClientIp(req);
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = url.pathname;

      if (!verifySameOriginRequest(req)) {
        await recordSecurityIncident({
          guild,
          eventType: 'dashboard_csrf',
          severity: 'high',
          ipAddress: clientIp,
          title: '🛑 Web Dashboard: ปฏิเสธคำขอ Origin ไม่ตรงกัน (CSRF Guard)',
          detail: `${req.method} ${pathname} จาก Origin ${req.headers?.origin || req.headers?.referer || '-'}`,
          actionTaken: 'บล็อกคำขอ HTTP 403',
        }).catch(() => {});
        return sendJson(res, 403, { error: 'Origin ไม่ได้รับอนุญาต (CSRF Protection)' });
      }

      if (pathname.startsWith('/api/') && !checkApiRateLimit(clientIp)) {
        return sendJson(res, 429, { error: 'ส่งคำขอถี่เกินกำหนด กรุณารอสักครู่' }, { 'Retry-After': '10' });
      }

      // --- OAuth Redirect & Callback Routes ---
      if ((pathname === '/auth/discord' || pathname === '/auth/google') && req.method === 'GET') {
        const provider = pathname.endsWith('/discord') ? 'discord' : 'google';
        const mode = url.searchParams.get('mode') === 'link' ? 'link' : 'login';
        let linkUserId = null;
        if (mode === 'link') {
          const sessionInfo = getSessionUserFromRequest(req);
          if (!sessionInfo?.user) {
            res.writeHead(302, { Location: '/?authNotice=login_required_to_link' });
            return res.end();
          }
          linkUserId = sessionInfo.user.id;
        }
        const begin = beginOAuthRedirect({ provider, port, mode, linkUserId });
        if (!begin.ok) {
          res.writeHead(302, { Location: `/?authNotice=oauth_not_configured&provider=${provider}` });
          return res.end();
        }
        res.writeHead(302, {
          Location: begin.url,
          'Set-Cookie': begin.cookieHeader,
        });
        return res.end();
      }

      if ((pathname === '/auth/discord/callback' || pathname === '/auth/google/callback') && req.method === 'GET') {
        const provider = pathname.includes('/discord/') ? 'discord' : 'google';
        const guildState = await loadState();
        const cb = await handleOAuthCallback({
          provider,
          url,
          req,
          port,
          guild,
          guildState,
        });
        broadcastSse();
        res.writeHead(302, {
          Location: cb.redirect,
          ...(cb.cookies?.length ? { 'Set-Cookie': cb.cookies } : {}),
        });
        return res.end();
      }

      // --- Auth Routes ---
      if (pathname === '/api/auth/status' && req.method === 'GET') {
        const state = await loadState();
        const sessionInfo = getSessionUserFromRequest(req);
        const authenticated = isAuthorized(req, state);
        const providers = getOAuthProviderConfig(port);
        const usersSummary = sessionInfo?.user && ['owner', 'admin'].includes(sessionInfo.user.role)
          ? getDashboardUsersSummary()
          : { pendingCount: 0 };
        return sendJson(res, 200, {
          authEnabled: isModuleEnabled(state, 'dashboard_auth'),
          authenticated,
          user: sessionInfo?.user ? sanitizePublicUser(sessionInfo.user) : null,
          providers: {
            discord: { enabled: providers.discord.enabled },
            google: { enabled: providers.google.enabled },
          },
          pendingCount: usersSummary.pendingCount,
          appVersion: APP_VERSION,
        });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const rate = checkAuthRateLimit(clientIp);
        if (!rate.allowed) {
          return sendJson(
            res,
            429,
            { error: `ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ ${rate.retryAfterSec} วินาที` },
            { 'Retry-After': String(rate.retryAfterSec) },
          );
        }
        const state = await loadState();
        const body = await readJsonBody(req);
        const result = body.username
          ? loginWithLocalCredentials({ username: body.username, password: body.password })
          : loginWithPasscode(body.passcode, state);
        if (!result.ok) {
          const failState = recordAuthFailure(clientIp);
          if (failState.lockedNow) {
            await recordSecurityIncident({
              guild,
              eventType: 'dashboard_bruteforce',
              severity: 'critical',
              actorTag: String(body.username || 'Passcode Attempt'),
              ipAddress: clientIp,
              title: '🔒 Web Dashboard: ตรวจพบการสุ่มรหัสผ่านซ้ำ (Brute-Force Lockout)',
              detail: `มีการลองเข้าสู่ระบบผิด ${failState.count} ครั้งติดกัน`,
              actionTaken: `บล็อก IP ${clientIp} ชั่วคราว ${failState.retryAfterSec} วินาที (HTTP 429)`,
            }).catch(() => {});
          }
          return sendJson(res, result.statusCode || 401, { error: result.error });
        }
        clearAuthFailures(clientIp);
        return sendJson(
          res,
          200,
          { ok: true, user: result.user },
          { 'Set-Cookie': result.cookieHeader },
        );
      }

      if (pathname === '/api/auth/register' && req.method === 'POST') {
        const rate = checkAuthRateLimit(clientIp);
        if (!rate.allowed) {
          return sendJson(res, 429, { error: 'ส่งคำขอบ่อยเกินกำหนด กรุณารอสักครู่' }, { 'Retry-After': String(rate.retryAfterSec) });
        }
        const state = await loadState();
        const body = await readJsonBody(req);
        const result = registerLocalDashboardUser(
          {
            username: body.username,
            displayName: body.displayName,
            password: body.password,
            email: body.email,
            bootstrapPasscode: body.bootstrapPasscode,
          },
          state,
        );
        if (!result.ok) {
          recordAuthFailure(clientIp);
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        clearAuthFailures(clientIp);
        broadcastSse();
        return sendJson(
          res,
          200,
          {
            ok: true,
            approved: Boolean(result.approved),
            pending: Boolean(result.pending),
            user: result.user,
            message: result.message || 'ลงทะเบียนสำเร็จ',
          },
          result.cookieHeader ? { 'Set-Cookie': result.cookieHeader } : {},
        );
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const clearCookie = clearSessionFromRequest(req);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': clearCookie },
        );
      }

      // Auth Gate for API & SSE
      if (pathname.startsWith('/api/')) {
        const state = await loadState();
        if (!isAuthorized(req, state)) {
          return sendJson(res, 401, {
            error: 'กรุณาเข้าสู่ระบบ Dashboard ก่อนใช้งาน (อนุญาตเฉพาะเจ้าของเซิร์ฟเวอร์และแอดมิน)',
            authRequired: true,
          });
        }
      }

      // --- Dashboard User Management Routes ---
      if (pathname === '/api/auth/users' && req.method === 'GET') {
        const summary = getDashboardUsersSummary();
        return sendJson(res, 200, { ok: true, ...summary });
      }

      const userManageMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/(approve|revoke)$/i);
      if (userManageMatch && req.method === 'POST') {
        const targetId = decodeURIComponent(userManageMatch[1]);
        const action = userManageMatch[2].toLowerCase();
        const body = await readJsonBody(req);
        const actorUser = getSessionUserFromRequest(req)?.user || null;
        const result = manageDashboardUserAccess({
          targetId,
          action,
          role: body.role || 'admin',
          actorUser,
        });
        if (!result.ok) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        recordDashboardSystemEvent({
          eventType: 'auth',
          title: action === 'approve' ? `อนุมัติสิทธิ์เข้า Dashboard: ${result.user.displayName}` : `เพิกถอนสิทธิ์เข้า Dashboard: ${result.user.displayName}`,
          detail: `บทบาท: ${result.user.role} (${result.user.status})`,
        });
        await appendAuditLog({
          type: 'auth',
          actor: getSessionActorLabel(req),
          detail: `${action === 'approve' ? 'อนุมัติ' : 'เพิกถอน'}สิทธิ์ผู้ใช้ ${result.user.username}`,
        }).catch(() => {});
        broadcastSse();
        return sendJson(res, 200, { ok: true, user: result.user, ...getDashboardUsersSummary() });
      }

      const userDeleteMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)$/i);
      if (userDeleteMatch && req.method === 'DELETE') {
        const targetId = decodeURIComponent(userDeleteMatch[1]);
        const actorUser = getSessionUserFromRequest(req)?.user || null;
        const result = manageDashboardUserAccess({ targetId, action: 'delete', actorUser });
        if (!result.ok) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        recordDashboardSystemEvent({
          eventType: 'auth',
          title: `ลบบัญชีผู้ใช้ Dashboard (${targetId})`,
        });
        broadcastSse();
        return sendJson(res, 200, { ok: true, deletedId: result.deletedId, ...getDashboardUsersSummary() });
      }

      // --- SSE Live Stream (ไม่กระพริบ) ---
      if (pathname === '/api/events' && req.method === 'GET') {
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(res, 503, { error: 'จำนวนการเชื่อมต่อ SSE พร้อมกันเต็มขีดจำกัดแล้ว' });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          ...SECURITY_HEADERS,
        });
        sseClients.add(res);
        const sessionInfo = getSessionUserFromRequest(req);
        const initial = await buildStatusPayload(client, guild, sessionInfo?.user || null);
        res.write(`data: ${JSON.stringify(initial)}\n\n`);
        const hb = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 25_000);
        req.on('close', () => {
          clearInterval(hb);
          sseClients.delete(res);
        });
        return;
      }

      // --- API Routes ---
      if (pathname === '/api/status' && req.method === 'GET') {
        const sessionInfo = getSessionUserFromRequest(req);
        return sendCompressedJson(req, res, 200, await buildStatusPayload(client, guild, sessionInfo?.user || null));
      }

      if (pathname === '/api/channels/inventory' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, inventory: getGuildChannelInventory(guild) });
      }

      // --- Master Bot Self Token Management (Owner Only) ---
      if (pathname === '/api/master/self' && req.method === 'POST') {
        const state = await loadState(guild?.id);
        if (!canSessionUnlockOwnerDelete(req, state, guild)) {
          await recordSecurityIncident({
            guild,
            eventType: 'master_token_denied',
            severity: 'high',
            ipAddress: clientIp,
            title: '🛑 ปฏิเสธสิทธิ์แก้ไข/ลบ Token บอทหลัก (Owner เท่านั้น)',
            detail: `${getSessionActorLabel(req)} พยายามแก้ไข Token บอทหลัก`,
            actionTaken: 'HTTP 403',
          }).catch(() => {});
          return sendJson(res, 403, { error: 'เฉพาะเจ้าของเซิร์ฟเวอร์ (Owner) เท่านั้นที่แก้ไขหรือลบ Token บอทหลักได้' });
        }
        const body = await readJsonBody(req);
        const actorTag = getSessionActorLabel(req);
        const clearToken = Boolean(body.clearToken);
        const resMaster = await saveOrClearMasterToken({
          token: body.token,
          clearToken,
          actorTag,
          onDisconnect: clearToken && typeof onDisconnectMasterClient === 'function'
            ? () => onDisconnectMasterClient()
            : null,
        });
        if (!resMaster.ok) {
          return sendJson(res, resMaster.statusCode || 400, { error: resMaster.error });
        }
        const shouldRestart = Boolean(body.restartMaster) && typeof onRestartMasterProcess === 'function';
        broadcastSse();
        const sessionUser = getSessionUserFromRequest(req)?.user || null;
        const payload = {
          ok: true,
          cleared: resMaster.cleared,
          hasToken: resMaster.hasToken,
          botId: resMaster.botId,
          restarting: shouldRestart,
          status: await buildStatusPayload(client, guild, sessionUser),
        };
        sendJson(res, 200, payload);
        if (shouldRestart) {
          const t = setTimeout(() => {
            onRestartMasterProcess();
          }, 300);
          t.unref?.();
        }
        return;
      }

      if (pathname === '/api/master/self/restart' && req.method === 'POST') {
        const state = await loadState(guild?.id);
        if (!canSessionUnlockOwnerDelete(req, state, guild)) {
          return sendJson(res, 403, { error: 'เฉพาะเจ้าของเซิร์ฟเวอร์ (Owner) เท่านั้นที่รีสตาร์ตบอทหลักได้' });
        }
        const sessionUser = getSessionUserFromRequest(req)?.user || null;
        const canRestart = typeof onRestartMasterProcess === 'function';
        sendJson(res, 200, {
          ok: true,
          restarting: canRestart,
          status: await buildStatusPayload(client, guild, sessionUser),
        });
        if (canRestart) {
          const t = setTimeout(() => {
            onRestartMasterProcess();
          }, 300);
          t.unref?.();
        }
        return;
      }

      if (pathname === '/api/server/scan' && req.method === 'GET') {
        const state = await loadState(guild?.id);
        return sendJson(res, 200, {
          ok: true,
          scan: scanGuildStructure(guild, state),
          canOwnerUnlock: canSessionUnlockOwnerDelete(req, state, guild),
        });
      }

      if (pathname === '/api/server/scan/delete' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const state = await loadState(guild.id);
        if (!isModuleEnabled(state, 'server_scanner')) {
          return sendJson(res, 403, { error: 'ระบบสแกนเซิร์ฟเวอร์ถูกปิดใช้งานอยู่' });
        }
        const body = await readJsonBody(req);
        const canOwnerUnlock = canSessionUnlockOwnerDelete(req, state, guild);
        const wantsOwnerOverride = Boolean(body.allowOwnerOverride);
        if (wantsOwnerOverride && !canOwnerUnlock) {
          await recordSecurityIncident({
            guild,
            eventType: 'scanner_owner_denied',
            severity: 'high',
            ipAddress: clientIp,
            title: '🛑 ปฏิเสธสิทธิ์ปลดล็อกลบโครงสร้างเดิมบน Web Dashboard',
            detail: `${getSessionActorLabel(req)} พยายามเปิดโหมดเจ้าของเซิร์ฟเวอร์โดยไม่มีสิทธิ์ Owner`,
            actionTaken: 'บล็อกคำขอ HTTP 403',
          }).catch(() => {});
          return sendJson(res, 403, { error: 'เฉพาะเจ้าของเซิร์ฟเวอร์ตัวจริง (Owner) เท่านั้นที่ปลดล็อกลบของเดิมได้' });
        }
        const result = await executeBatchDelete({
          guild,
          items: body.items,
          allowOwnerOverride: wantsOwnerOverride && canOwnerUnlock,
          deleteCategoryChildren: Boolean(body.deleteCategoryChildren),
          actorTag: getSessionActorLabel(req),
          state,
        });
        if (!result.ok) {
          return sendJson(res, 400, { error: result.error });
        }
        broadcastSse();
        const sessionUser = getSessionUserFromRequest(req)?.user || null;
        return sendJson(res, 200, {
          ok: true,
          result,
          scan: scanGuildStructure(guild, await loadState(guild.id)),
          status: await buildStatusPayload(client, guild, sessionUser),
        });
      }

      if (pathname === '/api/guild/select' && req.method === 'POST') {
        const state = await loadState();
        if (!isModuleEnabled(state, 'multi_guild_support')) {
          return sendJson(res, 403, { error: 'ระบบรองรับหลายเซิร์ฟเวอร์ถูกปิดใช้งานอยู่' });
        }
        const body = await readJsonBody(req);
        const nextGuild = setTargetGuild ? setTargetGuild(body.guildId) : guild;
        if (!nextGuild) return sendJson(res, 404, { error: 'ไม่พบเซิร์ฟเวอร์ที่เลือก' });
        broadcastSse();
        return sendJson(res, 200, {
          ok: true,
          guildId: nextGuild.id,
          status: await buildStatusPayload(client, nextGuild),
        });
      }

      const toggleMatch = pathname.match(/^\/api\/modules\/([a-z0-9_]+)\/toggle$/i);
      if (toggleMatch && req.method === 'POST') {
        const moduleId = toggleMatch[1];
        const mod = getModule(moduleId);
        if (!mod) return sendJson(res, 404, { error: `ไม่พบโมดูล ${moduleId}` });

        const body = await readJsonBody(req);
        const state = await loadState();
        const nextEnabled =
          typeof body.enabled === 'boolean' ? body.enabled : !isModuleEnabled(state, mod.id);

        const actor = getSessionActorLabel(req);
        applyModuleToggle(state, mod.id, nextEnabled, actor);
        await saveState(state);
        if (mod.id === 'dashboard_auth' && body.config?.passcode !== undefined) {
          invalidateAllDashboardSessions();
        }
        if (mod.category === 'shield') await syncShieldStatusMessage(guild, state);
        recordDashboardSystemEvent({
          eventType: 'module_toggle',
          moduleId: mod.id,
          title: `${nextEnabled ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}ระบบ: ${mod.name}`,
          detail: `ดำเนินการโดย ${actor}`,
          version: mod.version,
        });
        await appendAuditLog({
          type: 'toggle',
          moduleId: mod.id,
          actor,
          detail: `${nextEnabled ? 'เปิด' : 'ปิด'} ${mod.name}`,
        }).catch(() => {});
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          moduleId: mod.id,
          enabled: nextEnabled,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      const configMatch = pathname.match(/^\/api\/modules\/([a-z0-9_]+)\/config$/i);
      if (configMatch && req.method === 'POST') {
        const moduleId = configMatch[1];
        const mod = getModule(moduleId);
        if (!mod) return sendJson(res, 404, { error: `ไม่พบโมดูล ${moduleId}` });
        if (mod.panelLocked) {
          return sendJson(res, 403, { error: `แผงควบคุมของ ${mod.name} ถูกล็อกไว้ ห้ามเปลี่ยนค่า` });
        }

        const body = await readJsonBody(req);
        const state = await loadState();
        const actor = getSessionActorLabel(req);
        const { config, errors } = applyModuleConfig(
          state,
          mod.id,
          body.config || {},
          actor,
          Boolean(body.reset),
        );
        if (errors.length) {
          return sendJson(res, 400, { error: errors.join(', ') });
        }

        await saveState(state);
        if (mod.id === 'dashboard_auth' && body.config?.passcode !== undefined) {
          invalidateAllDashboardSessions();
        }
        if (mod.category === 'shield') await syncShieldStatusMessage(guild, state);
        recordDashboardSystemEvent({
          eventType: 'module_config',
          moduleId: mod.id,
          title: body.reset ? `คืนค่าเริ่มต้นระบบ: ${mod.name}` : `ปรับปรุงการตั้งค่าระบบ: ${mod.name}`,
          detail: `ดำเนินการโดย ${actor}`,
          version: mod.version,
        });
        await appendAuditLog({
          type: 'config',
          moduleId: mod.id,
          actor,
          detail: body.reset ? `คืนค่าเริ่มต้นให้ ${mod.name}` : `อัปเดตการตั้งค่า ${mod.name}`,
        }).catch(() => {});
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          moduleId: mod.id,
          config,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/modules/sync-channels' && req.method === 'POST') {
        const state = await loadState();
        const actor = getSessionActorLabel(req);
        const synced = syncDefaultModuleChannels(state, actor);
        await saveState(state);
        await syncShieldStatusMessage(guild, state);
        recordDashboardSystemEvent({
          eventType: 'module_config',
          title: `ซิงค์ห้องค่าเริ่มต้นให้ ${synced.length} ระบบ`,
          detail: `ดำเนินการโดย ${actor}`,
        });
        await appendAuditLog({
          type: 'sync',
          actor,
          detail: `ซิงค์ห้องค่าเริ่มต้น (${synced.length} โมดูล)`,
        }).catch(() => {});
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          syncedCount: synced.length,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/modules/bulk' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const scope = body.scope || 'all';
        const targetEnabled = Boolean(body.enabled);
        const state = await loadState();
        const actor = getSessionActorLabel(req);

        let affected = 0;
        for (const mod of getAllModules()) {
          if (scope !== 'all' && mod.category !== scope) continue;
          applyModuleToggle(state, mod.id, targetEnabled, actor);
          affected += 1;
        }
        await saveState(state);
        if (scope === 'all' || scope === 'shield') await syncShieldStatusMessage(guild, state);
        recordDashboardSystemEvent({
          eventType: 'module_toggle',
          title: `${targetEnabled ? 'เปิด' : 'ปิด'}ระบบแบบกลุ่ม (${scope}: ${affected} ระบบ)`,
          detail: `ดำเนินการโดย ${actor}`,
        });
        await appendAuditLog({
          type: 'bulk',
          actor,
          detail: `${targetEnabled ? 'เปิด' : 'ปิด'} (${scope}) จำนวน ${affected} ระบบ`,
        }).catch(() => {});
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          affected,
          enabled: targetEnabled,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/plug' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const body = await readJsonBody(req);
        const actor = getSessionActorLabel(req);
        const result = await plugModule({
          guild,
          moduleId: body.moduleId,
          channelIdInput: body.channelId || '',
          categoryIdInput: body.categoryId || '',
          actorTag: actor,
        });
        if (!result.ok) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        recordDashboardSystemEvent({
          eventType: 'module_config',
          moduleId: result.mod.id,
          title: `ผูกห้อง/หมวดหมู่ให้ระบบ: ${result.mod.name}`,
          detail: result.targetChannel
            ? `ผูกกับ #${result.targetChannel.name} (${result.targetChannel.id})`
            : result.targetCategory
              ? `ผูกกับหมวดหมู่ ${result.targetCategory.name} (${result.targetCategory.id})`
              : `เปิดใช้งานระดับเซิร์ฟเวอร์`,
          version: result.mod.version,
        });
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          moduleId: result.mod.id,
          channelId: result.binding.channelId || null,
          categoryId: result.binding.categoryId || null,
          sentPanel: result.sentPanel,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/unplug' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const actor = getSessionActorLabel(req);
        const result = await unplugModule({
          guild,
          moduleId: body.moduleId,
          actorTag: actor,
        });
        if (!result.ok) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        recordDashboardSystemEvent({
          eventType: 'module_toggle',
          moduleId: result.mod.id,
          title: `ถอดแผงระบบ: ${result.mod.name}`,
          detail: `ลบเฉพาะข้อความบอท (${result.removedMessages} ข้อความ) คงห้องเดิมไว้`,
          version: result.mod.version,
        });
        broadcastSse();

        return sendJson(res, 200, {
          ok: true,
          moduleId: result.mod.id,
          removedMessages: result.removedMessages,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/shield/lockdown' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const result = await activateServerLockdown(guild, { tag: 'Web Dashboard' });
        await syncShieldStatusMessage(guild, await loadState());
        broadcastSse();
        return sendJson(res, 200, { ok: true, ...result, status: await buildStatusPayload(client, guild) });
      }

      if (pathname === '/api/shield/unlock' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const result = await deactivateServerLockdown(guild, { tag: 'Web Dashboard' });
        await syncShieldStatusMessage(guild, await loadState());
        broadcastSse();
        return sendJson(res, 200, { ok: true, ...result, status: await buildStatusPayload(client, guild) });
      }

      if (pathname === '/api/stats/refresh' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const updated = await updateServerStats(guild);
        broadcastSse();
        return sendJson(res, 200, { ok: true, updated, status: await buildStatusPayload(client, guild) });
      }

      // --- Embed Builder UI Route ---
      if (pathname === '/api/embed/send' && req.method === 'POST') {
        const state = await loadState();
        if (!isModuleEnabled(state, 'embed_builder_ui')) {
          return sendJson(res, 403, { error: 'ระบบสร้าง Embed จากหน้าเว็บถูกปิดใช้งานอยู่' });
        }
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const body = await readJsonBody(req);
        const ch =
          guild.channels.cache.get(String(body.channelId || '').trim()) ||
          (await guild.channels.fetch(String(body.channelId || '').trim()).catch(() => null));
        if (!ch || !ch.isTextBased()) {
          return sendJson(res, 404, { error: 'ไม่พบห้องข้อความปลายทาง' });
        }
        const title = String(body.title || '').trim().slice(0, 256);
        const description = String(body.description || '').trim().slice(0, 4096);
        if (!title && !description) {
          return sendJson(res, 400, { error: 'กรุณากรอกหัวข้อหรือรายละเอียดของ Embed' });
        }

        const colorHex = String(body.color || '#6366f1').replace('#', '');
        const parsedColor = Number.parseInt(colorHex, 16);
        const embed = new EmbedBuilder()
          .setColor(Number.isFinite(parsedColor) ? parsedColor : 0x6366f1)
          .setTimestamp();
        if (title) embed.setTitle(title);
        if (description) embed.setDescription(description);
        if (body.footer) embed.setFooter({ text: String(body.footer).slice(0, 2048) });
        if (body.imageUrl && /^https?:\/\//i.test(String(body.imageUrl))) {
          embed.setImage(String(body.imageUrl));
        }

        const resMsg = await upsertSingleChannelMessage({
          guild,
          channel: ch,
          categoryId: ch.parentId || '',
          systemKey: String(body.systemKey || 'panel:embed_builder'),
          payload: { embeds: [embed] },
          markerFooterText: body.footer ? String(body.footer).slice(0, 2048) : null,
        });
        const sent = resMsg.message;
        await appendAuditLog({
          type: 'embed',
          moduleId: 'embed_builder_ui',
          actor: 'Web Dashboard',
          detail: `${resMsg.edited ? 'อัปเดต Embed เดิมใน' : 'ส่ง Embed ไปยัง'} #${ch.name}`,
        }).catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          edited: Boolean(resMsg.edited),
          messageId: sent?.id || null,
          channelId: ch.id,
        });
      }

      // --- Backups & Retention Routes ---
      if (pathname === '/api/backups' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, backups: await listBackupSnapshots() });
      }

      if (pathname === '/api/backups/create' && req.method === 'POST') {
        const state = await loadState();
        const cfg = getModuleConfig(state, 'auto_backup_snapshot');
        const created = await createBackupSnapshot('Web Dashboard', cfg.maxSnapshots || 15);
        await appendAuditLog({
          type: 'backup',
          moduleId: 'auto_backup_snapshot',
          actor: 'Web Dashboard',
          detail: `สำรองข้อมูล ${created.filename}`,
        }).catch(() => {});
        broadcastSse();
        return sendJson(res, 200, { ok: true, ...created, status: await buildStatusPayload(client, guild) });
      }

      if (pathname === '/api/backups/restore' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const resRestore = await restoreBackupSnapshot(body.filename);
        await appendAuditLog({
          type: 'restore',
          moduleId: 'auto_backup_snapshot',
          actor: 'Web Dashboard',
          detail: `กู้คืน Snapshot ${resRestore.filename}`,
        }).catch(() => {});
        broadcastSse();
        return sendJson(res, 200, { ok: true, ...resRestore, status: await buildStatusPayload(client, guild) });
      }

      if (pathname === '/api/backups/prune' && req.method === 'POST') {
        const state = await loadState();
        const cfg = getModuleConfig(state, 'data_retention_ttl');
        const resPrune = await pruneExpiredModuleData(cfg.retentionDays || 30);
        broadcastSse();
        return sendJson(res, 200, { ok: true, ...resPrune, status: await buildStatusPayload(client, guild) });
      }

      // --- Maintenance & Update Status Routes ---
      if (pathname === '/api/maintenance' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, maintenance: loadMaintenanceStatus(guild?.id) });
      }

      if (pathname === '/api/maintenance' && req.method === 'POST') {
        const state = await loadState();
        if (!isModuleEnabled(state, 'maintenance_status')) {
          return sendJson(res, 403, { error: 'ระบบแจ้งสถานะปิดปรับปรุงและอัปเดตถูกปิดใช้งานอยู่' });
        }
        const body = await readJsonBody(req);
        const actor = getSessionActorLabel(req);
        const saved = await updateMaintenanceAndNotify({
          guild,
          state,
          input: {
            mode: body.mode,
            title: body.title,
            message: body.message,
            version: body.version,
            blockCommands: body.blockCommands,
          },
          actorTag: actor,
          announce: Boolean(body.announce),
        });
        recordDashboardSystemEvent({
          eventType: 'maintenance',
          moduleId: 'maintenance_status',
          title: saved.title || `อัปเดตสถานะบอท (${saved.mode})`,
          detail: saved.message || '',
          version: saved.version || APP_VERSION,
        });
        await refreshBotPresence().catch(() => {});
        broadcastSse();
        return sendJson(res, 200, { ok: true, maintenance: saved, status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null) });
      }

      // --- Live Music Controller & Custom Radio Routes ---
      if (pathname === '/api/music/status' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, music: await getMusicDashboardState(guild) });
      }

      if (pathname === '/api/music/action' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const actor = getSessionActorLabel(req);
        const result = await handleDashboardMusicAction({
          guild,
          action: body.action,
          payload: body,
          actorTag: actor,
        });
        if (!result.ok) {
          return sendJson(res, result.statusCode || 400, { error: result.error });
        }
        broadcastSse();
        return sendJson(res, 200, {
          ok: true,
          message: result.message || 'ดำเนินการแล้ว',
          music: result.music,
          status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null),
        });
      }

      if (pathname === '/api/music/stations' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const body = await readJsonBody(req);
        const urlStr = String(body.url || '').trim();
        if (!/^https?:\/\//i.test(urlStr)) {
          return sendJson(res, 400, { error: 'URL สถานีวิทยุต้องขึ้นต้นด้วย http:// หรือ https://' });
        }
        const stationPayload = {
          stationKey: body.stationKey,
          title: body.title,
          artist: body.artist || 'Custom Radio',
          url: urlStr,
          createdBy: getSessionActorLabel(req),
        };
        const station = saveCustomRadioStation(stationPayload, guild.id);
        broadcastSse();
        return sendJson(res, 200, {
          ok: true,
          station,
          music: await getMusicDashboardState(guild),
        });
      }

      const stationDelMatch = pathname.match(/^\/api\/music\/stations\/([a-z0-9_-]+)$/i);
      if (stationDelMatch && req.method === 'DELETE') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const deleted = removeCustomRadioStation(stationDelMatch[1], guild.id);
        if (!deleted) return sendJson(res, 404, { error: 'ไม่พบสถานีวิทยุที่ต้องการลบ' });
        broadcastSse();
        return sendJson(res, 200, { ok: true, music: await getMusicDashboardState(guild) });
      }

      // --- Extra Security Monitor & Snapshot Routes ---
      if (pathname === '/api/security/status' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, ...getSecurityDashboardSummary(guild?.id) });
      }

      if (pathname === '/api/security/snapshot' && req.method === 'POST') {
        if (!guild) return sendJson(res, 503, { error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' });
        const actor = getSessionActorLabel(req);
        const snap = await captureSecuritySnapshot(guild, actor);
        await recordSecurityIncident({
          guild,
          eventType: 'security_snapshot',
          severity: 'info',
          actorTag: actor,
          title: '🛡️ Security Snapshot Updated',
          detail: `บันทึกสิทธิ์ Role ทั้งหมด (${snap.snapshot.roles.length} ยศ) สำหรับ Auto-Rollback`,
          actionTaken: 'บันทึกลง SQLite security_snapshots',
        }).catch(() => {});
        broadcastSse();
        return sendJson(res, 200, { ok: true, snapshot: snap, status: await buildStatusPayload(client, guild, getSessionUserFromRequest(req)?.user || null) });
      }

      // --- Audit Export (JSON / CSV) ---
      if (pathname === '/api/audit/export' && req.method === 'GET') {
        const format = url.searchParams.get('format') || 'json';
        const logs = await getRecentAuditLogs(100);
        if (format === 'csv') {
          const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
          const rows = ['id,ts,type,moduleId,actor,detail', ...logs.map((l) => [esc(l.id), esc(l.ts), esc(l.type), esc(l.moduleId), esc(l.actor), esc(l.detail)].join(','))];
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="yume-audit-logs.csv"',
          });
          return res.end(rows.join('\n'));
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="yume-audit-logs.json"',
        });
        return res.end(JSON.stringify(logs, null, 2));
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Not Found' });
      }

      // --- Static Files ---
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, HEAD' });
      }
      const safePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, safePath);
      if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      try {
        const stat = await fs.stat(resolved);
        let cached = staticFileCache.get(resolved);
        if (!cached || cached.mtimeMs !== stat.mtimeMs) {
          const content = await fs.readFile(resolved);
          const ext = path.extname(resolved).toLowerCase();
          cached = { content, ext, mtimeMs: stat.mtimeMs };
          if (content.length <= MAX_STATIC_CACHE_BYTES) {
            staticFileCache.set(resolved, cached);
          }
        }
        const { content, ext } = cached;
        const baseHeaders = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Security-Policy': STATIC_CSP,
          ...SECURITY_HEADERS,
        };
        const byteRange = req.headers.range ? parseByteRange(req.headers.range, content.length) : null;
        if (byteRange?.invalid) {
          res.writeHead(416, {
            ...baseHeaders,
            'Content-Range': `bytes */${content.length}`,
          });
          res.end();
          return;
        }
        if (byteRange) {
          const slice = content.subarray(byteRange.start, byteRange.end + 1);
          res.writeHead(206, {
            ...baseHeaders,
            'Content-Range': `bytes ${byteRange.start}-${byteRange.end}/${content.length}`,
            'Content-Length': String(slice.length),
          });
          res.end(req.method === 'HEAD' ? undefined : slice);
          return;
        }
        const compressible = ['.html', '.css', '.js', '.json', '.svg'].includes(ext);
        const acceptEnc = String(req.headers?.['accept-encoding'] || '').toLowerCase();
        if (req.method === 'GET' && compressible && content.length > 1024 && acceptEnc.includes('gzip')) {
          const gz = await gzipAsync(content);
          res.writeHead(200, {
            ...baseHeaders,
            'Content-Encoding': 'gzip',
            'Content-Length': String(gz.length),
          });
          res.end(gz);
          return;
        }
        res.writeHead(200, {
          ...baseHeaders,
          'Content-Length': String(content.length),
        });
        res.end(req.method === 'HEAD' ? undefined : content);
      } catch (err) {
        if (err.code === 'ENOENT') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        throw err;
      }
    } catch (err) {
      console.error('[DASHBOARD]', err);
      if (!res.headersSent) {
        sendJson(res, err.statusCode || 500, {
          error: err.statusCode === 413 ? 'คำขอมีข้อมูลขนาดใหญ่เกินกำหนด (สูงสุด 1 MiB)' : 'Internal Server Error',
        });
      }
    }
    });
  });

  server.listen(port, '127.0.0.1', () => {
    const profile = getBotProfile(process.env.BOT_PROFILE || ENV.botProfile);
    console.log(`🌐 Yume Network Web Dashboard [${profile.shortName}] เปิดแล้วที่ http://127.0.0.1:${port}`);
  });

  return server;
}

export function stopDashboardServer() {
  return new Promise((resolve) => {
    activeBroadcast = null;
    if (broadcastDebounceTimer) {
      clearTimeout(broadcastDebounceTimer);
      broadcastDebounceTimer = null;
    }
    if (liveRefreshTimer) {
      clearInterval(liveRefreshTimer);
      liveRefreshTimer = null;
    }
    if (eventLoopDelayMonitor) {
      try {
        eventLoopDelayMonitor.disable();
      } catch {
        // ignore
      }
      eventLoopDelayMonitor = null;
    }
    if (unsubscribeState) {
      unsubscribeState();
      unsubscribeState = null;
    }
    staticFileCache.clear();
    clearInMemoryAuthCaches();
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    if (!server) return resolve();
    const s = server;
    server = null;
    s.close(() => resolve());
    if (typeof s.closeAllConnections === 'function') {
      s.closeAllConnections();
    }
  });
}
