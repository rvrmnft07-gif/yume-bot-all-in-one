// Single-Bot All-in-One Profile, Command Mapping & Token Helpers สำหรับ Yume Sanctuary

export const MODULE_COMMANDS_TABLE = {
  invite_tracker: ['invites'],
  server_stats: ['stats'],
  announce: ['announce'],
  webhook_notify: ['notify'],
  poll: ['poll'],
  suggestion: ['suggest'],
  giveaway: ['giveaway'],
  admin_commands: ['admin'],
  server_setup: ['setup', 'rebuild', 'bot-setup'],
  economy_wallet: ['economy'],
  daily_streak: ['daily'],
  shop_store: ['shop'],
  order_queue: ['order'],
  slip_invoice: ['order'],
  vouch_review: ['vouch'],
  leveling_xp: ['rank', 'leaderboard'],
  custom_profile: ['profile'],
  achievement_badges: ['badges'],
  birthday_system: ['birthday'],
  qotd_system: ['qotd'],
  minigames_pack: ['minigame'],
  gang_manager: ['gang'],
  gang_bank_points: ['gang'],
  gang_private_channels: ['gang'],
  lfg_party_finder: ['party'],
  temp_voice_lobby: ['voice'],
  voice_time_tracker: ['voice'],
  music_radio_player: ['music'],
  warn_system: ['warn'],
  staff_application: ['apply'],
  staff_shift_tracker: ['shift'],
  mod_notes: ['modnote'],
  scheduled_messages: ['schedule'],
  sticky_messages: ['sticky'],
  auto_responder: ['autorespond'],
  social_feed_alerts: ['feed'],
  temp_role_expiry: ['temprole'],
  auto_backup_snapshot: ['backup'],
  data_retention_ttl: ['backup'],
  bot_health_monitor: ['health'],
  role_manager: ['role-create'],
  role_save: ['save-roles', 'restore-roles'],
  opensource_share: ['opensource'],
  maintenance_status: ['maintenance'],
  channel_guard: ['channel-bind', 'plug', 'unplug', 'modules'],
  server_scanner: ['scan'],
  shield_status: ['shield'],
  server_lockdown: ['shield'],
  ability_summary: ['yume'],
};

export const MODULE_CONTEXT_COMMANDS_TABLE = {
  context_report: ['Report Message', 'Report User'],
};

/**
 * โปรไฟล์บอทหลักตัวเดียวแบบ All-in-One ควบคุมทุกโมดูลและทุกคำสั่งครบจบในตัวเดียว
 */
export const BOT_PROFILES = {
  full: {
    id: 'full',
    name: 'Yume All-in-One Bot',
    shortName: 'Main Bot',
    emoji: '👑',
    description: 'บอทหลักตัวเดียวที่ควบคุมทุกโมดูลและทุกคำสั่งครบจบในตัวเดียว',
    commandNames: null,
    contextCommandNames: ['Report Message', 'Report User'],
    defaultPort: 3000,
    defaultDataDirRelative: 'data',
    intents: [
      'Guilds',
      'GuildMembers',
      'GuildInvites',
      'GuildVoiceStates',
      'GuildMessages',
      'GuildMessageReactions',
      'GuildModeration',
      'MessageContent',
    ],
  },
};

export function normalizeBotProfileId() {
  return 'full';
}

export function getAllowedModulesEnvSet() {
  return null;
}

export function getExcludedModulesEnvSet() {
  return new Set();
}

export function getCommandsForModuleIds(moduleIds = [], allModules = []) {
  const modMap = new Map((allModules || []).map((m) => [m.id, m]));
  const slashSet = new Set();
  const contextSet = new Set();

  for (const rawId of Array.isArray(moduleIds) ? moduleIds : []) {
    const modId = String(rawId || '').trim();
    if (!modId) continue;
    for (const cmd of MODULE_COMMANDS_TABLE[modId] || []) {
      slashSet.add(cmd);
    }
    const modObj = modMap.get(modId);
    for (const cmdStr of modObj?.commands || []) {
      slashSet.add(String(cmdStr).replace(/^\//, '').trim());
    }
    for (const ctx of MODULE_CONTEXT_COMMANDS_TABLE[modId] || []) {
      contextSet.add(ctx);
    }
  }
  return {
    slashCommandNames: [...slashSet],
    contextCommandNames: [...contextSet],
  };
}

export function getRequiredIntentsForModules() {
  return [...BOT_PROFILES.full.intents];
}

export function getBotProfile() {
  return BOT_PROFILES.full;
}

export function isModuleInProfile() {
  return true;
}

export function getModulesForProfile(allModules) {
  return [...(allModules || [])];
}

export function isCommandInProfile() {
  return true;
}

export function isContextCommandInProfile() {
  return true;
}

export function getCommandsForProfile(slashCommands, contextCommands = []) {
  return {
    slashCommands: [...slashCommands],
    contextCommands: [...contextCommands],
  };
}

/**
 * ทำความสะอาด Discord Bot Token ที่ผู้ใช้วาง (เช่น ตัด DISCORD_TOKEN=, Bot , เครื่องหมายคำพูด และช่องว่าง)
 */
export function normalizeDiscordBotToken(token) {
  let clean = String(token || '').trim();
  clean = clean.replace(/^DISCORD_TOKEN\s*=\s*/i, '').trim();
  if (
    (clean.startsWith('"') && clean.endsWith('"')) ||
    (clean.startsWith("'") && clean.endsWith("'")) ||
    (clean.startsWith('`') && clean.endsWith('`'))
  ) {
    clean = clean.slice(1, -1).trim();
  }
  clean = clean.replace(/^Bot\s+/i, '').trim();
  return clean.replace(/\s+/g, '');
}

export function extractDiscordBotIdFromToken(token) {
  const raw = normalizeDiscordBotToken(token);
  const firstDot = raw.indexOf('.');
  if (firstDot <= 0) return '';
  try {
    const decoded = Buffer.from(raw.slice(0, firstDot), 'base64url').toString('utf8').trim();
    return /^\d{17,22}$/.test(decoded) ? decoded : '';
  } catch {
    return '';
  }
}

export function parseCsvIds(value) {
  return String(value || '')
    .split(',')
    .map((part) => part.trim())
    .filter((id) => /^\d{17,22}$/.test(id));
}

export function isPlaceholderToken(token) {
  const clean = normalizeDiscordBotToken(token);
  return (
    !clean ||
    clean.includes('ใส่โทเคน') ||
    clean.startsWith('YOUR_') ||
    clean.startsWith('REPLACE_') ||
    (clean.startsWith('<') && clean.endsWith('>'))
  );
}
