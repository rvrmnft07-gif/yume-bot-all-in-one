import fs from 'node:fs';
import path from 'node:path';
import {
  extractDiscordBotIdFromToken,
  isPlaceholderToken,
  normalizeDiscordBotToken,
} from '../../botProfiles.js';
import { appendAuditLog } from '../../storage.js';
import { recordDashboardSystemEvent } from './systemChangelog.js';

export function upsertEnvFileVar(envPath, key, value) {
  const targetPath = path.resolve(envPath || path.resolve(process.cwd(), '.env'));
  const cleanKey = String(key || '').trim();
  if (!cleanKey) throw new Error('Invalid env variable key');
  const nextLine = `${cleanKey}=${String(value ?? '')}`;
  let existing = '';
  if (fs.existsSync(targetPath)) {
    existing = fs.readFileSync(targetPath, 'utf8');
  }
  const hasCrlf = existing.includes('\r\n');
  const eol = hasCrlf ? '\r\n' : '\n';
  const lines = existing ? existing.replace(/^\uFEFF/, '').split(/\r?\n/) : [];
  const pattern = new RegExp(`^\\s*${cleanKey}\\s*=`);
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (!replaced && pattern.test(line)) {
      replaced = true;
      return nextLine;
    }
    return line;
  });
  if (!replaced) {
    if (nextLines.length && nextLines[nextLines.length - 1] !== '') {
      nextLines.push(nextLine);
    } else if (nextLines.length) {
      nextLines[nextLines.length - 1] = nextLine;
      nextLines.push('');
    } else {
      nextLines.push(nextLine, '');
    }
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, nextLines.join(eol), 'utf8');
  return targetPath;
}

export function getMasterBotTokenState(client = null) {
  const rawToken = normalizeDiscordBotToken(process.env.DISCORD_TOKEN);
  const hasToken = Boolean(rawToken && !isPlaceholderToken(rawToken));
  const botId = hasToken ? extractDiscordBotIdFromToken(rawToken) || client?.user?.id || '' : '';
  return {
    hasToken,
    botId,
    botTag: hasToken ? (client?.user?.tag || '') : '',
    ready: Boolean(hasToken && client?.isReady?.()),
    ping: hasToken && Number.isFinite(client?.ws?.ping) && client.ws.ping >= 0 ? Math.round(client.ws.ping) : null,
    uptimeMs: hasToken ? (client?.uptime || 0) : 0,
    pid: process.pid,
    supervised: process.env.YUME_SUPERVISED === '1',
  };
}

export async function saveOrClearMasterToken({
  token = '',
  clearToken = false,
  actorTag = 'Owner',
  envPath = process.env.YUME_ENV_PATH || path.resolve(process.cwd(), '.env'),
  onDisconnect = null,
} = {}) {
  if (clearToken) {
    upsertEnvFileVar(envPath, 'DISCORD_TOKEN', '');
    process.env.DISCORD_TOKEN = '';
    if (typeof onDisconnect === 'function') {
      await onDisconnect();
    }
    if (process.env.YUME_SUPERVISED === '1' && typeof process.send === 'function') {
      try {
        process.send({ type: 'master_env_sync', discordToken: '' }, () => {});
      } catch {
        // ignore IPC error
      }
    }
    recordDashboardSystemEvent({
      eventType: 'module_config',
      moduleId: 'dashboard_auth',
      title: `ลบ Token บอทหลัก (${actorTag})`,
      detail: 'ล้าง DISCORD_TOKEN ออกจาก .env แล้ว (Dashboard ยังเปิดใช้งานต่อได้)',
    });
    await appendAuditLog({
      type: 'master_token_clear',
      moduleId: 'dashboard_auth',
      actor: actorTag,
      detail: 'ลบ Token บอทหลักออกจาก .env แล้ว',
    }).catch(() => {});
    return { ok: true, cleared: true, hasToken: false, botId: '' };
  }

  const cleanToken = normalizeDiscordBotToken(token);
  const parts = cleanToken.split('.');
  const decodedId = extractDiscordBotIdFromToken(cleanToken);
  if (
    isPlaceholderToken(cleanToken) ||
    cleanToken.length < 20 ||
    parts.length !== 3 ||
    parts.some((part) => part.length < 3) ||
    !decodedId
  ) {
    return {
      ok: false,
      statusCode: 400,
      error: 'รูปแบบ Discord Bot Token บอทหลักไม่ถูกต้อง (ต้องเป็น Token 3 ส่วนจาก Bot -> Reset Token)',
    };
  }

  upsertEnvFileVar(envPath, 'DISCORD_TOKEN', cleanToken);
  process.env.DISCORD_TOKEN = cleanToken;
  if (process.env.YUME_SUPERVISED === '1' && typeof process.send === 'function') {
    try {
      process.send({ type: 'master_env_sync', discordToken: cleanToken }, () => {});
    } catch {
      // ignore IPC error
    }
  }
  recordDashboardSystemEvent({
    eventType: 'module_config',
    moduleId: 'dashboard_auth',
    title: `อัปเดต Token บอทหลัก (${actorTag})`,
    detail: `ตั้งค่า Bot ID ${decodedId} ลงใน .env แล้ว`,
  });
  await appendAuditLog({
    type: 'master_token_save',
    moduleId: 'dashboard_auth',
    actor: actorTag,
    detail: `อัปเดต Token บอทหลัก (Bot ID ${decodedId})`,
  }).catch(() => {});

  return { ok: true, cleared: false, hasToken: true, botId: decodedId };
}
