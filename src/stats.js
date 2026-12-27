import { ENV } from './config.js';
import { getModuleConfig, isModuleEnabled } from './modules/registry.js';
import { loadState } from './storage.js';

const debounceTimers = new Map();
const intervalTimers = new Map();

export async function updateServerStats(guild) {
  const state = await loadState(guild.id);
  if (!state.channels || !isModuleEnabled(state, 'server_stats')) return null;

  const cfg = getModuleConfig(state, 'server_stats');
  if (cfg.fetchAllMembers) {
    // ดึงสมาชิกทั้งหมดเพื่อให้นับ Bots/Members ได้แม่นยำ
    await guild.members.fetch().catch(() => {});
  }

  const totalMembers = guild.memberCount;
  const botCount = guild.members.cache.filter((m) => m.user.bot).size;
  const humanCount = totalMembers - botCount;
  const channelCount = guild.channels.cache.size;
  const roleCount = guild.roles.cache.size;

  const updates = [
    ['stat_all', `👥・All Members: ${totalMembers}`],
    ['stat_members', `🧑・Members: ${humanCount}`],
    ['stat_bots', `🤖・Bots: ${botCount}`],
    ['stat_channels', `📁・Channels: ${channelCount}`],
    ['stat_roles', `🎭・Roles: ${roleCount}`],
  ];

  for (const [key, desiredName] of updates) {
    const chId = state.channels[key];
    if (!chId) continue;
    const channel = guild.channels.cache.get(chId);
    if (!channel || channel.name === desiredName) continue;
    await channel.setName(desiredName).catch((err) => {
      console.warn(`[STATS] ไม่สามารถเปลี่ยนชื่อช่อง ${key}:`, err.message);
    });
  }

  return { totalMembers, humanCount, botCount, channelCount, roleCount };
}

export function scheduleStatsUpdate(guild, delayMs = 15_000) {
  const guildId = guild?.id;
  if (!guildId) return;
  const existing = debounceTimers.get(guildId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    debounceTimers.delete(guildId);
    updateServerStats(guild).catch((err) => console.error(`[STATS:${guildId}]`, err));
  }, delayMs);
  timer.unref?.();
  debounceTimers.set(guildId, timer);
}

export function startStatsScheduler(guild) {
  if (!guild?.id) return;
  const previous = intervalTimers.get(guild.id);
  if (previous) clearInterval(previous);
  updateServerStats(guild).catch((err) => console.error('[STATS]', err));
  const timer = setInterval(() => {
    updateServerStats(guild).catch((err) => console.error(`[STATS:${guild.id}]`, err));
  }, ENV.statsUpdateIntervalMs);
  timer.unref?.();
  intervalTimers.set(guild.id, timer);
}

export function stopStatsScheduler(guildId = null) {
  const ids = guildId ? [guildId] : [...new Set([...debounceTimers.keys(), ...intervalTimers.keys()])];
  for (const id of ids) {
    const debounceTimer = debounceTimers.get(id);
    const intervalTimer = intervalTimers.get(id);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    debounceTimers.delete(id);
    intervalTimers.delete(id);
  }
}
