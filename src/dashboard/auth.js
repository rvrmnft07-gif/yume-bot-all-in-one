import crypto from 'node:crypto';
import { PermissionFlagsBits } from 'discord.js';
import {
  createDashboardUser,
  deleteAllDashboardSessions,
  deleteDashboardSession,
  deleteDashboardSessionsForUser,
  deleteDashboardUser,
  getDashboardSessionByTokenHash,
  getDashboardUserByDiscordId,
  getDashboardUserByEmail,
  getDashboardUserByGoogleSub,
  getDashboardUserById,
  getDashboardUserByUsername,
  listDashboardUsers,
  pruneExpiredDashboardSessions,
  updateDashboardUser,
  upsertDashboardSession,
} from '../db/sqlite.js';
import { getModuleConfig, isModuleEnabled } from '../modules/registry.js';
import { getDataDir } from '../storage.js';

const SESSION_COOKIE_NAME = 'yume_dash_session';
const OAUTH_STATE_COOKIE = 'yume_oauth_state';
const SESSION_TTL_MS = 8 * 3_600_000;
const OAUTH_TTL_MS = 10 * 60_000;
const AUTH_WINDOW_MS = 5 * 60_000;
const AUTH_LOCKOUT_MS = 15 * 60_000;
const AUTH_MAX_FAILURES = 5;

const pendingOauthFlows = new Map();
const failedAuthAttempts = new Map(); // ip -> { count, firstAt, lockedUntil }
const apiRateBuckets = new Map(); // ip -> Array<ts>

export function getClientIp(req) {
  const remote = String(req?.socket?.remoteAddress || '127.0.0.1');
  return remote.replace(/^::ffff:/, '');
}

export function checkAuthRateLimit(ip) {
  const cleanIp = String(ip || '127.0.0.1');
  const now = Date.now();
  const rec = failedAuthAttempts.get(cleanIp);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  if (rec.lockedUntil && rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) };
  }
  if (now - rec.firstAt > AUTH_WINDOW_MS) {
    failedAuthAttempts.delete(cleanIp);
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordAuthFailure(ip) {
  const cleanIp = String(ip || '127.0.0.1');
  const now = Date.now();
  if (failedAuthAttempts.size > 1000) {
    for (const [k, v] of failedAuthAttempts) {
      if (now - v.firstAt > AUTH_LOCKOUT_MS && (!v.lockedUntil || v.lockedUntil <= now)) {
        failedAuthAttempts.delete(k);
      }
    }
  }
  const existing = failedAuthAttempts.get(cleanIp);
  const resetWindow = !existing || now - existing.firstAt > AUTH_WINDOW_MS;
  const count = resetWindow ? 1 : existing.count + 1;
  const firstAt = resetWindow ? now : existing.firstAt;
  const lockedUntil = count >= AUTH_MAX_FAILURES ? now + AUTH_LOCKOUT_MS : 0;
  failedAuthAttempts.set(cleanIp, { count, firstAt, lockedUntil });
  return {
    count,
    locked: Boolean(lockedUntil),
    lockedNow: count === AUTH_MAX_FAILURES,
    retryAfterSec: lockedUntil ? Math.ceil(AUTH_LOCKOUT_MS / 1000) : 0,
  };
}

export function clearAuthFailures(ip) {
  failedAuthAttempts.delete(String(ip || '127.0.0.1'));
}

export function checkApiRateLimit(ip, limit = 120, windowMs = 10_000) {
  const cleanIp = String(ip || '127.0.0.1');
  const now = Date.now();
  if (apiRateBuckets.size > 1000) {
    for (const [k, list] of apiRateBuckets) {
      const fresh = list.filter((ts) => now - ts <= windowMs);
      if (fresh.length) apiRateBuckets.set(k, fresh);
      else apiRateBuckets.delete(k);
    }
  }
  const list = (apiRateBuckets.get(cleanIp) || []).filter((ts) => now - ts <= windowMs);
  list.push(now);
  apiRateBuckets.set(cleanIp, list);
  return list.length <= limit;
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function sanitizePublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email || '',
    discordId: user.discordId || null,
    discordTag: user.discordTag || '',
    googleLinked: Boolean(user.googleSub),
    avatarUrl: user.avatarUrl || '',
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
  };
}

export function parseCookies(req) {
  const raw = String(req.headers?.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = '';
    }
  }
  return out;
}

export function getOAuthProviderConfig(port = 3000) {
  const discordClientId = String(process.env.DISCORD_CLIENT_ID || '').trim();
  const discordClientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
  const discordRedirectUri =
    String(process.env.DISCORD_REDIRECT_URI || '').trim() ||
    `http://127.0.0.1:${port}/auth/discord/callback`;

  const googleClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const googleRedirectUri =
    String(process.env.GOOGLE_REDIRECT_URI || '').trim() ||
    `http://127.0.0.1:${port}/auth/google/callback`;

  return {
    discord: {
      enabled: Boolean(discordClientId && discordClientSecret),
      clientId: discordClientId,
      clientSecret: discordClientSecret,
      redirectUri: discordRedirectUri,
    },
    google: {
      enabled: Boolean(googleClientId && googleClientSecret),
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      redirectUri: googleRedirectUri,
    },
  };
}

export function getExpectedPasscode(state) {
  const cfg = getModuleConfig(state, 'dashboard_auth');
  const customPasscode = String(cfg.passcode || '').trim();
  return customPasscode || String(process.env.DASHBOARD_PASSCODE || '').trim();
}

export function createSessionForUser(userId, provider = 'local') {
  const dataDir = getDataDir();
  pruneExpiredDashboardSessions(dataDir);
  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  upsertDashboardSession(dataDir, { tokenHash, userId, provider, expiresAt });
  updateDashboardUser(dataDir, userId, { lastLoginAt: new Date().toISOString() });
  return {
    rawToken,
    cookieHeader: `${SESSION_COOKIE_NAME}=${rawToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  };
}

export function clearSessionFromRequest(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (rawToken) {
    deleteDashboardSession(getDataDir(), hashToken(rawToken));
  }
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function getSessionUserFromRequest(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const dataDir = getDataDir();
  const session = getDashboardSessionByTokenHash(dataDir, hashToken(rawToken));
  if (!session) return null;
  const user = getDashboardUserById(dataDir, session.userId);
  if (!user || user.status !== 'approved' || !['owner', 'admin'].includes(user.role)) {
    deleteDashboardSession(dataDir, session.tokenHash);
    return null;
  }
  return { user, session };
}

export function isRequestAuthorized(req, state) {
  if (!isModuleEnabled(state, 'dashboard_auth')) return true;
  return Boolean(getSessionUserFromRequest(req));
}

export function clearInMemoryAuthCaches() {
  pendingOauthFlows.clear();
  failedAuthAttempts.clear();
  apiRateBuckets.clear();
}

export function invalidateAllDashboardSessions() {
  deleteAllDashboardSessions(getDataDir());
}

export function ensurePasscodeOwnerUser() {
  const dataDir = getDataDir();
  const existing = getDashboardUserById(dataDir, 'owner-passcode');
  if (existing) {
    if (existing.status !== 'approved' || existing.role !== 'owner') {
      return updateDashboardUser(dataDir, existing.id, { role: 'owner', status: 'approved' });
    }
    return existing;
  }
  return createDashboardUser(dataDir, {
    id: 'owner-passcode',
    username: 'owner',
    displayName: 'Server Owner',
    role: 'owner',
    status: 'approved',
  });
}

export function loginWithPasscode(passcode, state) {
  const expected = getExpectedPasscode(state);
  if (expected.length < 5) {
    return {
      ok: false,
      statusCode: 503,
      error: 'กรุณาตั้งรหัส Dashboard อย่างน้อย 5 ตัวอักษรผ่าน DASHBOARD_PASSCODE หรือการตั้งค่าโมดูล',
    };
  }
  const actualBuf = Buffer.from(String(passcode || ''));
  const expectedBuf = Buffer.from(String(expected));
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, statusCode: 401, error: 'รหัสผ่านไม่ถูกต้อง' };
  }
  const ownerUser = ensurePasscodeOwnerUser();
  const session = createSessionForUser(ownerUser.id, 'passcode');
  return { ok: true, user: sanitizePublicUser(ownerUser), cookieHeader: session.cookieHeader };
}

export function registerLocalDashboardUser({ username, displayName, password, email = '', bootstrapPasscode = '' }, state) {
  const cleanUsername = String(username || '').trim();
  const cleanDisplay = String(displayName || cleanUsername).trim().slice(0, 60);
  const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 120);
  const cleanPass = String(password || '');

  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUsername)) {
    return { ok: false, statusCode: 400, error: 'ชื่อผู้ใช้ต้องเป็น a-z, 0-9, ., _, - ยาว 3–32 ตัวอักษร' };
  }
  if (cleanPass.length < 6) {
    return { ok: false, statusCode: 400, error: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' };
  }

  const dataDir = getDataDir();
  if (getDashboardUserByUsername(dataDir, cleanUsername)) {
    return { ok: false, statusCode: 409, error: 'ชื่อผู้ใช้นี้มีในระบบแล้ว' };
  }
  if (cleanEmail && getDashboardUserByEmail(dataDir, cleanEmail)) {
    return { ok: false, statusCode: 409, error: 'อีเมลนี้ถูกใช้งานแล้ว' };
  }

  let role = 'member';
  let status = 'pending';
  const expectedPasscode = getExpectedPasscode(state);
  if (bootstrapPasscode && expectedPasscode.length >= 5 && bootstrapPasscode === expectedPasscode) {
    role = 'owner';
    status = 'approved';
  }

  const user = createDashboardUser(dataDir, {
    id: `usr_${crypto.randomUUID()}`,
    username: cleanUsername,
    displayName: cleanDisplay,
    email: cleanEmail,
    passwordHash: hashPassword(cleanPass),
    role,
    status,
  });

  if (status === 'approved') {
    const session = createSessionForUser(user.id, 'local');
    return { ok: true, approved: true, user: sanitizePublicUser(user), cookieHeader: session.cookieHeader };
  }
  return {
    ok: true,
    approved: false,
    pending: true,
    user: sanitizePublicUser(user),
    message: 'สมัครสมาชิกสำเร็จ! บัญชีของคุณอยู่ในสถานะรออนุมัติจากเจ้าของเซิร์ฟเวอร์ (ไม่สามารถเข้าหน้า Dashboard ได้จนกว่าจะได้รับสิทธิ์แอดมิน)',
  };
}

export function loginWithLocalCredentials({ username, password }) {
  const dataDir = getDataDir();
  const user = getDashboardUserByUsername(dataDir, username) || getDashboardUserByEmail(dataDir, username);
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    return { ok: false, statusCode: 401, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  if (user.status === 'pending') {
    return {
      ok: false,
      statusCode: 403,
      error: 'บัญชีของคุณกำลังรออนุมัติจากเจ้าของเซิร์ฟเวอร์ (เข้าหน้า Dashboard ได้เฉพาะเจ้าของ/แอดมินเท่านั้น)',
    };
  }
  if (user.status !== 'approved' || !['owner', 'admin'].includes(user.role)) {
    return { ok: false, statusCode: 403, error: 'บัญชีนี้ไม่ได้รับสิทธิ์เข้าถึงหน้า Dashboard' };
  }
  const session = createSessionForUser(user.id, 'local');
  return { ok: true, user: sanitizePublicUser(user), cookieHeader: session.cookieHeader };
}

export async function verifyDiscordGuildAccess(guild, state, discordId) {
  if (!discordId) return { isOwner: false, isAdmin: false };
  const envOwnerId = String(process.env.DASHBOARD_OWNER_DISCORD_ID || '').trim();
  if ((guild?.ownerId && guild.ownerId === discordId) || (envOwnerId && envOwnerId === discordId)) {
    return { isOwner: true, isAdmin: true };
  }
  if (Array.isArray(state?.adminUserIds) && state.adminUserIds.includes(discordId)) {
    return { isOwner: false, isAdmin: true };
  }
  if (guild?.members) {
    const member =
      guild.members.cache?.get?.(discordId) ||
      (await guild.members.fetch?.(discordId).catch(() => null));
    if (member?.permissions?.has?.(PermissionFlagsBits.Administrator)) {
      return { isOwner: false, isAdmin: true };
    }
  }
  return { isOwner: false, isAdmin: false };
}

export async function completeDiscordOAuthLogin({ discordUser, guild, state, linkToUserId = null }) {
  const dataDir = getDataDir();
  const discordId = String(discordUser.id);
  const discordTag = discordUser.global_name || discordUser.username || discordId;
  const avatarUrl = discordUser.avatar
    ? `https://cdn.discordapp.com/avatars/${encodeURIComponent(discordId)}/${encodeURIComponent(discordUser.avatar)}.${discordUser.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`
    : '';

  if (linkToUserId) {
    const existingOwner = getDashboardUserById(dataDir, linkToUserId);
    if (!existingOwner) return { ok: false, error: 'ไม่พบบัญชีปลายทางสำหรับเชื่อมต่อ' };
    const conflict = getDashboardUserByDiscordId(dataDir, discordId);
    if (conflict && conflict.id !== existingOwner.id) {
      return { ok: false, error: 'บัญชี Discord นี้ถูกเชื่อมกับผู้ใช้อื่นแล้ว' };
    }
    const updated = updateDashboardUser(dataDir, existingOwner.id, {
      discordId,
      discordTag,
      avatarUrl: avatarUrl || existingOwner.avatarUrl,
    });
    return { ok: true, linked: true, user: sanitizePublicUser(updated) };
  }

  const access = await verifyDiscordGuildAccess(guild, state, discordId);
  let user = getDashboardUserByDiscordId(dataDir, discordId);

  if (!user) {
    const baseName = `dc_${String(discordUser.username || discordId).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 20) || discordId.slice(-6)}`;
    const uniqueUsername = getDashboardUserByUsername(dataDir, baseName) ? `${baseName}_${discordId.slice(-4)}` : baseName;
    user = createDashboardUser(dataDir, {
      id: `usr_${crypto.randomUUID()}`,
      username: uniqueUsername,
      displayName: discordTag,
      discordId,
      discordTag,
      avatarUrl,
      role: access.isOwner ? 'owner' : access.isAdmin ? 'admin' : 'member',
      status: access.isOwner || access.isAdmin ? 'approved' : 'pending',
    });
  } else {
    const nextRole = access.isOwner ? 'owner' : (access.isAdmin && user.role !== 'owner' ? 'admin' : user.role);
    const nextStatus = access.isOwner || access.isAdmin ? 'approved' : user.status;
    user = updateDashboardUser(dataDir, user.id, {
      displayName: discordTag,
      discordTag,
      avatarUrl: avatarUrl || user.avatarUrl,
      role: nextRole,
      status: nextStatus,
    });
  }

  if (user.status !== 'approved' || !['owner', 'admin'].includes(user.role)) {
    return {
      ok: false,
      pending: true,
      user: sanitizePublicUser(user),
      reason: 'pending_discord',
    };
  }

  const session = createSessionForUser(user.id, 'discord');
  return { ok: true, user: sanitizePublicUser(user), cookieHeader: session.cookieHeader };
}

export function completeGoogleOAuthLogin({ googleUser, linkToUserId = null }) {
  const dataDir = getDataDir();
  const sub = String(googleUser.sub || '');
  const email = String(googleUser.email || '').trim().toLowerCase();
  const displayName = String(googleUser.name || email || 'Google User').slice(0, 60);
  const avatarUrl = String(googleUser.picture || '');

  if (linkToUserId) {
    const existingOwner = getDashboardUserById(dataDir, linkToUserId);
    if (!existingOwner) return { ok: false, error: 'ไม่พบบัญชีปลายทางสำหรับเชื่อมต่อ' };
    const conflict = getDashboardUserByGoogleSub(dataDir, sub);
    if (conflict && conflict.id !== existingOwner.id) {
      return { ok: false, error: 'บัญชี Google นี้ถูกเชื่อมกับผู้ใช้อื่นแล้ว' };
    }
    const updated = updateDashboardUser(dataDir, existingOwner.id, {
      googleSub: sub,
      email: email || existingOwner.email,
      avatarUrl: existingOwner.avatarUrl || avatarUrl,
    });
    return { ok: true, linked: true, user: sanitizePublicUser(updated) };
  }

  const envOwnerEmail = String(process.env.DASHBOARD_OWNER_EMAIL || '').trim().toLowerCase();
  const isEnvOwner = Boolean(envOwnerEmail && googleUser.email_verified && email === envOwnerEmail);

  let user = getDashboardUserByGoogleSub(dataDir, sub) || (email ? getDashboardUserByEmail(dataDir, email) : null);
  if (!user) {
    const prefix = (email.split('@')[0] || 'google').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 20) || 'google';
    const uniqueUsername = getDashboardUserByUsername(dataDir, `gg_${prefix}`)
      ? `gg_${prefix}_${sub.slice(-4)}`
      : `gg_${prefix}`;
    user = createDashboardUser(dataDir, {
      id: `usr_${crypto.randomUUID()}`,
      username: uniqueUsername,
      displayName,
      email,
      googleSub: sub,
      avatarUrl,
      role: isEnvOwner ? 'owner' : 'member',
      status: isEnvOwner ? 'approved' : 'pending',
    });
  } else {
    user = updateDashboardUser(dataDir, user.id, {
      googleSub: sub,
      email: email || user.email,
      displayName: user.displayName || displayName,
      avatarUrl: avatarUrl || user.avatarUrl,
      role: isEnvOwner ? 'owner' : user.role,
      status: isEnvOwner ? 'approved' : user.status,
    });
  }

  if (user.status !== 'approved' || !['owner', 'admin'].includes(user.role)) {
    return {
      ok: false,
      pending: true,
      user: sanitizePublicUser(user),
      reason: 'pending_google',
    };
  }

  const session = createSessionForUser(user.id, 'google');
  return { ok: true, user: sanitizePublicUser(user), cookieHeader: session.cookieHeader };
}

export function beginOAuthRedirect({ provider, port, mode = 'login', linkUserId = null }) {
  const cfg = getOAuthProviderConfig(port)[provider];
  if (!cfg?.enabled) {
    return { ok: false, error: `${provider} OAuth ยังไม่ได้ตั้งค่าใน .env` };
  }

  // Prune expired OAuth state entries
  const now = Date.now();
  for (const [k, v] of pendingOauthFlows.entries()) {
    if (v.expiresAt <= now) pendingOauthFlows.delete(k);
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  pendingOauthFlows.set(state, {
    provider,
    mode,
    linkUserId,
    codeVerifier,
    expiresAt: now + OAUTH_TTL_MS,
  });

  const cookieHeader = `${OAUTH_STATE_COOKIE}=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`;

  if (provider === 'discord') {
    const authUrl = new URL('https://discord.com/oauth2/authorize');
    authUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: cfg.clientId,
      scope: 'identify',
      redirect_uri: cfg.redirectUri,
      state,
      prompt: 'consent',
    }).toString();
    return { ok: true, url: authUrl.toString(), cookieHeader };
  }

  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return { ok: true, url: authUrl.toString(), cookieHeader };
}

export async function handleOAuthCallback({ provider, url, req, port, guild, guildState }) {
  const cookies = parseCookies(req);
  const receivedState = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const oauthError = url.searchParams.get('error');
  const clearOauthCookie = `${OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

  if (oauthError) {
    return { redirect: '/?authNotice=oauth_cancelled', cookies: [clearOauthCookie] };
  }
  const expectedCookieState = cookies[OAUTH_STATE_COOKIE] || '';
  const flow = pendingOauthFlows.get(receivedState);
  pendingOauthFlows.delete(receivedState);

  const a = Buffer.from(expectedCookieState);
  const b = Buffer.from(receivedState);
  if (!flow || flow.provider !== provider || flow.expiresAt <= Date.now() || !code || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { redirect: '/?authNotice=oauth_invalid_state', cookies: [clearOauthCookie] };
  }

  const cfg = getOAuthProviderConfig(port)[provider];
  if (!cfg?.enabled) {
    return { redirect: '/?authNotice=oauth_not_configured', cookies: [clearOauthCookie] };
  }

  if (provider === 'discord') {
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: cfg.redirectUri,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }),
    });
    if (!tokenRes.ok) {
      return { redirect: '/?authNotice=oauth_failed', cookies: [clearOauthCookie] };
    }
    const tokenJson = await tokenRes.json();
    const userRes = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!userRes.ok) {
      return { redirect: '/?authNotice=oauth_failed', cookies: [clearOauthCookie] };
    }
    const discordUser = await userRes.json();
    const result = await completeDiscordOAuthLogin({
      discordUser,
      guild,
      state: guildState,
      linkToUserId: flow.mode === 'link' ? flow.linkUserId : null,
    });
    if (!result.ok) {
      return { redirect: `/?authNotice=${encodeURIComponent(result.reason || 'oauth_failed')}`, cookies: [clearOauthCookie] };
    }
    return {
      redirect: result.linked ? '/?authNotice=discord_linked' : '/',
      cookies: result.cookieHeader ? [clearOauthCookie, result.cookieHeader] : [clearOauthCookie],
    };
  }

  // Google OAuth2 + PKCE
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code_verifier: flow.codeVerifier,
    }),
  });
  if (!tokenRes.ok) {
    return { redirect: '/?authNotice=oauth_failed', cookies: [clearOauthCookie] };
  }
  const tokenJson = await tokenRes.json();
  const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!userRes.ok) {
    return { redirect: '/?authNotice=oauth_failed', cookies: [clearOauthCookie] };
  }
  const googleUser = await userRes.json();
  const result = completeGoogleOAuthLogin({
    googleUser,
    linkToUserId: flow.mode === 'link' ? flow.linkUserId : null,
  });
  if (!result.ok) {
    return { redirect: `/?authNotice=${encodeURIComponent(result.reason || 'oauth_failed')}`, cookies: [clearOauthCookie] };
  }
  return {
    redirect: result.linked ? '/?authNotice=google_linked' : '/',
    cookies: result.cookieHeader ? [clearOauthCookie, result.cookieHeader] : [clearOauthCookie],
  };
}

export function getDashboardUsersSummary() {
  const users = listDashboardUsers(getDataDir()).map(sanitizePublicUser);
  const pendingCount = users.filter((u) => u.status === 'pending').length;
  return { users, pendingCount };
}

export function manageDashboardUserAccess({ targetId, action, role = 'admin', actorUser }) {
  const dataDir = getDataDir();
  const target = getDashboardUserById(dataDir, targetId);
  if (!target) return { ok: false, statusCode: 404, error: 'ไม่พบบัญชีผู้ใช้' };
  if (actorUser && actorUser.id === target.id && (action === 'revoke' || action === 'delete')) {
    return { ok: false, statusCode: 400, error: 'ไม่สามารถเพิกถอนหรือลบบัญชีของตัวเองที่กำลังใช้งานอยู่ได้' };
  }

  if (action === 'approve') {
    const nextRole = role === 'owner' && actorUser?.role === 'owner' ? 'owner' : 'admin';
    const updated = updateDashboardUser(dataDir, target.id, { role: nextRole, status: 'approved' });
    return { ok: true, user: sanitizePublicUser(updated) };
  }
  if (action === 'revoke') {
    deleteDashboardSessionsForUser(dataDir, target.id);
    const updated = updateDashboardUser(dataDir, target.id, { role: 'member', status: 'revoked' });
    return { ok: true, user: sanitizePublicUser(updated) };
  }
  if (action === 'delete') {
    if (target.id === 'owner-passcode') {
      return { ok: false, statusCode: 400, error: 'ไม่สามารถลบบัญชีเจ้าของระบบตั้งต้นได้' };
    }
    deleteDashboardUser(dataDir, target.id);
    return { ok: true, deletedId: target.id };
  }
  return { ok: false, statusCode: 400, error: 'ไม่รู้จักคำสั่งจัดการสิทธิ์' };
}
