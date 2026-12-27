// Module Registry สำหรับ Yume Network (Modular Plug and Play v2.3)
// รองรับ 86 ระบบ (72 Core Functions + 14 Raid Shield Systems) พร้อม Schema Config และ Default Channel Fallback

import {
  getBotProfile,
  getModulesForProfile,
  isModuleInProfile,
} from '../botProfiles.js';

export const MODULE_GROUPS = {
  community: { id: 'community', label: 'ต้อนรับ & คอมมูนิตี้', emoji: '👋' },
  economy: { id: 'economy', label: 'เศรษฐกิจ ร้านค้า & ไนโต', emoji: '💰' },
  gang: { id: 'gang', label: 'แก๊ง & หาตี้เล่นเกม', emoji: '🔥' },
  voice: { id: 'voice', label: 'ห้องเสียง เพลง & สื่อ', emoji: '🔊' },
  logging: { id: 'logging', label: 'บันทึกกิจกรรม (Logs)', emoji: '📝' },
  roles: { id: 'roles', label: 'ระบบยศอัตโนมัติ', emoji: '🎭' },
  support: { id: 'support', label: 'ช่วยเหลือ & ทีมงาน', emoji: '🎫' },
  engagement: { id: 'engagement', label: 'ประกาศ & กิจกรรม', emoji: '🎉' },
  automation: { id: 'automation', label: 'ระบบอัตโนมัติ & ฟีด', emoji: '⚙️' },
  admin: { id: 'admin', label: 'จัดการโครงสร้าง & แอดมิน', emoji: '🛠️' },
  infra: { id: 'infra', label: 'โครงสร้างข้อมูล & Dashboard', emoji: '🗄️' },
  security: { id: 'security', label: 'ความปลอดภัย Raid Shield', emoji: '🛡️' },
};

const moduleMap = new Map();

export function registerModule(mod) {
  if (!mod || !mod.id) {
    throw new Error('Module must have a unique id');
  }
  moduleMap.set(mod.id, {
    version: '2.2.0',
    defaultEnabled: false,
    requiresChannel: false,
    defaultChannelKey: null,
    category: 'core',
    group: mod.category === 'shield' ? 'security' : 'community',
    emoji: '🧩',
    description: '',
    capabilities: [],
    commands: [],
    configSchema: {},
    ...mod,
  });
}

export function registerModules(modules) {
  for (const mod of modules) {
    registerModule(mod);
  }
}

export function getModule(id) {
  return moduleMap.get(id) || null;
}

export function getAllModules(options = {}) {
  const all = [...moduleMap.values()];
  if (options.respectProfile) {
    return getModulesForProfile(all, options.profileId || process.env.BOT_PROFILE);
  }
  return all;
}

export function getProfileModuleCounts(profileId = process.env.BOT_PROFILE) {
  const list = getAllModules({ respectProfile: true, profileId });
  return {
    total: list.length,
    core: list.filter((m) => m.category === 'core').length,
    shield: list.filter((m) => m.category === 'shield').length,
    allTotal: moduleMap.size,
    profileId: getBotProfile(profileId).id,
  };
}

export function getModulesByCategory(category) {
  return [...moduleMap.values()].filter((m) => m.category === category);
}

export function getModulesByGroup(group) {
  return [...moduleMap.values()].filter((m) => m.group === group);
}

export function getModuleCounts() {
  const all = getAllModules();
  return {
    total: all.length,
    core: all.filter((m) => m.category === 'core').length,
    shield: all.filter((m) => m.category === 'shield').length,
  };
}

export function isModuleEnabled(state, moduleId) {
  const mod = getModule(moduleId);
  if (!mod) return false;
  if (
    !['dashboard_auth', 'multi_guild_support'].includes(mod.id) &&
    !isModuleInProfile(mod, process.env.BOT_PROFILE)
  ) {
    return false;
  }
  const saved = state?.modules?.[moduleId];
  if (typeof saved?.enabled === 'boolean') return saved.enabled;
  return Boolean(mod.defaultEnabled);
}

/**
 * คืนค่า Channel ID ที่ใช้งานจริงของโมดูล พร้อมแหล่งที่มา ('bound' | 'default' | 'none')
 */
export function getModuleChannelInfo(state, moduleId, fallbackKey = null) {
  const mod = getModule(moduleId);
  const bound = state?.modules?.[moduleId]?.channelId;
  if (bound) {
    return { channelId: bound, source: 'bound', channelKey: null };
  }
  const effectiveKey = fallbackKey || mod?.defaultChannelKey || null;
  if (effectiveKey && state?.channels?.[effectiveKey]) {
    return {
      channelId: state.channels[effectiveKey],
      source: 'default',
      channelKey: effectiveKey,
    };
  }
  return { channelId: null, source: 'none', channelKey: effectiveKey };
}

export function getModuleChannelId(state, moduleId, fallbackKey = null) {
  return getModuleChannelInfo(state, moduleId, fallbackKey).channelId;
}

export function getDefaultConfig(modOrId) {
  const mod = typeof modOrId === 'string' ? getModule(modOrId) : modOrId;
  if (!mod?.configSchema) return {};
  const defaults = {};
  for (const [key, field] of Object.entries(mod.configSchema)) {
    defaults[key] = field.default;
  }
  return defaults;
}

export function sanitizeModuleConfigPatch(modOrId, patch = {}) {
  const mod = typeof modOrId === 'string' ? getModule(modOrId) : modOrId;
  const schema = mod?.configSchema || {};
  const cleaned = {};
  const errors = [];

  for (const [key, rawValue] of Object.entries(patch || {})) {
    const field = schema[key];
    if (!field) continue;

    if (field.type === 'boolean') {
      if (typeof rawValue === 'boolean') {
        cleaned[key] = rawValue;
      } else if (rawValue === 'true' || rawValue === 'false') {
        cleaned[key] = rawValue === 'true';
      } else {
        errors.push(`ค่า ${key} ต้องเป็น true/false`);
      }
      continue;
    }

    if (field.type === 'number') {
      const num = Number(rawValue);
      if (!Number.isFinite(num)) {
        errors.push(`ค่า ${key} ต้องเป็นตัวเลข`);
        continue;
      }
      const normalized = field.integer === false ? num : Math.round(num);
      const min = typeof field.min === 'number' ? field.min : -Infinity;
      const max = typeof field.max === 'number' ? field.max : Infinity;
      cleaned[key] = Math.max(min, Math.min(max, normalized));
      continue;
    }

    if (field.type === 'select') {
      const allowed = (field.options || []).map((o) => (typeof o === 'string' ? o : o.value));
      if (allowed.includes(rawValue)) {
        cleaned[key] = rawValue;
      } else {
        errors.push(`ค่า ${key} ไม่อยู่ในตัวเลือกที่กำหนด`);
      }
      continue;
    }

    if (field.type === 'string' || field.type === 'textarea') {
      const text = String(rawValue ?? '').trim();
      const maxLen = typeof field.maxLength === 'number' ? field.maxLength : 500;
      if (!text && field.required) {
        errors.push(`กรุณากรอกค่า ${field.label || key}`);
        continue;
      }
      cleaned[key] = text.slice(0, maxLen);
    }
  }

  return { config: cleaned, errors };
}

export function getModuleConfig(state, moduleId) {
  const mod = getModule(moduleId);
  const defaults = getDefaultConfig(mod);
  const savedCfg = state?.modules?.[moduleId]?.config || {};
  const { config } = sanitizeModuleConfigPatch(mod, savedCfg);
  return { ...defaults, ...config };
}

export function applyModuleToggle(state, moduleId, enabled, actorTag = 'System') {
  state.modules ??= {};
  const prev = state.modules[moduleId] || {};
  state.modules[moduleId] = {
    ...prev,
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString(),
    updatedBy: actorTag,
  };
  return state.modules[moduleId];
}

export function applyModuleConfig(state, moduleId, patch, actorTag = 'System', reset = false) {
  const mod = getModule(moduleId);
  if (!mod) throw new Error(`ไม่พบโมดูล ${moduleId}`);
  state.modules ??= {};
  const prev = state.modules[moduleId] || {};

  if (reset) {
    const nextEntry = { ...prev };
    delete nextEntry.config;
    nextEntry.updatedAt = new Date().toISOString();
    nextEntry.updatedBy = actorTag;
    state.modules[moduleId] = nextEntry;
    return { config: getDefaultConfig(mod), errors: [] };
  }

  const { config, errors } = sanitizeModuleConfigPatch(mod, patch);
  if (errors.length) {
    return { config: getModuleConfig(state, moduleId), errors };
  }

  const merged = { ...(prev.config || {}), ...config };
  state.modules[moduleId] = {
    ...prev,
    enabled: typeof prev.enabled === 'boolean' ? prev.enabled : Boolean(mod.defaultEnabled),
    config: merged,
    updatedAt: new Date().toISOString(),
    updatedBy: actorTag,
  };
  return { config: getModuleConfig(state, moduleId), errors: [] };
}

export function syncDefaultModuleChannels(state, actorTag = 'System') {
  state.modules ??= {};
  const now = new Date().toISOString();
  const synced = [];

  for (const mod of getAllModules()) {
    if (!mod.defaultChannelKey) continue;
    const defaultChId = state.channels?.[mod.defaultChannelKey];
    if (!defaultChId) continue;

    const prev = state.modules[mod.id] || {};
    if (prev.channelId) continue;

    state.modules[mod.id] = {
      ...prev,
      enabled: typeof prev.enabled === 'boolean' ? prev.enabled : Boolean(mod.defaultEnabled),
      channelId: defaultChId,
      messageIds: Array.isArray(prev.messageIds) ? prev.messageIds : [],
      updatedAt: now,
      updatedBy: actorTag,
    };
    synced.push({ moduleId: mod.id, channelId: defaultChId, channelKey: mod.defaultChannelKey });
  }

  return synced;
}

export function formatTemplate(template, vars = {}) {
  return String(template ?? '').replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : `{${key}}`,
  );
}
