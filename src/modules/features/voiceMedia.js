import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import {
  ensureGuildBucket,
  loadAutomationData,
  loadState,
  saveAutomationData,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { canBotDeleteChannel, markBotCreatedChannel } from './channelGuard.js';
import {
  handleMusicControlButton as handleMusicButton,
  handleMusicSearchModal,
  handleMusicSelectMenu,
  handleMusicSlashCommand as handleMusicCommand,
  handleMusicVoicePresenceUpdate,
} from './musicPlayer.js';
export {
  handleMusicButton,
  handleMusicSearchModal,
  handleMusicSelectMenu,
  handleMusicCommand,
};

const activeVoiceSessions = new Map(); // key: `${guildId}:${userId}` -> joinTs
const afkTimers = new Map(); // key: `${guildId}:${userId}` -> timeout

function getVoiceBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    tempVoices: {},
    voiceMinutes: {},
    music: { queue: [], nowPlaying: null, paused: false, loop: false },
  }));
}

export function clearVoiceMediaTimers() {
  for (const t of afkTimers.values()) clearTimeout(t);
  afkTimers.clear();
  activeVoiceSessions.clear();
}

export async function handleExtendedVoiceState(oldState, newState) {
  await handleMusicVoicePresenceUpdate(oldState, newState).catch(() => {});
  const guild = newState.guild || oldState.guild;
  const member = newState.member || oldState.member;
  if (!guild || !member || member.user?.bot) return;

  const state = await loadState();
  const data = await loadAutomationData();
  const bucket = getVoiceBucket(data, guild.id);
  let dataChanged = false;

  // 1. Voice Time Tracker
  if (isModuleEnabled(state, 'voice_time_tracker')) {
    const sessKey = `${guild.id}:${member.id}`;
    if (!oldState.channelId && newState.channelId) {
      activeVoiceSessions.set(sessKey, Date.now());
    } else if (oldState.channelId && !newState.channelId) {
      const started = activeVoiceSessions.get(sessKey);
      activeVoiceSessions.delete(sessKey);
      if (started) {
        const mins = Math.max(1, Math.round((Date.now() - started) / 60_000));
        bucket.voiceMinutes[member.id] = (bucket.voiceMinutes[member.id] || 0) + mins;
        dataChanged = true;
      }
    }
  }

  // 2. Temp Voice Lobby (Join-to-Create)
  if (isModuleEnabled(state, 'temp_voice_lobby')) {
    const cfg = getModuleConfig(state, 'temp_voice_lobby');

    // ลบห้องชั่วคราวเมื่อคนออกหมด
    if (oldState.channel && bucket.tempVoices[oldState.channelId]) {
      if (oldState.channel.members.size === 0) {
        delete bucket.tempVoices[oldState.channelId];
        dataChanged = true;
        if (canBotDeleteChannel(guild.id, oldState.channel.id)) {
          await oldState.channel.delete('Temp voice room empty').catch(() => {});
        }
      }
    }

    // สร้างห้องใหม่เมื่อเข้า Lobby
    const isLobby =
      newState.channel &&
      ((cfg.lobbyChannelId && newState.channelId === cfg.lobbyChannelId) ||
        newState.channel.name.toLowerCase().includes('create'));
    if (isLobby) {
      const chName = (cfg.nameTemplate || '🎙️・ห้องของ {user}')
        .replace('{user}', member.user.username)
        .slice(0, 40);
      const created = await guild.channels
        .create({
          name: chName,
          type: ChannelType.GuildVoice,
          parent: state.modules?.temp_voice_lobby?.categoryId || state.categories?.room_zone || newState.channel.parentId || null,
          userLimit: cfg.defaultUserLimit || 0,
          permissionOverwrites: [
            {
              id: member.id,
              allow: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.Connect],
            },
          ],
        })
        .catch(() => null);

      if (created) {
        markBotCreatedChannel(guild, created, 'temp_voice_lobby');
        bucket.tempVoices[created.id] = {
          ownerId: member.id,
          createdAt: new Date().toISOString(),
        };
        dataChanged = true;
        await member.voice.setChannel(created).catch(() => {});
      }
    }
  }

  // 3. AFK Mover
  const afkKey = `${guild.id}:${member.id}`;
  const existingTimer = afkTimers.get(afkKey);
  if (existingTimer) {
    clearTimeout(existingTimer);
    afkTimers.delete(afkKey);
  }
  if (isModuleEnabled(state, 'afk_mover') && newState.channelId) {
    const afkCfg = getModuleConfig(state, 'afk_mover');
    const targetAfkId = afkCfg.afkChannelId || guild.afkChannelId;
    if (targetAfkId && newState.channelId !== targetAfkId && newState.selfDeaf) {
      const delayMs = Math.max(1, afkCfg.afkMinutes || 15) * 60_000;
      const timer = setTimeout(async () => {
        afkTimers.delete(afkKey);
        const freshMember = await guild.members.fetch(member.id).catch(() => null);
        if (freshMember?.voice?.channelId && freshMember.voice.selfDeaf) {
          await freshMember.voice.setChannel(targetAfkId, 'AFK auto-move').catch(() => {});
        }
      }, delayMs);
      afkTimers.set(afkKey, timer);
    }
  }

  if (dataChanged) await saveAutomationData(data);
}

export async function handleVoiceCommand(interaction) {
  const { guild } = interaction;
  const state = await loadState();
  const sub = interaction.options.getSubcommand();

  if (sub === 'top') {
    if (!isModuleEnabled(state, 'voice_time_tracker')) {
      return interaction.reply({ content: '🔴 ระบบนับเวลาห้องเสียงถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const data = await loadAutomationData();
    const bucket = getVoiceBucket(data, guild.id);
    const top = Object.entries(bucket.voiceMinutes)
      .map(([uid, mins]) => ({ uid, mins: Number(mins) || 0 }))
      .filter((x) => x.mins > 0)
      .sort((a, b) => b.mins - a.mins)
      .slice(0, 10);

    const embed = new EmbedBuilder()
      .setTitle('🎙️ อันดับเวลาออนไลน์ห้องเสียง')
      .setDescription(
        top.length
          ? top.map((x, i) => `**${i + 1}.** <@${x.uid}> — **${x.mins}** นาที`).join('\n')
          : 'ยังไม่มีข้อมูลเวลาห้องเสียง',
      )
      .setColor(0x8b5cf6)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'create-lobby') {
    if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้น', ephemeral: true });
    }
    const lobby = await guild.channels.create({
      name: '➕・Join to Create',
      type: ChannelType.GuildVoice,
      parent: state.modules?.temp_voice_lobby?.categoryId || state.categories?.room_zone || null,
    });
    markBotCreatedChannel(guild, lobby, 'temp_voice_lobby');
    return interaction.reply({
      content: `✅ สร้างห้อง Lobby ${lobby} (\`${lobby.id}\`) แล้ว — นำ ID ไปใส่ในตั้งค่า \`temp_voice_lobby\` ได้เลยค่ะ`,
      ephemeral: true,
    });
  }
}

// Music & Radio logic is handled in ./musicPlayer.js (re-exported above)

// ==========================================
// Media-Only Channel Guard
// ==========================================
const MEDIA_URL_REGEX = /(https?:\/\/\S+\.(png|jpe?g|gif|webp|mp4|mov|webm)|https?:\/\/(tenor\.com|giphy\.com|youtu\.be|youtube\.com))/i;

export async function handleMediaOnlyMessage(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return false;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'media_only_channel')) return false;

  const cfg = getModuleConfig(state, 'media_only_channel');
  const configuredIds = String(cfg.channelIds || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const boundId = getModuleChannelId(state, 'media_only_channel');
  if (boundId) configuredIds.push(boundId);

  if (!configuredIds.includes(message.channel.id)) return false;
  if (message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) return false;

  const hasMedia =
    (message.attachments?.size || 0) > 0 ||
    (message.embeds?.length || 0) > 0 ||
    MEDIA_URL_REGEX.test(message.content || '');

  if (!hasMedia) {
    await message.delete().catch(() => {});
    await message.channel
      .send({ content: `🖼️ ${message.author} ห้องนี้สำหรับโพสต์รูปภาพ วิดีโอ หรือลิงก์สื่อเท่านั้นค่ะ` })
      .then((m) => setTimeout(() => m.delete().catch(() => {}), 5_000))
      .catch(() => {});
    return true;
  }

  if (cfg.autoCreateThread && typeof message.startThread === 'function') {
    await message.startThread({ name: `💬 ความคิดเห็น - ${message.author.username}`.slice(0, 60) }).catch(() => {});
  }
  return false;
}
