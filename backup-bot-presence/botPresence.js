// สำเนาโค้ดเฉพาะส่วน Bot Gateway Presence (แยกเก็บออกจากระบบหลัก)
import { ActivityType, EmbedBuilder } from 'discord.js';

export const DEFAULT_BOT_PRESENCE = {
  enabled: false,
  activeProfileId: 'default',
  activityType: 'Streaming',
  mode: 'rotate',
  template: '({time}) // ({date})',
  stateText: '👥 {members} สมาชิก • {guild}',
  frames: [
    '({time}) // ({date})',
    '✨ ยินดีต้อนรับสู่ {guild}',
    '🛡️ Yume Network Raid Shield',
  ],
  streamUrl: 'https://www.twitch.tv/discord',
  largeImageUrl: '',
  smallImageUrl: '',
  videoUrl: '',
  liveChannelId: '',
  liveMessageId: '',
  onlineStatus: 'online',
  intervalMs: 15_000,
  profiles: {},
};

const ACTIVITY_TYPE_MAP = {
  Streaming: ActivityType.Streaming,
  Playing: ActivityType.Playing,
  Watching: ActivityType.Watching,
  Listening: ActivityType.Listening,
};

export async function applyBotPresence(client, guild, config, renderFn, computeFn, frameIdx = 0) {
  if (!client?.user) return null;
  if (!config.enabled) {
    client.user.setPresence({ activities: [], status: 'online' });
    return { applied: false, text: null, mode: config.mode };
  }

  const text = computeFn(config, guild, frameIdx);
  const stateLine = config.stateText ? renderFn(config.stateText, guild) : '';
  const type = ACTIVITY_TYPE_MAP[config.activityType] ?? ActivityType.Streaming;
  const activity = { name: text, type };
  if (stateLine) activity.state = stateLine;
  if (type === ActivityType.Streaming) {
    activity.url = config.streamUrl || DEFAULT_BOT_PRESENCE.streamUrl;
  }

  client.user.setPresence({
    activities: [activity],
    status: config.onlineStatus || 'online',
  });

  return { applied: true, text, state: stateLine || null, mode: config.mode };
}

export function buildLiveBotCardEmbed(guild, config, renderFn, computeFn, frameIdx = 0) {
  const guildIcon = guild?.iconURL?.({ size: 256 }) || undefined;
  const text = config.enabled ? computeFn(config, guild, frameIdx) : 'ปิดใช้งานอยู่';
  const stateLine = config.enabled && config.stateText ? renderFn(config.stateText, guild) : '';
  const unix = Math.floor(Date.now() / 1000);

  const embed = new EmbedBuilder()
    .setAuthor({ name: `${guild?.name || 'Yume Network'} • สถานะบอท`, iconURL: config.smallImageUrl || guildIcon })
    .setTitle(config.enabled ? `🟣 ${config.activityType}: ${text}`.slice(0, 256) : '⚪ สถานะบอทปิดอยู่')
    .setDescription([stateLine ? `> ${stateLine}` : null, `🕒 <t:${unix}:F> • <t:${unix}:R>`].filter(Boolean).join('\n\n'))
    .setColor(config.enabled ? 0x9b59b6 : 0x64748b)
    .setFooter({ text: 'LIVE_BOT_STATUS', iconURL: guildIcon })
    .setTimestamp();

  if (config.smallImageUrl || guildIcon) embed.setThumbnail(config.smallImageUrl || guildIcon);
  if (config.largeImageUrl) embed.setImage(config.largeImageUrl);
  return embed;
}
