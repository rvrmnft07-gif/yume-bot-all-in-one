import { AuditLogEvent, ChannelType } from 'discord.js';
import {
  getTrackedChannelInfo,
  isBotCreatedChannel,
  listTrackedChannelsForGuild,
  removeTrackedChannel,
  saveTrackedChannel,
} from '../../storage.js';

export function markBotCreatedChannel(guild, channel, moduleTag = '') {
  if (!guild?.id || !channel?.id) return null;
  return saveTrackedChannel(
    {
      channelId: channel.id,
      guildId: guild.id,
      name: channel.name || '',
      channelType: Number(channel.type ?? 0),
      parentId: channel.parentId || '',
      source: 'bot',
      creatorId: guild.client?.user?.id || 'bot',
      moduleTag: String(moduleTag || ''),
      protected: false,
    },
    guild.id,
  );
}

export function markProtectedChannel(guild, channel, source = 'owner', creatorId = '') {
  if (!guild?.id || !channel?.id) return null;
  const existing = getTrackedChannelInfo(channel.id);
  if (existing && existing.source === 'bot' && !existing.protected) {
    return existing;
  }
  return saveTrackedChannel(
    {
      channelId: channel.id,
      guildId: guild.id,
      name: channel.name || '',
      channelType: Number(channel.type ?? 0),
      parentId: channel.parentId || '',
      source,
      creatorId: String(creatorId || existing?.creatorId || ''),
      moduleTag: existing?.moduleTag || '',
      protected: true,
    },
    guild.id,
  );
}

export async function trackObservedChannelCreate(channel) {
  if (!channel?.guild || !channel?.id) return null;
  await new Promise((resolve) => setTimeout(resolve, 120));

  const existing = getTrackedChannelInfo(channel.id);
  if (existing) return existing;

  const guild = channel.guild;
  const botId = guild.client?.user?.id || '';
  let executorId = '';
  try {
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.ChannelCreate,
      limit: 5,
    });
    const entry = logs?.entries?.find((e) => e?.target?.id === channel.id);
    if (entry?.executor?.id) executorId = entry.executor.id;
  } catch {
    // Missing Audit Log permission or mock guild: default safely to protected.
  }

  if (botId && executorId === botId) {
    return markBotCreatedChannel(guild, channel, 'observed_bot');
  }
  const source = executorId && executorId === guild.ownerId ? 'owner' : 'manual';
  return markProtectedChannel(guild, channel, source, executorId);
}

export function trackObservedChannelDelete(channel) {
  if (!channel?.id) return;
  removeTrackedChannel(channel.id);
}

export function canBotDeleteChannel(guildId, channelId) {
  return isBotCreatedChannel(guildId, channelId);
}

export function syncGuildChannelsInventory(guild) {
  if (!guild?.id || !guild.channels?.cache) return [];
  const synced = [];
  for (const ch of guild.channels.cache.values()) {
    if (!ch?.id) continue;
    const existing = getTrackedChannelInfo(ch.id);
    if (existing) {
      synced.push(
        saveTrackedChannel(
          {
            ...existing,
            name: ch.name || existing.name,
            channelType: Number(ch.type ?? existing.channelType),
            parentId: ch.parentId || '',
          },
          guild.id,
        ),
      );
    } else {
      synced.push(markProtectedChannel(guild, ch, 'manual'));
    }
  }
  return synced;
}

export function getGuildChannelInventory(guild) {
  if (!guild?.id) {
    return {
      categories: [],
      channels: [],
      counts: { total: 0, botCreated: 0, protectedCount: 0 },
    };
  }

  syncGuildChannelsInventory(guild);
  const trackedById = new Map(
    listTrackedChannelsForGuild(guild.id).map((row) => [row.channelId, row]),
  );

  const all = [...guild.channels.cache.values()].sort(
    (a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0),
  );
  const categories = [];
  const channels = [];

  for (const ch of all) {
    const tracked = trackedById.get(ch.id);
    const source = tracked?.source || 'manual';
    const isProtected = tracked ? Boolean(tracked.protected) : true;
    const base = {
      id: ch.id,
      name: ch.name,
      type: ch.type,
      source,
      protected: isProtected,
      moduleTag: tracked?.moduleTag || '',
    };
    if (ch.type === ChannelType.GuildCategory) {
      categories.push(base);
    } else {
      channels.push({
        ...base,
        parentId: ch.parentId || null,
        parentName: ch.parent?.name || null,
        isTextBased: Boolean(ch.isTextBased?.()),
        isVoice: ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice,
      });
    }
  }

  const combined = [...categories, ...channels];
  const botCreated = combined.filter((item) => item.source === 'bot' && !item.protected).length;
  return {
    categories,
    channels,
    counts: {
      total: combined.length,
      botCreated,
      protectedCount: combined.length - botCreated,
    },
  };
}
