import { ActivityType, EmbedBuilder } from 'discord.js';
import { getModuleConfig, isModuleEnabled } from '../registry.js';
import { loadMaintenanceStatus, loadState, onStateSaved, saveState } from '../../storage.js';
import { cleanupTrackedSystemMessages, upsertSingleChannelMessage } from '../core/singleMessage.js';
import { MAINTENANCE_MODES } from './maintenance.js';

const ACTIVITY_TYPES = {
  Streaming: ActivityType.Streaming,
  Playing: ActivityType.Playing,
  Watching: ActivityType.Watching,
  Listening: ActivityType.Listening,
};
const VALID_STATUSES = new Set(['online', 'idle', 'dnd', 'invisible']);
const DEFAULT_STREAM_URL = 'https://www.twitch.tv/discord';

let timer = null;
let clientRef = null;
let guildProvider = null;
let unsubscribeState = null;
let tickPromise = null;

export const DEFAULT_BOT_PRESENCE = {
  activityType: 'Streaming',
  mode: 'rotate',
  template: '({time}) // ({date})',
  framesText: '({time}) // ({date})\n✨ ยินดีต้อนรับสู่ {guild}\n🛡️ Yume Network Raid Shield',
  stateText: '👥 {members} สมาชิก • {guild}',
  streamUrl: DEFAULT_STREAM_URL,
  largeImageUrl: '',
  smallImageUrl: '',
  onlineStatus: 'online',
  intervalMs: 60_000,
  liveChannelId: '',
};

function validHttpUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value).trim());
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

function validStreamUrl(value) {
  const normalized = validHttpUrl(value);
  if (!normalized) return '';
  const hostname = new URL(normalized).hostname.toLowerCase();
  return hostname === 'twitch.tv' || hostname.endsWith('.twitch.tv') ||
    hostname === 'youtube.com' || hostname.endsWith('.youtube.com') ||
    hostname === 'youtu.be' || hostname.endsWith('.youtu.be')
    ? normalized
    : '';
}

export function renderPresenceText(template, guild) {
  const now = new Date();
  const time = new Intl.DateTimeFormat('th-TH', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  const date = new Intl.DateTimeFormat('th-TH', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(now);
  return String(template || '')
    .replaceAll('{time}', time)
    .replaceAll('{date}', date)
    .replaceAll('{guild}', guild?.name || 'Yume Network')
    .replaceAll('{members}', String(guild?.memberCount || 0))
    .slice(0, 128);
}

export function getPresenceFrames(config) {
  const frames = String(config.framesText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(0, 128));
  return frames.length ? frames : [DEFAULT_BOT_PRESENCE.template];
}

export function computeFrameText(config, guild, frameIndex = 0) {
  if (config.mode === 'static') {
    return renderPresenceText(config.template || DEFAULT_BOT_PRESENCE.template, guild);
  }
  const frames = getPresenceFrames(config);
  const index = ((Math.floor(frameIndex) % frames.length) + frames.length) % frames.length;
  return renderPresenceText(frames[index], guild);
}

export function buildLiveBotCardEmbed(guild, config, frameIndex = 0, enabled = true, maintenance = null) {
  const guildIcon = guild?.iconURL?.({ size: 256 }) || undefined;
  const activityType = ACTIVITY_TYPES[config.activityType] ? config.activityType : 'Playing';
  const hasMaintenanceAlert = Boolean(maintenance && maintenance.mode && maintenance.mode !== 'normal');
  const maintMeta = hasMaintenanceAlert ? (MAINTENANCE_MODES[maintenance.mode] || MAINTENANCE_MODES.maintenance) : null;
  const text = hasMaintenanceAlert
    ? `${maintMeta.label}${maintenance.title ? ` — ${maintenance.title}` : ''}`
    : (enabled ? computeFrameText(config, guild, frameIndex) : 'ปิดใช้งานอยู่');
  const stateLine = hasMaintenanceAlert
    ? [maintenance.title || null, maintenance.version ? `📦 ${maintenance.version}` : null, maintenance.message || null].filter(Boolean).join(' • ')
    : (enabled ? renderPresenceText(config.stateText, guild) : '');
  const largeImage = validHttpUrl(config.largeImageUrl);
  const smallImage = validHttpUrl(config.smallImageUrl) || guildIcon;
  const unix = Math.floor(Date.now() / 1000);

  const embed = new EmbedBuilder()
    .setAuthor({ name: `${guild?.name || 'Yume Network'} • สถานะบอต`, ...(smallImage ? { iconURL: smallImage } : {}) })
    .setTitle(
      hasMaintenanceAlert
        ? `${maintMeta.label}${maintenance.version ? ` (${maintenance.version})` : ''}`.slice(0, 256)
        : (enabled ? `🟣 ${activityType}: ${text}`.slice(0, 256) : '⚪ สถานะบอตปิดอยู่'),
    )
    .setDescription([stateLine ? `> ${stateLine}` : null, `🕒 <t:${unix}:F> • <t:${unix}:R>`].filter(Boolean).join('\n\n'))
    .setColor(hasMaintenanceAlert ? maintMeta.color : (enabled ? 0x9b59b6 : 0x64748b))
    .setFooter({ text: 'LIVE_BOT_STATUS' })
    .setTimestamp();

  if (smallImage) embed.setThumbnail(smallImage);
  if (largeImage) embed.setImage(largeImage);
  return embed;
}

export async function applyBotPresence(client, guild, config, enabled, frameIndex = 0, maintenance = null) {
  if (!client?.user) return null;
  if (maintenance && maintenance.mode && maintenance.mode !== 'normal') {
    const maintMeta = MAINTENANCE_MODES[maintenance.mode] || MAINTENANCE_MODES.maintenance;
    const prefix = maintenance.mode === 'maintenance'
      ? '🔧 ปิดปรับปรุง'
      : maintenance.mode === 'updating'
        ? '🔄 กำลังอัปเดต'
        : '✨ อัปเดตใหม่';
    const headline = maintenance.title || maintenance.message || maintMeta.label;
    const versionTag = maintenance.version ? ` (${maintenance.version})` : '';
    const activity = {
      name: `${prefix}${versionTag}: ${headline}`.slice(0, 128),
      type: ActivityType.Watching,
    };
    if (maintenance.message) activity.state = maintenance.message.slice(0, 128);
    client.user.setPresence({ activities: [activity], status: maintMeta.presenceStatus || 'dnd' });
    return { applied: true, maintenanceMode: maintenance.mode, text: activity.name, state: activity.state || null };
  }
  if (!enabled) {
    client.user.setPresence({ activities: [], status: 'online' });
    return { applied: false, text: null };
  }

  const activityType = ACTIVITY_TYPES[config.activityType] ? config.activityType : 'Playing';
  const type = ACTIVITY_TYPES[activityType];
  const activity = {
    name: computeFrameText(config, guild, frameIndex),
    type,
  };
  const stateText = renderPresenceText(config.stateText, guild);
  if (stateText) activity.state = stateText;
  if (type === ActivityType.Streaming) {
    const streamUrl = validStreamUrl(config.streamUrl);
    activity.url = streamUrl || DEFAULT_STREAM_URL;
  }

  const status = VALID_STATUSES.has(config.onlineStatus) ? config.onlineStatus : 'online';
  client.user.setPresence({ activities: [activity], status });
  return { applied: true, text: activity.name, state: activity.state || null };
}

async function updateLiveCard(client, guild, state, config, frameIndex, enabled, maintenance = null) {
  const channelId = String(config.liveChannelId || '').trim();
  const moduleConfig = state.modules?.bot_status?.config;
  const savedId = moduleConfig?.liveMessageId;
  const savedChannelId = moduleConfig?.liveMessageChannelId;
  const previousChannel = savedChannelId
    ? guild?.channels.cache.get(savedChannelId) || (await client.channels.fetch(savedChannelId).catch(() => null))
    : null;

  if (savedId && previousChannel?.isTextBased?.() && previousChannel.messages) {
    const previousMessage = await previousChannel.messages.fetch(savedId).catch(() => null);
    if (previousMessage?.author?.id === client.user?.id && previousMessage.embeds?.[0]?.footer?.text === 'LIVE_BOT_STATUS') {
      if (!channelId || channelId !== savedChannelId) await previousMessage.delete().catch(() => {});
    }
  }

  if (!channelId || !guild) {
    if (guild) await cleanupTrackedSystemMessages({ guild, systemKey: 'panel:bot_status' }).catch(() => {});
    if (moduleConfig?.liveMessageId || moduleConfig?.liveMessageChannelId) {
      moduleConfig.liveMessageId = '';
      moduleConfig.liveMessageChannelId = '';
      await saveState(state);
    }
    return;
  }
  const channel = guild.channels.cache.get(channelId) || (await client.channels.fetch(channelId).catch(() => null));
  if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || !channel.messages) return;

  const embed = buildLiveBotCardEmbed(guild, config, frameIndex, enabled, maintenance);
  const res = await upsertSingleChannelMessage({
    guild,
    channel,
    categoryId: channel.parentId || '',
    systemKey: 'panel:bot_status',
    payload: { embeds: [embed] },
    markerFooterText: 'LIVE_BOT_STATUS',
  }).catch(() => null);
  const sent = res?.message;
  if (sent?.id && (moduleConfig?.liveMessageId !== sent.id || moduleConfig?.liveMessageChannelId !== channel.id)) {
    state.modules ??= {};
    state.modules.bot_status ??= {};
    state.modules.bot_status.config ??= {};
    state.modules.bot_status.config.liveMessageId = sent.id;
    state.modules.bot_status.config.liveMessageChannelId = channel.id;
    await saveState(state);
  }
}

export async function refreshBotPresence() {
  if (!clientRef?.user || tickPromise) return tickPromise;
  tickPromise = (async () => {
    const state = await loadState();
    const config = { ...DEFAULT_BOT_PRESENCE, ...getModuleConfig(state, 'bot_status') };
    const enabled = isModuleEnabled(state, 'bot_status');
    const intervalMs = Math.max(60_000, Math.min(1_800_000, Number(config.intervalMs) || 60_000));
    const frameIndex = Math.floor(Date.now() / intervalMs);
    const guild = guildProvider?.() || null;
    const maintenance = isModuleEnabled(state, 'maintenance_status')
      ? loadMaintenanceStatus(guild?.id)
      : null;
    await applyBotPresence(clientRef, guild, config, enabled, frameIndex, maintenance);
    await updateLiveCard(clientRef, guild, state, config, frameIndex, enabled, maintenance).catch((err) => {
      console.warn('[BOT STATUS] อัปเดตการ์ดสถานะไม่สำเร็จ:', err.message);
    });
  })().catch((err) => {
    console.warn('[BOT STATUS] อัปเดตสถานะบอตไม่สำเร็จ:', err.message);
  }).finally(() => {
    tickPromise = null;
  });
  return tickPromise;
}

export function startBotPresenceScheduler(client, getGuild) {
  stopBotPresenceScheduler();
  clientRef = client;
  guildProvider = getGuild;
  refreshBotPresence();
  timer = setInterval(() => refreshBotPresence(), 60_000);
  timer.unref?.();
  unsubscribeState = onStateSaved((_state, guildId) => {
    if (guildProvider?.()?.id === guildId) refreshBotPresence();
  });
}

export function stopBotPresenceScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  unsubscribeState?.();
  unsubscribeState = null;
  clientRef = null;
  guildProvider = null;
}
