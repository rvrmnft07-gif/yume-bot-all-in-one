import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} from '@discordjs/voice';
import { Quality, Ytdl, parsePlaylistId, parseVideoId } from '@distube/ytdl-core';
import {
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import ffmpegPath from 'ffmpeg-static';
import {
  ensureGuildBucket,
  findMusicPlaylist,
  getCustomRadioStations,
  getMusicPlaylists,
  getTopMusicStats,
  loadAutomationData,
  loadState,
  recordMusicPlay,
  removeCustomRadioStation,
  removeMusicPlaylist,
  saveAutomationData,
  saveCustomRadioStation,
  saveMusicPlaylist,
} from '../../storage.js';
import { getModuleChannelId, getModuleConfig, isModuleEnabled } from '../registry.js';

if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const ytdl = new Ytdl();
const guildSessions = new Map(); // guildId -> session
const panelSyncLocks = new Map(); // guildId -> Promise queue
const queuePanelLocks = new Map(); // guildId -> Promise queue; serializes queue-message sends/edits
const progressRefreshTimers = new Map(); // guildId -> unref'd panel progress timer
const pendingSearchCache = new Map(); // `${guildId}:${userId}` -> { candidates, expiresAt }
const MUSIC_PANEL_BANNER_NAME = 'yume-network-music-banner.jpg';
const MUSIC_PANEL_BANNER_PATH = fileURLToPath(
  new URL('../../dashboard/public/assets/yume-network-music-banner.jpg', import.meta.url),
);

export const AUDIO_FILTER_PRESETS = {
  normal: { label: 'ปกติ (Normal)', af: null },
  bassboost: { label: 'Bass Boost (เบสหนัก)', af: 'bass=g=8:f=110:w=0.6' },
  nightcore: { label: 'Nightcore (เร็วใส)', af: 'asetrate=48000*1.2,aresample=48000' },
  '8d': { label: '8D Surround (หมุนรอบทิศ)', af: 'apulsator=hz=0.125' },
  lofi: { label: 'Lo-Fi Warm (นุ่มอุ่น)', af: 'lowpass=f=3200,acompressor' },
  karaoke: { label: 'Karaoke (ลดเสียงร้อง)', af: 'stereotools=mlev=0.05' },
};

export const RADIO_STATIONS = {
  lofi: {
    title: '🎧 Lo-Fi & Chill Beats 24/7',
    artist: 'SomaFM Groove Salad',
    url: 'https://ice1.somafm.com/groovesalad-128-mp3',
    sourceType: 'stream',
    isLive: true,
  },
  jpop: {
    title: '🌸 J-Pop & Anime Hits Live',
    artist: 'LISTEN.moe',
    url: 'https://listen.moe/stream',
    sourceType: 'stream',
    isLive: true,
  },
  tpop: {
    title: '🎸 Indie & Chill Mix 24/7',
    artist: 'SomaFM Indie Pop',
    url: 'https://ice1.somafm.com/indiepop-128-mp3',
    sourceType: 'stream',
    isLive: true,
  },
  gaming: {
    title: '🎮 Synthwave & Gaming Focus',
    artist: 'SomaFM DEF CON',
    url: 'https://ice1.somafm.com/defcon-128-mp3',
    sourceType: 'stream',
    isLive: true,
  },
};

function getMusicBucket(root, guildId) {
  const defaults = {
    queue: [],
    nowPlaying: null,
    paused: false,
    loop: false,
    loopMode: 'off',
    volume: 80,
    shuffle: false,
    filterPreset: 'normal',
    loudnorm: false,
    autoPlay: false,
    mode247: false,
    autoPauseEmpty: true,
    voteSkips: [],
    history: [],
    favorites: {},
    panelChannelId: null,
    panelMessageId: null,
    queuePanelChannelId: null,
    queuePanelMessageId: null,
    lastNotice: null,
  };
  const bucket = ensureGuildBucket(root, guildId, () => ({
    tempVoices: {},
    voiceMinutes: {},
    music: structuredClone(defaults),
  }));
  bucket.music ??= structuredClone(defaults);
  const m = bucket.music;
  if (!Number.isFinite(m.volume)) m.volume = 80;
  m.shuffle = Boolean(m.shuffle);
  m.loopMode = ['off', 'track', 'queue'].includes(m.loopMode)
    ? m.loopMode
    : m.loop
      ? 'track'
      : 'off';
  m.loop = m.loopMode === 'track';
  m.filterPreset = AUDIO_FILTER_PRESETS[m.filterPreset] ? m.filterPreset : 'normal';
  m.loudnorm = Boolean(m.loudnorm);
  m.autoPlay = Boolean(m.autoPlay);
  m.mode247 = Boolean(m.mode247);
  if (typeof m.autoPauseEmpty !== 'boolean') m.autoPauseEmpty = true;
  m.voteSkips = Array.isArray(m.voteSkips) ? m.voteSkips : [];
  m.history = Array.isArray(m.history) ? m.history : [];
  m.favorites = m.favorites && typeof m.favorites === 'object' ? m.favorites : {};
  return bucket;
}

export function getCombinedRadioStations(guildId = null) {
  const merged = { ...RADIO_STATIONS };
  if (guildId) {
    for (const custom of getCustomRadioStations(guildId)) {
      merged[custom.stationKey] = custom;
    }
  }
  return merged;
}

export function parseSeekInput(rawInput) {
  if (typeof rawInput === 'number' && Number.isFinite(rawInput)) {
    return Math.max(0, Math.floor(rawInput));
  }
  const clean = String(rawInput || '').trim();
  if (!clean) return NaN;
  if (/^\d+$/.test(clean)) return Math.max(0, Number(clean));
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  if (parts.length === 2) return Math.floor(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return NaN;
}

function rememberTrack(music, track) {
  if (!track) return;
  music.history ??= [];
  music.history.push(track);
  if (music.history.length > 50) music.history.splice(0, music.history.length - 50);
}

function shuffleTracks(queue) {
  for (let i = queue.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
}

function hasMusicPanelMarker(message) {
  const footerText = message?.embeds?.[0]?.footer?.text || message?.embeds?.[0]?.data?.footer?.text || '';
  return String(footerText).startsWith('PANEL:MUSIC_CONTROL');
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!total) return 'Live / ไม่ทราบ';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function isYouTubeUrl(input) {
  return /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(input);
}

function isHttpUrl(input) {
  return /^https?:\/\//i.test(input);
}

export function normalizeYouTubeUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return clean;
  try {
    const id = parseVideoId(clean);
    if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) {
      return `https://www.youtube.com/watch?v=${id}`;
    }
  } catch {
    // fallback to manual shorts/live extraction
  }
  const shortsMatch = clean.match(/youtube\.com\/(?:shorts|live)\/([a-zA-Z0-9_-]{11})/i);
  if (shortsMatch?.[1]) {
    return `https://www.youtube.com/watch?v=${shortsMatch[1]}`;
  }
  return clean;
}

export async function searchTrackCandidates(query, requestedBy, limit = 5) {
  const clean = String(query || '').trim();
  if (!clean) throw new Error('กรุณาระบุชื่อเพลงที่ต้องการค้นหา');
  const results = await ytdl.search(clean, { limit: Math.max(1, Math.min(10, Number(limit) || 5)) });
  const list = Array.isArray(results) ? results : [];
  return list
    .filter((item) => item?.url)
    .map((item) => ({
      title: item.title || clean,
      artist: item.author?.name || 'YouTube',
      url: normalizeYouTubeUrl(item.url),
      durationSec: Number(item.lengthSeconds || 0),
      isLive: Boolean(item.isLive),
      thumbnailUrl: item.thumbnail?.url || item.thumbnails?.at(-1)?.url || null,
      sourceType: 'youtube',
      requestedBy,
    }));
}

async function resolveExternalLinkQuery(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const res = await fetch(
    host.includes('spotify.com')
      ? `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`
      : `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`,
    { signal: AbortSignal.timeout(5_000) },
  ).catch(() => null);
  if (res?.ok) {
    const meta = await res.json().catch(() => null);
    const title = String(meta?.title || '').trim();
    const author = String(meta?.author_name || '').trim();
    if (title) return author ? `${author} - ${title}` : title;
  }
  const pageRes = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (pageRes?.ok) {
    const html = await pageRes.text().catch(() => '');
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    if (titleMatch?.[1]) {
      return titleMatch[1]
        .replace(/\|\s*(?:Spotify|SoundCloud).*$/i, '')
        .replace(/\s+-\s+song.*$/i, '')
        .trim();
    }
  }
  return null;
}

export async function resolveTracksFromInput(query, requestedBy, { maxPlaylistTracks = 50 } = {}) {
  const clean = String(query || '').trim();
  if (!clean) throw new Error('กรุณาระบุชื่อเพลงหรือลิงก์');

  if (isYouTubeUrl(clean)) {
    const playlistId = parsePlaylistId(clean);
    const videoId = parseVideoId(clean);
    if (playlistId && (!videoId || clean.includes('/playlist'))) {
      const playlist = await ytdl.getPlaylist(playlistId);
      const items = (playlist?.items || []).slice(0, Math.max(1, maxPlaylistTracks));
      if (!items.length) throw new Error('ไม่พบรายการเพลงในเพลย์ลิสต์ YouTube นี้');
      return {
        playlistTitle: playlist.title || 'YouTube Playlist',
        tracks: items
          .filter((item) => item?.url)
          .map((item) => ({
            title: item.title || item.url,
            artist: item.author?.name || 'YouTube',
            url: normalizeYouTubeUrl(item.url),
            durationSec: Number(item.lengthSeconds || 0),
            isLive: Boolean(item.isLive),
            thumbnailUrl: item.thumbnail?.url || item.thumbnails?.at(-1)?.url || null,
            sourceType: 'youtube',
            requestedBy,
          })),
      };
    }
  }

  if (/^https?:\/\/(?:open\.)?(?:spotify\.com|soundcloud\.com)\//i.test(clean)) {
    const searchQuery = await resolveExternalLinkQuery(clean);
    if (!searchQuery) {
      throw new Error('ไม่สามารถดึงชื่อเพลงจากลิงก์ Spotify/SoundCloud ได้');
    }
    const [matched] = await searchTrackCandidates(searchQuery, requestedBy, 1);
    if (!matched) throw new Error(`ไม่พบเสียงของ "${searchQuery}" บน YouTube`);
    return { playlistTitle: null, tracks: [matched] };
  }

  const single = await resolveTrackInput(clean, requestedBy);
  return { playlistTitle: null, tracks: [single] };
}

export async function resolveTrackInput(query, requestedBy) {
  const clean = String(query || '').trim();
  if (!clean) throw new Error('กรุณาระบุชื่อเพลงหรือลิงก์');

  if (isYouTubeUrl(clean)) {
    const normalizedUrl = normalizeYouTubeUrl(clean);
    const info = await ytdl.getInfo(normalizedUrl);
    const details = info?.videoDetails || {};
    return {
      title: details.title || normalizedUrl,
      artist: details.author?.name || 'YouTube',
      url: details.video_url || normalizedUrl,
      durationSec: Number(details.lengthSeconds || 0),
      isLive: Boolean(details.isLiveContent),
      thumbnailUrl: details.thumbnails?.at(-1)?.url || null,
      sourceType: 'youtube',
      requestedBy,
    };
  }

  if (isHttpUrl(clean)) {
    let label = clean;
    try {
      const u = new URL(clean);
      const base = u.pathname.split('/').filter(Boolean).pop();
      label = base ? decodeURIComponent(base) : u.hostname;
    } catch {
      // keep raw URL
    }
    return {
      title: label.slice(0, 120),
      artist: 'Direct Audio Stream',
      url: clean,
      durationSec: 0,
      isLive: false,
      sourceType: 'stream',
      requestedBy,
    };
  }

  const results = await ytdl.search(clean, { limit: 1 });
  const first = Array.isArray(results) ? results[0] : results?.[0];
  if (!first?.url) {
    throw new Error(`ไม่พบเพลงที่ตรงกับ "${clean}" บน YouTube`);
  }

  return {
    title: first.title || clean,
    artist: first.author?.name || 'YouTube',
    url: first.url,
    durationSec: Number(first.lengthSeconds || 0),
    isLive: Boolean(first.isLive),
    thumbnailUrl: first.thumbnail?.url || first.thumbnails?.at(-1)?.url || null,
    sourceType: 'youtube',
    requestedBy,
  };
}

function cleanupSessionStreams(session) {
  if (!session) return;
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }
  if (session.sourceStream) {
    try {
      session.sourceStream.destroy();
    } catch {
      // ignore
    }
    session.sourceStream = null;
  }
  if (session.ffmpegProc) {
    try {
      session.ffmpegProc.kill('SIGKILL');
    } catch {
      // ignore
    }
    session.ffmpegProc = null;
  }
  session.resource = null;
}

function waitForInitialAudioBuffer(stream, targetBytes = 8 * 1024, timeoutMs = 6_000) {
  return new Promise((resolve, reject) => {
    const finish = (error = null) => {
      clearTimeout(timeout);
      stream.off('readable', checkBuffer);
      stream.off('end', onEnd);
      stream.off('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const checkBuffer = () => {
      if (stream.readableLength >= targetBytes) finish();
      else if (stream.destroyed && stream.readableLength === 0) finish(new Error('แหล่งเสียงหยุดก่อนเริ่มเล่น'));
    };
    const onEnd = () => {
      if (stream.readableLength > 0) finish();
      else finish(new Error('แหล่งเสียงจบก่อนเริ่มเล่น'));
    };
    const onError = (error) => finish(error);
    const timeout = setTimeout(() => finish(new Error('รอข้อมูลเสียงนานเกินไป')), timeoutMs);
    stream.on('readable', checkBuffer);
    stream.once('end', onEnd);
    stream.once('error', onError);
    checkBuffer();
  });
}

export function cleanupGuildMusicSession(guildId, disconnect = true) {
  const session = guildSessions.get(guildId);
  cleanupSessionStreams(session);
  if (disconnect) {
    const timer = progressRefreshTimers.get(guildId);
    if (timer) {
      clearInterval(timer);
      progressRefreshTimers.delete(guildId);
    }
    for (const k of pendingSearchCache.keys()) {
      if (k.startsWith(`${guildId}:`)) pendingSearchCache.delete(k);
    }
  }
  if (session?.player && disconnect) {
    try {
      session.player.stop(true);
    } catch {
      // ignore
    }
  }
  if (disconnect) {
    const conn = session?.connection || getVoiceConnection(guildId);
    if (conn) {
      try {
        conn.destroy();
      } catch {
        // ignore
      }
    }
    guildSessions.delete(guildId);
  }
}

export function shutdownAllMusicPlayers() {
  for (const guildId of [...guildSessions.keys()]) {
    cleanupGuildMusicSession(guildId, true);
  }
  pendingSearchCache.clear();
}

export function buildAudioFfmpegArgs(track, options = {}) {
  const seekSec = Math.max(0, Math.floor(Number(options.seekSec) || 0));
  const preset = AUDIO_FILTER_PRESETS[options.filterPreset] || AUDIO_FILTER_PRESETS.normal;
  const filterChain = [];
  if (preset?.af) filterChain.push(preset.af);
  if (options.loudnorm) filterChain.push('loudnorm=I=-16:TP=-1.5:LRA=11');

  const commonTail = [
    ...(seekSec > 0 && track.sourceType === 'youtube' ? ['-ss', String(seekSec)] : []),
    ...(filterChain.length ? ['-af', filterChain.join(',')] : []),
    '-vn',
    '-f', 's16le',
    '-ar', '48000',
    '-ac', '2',
    'pipe:1',
  ];

  if (track.sourceType === 'youtube') {
    return ['-loglevel', 'error', '-thread_queue_size', '512', '-i', 'pipe:0', ...commonTail];
  }

  const isRemoteInput = /^https?:\/\//i.test(String(track.url || ''));
  return [
    '-loglevel', 'error',
    ...(isRemoteInput
      ? [
          '-reconnect', '1',
          '-reconnect_streamed', '1',
          '-reconnect_delay_max', '5',
          '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        ]
      : []),
    ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
    '-thread_queue_size', '512',
    '-i', track.url,
    ...commonTail,
  ];
}

export async function createTrackAudioResource(track, volumePercent = 80, options = {}) {
  if (!ffmpegPath) {
    throw new Error('ไม่พบไฟล์ FFmpeg สำหรับแปลงสัญญาณเสียง');
  }

  let sourceStream = null;
  if (track.sourceType === 'youtube') {
    sourceStream = await ytdl.download(track.url, {
      filter: [{ hasAudio: true, hasVideo: false }, { hasAudio: true }],
      quality: Quality.HighestAudio,
    });
  }
  const ffmpegArgs = buildAudioFfmpegArgs(track, options);

  const ffmpegProc = spawn(ffmpegPath, ffmpegArgs, {
    stdio: [sourceStream ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  if (sourceStream && ffmpegProc.stdin) {
    sourceStream.on('error', (err) => {
      console.error('[MUSIC:SOURCE]', err.message);
      try {
        ffmpegProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    });
    ffmpegProc.stdin.on('error', () => {});
    sourceStream.pipe(ffmpegProc.stdin);
  }

  ffmpegProc.stderr?.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) console.error('[MUSIC:FFMPEG]', text);
  });

  try {
    await waitForInitialAudioBuffer(ffmpegProc.stdout);
  } catch (error) {
    sourceStream?.destroy();
    try {
      ffmpegProc.kill('SIGKILL');
    } catch {
      // Process may already have exited.
    }
    throw error;
  }

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });
  const vol = Math.max(0, Math.min(200, Number(volumePercent) || 80)) / 100;
  resource.volume?.setVolume(vol);

  return { resource, ffmpegProc, sourceStream };
}

export function buildMusicPanelPayload(musicState, session = null) {
  const np = musicState?.nowPlaying || null;
  const volume = Number.isFinite(musicState?.volume) ? musicState.volume : 80;
  const queue = musicState?.queue || [];
  const loopMode = musicState?.loopMode || (musicState?.loop ? 'track' : 'off');
  const filterKey = musicState?.filterPreset || 'normal';
  const filterLabel = AUDIO_FILTER_PRESETS[filterKey]?.label || 'ปกติ';
  const qLines = queue.slice(0, 8)
    .map((track, idx) => `${idx + 1}. **${track.title}** — *${track.requestedBy}*`);
  const voiceText = session?.voiceChannelId ? `<#${session.voiceChannelId}>` : '`ยังไม่ได้เชื่อมต่อห้องเสียง`';
  const durationSec = Number(np?.durationSec) || 0;
  const seekOffsetSec = Number(session?.seekOffsetSec || 0);
  const elapsedSec = seekOffsetSec + Math.max(0, Math.floor((session?.resource?.playbackDuration || 0) / 1000));
  const durationText = np?.isLive || !durationSec
    ? 'LIVE / STREAM'
    : `${formatDuration(Math.min(elapsedSec, durationSec))} / ${formatDuration(durationSec)}`;
  const progress = durationSec
    ? Math.max(0, Math.min(12, Math.round((Math.min(elapsedSec, durationSec) / durationSec) * 12)))
    : 0;
  const progressText = durationSec
    ? `${'▰'.repeat(progress)}${'▱'.repeat(12 - progress)}`
    : '━━━━━━━━━━━━';
  const noticeLine = musicState?.lastNotice
    ? `\n\n> ℹ️ ${String(musicState.lastNotice).slice(0, 180)}`
    : '';

  const loopText = loopMode === 'track' ? 'เพลงเดียว' : loopMode === 'queue' ? 'ทั้งคิว' : 'ปิด';

  const embed = new EmbedBuilder()
    .setTitle(np ? '🎵 Now Playing' : '🎵 Music Player พร้อมใช้งาน')
    .setDescription(np
      ? [
          `**[${np.title}](${np.url || 'https://discord.com'})**`,
          `${np.artist || 'ไม่ทราบศิลปิน'} • ขอโดย **${np.requestedBy || 'ไม่ระบุ'}**`,
          `\`${progressText}\``,
          `⏱️ ${durationText}`,
          `🔊 ห้องเสียง: ${voiceText}`,
          `▶️ ${musicState.paused ? 'พักเพลงอยู่' : 'กำลังเล่น'} • 🔈 ${volume}% • 🔁 ${loopText} • 🔀 ${musicState.shuffle ? 'เปิด' : 'ปิด'}`,
          `🎛️ เอฟเฟกต์: **${filterLabel}** • 🌐 24/7: ${musicState.mode247 ? 'เปิด' : 'ปิด'} • ✨ AutoPlay: ${musicState.autoPlay ? 'เปิด' : 'ปิด'}`,
        ].join('\n') + noticeLine
      : `กดปุ่ม **ค้นหาเพลง** ด้านล่างเพื่อพิมพ์ชื่อเพลง หรือวางลิงก์เพลงในห้องนี้\n🔊 ${voiceText} • 🔈 ${volume}% • 🌐 24/7: ${musicState?.mode247 ? 'เปิด' : 'ปิด'} • ✨ AutoPlay: ${musicState?.autoPlay ? 'เปิด' : 'ปิด'}${noticeLine}`)
    .addFields({
      name: `📜 คิวเพลง (${queue.length})`,
      value: qLines.length ? qLines.join('\n') : '`ไม่มีเพลงถัดไปในคิว`',
    })
    .setColor(np ? (musicState.paused ? 0xf59e0b : 0x10b981) : 0x6366f1)
    .setFooter({ text: 'PANEL:MUSIC_CONTROL • ล็อกค่าแผงควบคุมเฉพาะโมดูลเพลง' })
    .setTimestamp();
  if (/^https?:\/\//i.test(np?.thumbnailUrl || '')) embed.setThumbnail(np.thumbnailUrl);
  embed.setImage(/^https?:\/\//i.test(musicState?.panelImageUrl || '')
    ? musicState.panelImageUrl
    : `attachment://${MUSIC_PANEL_BANNER_NAME}`);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('music:previous')
      .setLabel('ก่อนหน้า')
      .setEmoji('⏮️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!(musicState?.history?.length > 0)),
    new ButtonBuilder()
      .setCustomId('music:pause')
      .setLabel(musicState?.paused ? 'เล่นต่อ' : 'พัก')
      .setEmoji(musicState?.paused ? '▶️' : '⏸️')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!np),
    new ButtonBuilder()
      .setCustomId('music:skip')
      .setLabel('ถัดไป')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!np && !queue.length),
    new ButtonBuilder()
      .setCustomId('music:stop')
      .setLabel('หยุด')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!np && !queue.length),
    new ButtonBuilder()
      .setCustomId('music:shuffle')
      .setLabel('สุ่ม')
      .setEmoji('🔀')
      .setStyle(musicState?.shuffle ? ButtonStyle.Success : ButtonStyle.Secondary),
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('music:loop')
      .setLabel(loopMode === 'queue' ? 'วนทั้งคิว' : loopMode === 'track' ? 'วนเพลง' : 'วนซ้ำ')
      .setEmoji('🔁')
      .setStyle(loopMode !== 'off' ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:voldown')
      .setLabel('ลดเสียง')
      .setEmoji('🔉')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:volup')
      .setLabel('เพิ่มเสียง')
      .setEmoji('🔊')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:queue')
      .setLabel(`คิว (${queue.length})`)
      .setEmoji('📋')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:favorite')
      .setLabel('รายการโปรด')
      .setEmoji('❤️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!np),
  );
  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('music:search')
      .setLabel('ค้นหาเพลง')
      .setEmoji('🔎')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('music:filter')
      .setLabel(`EQ: ${filterKey}`)
      .setEmoji('🎛️')
      .setStyle(filterKey !== 'normal' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:autoplay')
      .setLabel('AutoPlay')
      .setEmoji('✨')
      .setStyle(musicState?.autoPlay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:mode247')
      .setLabel('24/7')
      .setEmoji('🌐')
      .setStyle(musicState?.mode247 ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:lyrics')
      .setLabel('เนื้อเพลง')
      .setEmoji('🎤')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!np),
  );
  return {
    embeds: [embed],
    components: [row1, row2, row3],
    ...(/^https?:\/\//i.test(musicState?.panelImageUrl || '')
      ? {}
      : { files: [new AttachmentBuilder(createReadStream(MUSIC_PANEL_BANNER_PATH), { name: MUSIC_PANEL_BANNER_NAME })] }),
  };
}
export function buildMusicQueuePayload(musicState) {
  const np = musicState?.nowPlaying || null;
  const queue = musicState?.queue || [];
  const qLines = queue
    .slice(0, 15)
    .map((track, idx) => `${idx + 1}. **${track.title}** (${formatDuration(track.durationSec)}) — *${track.requestedBy}*`);

  const embed = new EmbedBuilder()
    .setTitle(`📜 รายการคิวเพลง (${queue.length} เพลง)`)
    .setDescription(
      (np ? `🎶 **กำลังเล่น:** **${np.title}** — *${np.requestedBy}*\n\n` : '⏹️ *ยังไม่มีเพลงที่กำลังเล่น*\n\n') +
        (qLines.length ? qLines.join('\n') : '`ไม่มีเพลงในคิวถัดไป`'),
    )
    .setColor(0x6366f1)
    .setTimestamp();

  return { embeds: [embed], components: [] };
}

async function withQueuePanelLock(guildId, operation) {
  const previous = queuePanelLocks.get(guildId) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  queuePanelLocks.set(guildId, current);
  try {
    return await current;
  } finally {
    if (queuePanelLocks.get(guildId) === current) queuePanelLocks.delete(guildId);
  }
}

async function syncMusicQueueMessage(interaction) {
  const { guild } = interaction;
  return withQueuePanelLock(guild.id, async () => {
    // Reload only after taking the guild lock so concurrent clicks see the ID
    // written by the first request instead of racing to create two messages.
    const freshData = await loadAutomationData();
    const freshMusic = getMusicBucket(freshData, guild.id).music;
    const payload = buildMusicQueuePayload(freshMusic);
    let channel = null;
    let message = null;

    if (freshMusic.queuePanelChannelId && freshMusic.queuePanelMessageId) {
      channel = guild.channels.cache.get(freshMusic.queuePanelChannelId)
        || await guild.channels.fetch(freshMusic.queuePanelChannelId).catch(() => null);
      if (channel?.messages?.fetch) {
        message = await channel.messages.fetch(freshMusic.queuePanelMessageId).catch(() => null);
      }
    }

    if (message?.edit) {
      await message.edit(payload);
      return { message, created: false };
    }

    channel = interaction.channel
      || (freshMusic.panelChannelId
        ? guild.channels.cache.get(freshMusic.panelChannelId)
          || await guild.channels.fetch(freshMusic.panelChannelId).catch(() => null)
        : null);
    if (!channel?.isTextBased?.() || !channel.send) {
      throw new Error('ไม่พบห้องข้อความสำหรับแสดงคิวเพลง');
    }

    const createdMessage = await channel.send(payload);
    freshMusic.queuePanelChannelId = channel.id;
    freshMusic.queuePanelMessageId = createdMessage.id;
    try {
      await saveAutomationData(freshData, guild.id);
    } catch (error) {
      if (createdMessage.delete) await createdMessage.delete().catch(() => {});
      throw error;
    }
    return { message: createdMessage, created: true };
  });
}

/**
 * ปักหมุดและล็อกแผงควบคุมไว้ในห้องเพลงของโมดูล music_radio_player เพียงข้อความเดียว (แก้ไขข้อความเดิมเท่านั้น)
 */
export async function syncPinnedMusicPanel(guild, preferredChannel = null) {
  if (!guild) return null;
  const prevLock = panelSyncLocks.get(guild.id) || Promise.resolve();
  const nextRun = prevLock
    .catch(() => {})
    .then(() => runSyncPinnedMusicPanel(guild, preferredChannel));
  panelSyncLocks.set(guild.id, nextRun);
  try {
    const message = await nextRun;
    const data = await loadAutomationData();
    const music = getMusicBucket(data, guild.id).music;
    const session = guildSessions.get(guild.id);
    const hasTimedTrack = Boolean(
      message && session?.resource && music.nowPlaying && !music.nowPlaying.isLive && Number(music.nowPlaying.durationSec) > 0,
    );
    if (!hasTimedTrack) {
      const timer = progressRefreshTimers.get(guild.id);
      if (timer) clearInterval(timer);
      progressRefreshTimers.delete(guild.id);
    } else if (!progressRefreshTimers.has(guild.id)) {
      const timer = setInterval(() => {
        syncPinnedMusicPanel(guild).catch((error) => console.warn('[MUSIC:PANEL_PROGRESS]', error.message));
      }, 20_000);
      timer.unref?.();
      progressRefreshTimers.set(guild.id, timer);
    }
    return message;
  } finally {
    if (panelSyncLocks.get(guild.id) === nextRun) {
      panelSyncLocks.delete(guild.id);
    }
  }
}

async function runSyncPinnedMusicPanel(guild, preferredChannel = null) {
  const state = await loadState();
  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const session = guildSessions.get(guild.id) || null;
  const payload = buildMusicPanelPayload(music, session);

  const boundChannelId =
    getModuleChannelId(state, 'music_radio_player', 'vc_music') ||
    music.panelChannelId ||
    null;

  let targetCh = null;
  if (boundChannelId) {
    targetCh =
      guild.channels.cache.get(boundChannelId) ||
      (await guild.channels.fetch?.(boundChannelId).catch(() => null));
  }
  if (!targetCh && !boundChannelId) {
    targetCh = preferredChannel;
  }

  if (!targetCh?.isTextBased()) return null;

  let panelMsg = null;
  if (music.panelMessageId) {
    panelMsg = await targetCh.messages.fetch(music.panelMessageId).catch(() => null);
    if (panelMsg && (
      panelMsg.author?.id !== guild.client.user?.id ||
      !hasMusicPanelMarker(panelMsg)
    )) panelMsg = null;
  }

  let pinnedPanels = [];
  if (!panelMsg) {
    const pinned = await targetCh.messages.fetchPinned().catch(() => null);
    pinnedPanels = pinned
      ? [...pinned.values()].filter(
          (message) => message.author?.id === guild.client.user?.id &&
            hasMusicPanelMarker(message),
        )
      : [];
    panelMsg = pinnedPanels[0] || null;
  }

  // ลบแผงควบคุมที่ซ้ำซ้อน (หากมีมากกว่า 1 ข้อความ) เพื่อคงไว้เพียงข้อความปักหมุดเดียว
  if (panelMsg && pinnedPanels.length > 1) {
    for (const dup of pinnedPanels) {
      if (dup.id !== panelMsg.id && typeof dup.delete === 'function') {
        await dup.delete().catch(() => {});
      }
    }
  }

  if (panelMsg) {
    if (/^https?:\/\//i.test(music.panelImageUrl || '') && panelMsg.attachments?.size) {
      payload.attachments = [...panelMsg.attachments.values()].map((attachment) => ({
        id: attachment.id,
        filename: attachment.name,
        description: attachment.description || undefined,
      }));
    }
    panelMsg = await panelMsg.edit(payload).catch(() => panelMsg);
    if (!panelMsg.pinned) await panelMsg.pin().catch(() => {});
  } else {
    panelMsg = await targetCh.send(payload).catch(() => null);
    if (panelMsg) await panelMsg.pin().catch(() => {});
  }

  const bannerUrl = panelMsg?.embeds?.[0]?.image?.url || panelMsg?.embeds?.[0]?.data?.image?.url || null;
  const hasHostedBanner = /^https?:\/\//i.test(bannerUrl || '');
  if (panelMsg && (
    music.panelMessageId !== panelMsg.id ||
    music.panelChannelId !== targetCh.id ||
    (hasHostedBanner && music.panelImageUrl !== bannerUrl)
  )) {
    music.panelChannelId = targetCh.id;
    music.panelMessageId = panelMsg.id;
    if (hasHostedBanner) music.panelImageUrl = bannerUrl;
    await saveAutomationData(data, guild.id);
  }

  return panelMsg;
}

export async function protectPinnedMusicPanelOnDelete(message) {
  if (!message?.guild) return false;
  const state = await loadState();
  if (!isModuleEnabled(state, 'music_radio_player')) return false;

  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, message.guild.id);
  if (bucket.music.panelMessageId !== message.id) return false;

  bucket.music.panelMessageId = null;
  await saveAutomationData(data);
  await syncPinnedMusicPanel(message.guild, message.channel).catch(() => {});
  return true;
}

async function ensureVoiceSession(guild, voiceChannel) {
  let session = guildSessions.get(guild.id);

  if (session?.connection && session.voiceChannelId === voiceChannel.id) {
    if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      return session;
    }
  }

  if (session?.connection) {
    cleanupGuildMusicSession(guild.id, true);
  }

  const botMember = guild.members?.me || guild.members?.cache?.get?.(guild.client?.user?.id);
  if (botMember && typeof voiceChannel.permissionsFor === 'function') {
    const perms = voiceChannel.permissionsFor(botMember);
    if (perms && (!perms.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.Connect))) {
      throw new Error(`บอทไม่มีสิทธิ์เข้าห้องเสียง #${voiceChannel.name} (ต้องเปิดสิทธิ์ View Channel และ Connect)`);
    }
    if (perms && !voiceChannel.isStage?.() && !perms.has(PermissionFlagsBits.Speak)) {
      throw new Error(`บอทไม่มีสิทธิ์ส่งเสียง (Speak) ในห้องเสียง #${voiceChannel.name}`);
    }
  }

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
  });

  const player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
  });
  connection.subscribe(player);

  session = {
    guild,
    guildId: guild.id,
    voiceChannelId: voiceChannel.id,
    connection,
    player,
    resource: null,
    ffmpegProc: null,
    sourceStream: null,
    seekOffsetSec: 0,
    idleTimer: null,
    suppressIdle: false,
  };
  guildSessions.set(guild.id, session);

  player.on(AudioPlayerStatus.Idle, () => {
    if (session.suppressIdle) {
      session.suppressIdle = false;
      return;
    }
    advanceQueueAndPlay(guild).catch((err) => console.error('[MUSIC:NEXT]', err));
  });

  player.on('error', (err) => {
    console.error('[MUSIC:PLAYER]', err.message);
    advanceQueueAndPlay(guild).catch(() => {});
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      cleanupGuildMusicSession(guild.id, true);
    }
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
  } catch (err) {
    cleanupGuildMusicSession(guild.id, true);
    throw new Error(`เชื่อมต่อห้องเสียง #${voiceChannel.name} ไม่สำเร็จ (${err?.message || 'Timeout'})`);
  }
  return session;
}

async function startTrackPlayback(guild, track, { syncPanel = true, seekSec = 0, recordStat = true } = {}) {
  const session = guildSessions.get(guild.id);
  if (!session) throw new Error('ยังไม่ได้เชื่อมต่อห้องเสียง');

  cleanupSessionStreams(session);

  const [state, data] = await Promise.all([loadState(), loadAutomationData()]);
  const bucket = getMusicBucket(data, guild.id);
  const cfg = getModuleConfig(state, 'music_radio_player');
  const volume = bucket.music.volume ?? 80;
  const options = {
    seekSec: Math.max(0, Math.floor(Number(seekSec) || 0)),
    filterPreset: bucket.music.filterPreset || 'normal',
    loudnorm: Boolean(bucket.music.loudnorm || cfg.loudnormEnabled),
  };

  let created;
  try {
    created = await createTrackAudioResource(track, volume, options);
  } catch (firstErr) {
    // Auto-Retry once on transient network / YouTube glitch
    created = await createTrackAudioResource(track, volume, options).catch(() => {
      throw firstErr;
    });
  }

  session.resource = created.resource;
  session.ffmpegProc = created.ffmpegProc;
  session.sourceStream = created.sourceStream;
  session.seekOffsetSec = options.seekSec;
  session.suppressIdle = false;

  session.player.play(created.resource);
  if (recordStat) {
    recordMusicPlay(track, guild.id);
  }
  if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
}

async function findRelatedTrackForAutoPlay(music) {
  const last = music.nowPlaying || music.history?.at(-1);
  if (!last) return null;
  const seen = new Set(
    [
      last.url,
      ...(music.history || []).slice(-20).map((t) => t?.url),
      ...(music.queue || []).map((t) => t?.url),
    ].filter(Boolean),
  );
  try {
    if (last.sourceType === 'youtube' && last.url) {
      const related = await ytdl.getRelated(last.url);
      const next = (Array.isArray(related) ? related : []).find((r) => r?.url && !seen.has(normalizeYouTubeUrl(r.url)));
      if (next) {
        return {
          title: next.title || 'AutoPlay Track',
          artist: next.author?.name || 'YouTube',
          url: normalizeYouTubeUrl(next.url),
          durationSec: Number(next.lengthSeconds || 0),
          isLive: Boolean(next.isLive),
          thumbnailUrl: next.thumbnail?.url || next.thumbnails?.at(-1)?.url || null,
          sourceType: 'youtube',
          requestedBy: 'AutoPlay ✨',
        };
      }
    }
  } catch {
    // fallback to search
  }
  const fallback = await searchTrackCandidates(`${last.artist || ''} ${last.title || ''}`.trim(), 'AutoPlay ✨', 5).catch(() => []);
  return fallback.find((t) => t?.url && !seen.has(t.url)) || null;
}

async function advanceQueueAndPlay(guild) {
  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const session = guildSessions.get(guild.id);
  music.voteSkips = [];

  if (music.loopMode === 'track' && music.nowPlaying) {
    const replayTrack = music.nowPlaying;
    music.paused = false;
    music.lastNotice = `🔁 เล่นซ้ำ: ${replayTrack.title}`;
    await saveAutomationData(data, guild.id);
    if (session) {
      await startTrackPlayback(guild, replayTrack, { recordStat: false }).catch((err) => {
        console.error('[MUSIC:REPLAY]', err.message);
      });
    }
    return;
  }

  if (music.loopMode === 'queue' && music.nowPlaying) {
    music.queue.push(music.nowPlaying);
  }

  let nextTrack = music.queue.shift() || null;
  if (!nextTrack && music.autoPlay && music.nowPlaying) {
    nextTrack = await findRelatedTrackForAutoPlay(music);
  }

  rememberTrack(music, music.nowPlaying);
  music.nowPlaying = nextTrack;
  music.paused = false;
  music.lastNotice = nextTrack ? `🎶 กำลังเล่น: ${nextTrack.title}` : '⏹️ เล่นครบทุกเพลงในคิวแล้ว';
  await saveAutomationData(data, guild.id);

  if (nextTrack && session) {
    try {
      await startTrackPlayback(guild, nextTrack);
      return;
    } catch (err) {
      console.error('[MUSIC:START_NEXT]', err.message);
      return advanceQueueAndPlay(guild);
    }
  }

  cleanupSessionStreams(session);
  await syncPinnedMusicPanel(guild).catch(() => {});

  if (session && !music.mode247) {
    session.idleTimer = setTimeout(() => {
      cleanupGuildMusicSession(guild.id, true);
      syncPinnedMusicPanel(guild).catch(() => {});
    }, 300_000);
  }
}

export async function fetchTrackLyrics(track) {
  if (!track?.title) return { ok: false, error: 'ไม่มีเพลงที่กำลังเล่นอยู่' };
  const cleanTitle = String(track.title)
    .replace(/\((?:Official|Music|Audio|Lyric|Video|MV|HD|Live)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  const q = track.artist && !['YouTube', 'Direct Audio Stream'].includes(track.artist)
    ? `${track.artist} ${cleanTitle}`
    : cleanTitle;
  const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (res?.ok) {
    const arr = await res.json().catch(() => []);
    const hit = Array.isArray(arr) ? arr.find((item) => item?.plainLyrics) : null;
    if (hit?.plainLyrics) {
      return {
        ok: true,
        title: hit.trackName || cleanTitle,
        artist: hit.artistName || track.artist || '',
        lyrics: String(hit.plainLyrics).slice(0, 3800),
      };
    }
  }
  return { ok: false, error: `ไม่พบเนื้อเพลงสำหรับ "${cleanTitle}" ในฐานข้อมูลเนื้อเพลง` };
}

function getHumanVoiceListeners(guild, session) {
  if (!guild || !session?.voiceChannelId) return 0;
  const vc = guild.channels?.cache?.get?.(session.voiceChannelId);
  if (!vc?.members) return 0;
  return [...vc.members.values()].filter((m) => !m.user?.bot).length;
}

function isDjAuthorized(member, guild, state, session) {
  if (!member) return true;
  if (member.id === guild?.ownerId || member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  const cfg = getModuleConfig(state, 'music_radio_player');
  if (cfg.djRoleId && member.roles?.cache?.has?.(cfg.djRoleId)) return true;
  const listeners = getHumanVoiceListeners(guild, session);
  return !cfg.djRoleId || listeners <= 1;
}

export async function handleMusicVoicePresenceUpdate(oldState, newState) {
  const guild = newState.guild || oldState.guild;
  if (!guild) return;
  const session = guildSessions.get(guild.id);
  if (!session?.voiceChannelId) return;
  const touchedChannelId = oldState.channelId || newState.channelId;
  if (oldState.channelId !== session.voiceChannelId && newState.channelId !== session.voiceChannelId) {
    if (touchedChannelId !== session.voiceChannelId) return;
  }

  const data = await loadAutomationData();
  const music = getMusicBucket(data, guild.id).music;
  if (!music.autoPauseEmpty || !music.nowPlaying) return;

  const humans = getHumanVoiceListeners(guild, session);
  if (humans === 0 && !music.paused && session.player) {
    session.player.pause();
    music.paused = true;
    music.lastNotice = '⏸️ พักอัตโนมัติเพราะไม่มีผู้ฟังในห้องเสียง';
    await saveAutomationData(data, guild.id);
    await syncPinnedMusicPanel(guild).catch(() => {});
  } else if (humans > 0 && music.paused && music.lastNotice?.includes('ไม่มีผู้ฟัง')) {
    session.player.unpause();
    music.paused = false;
    music.lastNotice = '▶️ เล่นต่ออัตโนมัติเมื่อมีผู้ฟังกลับเข้าห้องเสียง';
    await saveAutomationData(data, guild.id);
    await syncPinnedMusicPanel(guild).catch(() => {});
  }
}

function cycleLoopMode(current) {
  if (current === 'off') return 'track';
  if (current === 'track') return 'queue';
  return 'off';
}

function getCurrentPlaybackElapsedSec(session, music) {
  if (!session?.resource || !music?.nowPlaying) return 0;
  return Number(session.seekOffsetSec || 0) + Math.max(0, Math.floor((session.resource.playbackDuration || 0) / 1000));
}

function pickDefaultVoiceChannel(guild, preferredVoiceId = null) {
  if (!guild) return null;
  if (preferredVoiceId) {
    const chosen = guild.channels?.cache?.get?.(String(preferredVoiceId).trim());
    if (chosen?.isVoiceBased?.()) return chosen;
  }
  const channels = [...(guild.channels?.cache?.values?.() || [])].filter((c) => c?.isVoiceBased?.());
  return (
    channels.find((c) => [...(c.members?.values?.() || [])].some((m) => !m.user?.bot)) ||
    channels.find((c) => (c.members?.size || 0) > 0) ||
    channels[0] ||
    null
  );
}

export async function performMusicAction({
  guild,
  actorTag = 'System',
  userId = null,
  member = null,
  voiceChannelId = null,
  action,
  value = null,
  extra = null,
  syncPanel = true,
}) {
  if (!guild) return { ok: false, statusCode: 400, error: 'ไม่พบข้อมูลเซิร์ฟเวอร์' };
  const [state, data] = await Promise.all([loadState(), loadAutomationData()]);
  if (!isModuleEnabled(state, 'music_radio_player')) {
    return { ok: false, statusCode: 403, error: '🔴 ระบบเพลงและวิทยุถูกปิดใช้งานอยู่' };
  }

  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const session = guildSessions.get(guild.id) || null;
  const cfg = getModuleConfig(state, 'music_radio_player');

  // DJ permission / Vote-Skip enforcement for destructive or transport actions when invoked by Discord member
  const restrictedActions = new Set(['stop', 'leave', 'remove', 'move', 'clear', 'skipto', 'filter', 'seek', 'mode247']);
  if (member && restrictedActions.has(action) && !isDjAuthorized(member, guild, state, session)) {
    return { ok: false, statusCode: 403, error: '🎛️ เฉพาะผู้มีสิทธิ์ DJ หรือแอดมินเท่านั้นที่ปรับคำสั่งนี้ได้' };
  }

  if (member && action === 'skip' && !isDjAuthorized(member, guild, state, session)) {
    if (cfg.voteSkipEnabled !== false && userId && session) {
      const listeners = getHumanVoiceListeners(guild, session);
      if (listeners > 1) {
        if (!music.voteSkips.includes(userId)) music.voteSkips.push(userId);
        const needed = Math.max(2, Math.ceil(listeners / 2));
        if (music.voteSkips.length < needed) {
          music.lastNotice = `🗳️ โหวตข้ามเพลง: ${music.voteSkips.length}/${needed} คน (${actorTag})`;
          await saveAutomationData(data, guild.id);
          if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
          return {
            ok: true,
            votePending: true,
            votes: music.voteSkips.length,
            needed,
            message: `🗳️ โหวตข้ามเพลงแล้ว **${music.voteSkips.length}/${needed}** คน`,
          };
        }
      }
    } else {
      return { ok: false, statusCode: 403, error: '🎛️ เฉพาะ DJ หรือแอดมินเท่านั้นที่ข้ามเพลงได้' };
    }
  }

  if (action === 'pause') {
    if (!music.nowPlaying) return { ok: false, statusCode: 400, error: 'ยังไม่มีเพลงที่กำลังเล่นอยู่' };
    music.paused = typeof value === 'boolean' ? value : !music.paused;
    music.lastNotice = music.paused ? `⏸️ พักการเล่นชั่วคราว (${actorTag})` : `▶️ เล่นเพลงต่อ (${actorTag})`;
    if (session?.player && session?.resource) {
      if (music.paused) session.player.pause();
      else session.player.unpause();
    } else if (!music.paused) {
      const targetVc = member?.voice?.channel || pickDefaultVoiceChannel(guild, voiceChannelId);
      if (targetVc) {
        await ensureVoiceSession(guild, targetVc);
        await saveAutomationData(data, guild.id);
        await startTrackPlayback(guild, music.nowPlaying, { syncPanel, recordStat: false });
        return { ok: true, paused: false, message: '▶️ เข้าห้องเสียงและเล่นเพลงต่อแล้ว' };
      }
    }
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, paused: music.paused, message: music.paused ? '⏸️ พักการเล่นเพลงชั่วคราว' : '▶️ เล่นเพลงต่อแล้ว' };
  }

  if (action === 'loop') {
    const nextMode = ['off', 'track', 'queue'].includes(value) ? value : cycleLoopMode(music.loopMode);
    music.loopMode = nextMode;
    music.loop = nextMode === 'track';
    const labelMap = { off: 'ปิด', track: 'เพลงเดียว', queue: 'ทั้งคิว' };
    music.lastNotice = nextMode === 'track'
      ? `🔁 เปิดโหมดเล่นซ้ำ (เพลงเดียว) (${actorTag})`
      : nextMode === 'queue'
        ? `🔁 เปิดโหมดเล่นซ้ำทั้งคิว (${actorTag})`
        : `🔁 ปิดโหมดเล่นซ้ำ (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, loopMode: nextMode, message: `🔁 ตั้งค่าวนซ้ำเป็น **${labelMap[nextMode]}** แล้ว` };
  }

  if (action === 'shuffle') {
    music.shuffle = typeof value === 'boolean' ? value : !music.shuffle;
    if (music.shuffle && music.queue.length > 1) shuffleTracks(music.queue);
    music.lastNotice = music.shuffle ? `🔀 เปิดสุ่มลำดับคิว (${actorTag})` : `🔀 ปิดการสุ่มคิว (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, shuffle: music.shuffle, message: music.shuffle ? '🔀 สุ่มลำดับเพลงในคิวแล้ว' : '🔀 ปิดการสุ่มคิวแล้ว' };
  }

  if (action === 'volume' || action === 'voldown' || action === 'volup') {
    const targetVol = action === 'volume'
      ? Number(value)
      : (music.volume ?? 80) + (action === 'volup' ? 10 : -10);
    if (!Number.isFinite(targetVol)) return { ok: false, statusCode: 400, error: 'ระดับเสียงต้องเป็นตัวเลข 0–200' };
    music.volume = Math.max(0, Math.min(200, Math.round(targetVol)));
    music.lastNotice = `🔊 ปรับระดับเสียงเป็น ${music.volume}% (${actorTag})`;
    session?.resource?.volume?.setVolume(music.volume / 100);
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, volume: music.volume, message: `🔊 ปรับระดับเสียงเป็น **${music.volume}%** แล้ว` };
  }

  if (action === 'mode247') {
    music.mode247 = typeof value === 'boolean' ? value : !music.mode247;
    if (music.mode247 && session?.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    music.lastNotice = `🌐 โหมด 24/7: ${music.mode247 ? 'เปิด' : 'ปิด'} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, mode247: music.mode247, message: `🌐 โหมด 24/7: **${music.mode247 ? 'เปิด' : 'ปิด'}**` };
  }

  if (action === 'autoplay') {
    music.autoPlay = typeof value === 'boolean' ? value : !music.autoPlay;
    music.lastNotice = `✨ AutoPlay ต่อเนื่อง: ${music.autoPlay ? 'เปิด' : 'ปิด'} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, autoPlay: music.autoPlay, message: `✨ AutoPlay: **${music.autoPlay ? 'เปิด' : 'ปิด'}**` };
  }

  if (action === 'loudnorm') {
    music.loudnorm = typeof value === 'boolean' ? value : !music.loudnorm;
    music.lastNotice = `🎚️ Loudness Normalization: ${music.loudnorm ? 'เปิด' : 'ปิด'} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (session && music.nowPlaying && !music.nowPlaying.isLive) {
      const curSec = getCurrentPlaybackElapsedSec(session, music);
      session.suppressIdle = true;
      session.player.stop(true);
      await startTrackPlayback(guild, music.nowPlaying, { syncPanel: false, seekSec: curSec, recordStat: false }).catch(() => {});
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, loudnorm: music.loudnorm, message: `🎚️ ปรับสมดุลความดัง: **${music.loudnorm ? 'เปิด' : 'ปิด'}**` };
  }

  if (action === 'filter') {
    const presetKey = String(value || 'normal').toLowerCase();
    if (!AUDIO_FILTER_PRESETS[presetKey]) {
      return { ok: false, statusCode: 400, error: 'ไม่พบ Preset เอฟเฟกต์เสียงที่เลือก' };
    }
    music.filterPreset = presetKey;
    music.lastNotice = `🎛️ เอฟเฟกต์เสียง: ${AUDIO_FILTER_PRESETS[presetKey].label} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (session && music.nowPlaying) {
      const curSec = music.nowPlaying.isLive ? 0 : getCurrentPlaybackElapsedSec(session, music);
      session.suppressIdle = true;
      session.player.stop(true);
      await startTrackPlayback(guild, music.nowPlaying, { syncPanel: false, seekSec: curSec, recordStat: false }).catch(() => {});
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, filterPreset: presetKey, message: `🎛️ เปลี่ยนเอฟเฟกต์เสียงเป็น **${AUDIO_FILTER_PRESETS[presetKey].label}** แล้ว` };
  }

  if (action === 'seek') {
    if (!music.nowPlaying) return { ok: false, statusCode: 400, error: 'ยังไม่มีเพลงที่กำลังเล่นอยู่' };
    if (music.nowPlaying.isLive || !Number(music.nowPlaying.durationSec)) {
      return { ok: false, statusCode: 400, error: 'ไม่สามารถกรอเวลาบนสตรีม Live ได้' };
    }
    const targetSec = parseSeekInput(value);
    if (!Number.isFinite(targetSec) || targetSec < 0 || targetSec >= Number(music.nowPlaying.durationSec)) {
      return { ok: false, statusCode: 400, error: `เวลาต้องอยู่ระหว่าง 0 ถึง ${formatDuration(music.nowPlaying.durationSec)}` };
    }
    music.paused = false;
    music.lastNotice = `⏩ กรอไปที่ ${formatDuration(targetSec)} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (session) {
      session.suppressIdle = true;
      session.player.stop(true);
      await startTrackPlayback(guild, music.nowPlaying, { syncPanel: false, seekSec: targetSec, recordStat: false });
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, seekSec: targetSec, message: `⏩ กรอเพลงไปที่ **${formatDuration(targetSec)}** แล้ว` };
  }

  if (action === 'previous') {
    const previousTrack = music.history.pop();
    if (!previousTrack) return { ok: false, statusCode: 400, error: 'ℹ️ ไม่มีเพลงก่อนหน้าในประวัติ' };
    if (music.nowPlaying) music.queue.unshift(music.nowPlaying);
    music.nowPlaying = previousTrack;
    music.paused = false;
    music.voteSkips = [];
    music.lastNotice = `⏮️ ย้อนกลับไปเล่น ${previousTrack.title} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (session) {
      session.suppressIdle = true;
      session.player.stop(true);
      await startTrackPlayback(guild, previousTrack, { syncPanel: false }).catch(async (error) => {
        music.lastNotice = `❌ เล่นเพลงก่อนหน้าไม่สำเร็จ: ${error.message}`;
        await saveAutomationData(data, guild.id);
      });
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, nowPlaying: previousTrack, message: `⏮️ ย้อนกลับไปเล่น **${previousTrack.title}**` };
  }

  if (action === 'skip') {
    if (!music.nowPlaying) return { ok: false, statusCode: 400, error: 'ℹ️ ไม่มีเพลงในคิวให้ข้าม' };
    if (session) {
      session.suppressIdle = true;
      session.player.stop(true);
    }
    if (music.loopMode === 'queue' && music.nowPlaying) music.queue.push(music.nowPlaying);
    rememberTrack(music, music.nowPlaying);
    music.nowPlaying = music.queue.shift() || null;
    if (!music.nowPlaying && music.autoPlay) {
      music.nowPlaying = await findRelatedTrackForAutoPlay(music);
    }
    music.paused = false;
    music.voteSkips = [];
    music.lastNotice = music.nowPlaying
      ? `⏭️ ข้ามไปเล่น ${music.nowPlaying.title} (${actorTag})`
      : `⏹️ ข้ามเพลงและเล่นครบคิวแล้ว (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (music.nowPlaying && session) {
      await startTrackPlayback(guild, music.nowPlaying, { syncPanel: false }).catch(async (err) => {
        music.lastNotice = `❌ เล่นเพลงถัดไปไม่สำเร็จ: ${err.message}`;
        await saveAutomationData(data, guild.id);
      });
    } else {
      cleanupSessionStreams(session);
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return {
      ok: true,
      nowPlaying: music.nowPlaying,
      message: music.nowPlaying ? `⏭️ ข้ามไปเล่น **${music.nowPlaying.title}**` : '⏹️ เล่นครบทุกเพลงในคิวแล้ว',
    };
  }

  if (action === 'stop' || action === 'leave') {
    if (session) session.suppressIdle = true;
    music.nowPlaying = null;
    music.queue = [];
    music.history = [];
    music.paused = false;
    music.voteSkips = [];
    music.lastNotice = action === 'leave'
      ? `👋 ออกจากห้องเสียงและหยุดเล่น (${actorTag})`
      : `⏹️ หยุดเล่นและล้างคิว (${actorTag})`;
    await saveAutomationData(data, guild.id);
    cleanupGuildMusicSession(guild.id, action === 'leave');
    if (action === 'stop' && session) session.player.stop(true);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return {
      ok: true,
      message: action === 'leave'
        ? '👋 ออกจากห้องเสียงและหยุดเล่นแล้วค่ะ (คงแผงควบคุมปักหมุดไว้)'
        : '⏹️ หยุดเล่นและล้างคิวเพลงเรียบร้อยแล้วค่ะ',
    };
  }

  if (action === 'remove') {
    const idx = Number(value) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= music.queue.length) {
      return { ok: false, statusCode: 400, error: 'ลำดับเพลงในคิวไม่ถูกต้อง' };
    }
    const [removed] = music.queue.splice(idx, 1);
    music.lastNotice = `🗑️ ลบ ${removed.title} ออกจากคิว (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, removed, message: `🗑️ ลบ **${removed.title}** ออกจากคิวแล้ว` };
  }

  if (action === 'move') {
    const fromIdx = Number(value) - 1;
    const toIdx = Number(extra) - 1;
    if (
      !Number.isInteger(fromIdx) || !Number.isInteger(toIdx) ||
      fromIdx < 0 || fromIdx >= music.queue.length ||
      toIdx < 0 || toIdx >= music.queue.length
    ) {
      return { ok: false, statusCode: 400, error: 'ตำแหน่งต้นทางหรือปลายทางในคิวไม่ถูกต้อง' };
    }
    const [moved] = music.queue.splice(fromIdx, 1);
    music.queue.splice(toIdx, 0, moved);
    music.lastNotice = `↕️ ย้าย ${moved.title} ไปลำดับที่ #${toIdx + 1} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, moved, message: `↕️ ย้าย **${moved.title}** ไปอันดับ **#${toIdx + 1}** แล้ว` };
  }

  if (action === 'skipto') {
    const idx = Number(value) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= music.queue.length) {
      return { ok: false, statusCode: 400, error: 'ลำดับเพลงที่ต้องการข้ามไปไม่ถูกต้อง' };
    }
    if (session) {
      session.suppressIdle = true;
      session.player.stop(true);
    }
    if (music.nowPlaying) rememberTrack(music, music.nowPlaying);
    const skipped = music.queue.splice(0, idx);
    for (const t of skipped) rememberTrack(music, t);
    const targetTrack = music.queue.shift();
    music.nowPlaying = targetTrack;
    music.paused = false;
    music.voteSkips = [];
    music.lastNotice = `⏭️ ข้ามไปเล่น ${targetTrack.title} (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (session) {
      await startTrackPlayback(guild, targetTrack, { syncPanel: false }).catch(() => {});
    }
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, nowPlaying: targetTrack, message: `⏭️ ข้ามไปเล่น **${targetTrack.title}**` };
  }

  if (action === 'clear') {
    const clearedCount = music.queue.length;
    music.queue = [];
    music.lastNotice = `🧹 ล้างคิวเพลง ${clearedCount} รายการ (${actorTag})`;
    await saveAutomationData(data, guild.id);
    if (syncPanel) await syncPinnedMusicPanel(guild).catch(() => {});
    return { ok: true, clearedCount, message: `🧹 ล้างคิวเพลงแล้ว (${clearedCount} เพลง)` };
  }

  return { ok: false, statusCode: 400, error: `ไม่รู้จักคำสั่งควบคุมเพลง: ${action}` };
}

export async function enqueueResolvedTracks(guild, voiceChannel, tracks, actorTag, playlistTitle = null) {
  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const session = await ensureVoiceSession(guild, voiceChannel);
  const list = Array.isArray(tracks) ? tracks.filter(Boolean) : [tracks].filter(Boolean);
  if (!list.length) throw new Error('ไม่พบแทร็กเพลงสำหรับเล่น');

  const willStartNow = !music.nowPlaying || !session.resource;
  if (willStartNow) {
    const first = list[0];
    const rest = list.slice(1);
    if (music.nowPlaying) rememberTrack(music, music.nowPlaying);
    music.nowPlaying = first;
    music.paused = false;
    music.voteSkips = [];
    if (rest.length) {
      music.queue.push(...rest);
      if (music.shuffle) shuffleTracks(music.queue);
    }
    music.lastNotice = playlistTitle
      ? `🎶 เล่นเพลย์ลิสต์ ${playlistTitle} (${list.length} เพลง) โดย ${actorTag}`
      : `🎵 เริ่มเล่น ${first.title} โดย ${actorTag}`;
    await saveAutomationData(data, guild.id);
    await startTrackPlayback(guild, first);
    return { startedNow: true, first, addedCount: list.length };
  }

  music.queue.push(...list);
  if (music.shuffle) shuffleTracks(music.queue);
  music.lastNotice = playlistTitle
    ? `📜 เพิ่มเพลย์ลิสต์ ${playlistTitle} (+${list.length} เพลง) โดย ${actorTag}`
    : `📜 เพิ่ม ${list[0].title} เข้าคิว #${music.queue.length} โดย ${actorTag}`;
  await saveAutomationData(data, guild.id);
  await syncPinnedMusicPanel(guild);
  return { startedNow: false, first: list[0], addedCount: list.length, queueLength: music.queue.length };
}

export async function getMusicDashboardState(guild) {
  const state = await loadState();
  const data = await loadAutomationData();
  const gid = guild?.id || state.guildId || 'default';
  const music = getMusicBucket(data, gid).music;
  const session = guildSessions.get(gid) || null;
  const voiceCh = session?.voiceChannelId && guild ? guild.channels.cache.get(session.voiceChannelId) : null;
  return {
    enabled: isModuleEnabled(state, 'music_radio_player'),
    connected: Boolean(session?.connection),
    voiceChannelId: session?.voiceChannelId || null,
    voiceChannelName: voiceCh?.name || null,
    nowPlaying: music.nowPlaying || null,
    paused: Boolean(music.paused),
    volume: music.volume ?? 80,
    loopMode: music.loopMode || 'off',
    shuffle: Boolean(music.shuffle),
    filterPreset: music.filterPreset || 'normal',
    loudnorm: Boolean(music.loudnorm),
    autoPlay: Boolean(music.autoPlay),
    mode247: Boolean(music.mode247),
    elapsedSec: getCurrentPlaybackElapsedSec(session, music),
    queue: music.queue || [],
    historyCount: (music.history || []).length,
    playlists: getMusicPlaylists(null, gid),
    stations: Object.entries(getCombinedRadioStations(gid)).map(([key, st]) => ({
      stationKey: key,
      ...st,
    })),
    topStats: getTopMusicStats(10, gid),
    lastNotice: music.lastNotice || null,
  };
}

export async function handleDashboardMusicAction({ guild, action, payload = {}, actorTag = 'Web Dashboard' }) {
  if (!guild) return { ok: false, statusCode: 503, error: 'บอทยังไม่ได้เชื่อมต่อกับเซิร์ฟเวอร์ Discord' };
  const state = await loadState();
  if (!isModuleEnabled(state, 'music_radio_player')) {
    return { ok: false, statusCode: 403, error: 'ระบบเพลงถูกปิดใช้งานอยู่' };
  }

  if (action === 'play' || action === 'radio') {
    const voiceChannelId = String(payload.voiceChannelId || guildSessions.get(guild.id)?.voiceChannelId || '').trim();
    const voiceChannel = pickDefaultVoiceChannel(guild, voiceChannelId);
    if (!voiceChannel?.isVoiceBased?.()) {
      return { ok: false, statusCode: 400, error: 'กรุณาเลือกห้องเสียงหรือเข้าห้องเสียงก่อนเปิดเพลง' };
    }

    if (action === 'radio') {
      const stations = getCombinedRadioStations(guild.id);
      const stKey = String(payload.station || 'lofi').toLowerCase();
      const station = stations[stKey] || RADIO_STATIONS.lofi;
      const track = { ...station, durationSec: 0, requestedBy: actorTag };
      const data = await loadAutomationData();
      const bucket = getMusicBucket(data, guild.id);
      const music = bucket.music;
      const session = await ensureVoiceSession(guild, voiceChannel);
      if (music.nowPlaying) {
        session.suppressIdle = true;
        rememberTrack(music, music.nowPlaying);
      }
      music.nowPlaying = track;
      music.paused = false;
      music.lastNotice = `📻 เปิดสถานี ${track.title} โดย ${actorTag}`;
      await saveAutomationData(data, guild.id);
      await startTrackPlayback(guild, track);
      return { ok: true, message: music.lastNotice, music: await getMusicDashboardState(guild) };
    }

    const query = String(payload.query || '').trim();
    const cfg = getModuleConfig(state, 'music_radio_player');
    const resolved = await resolveTracksFromInput(query, actorTag, { maxPlaylistTracks: cfg.maxPlaylistTracks || 50 });
    await enqueueResolvedTracks(guild, voiceChannel, resolved.tracks, actorTag, resolved.playlistTitle);
    return {
      ok: true,
      message: resolved.playlistTitle
        ? `เพิ่มเพลย์ลิสต์ ${resolved.playlistTitle} (${resolved.tracks.length} เพลง)`
        : `เพิ่มเพลง ${resolved.tracks[0].title}`,
      music: await getMusicDashboardState(guild),
    };
  }

  if (action === 'playlist_load') {
    const voiceChannelId = String(payload.voiceChannelId || guildSessions.get(guild.id)?.voiceChannelId || '').trim();
    const voiceChannel = voiceChannelId ? guild.channels.cache.get(voiceChannelId) : null;
    if (!voiceChannel?.isVoiceBased?.()) {
      return { ok: false, statusCode: 400, error: 'กรุณาเลือกห้องเสียงก่อนโหลดเพลย์ลิสต์' };
    }
    const pl = findMusicPlaylist(payload.name, 'dashboard', guild.id);
    if (!pl || !pl.tracks.length) return { ok: false, statusCode: 404, error: 'ไม่พบเพลย์ลิสต์หรือเพลย์ลิสต์ว่างเปล่า' };
    await enqueueResolvedTracks(guild, voiceChannel, pl.tracks, actorTag, pl.name);
    return { ok: true, message: `โหลดเพลย์ลิสต์ ${pl.name} (${pl.tracks.length} เพลง)`, music: await getMusicDashboardState(guild) };
  }

  const res = await performMusicAction({
    guild,
    actorTag,
    voiceChannelId: payload.voiceChannelId || null,
    action,
    value: payload.value,
    extra: payload.extra,
  });
  if (!res.ok) return res;
  return { ...res, music: await getMusicDashboardState(guild) };
}

export async function handleMusicSlashCommand(interaction) {
  const { guild, member, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'music_radio_player')) {
    return interaction.reply({ content: '🔴 ระบบเพลงและวิทยุถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const cfg = getModuleConfig(state, 'music_radio_player');

  if (sub === 'panel') {
    await interaction.deferReply({ ephemeral: true });
    const msg = await syncPinnedMusicPanel(guild, interaction.channel);
    return interaction.editReply(
      msg
        ? `📌 อัปเดตและปักหมุดแผงควบคุมเดียวไว้ที่ ${msg.channel} เรียบร้อยแล้ว`
        : '⚠️ ไม่พบห้องเพลงสำหรับปักหมุดแผงควบคุม',
    );
  }

  if (sub === 'queue') {
    await interaction.deferReply({ ephemeral: true });
    try {
      const result = await syncMusicQueueMessage(interaction);
      return interaction.editReply(`📜 อัปเดตข้อความคิวเพลง${result.created ? ' (สร้างข้อความประจำเซิร์ฟเวอร์แล้ว)' : ''} ใน ${result.message.channel} แล้ว`);
    } catch (error) {
      return interaction.editReply(`❌ แสดงคิวเพลงไม่สำเร็จ: ${error.message}`);
    }
  }

  if (sub === 'favorites') {
    const favorites = music.favorites[user.id] || [];
    const embed = new EmbedBuilder()
      .setTitle(`❤️ รายการโปรดของ ${user.username || user.tag}`)
      .setDescription(favorites.length
        ? favorites.slice(-20).reverse().map((track, index) => `**${index + 1}.** [${track.title}](${track.url || 'https://discord.com'}) — *${track.artist || 'ไม่ทราบศิลปิน'}*`).join('\n')
        : 'ยังไม่มีเพลงในรายการโปรด กด ❤️ บนแผงเพลงเพื่อบันทึกเพลงที่กำลังเล่น')
      .setColor(0xed4245)
      .setTimestamp();
    const components = [];
    if (favorites.length > 0) {
      const recentFavs = favorites.slice(-15).reverse();
      components.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('music:fav_play')
            .setPlaceholder('❤️ เลือกเพลงโปรดเพื่อเปิดเล่น / เข้าคิวทันที...')
            .addOptions(
              recentFavs.map((t, i) => ({
                label: String(t.title || 'Unknown').slice(0, 95),
                description: String(t.artist || 'Music').slice(0, 95),
                value: String(favorites.length - 1 - i),
              })),
            ),
        ),
      );
    }
    return interaction.reply({ embeds: [embed], components, ephemeral: true });
  }

  if (sub === 'stats') {
    const top = getTopMusicStats(10, guild.id);
    const embed = new EmbedBuilder()
      .setTitle('🏆 สถิติเพลงยอดฮิตประจำเซิร์ฟเวอร์')
      .setDescription(top.length
        ? top.map((s, idx) => `**${idx + 1}.** ${s.url ? `[${s.title}](${s.url})` : s.title} — เล่นแล้ว **${s.playCount} ครั้ง** (ขอโดยล่าสุด: ${s.lastRequestedBy || '-'})`).join('\n')
        : 'ยังไม่มีสถิติการเปิดเพลงในเซิร์ฟเวอร์นี้')
      .setColor(0x10b981)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'lyrics') {
    await interaction.deferReply({ ephemeral: true });
    const res = await fetchTrackLyrics(music.nowPlaying);
    if (!res.ok) return interaction.editReply(`ℹ️ ${res.error}`);
    const embed = new EmbedBuilder()
      .setTitle(`🎤 เนื้อเพลง: ${res.title}`)
      .setDescription(res.lyrics)
      .setFooter({ text: res.artist ? `ศิลปิน: ${res.artist}` : 'Lyrics Search' })
      .setColor(0x8b5cf6);
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === 'search') {
    const voiceChannel = member?.voice?.channel;
    if (!voiceChannel) {
      return interaction.reply({ content: '⚠️ กรุณาเข้าห้องเสียงก่อนค้นหาและเปิดเพลงนะคะ', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const query = interaction.options.getString('query', true);
    const candidates = await searchTrackCandidates(query, user.tag, 5);
    if (!candidates.length) return interaction.editReply(`❌ ไม่พบผลลัพธ์สำหรับ "${query}"`);
    pendingSearchCache.set(`${guild.id}:${user.id}`, { candidates, expiresAt: Date.now() + 300_000 });
    const menu = new StringSelectMenuBuilder()
      .setCustomId('music:search_select')
      .setPlaceholder('🎵 เลือกเวอร์ชันเพลงที่ต้องการเปิด...')
      .addOptions(
        candidates.map((c, idx) => ({
          label: `${idx + 1}. ${c.title}`.slice(0, 95),
          description: `${c.artist || 'YouTube'} • ${c.isLive ? 'LIVE' : formatDuration(c.durationSec)}`.slice(0, 95),
          value: String(idx),
        })),
      );
    return interaction.editReply({
      content: `🔎 ผลการค้นหา 5 อันดับสำหรับ **${query}** — เลือกเพลงที่ต้องการจากเมนูด้านล่าง:`,
      components: [new ActionRowBuilder().addComponents(menu)],
    });
  }

  if (sub === 'playlist') {
    const pAction = interaction.options.getString('action', true);
    const name = interaction.options.getString('name', false) || 'default';
    if (pAction === 'list') {
      const lists = getMusicPlaylists(user.id, guild.id);
      const embed = new EmbedBuilder()
        .setTitle('💽 รายการ Custom Playlist')
        .setDescription(lists.length
          ? lists.map((pl) => `• **${pl.name}** (${pl.tracks.length} เพลง) ${pl.isGuildShared ? '🌐 สาธารณะ' : '🔒 ส่วนตัว'}`).join('\n')
          : 'ยังไม่มีเพลย์ลิสต์ที่บันทึกไว้ ใช้ `/music playlist action:save name:<ชื่อ>` เพื่อบันทึกคิวปัจจุบัน')
        .setColor(0x6366f1);
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }
    if (pAction === 'save') {
      const allTracks = [music.nowPlaying, ...music.queue].filter(Boolean);
      if (!allTracks.length) {
        return interaction.reply({ content: 'ℹ️ ยังไม่มีเพลงที่กำลังเล่นหรืออยู่ในคิวสำหรับบันทึก', ephemeral: true });
      }
      const shared = Boolean(interaction.options.getBoolean('shared', false));
      const saved = saveMusicPlaylist({
        guildId: guild.id,
        ownerId: user.id,
        name,
        isGuildShared: shared,
        tracks: allTracks,
      });
      return interaction.reply({
        content: `💾 บันทึกเพลย์ลิสต์ **${saved.name}** (${saved.tracks.length} เพลง) เรียบร้อยแล้ว`,
        ephemeral: true,
      });
    }
    if (pAction === 'delete') {
      const isAdmin = member?.permissions?.has?.(PermissionFlagsBits.Administrator);
      const ok = removeMusicPlaylist(name, user.id, Boolean(isAdmin), guild.id);
      return interaction.reply({
        content: ok ? `🗑️ ลบเพลย์ลิสต์ **${name}** แล้ว` : `❌ ไม่พบเพลย์ลิสต์ **${name}** หรือไม่ใช่ของคุณ`,
        ephemeral: true,
      });
    }
    if (pAction === 'load') {
      const voiceChannel = member?.voice?.channel;
      if (!voiceChannel) return interaction.reply({ content: '⚠️ กรุณาเข้าห้องเสียงก่อนโหลดเพลย์ลิสต์', ephemeral: true });
      const pl = findMusicPlaylist(name, user.id, guild.id);
      if (!pl || !pl.tracks.length) {
        return interaction.reply({ content: `❌ ไม่พบเพลย์ลิสต์ **${name}**`, ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const res = await enqueueResolvedTracks(guild, voiceChannel, pl.tracks, user.tag, pl.name);
      return interaction.editReply(`💽 โหลดเพลย์ลิสต์ **${pl.name}** (${res.addedCount} เพลง) เข้าสู่เครื่องเล่นแล้ว!`);
    }
  }

  const voiceChannel = member?.voice?.channel;

  if (sub === 'play' || sub === 'radio') {
    if (!voiceChannel) {
      return interaction.reply({
        content: '⚠️ กรุณาเข้าห้องเสียงก่อนสั่งเปิดเพลงหรือวิทยุนะคะ',
        ephemeral: true,
      });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      if (sub === 'radio') {
        const stations = getCombinedRadioStations(guild.id);
        const stKey = interaction.options.getString('station', true);
        const station = stations[stKey] || RADIO_STATIONS.lofi;
        const track = { ...station, durationSec: 0, requestedBy: user.tag };
        const session = await ensureVoiceSession(guild, voiceChannel);
        if (music.nowPlaying) {
          session.suppressIdle = true;
          rememberTrack(music, music.nowPlaying);
        }
        music.nowPlaying = track;
        music.paused = false;
        music.voteSkips = [];
        music.lastNotice = `🎵 เริ่มเล่น ${track.title} โดย ${user.tag}`;
        await saveAutomationData(data, guild.id);
        await startTrackPlayback(guild, track);
        return interaction.editReply(`🎵 กำลังเล่น **${track.title}** ใน ${voiceChannel} (อัปเดตบนแผงควบคุมปักหมุดแล้ว)`);
      }

      const resolved = await resolveTracksFromInput(
        interaction.options.getString('query', true),
        user.tag,
        { maxPlaylistTracks: cfg.maxPlaylistTracks || 50 },
      );
      const res = await enqueueResolvedTracks(guild, voiceChannel, resolved.tracks, user.tag, resolved.playlistTitle);
      if (resolved.playlistTitle) {
        return interaction.editReply(`🎶 โหลดเพลย์ลิสต์ **${resolved.playlistTitle}** จำนวน **${res.addedCount} เพลง** เรียบร้อยแล้ว!`);
      }
      return interaction.editReply(
        res.startedNow
          ? `🎵 กำลังเล่น **${res.first.title}** ใน ${voiceChannel} (อัปเดตบนแผงควบคุมปักหมุดแล้ว)`
          : `📜 เพิ่ม **${res.first.title}** เข้าคิวอันดับที่ **#${res.queueLength}** เรียบร้อยแล้ว`,
      );
    } catch (err) {
      return interaction.editReply(`❌ ไม่สามารถเล่นเพลงนี้ได้: ${err.message}`);
    }
  }

  const actionValueMap = {
    volume: () => interaction.options.getInteger('percent', true),
    seek: () => interaction.options.getString('time', true),
    filter: () => interaction.options.getString('preset', true),
    loop: () => interaction.options.getString('mode', false),
    remove: () => interaction.options.getInteger('position', true),
    move: () => interaction.options.getInteger('from', true),
    skipto: () => interaction.options.getInteger('position', true),
  };
  const val = actionValueMap[sub] ? actionValueMap[sub]() : null;
  const extra = sub === 'move' ? interaction.options.getInteger('to', true) : null;

  await interaction.deferReply({ ephemeral: true });
  const result = await performMusicAction({
    guild,
    actorTag: user.tag,
    userId: user.id,
    member,
    action: sub,
    value: val,
    extra,
  });
  return interaction.editReply(result.ok ? result.message : `❌ ${result.error}`);
}

async function updateMusicControlMessage(interaction, music, session) {
  if (interaction.message?.id && interaction.message.id === music.panelMessageId && interaction.editReply) {
    return interaction.editReply(buildMusicPanelPayload(music, session));
  }
  return syncPinnedMusicPanel(interaction.guild, interaction.channel);
}

function buildMusicSearchModal() {
  const queryInput = new TextInputBuilder()
    .setCustomId('query')
    .setLabel('ชื่อเพลงหรือลิงก์ YouTube')
    .setPlaceholder('เช่น ชื่อเพลง - ชื่อศิลปิน')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(200)
    .setRequired(true);
  return new ModalBuilder()
    .setCustomId('music:search:submit')
    .setTitle('ค้นหาเพลง')
    .addComponents(new ActionRowBuilder().addComponents(queryInput));
}

export async function handleMusicSearchModal(interaction) {
  const { guild, member, user } = interaction;
  if (!guild) return interaction.reply({ content: '❌ ใช้ค้นหาเพลงได้ภายในเซิร์ฟเวอร์เท่านั้น', ephemeral: true });
  if (!member?.voice?.channel) {
    return interaction.reply({ content: '⚠️ เข้าห้องเสียงก่อน แล้วลองค้นหาเพลงอีกครั้งนะคะ', ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const state = await loadState();
    if (!isModuleEnabled(state, 'music_radio_player')) {
      return interaction.editReply('🔴 ระบบเพลงถูกปิดใช้งานอยู่');
    }

    const cfg = getModuleConfig(state, 'music_radio_player');
    const resolved = await resolveTracksFromInput(
      interaction.fields.getTextInputValue('query'),
      user.tag,
      { maxPlaylistTracks: cfg.maxPlaylistTracks || 50 },
    );
    const res = await enqueueResolvedTracks(guild, member.voice.channel, resolved.tracks, user.tag, resolved.playlistTitle);
    if (resolved.playlistTitle) {
      return interaction.editReply(`🎶 โหลดเพลย์ลิสต์ **${resolved.playlistTitle}** จำนวน **${res.addedCount} เพลง** เรียบร้อยแล้ว`);
    }
    return interaction.editReply(
      res.startedNow
        ? `🎵 กำลังเล่น **${res.first.title}** ใน ${member.voice.channel}`
        : `📜 เพิ่ม **${res.first.title}** เข้าคิวอันดับที่ **#${res.queueLength}** แล้ว`,
    );
  } catch (error) {
    return interaction.editReply(`❌ ค้นหาหรือเล่นเพลงไม่สำเร็จ: ${error.message}`);
  }
}

export async function handleMusicSelectMenu(interaction) {
  const { guild, member, user, customId } = interaction;
  const chosen = interaction.values?.[0];
  if (!guild) return interaction.reply({ content: '❌ ใช้ได้เฉพาะในเซิร์ฟเวอร์', ephemeral: true });

  if (customId === 'music:filter_select') {
    await interaction.deferUpdate();
    const res = await performMusicAction({
      guild,
      actorTag: user.tag,
      userId: user.id,
      member,
      action: 'filter',
      value: chosen,
    });
    return interaction.followUp({ content: res.ok ? res.message : `❌ ${res.error}`, ephemeral: true }).catch(() => {});
  }

  if (!member?.voice?.channel) {
    return interaction.reply({ content: '⚠️ กรุณาเข้าห้องเสียงก่อนเลือกเพลงนะคะ', ephemeral: true });
  }

  if (customId === 'music:search_select') {
    const cacheKey = `${guild.id}:${user.id}`;
    const entry = pendingSearchCache.get(cacheKey);
    pendingSearchCache.delete(cacheKey);
    const selectedTrack = entry && entry.expiresAt > Date.now() ? entry.candidates[Number(chosen)] : null;
    if (!selectedTrack) {
      return interaction.reply({ content: '⏰ ผลค้นหาหมดอายุแล้ว กรุณากด `/music search` ใหม่อีกครั้ง', ephemeral: true });
    }
    await interaction.deferUpdate();
    const res = await enqueueResolvedTracks(guild, member.voice.channel, [selectedTrack], user.tag);
    return interaction.followUp({
      content: res.startedNow ? `🎵 กำลังเล่น **${selectedTrack.title}**` : `📜 เพิ่ม **${selectedTrack.title}** เข้าคิว #${res.queueLength}`,
      ephemeral: true,
    }).catch(() => {});
  }

  if (customId === 'music:fav_play') {
    const data = await loadAutomationData();
    const favorites = getMusicBucket(data, guild.id).music.favorites[user.id] || [];
    const targetTrack = favorites[Number(chosen)];
    if (!targetTrack) return interaction.reply({ content: '❌ ไม่พบเพลงในรายการโปรด', ephemeral: true });
    await interaction.deferUpdate();
    const res = await enqueueResolvedTracks(guild, member.voice.channel, [{ ...targetTrack, requestedBy: user.tag }], user.tag);
    return interaction.followUp({
      content: res.startedNow ? `❤️ กำลังเล่น **${targetTrack.title}**` : `❤️ เพิ่ม **${targetTrack.title}** จากรายการโปรดเข้าคิว #${res.queueLength}`,
      ephemeral: true,
    }).catch(() => {});
  }
}

export async function handleMusicControlButton(interaction, action) {
  const { guild, member, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'music_radio_player')) {
    return interaction.reply({ content: '🔴 ระบบเพลงและวิทยุถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, guild.id);
  const music = bucket.music;
  const session = guildSessions.get(guild.id) || null;
  const actorTag = user?.tag || member?.user?.tag || 'สมาชิก';

  if (action === 'search') {
    if (!member?.voice?.channel) {
      return interaction.reply({ content: '⚠️ เข้าห้องเสียงก่อน แล้วกดค้นหาเพลงอีกครั้งนะคะ', ephemeral: true });
    }
    return interaction.showModal(buildMusicSearchModal());
  }

  if (action === 'queue') {
    await interaction.deferUpdate();
    try {
      await syncMusicQueueMessage(interaction);
    } catch (error) {
      await interaction.followUp({ content: `❌ แสดงคิวเพลงไม่สำเร็จ: ${error.message}`, ephemeral: true }).catch(() => {});
    }
    return;
  }

  if (action === 'lyrics') {
    await interaction.deferReply({ ephemeral: true });
    const res = await fetchTrackLyrics(music.nowPlaying);
    if (!res.ok) return interaction.editReply(`ℹ️ ${res.error}`);
    return interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`🎤 เนื้อเพลง: ${res.title}`)
          .setDescription(res.lyrics)
          .setFooter({ text: res.artist || 'Lyrics' })
          .setColor(0x8b5cf6),
      ],
    });
  }

  if (action === 'filter') {
    if (!member?.voice?.channel) {
      return interaction.reply({ content: '⚠️ เข้าห้องเสียงก่อนปรับเอฟเฟกต์เสียงนะคะ', ephemeral: true });
    }
    const menu = new StringSelectMenuBuilder()
      .setCustomId('music:filter_select')
      .setPlaceholder('🎛️ เลือกเอฟเฟกต์เสียง (EQ Filter)...')
      .addOptions(
        Object.entries(AUDIO_FILTER_PRESETS).map(([key, info]) => ({
          label: info.label,
          value: key,
          default: (music.filterPreset || 'normal') === key,
        })),
      );
    return interaction.reply({
      content: '🎛️ เลือกรูปแบบเอฟเฟกต์เสียงที่ต้องการ:',
      components: [new ActionRowBuilder().addComponents(menu)],
      ephemeral: true,
    });
  }

  if (action === 'favorite') {
    if (!music.nowPlaying) {
      return interaction.reply({ content: 'ℹ️ ยังไม่มีเพลงที่กำลังเล่นให้บันทึก', ephemeral: true });
    }
    await interaction.deferUpdate();
    const favorites = music.favorites[user.id] || [];
    const key = music.nowPlaying.url || music.nowPlaying.title;
    const existingIndex = favorites.findIndex((track) => (track.url || track.title) === key);
    if (existingIndex >= 0) {
      favorites.splice(existingIndex, 1);
      music.favorites[user.id] = favorites;
      music.lastNotice = `💔 ${music.nowPlaying.title} ถูกนำออกจากรายการโปรด (${actorTag})`;
    } else {
      favorites.push({ ...music.nowPlaying, savedAt: new Date().toISOString() });
      music.favorites[user.id] = favorites.slice(-100);
      music.lastNotice = `❤️ บันทึก ${music.nowPlaying.title} ไว้ในรายการโปรดของ ${actorTag}`;
    }
    await saveAutomationData(data, guild.id);
    await updateMusicControlMessage(interaction, music, session);
    return interaction.followUp({
      content: existingIndex >= 0 ? '💔 นำเพลงออกจากรายการโปรดแล้ว' : '❤️ บันทึกเพลงลงรายการโปรดแล้ว',
      ephemeral: true,
    });
  }

  if (!member?.voice?.channel) {
    return interaction.reply({
      content: '⚠️ กรุณาเข้าห้องเสียงก่อนกดควบคุมเพลงนะคะ',
      ephemeral: true,
    });
  }

  if (action === 'pause' && !music.nowPlaying) {
    return interaction.reply({ content: 'ℹ️ ยังไม่มีเพลงที่กำลังเล่น', ephemeral: true });
  }

  await interaction.deferUpdate().catch(() => {});
  const result = await performMusicAction({
    guild,
    actorTag,
    userId: user.id,
    member,
    action,
    syncPanel: false,
  });

  const latestData = await loadAutomationData();
  const latestMusic = getMusicBucket(latestData, guild.id).music;
  const latestSession = action === 'leave' ? null : guildSessions.get(guild.id) || null;
  await updateMusicControlMessage(interaction, latestMusic, latestSession);

  if (!result.ok || result.votePending) {
    await interaction.followUp({
      content: result.ok ? result.message : `❌ ${result.error}`,
      ephemeral: true,
    }).catch(() => {});
  }
}

const YOUTUBE_URL_EXTRACT_REGEX = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/\S+|youtu\.be\/\S+|open\.spotify\.com\/\S+|soundcloud\.com\/\S+)/i;

export async function handleMusicChannelMessage(message) {
  if (!message?.guild || message.author?.bot) return false;
  const content = String(message.content || '').trim();
  if (!content) return false;

  const state = await loadState();
  if (!isModuleEnabled(state, 'music_radio_player')) return false;

  const musicChannelId = getModuleChannelId(state, 'music_radio_player', 'vc_music');
  if (!musicChannelId || message.channel.id !== musicChannelId) return false;

  const urlMatch = content.match(YOUTUBE_URL_EXTRACT_REGEX);
  const playPrefixMatch = content.match(/^!(?:play|p)\s+(.+)/i);
  const query = urlMatch?.[0] || playPrefixMatch?.[1]?.trim();
  if (!query) return false;

  const requesterName = message.member?.displayName || message.author.username || message.author.tag;
  const data = await loadAutomationData();
  const bucket = getMusicBucket(data, message.guild.id);
  const music = bucket.music;

  const voiceChannel = message.member?.voice?.channel;
  if (!voiceChannel) {
    music.lastNotice = `⚠️ ${requesterName} กรุณาเข้าห้องเสียงก่อนวางลิงก์เพลงนะคะ`;
    await saveAutomationData(data, message.guild.id);
    await syncPinnedMusicPanel(message.guild, message.channel);
    await message.react?.('⚠️')?.catch?.(() => {});
    return true;
  }

  try {
    music.lastNotice = `⏳ กำลังดึงข้อมูลเพลง/เพลย์ลิสต์ (${requesterName})...`;
    await saveAutomationData(data, message.guild.id);
    await syncPinnedMusicPanel(message.guild, message.channel);

    const cfg = getModuleConfig(state, 'music_radio_player');
    const resolved = await resolveTracksFromInput(query, message.author.tag, { maxPlaylistTracks: cfg.maxPlaylistTracks || 50 });
    await enqueueResolvedTracks(message.guild, voiceChannel, resolved.tracks, requesterName, resolved.playlistTitle);
    await message.react?.('🎵')?.catch?.(() => {});
  } catch (err) {
    const errData = await loadAutomationData();
    const errBucket = getMusicBucket(errData, message.guild.id);
    errBucket.music.lastNotice = `❌ ไม่สามารถเล่นลิงก์นี้ได้: ${err.message}`;
    await saveAutomationData(errData, message.guild.id);
    await syncPinnedMusicPanel(message.guild, message.channel);
    await message.react?.('❌')?.catch?.(() => {});
  }
  return true;
}
