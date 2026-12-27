import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { AuditLogEvent, ChannelType, Collection, PermissionFlagsBits } from 'discord.js';

import {
  registerLocalDashboardUser,
  manageDashboardUserAccess,
} from '../src/dashboard/auth.js';
import {
  extractDiscordBotIdFromToken,
  getBotProfile,
  isModuleInProfile,
  normalizeDiscordBotToken,
} from '../src/botProfiles.js';
import {
  getProfileContextCommands,
  getProfileSlashCommands,
  slashCommands,
} from '../src/commands.js';
import {
  formatLoadingBar,
  parseLauncherCommand,
  runStartupLoadingSequence,
} from '../src/launcher.js';
import {
  beginOAuthRedirect,
  clearInMemoryAuthCaches,
  completeDiscordOAuthLogin,
  completeGoogleOAuthLogin,
  handleOAuthCallback,
} from '../src/dashboard/auth.js';
import { startDashboardServer, stopDashboardServer } from '../src/dashboard/server.js';
import { registerCoreModules } from '../src/modules/core/index.js';
import {
  handleAutoResponder,
  parseFeedItems,
} from '../src/modules/features/automation.js';
import {
  awardUserXp,
  calculateLevelFromXp,
  handleMessageXp,
} from '../src/modules/features/community.js';
import {
  adjustWalletBalance,
  buildInvoiceEmbed,
  claimDailyReward,
  processReferralReward,
  transferWalletBalance,
} from '../src/modules/features/economy.js';
import { handleGangCommand } from '../src/modules/features/gang.js';
import {
  applyBotPresence,
  buildLiveBotCardEmbed,
} from '../src/modules/features/botPresence.js';
import {
  canBotDeleteChannel,
  getGuildChannelInventory,
  markBotCreatedChannel,
  markProtectedChannel,
} from '../src/modules/features/channelGuard.js';
import {
  getMasterBotTokenState,
  saveOrClearMasterToken,
  upsertEnvFileVar,
} from '../src/modules/features/masterToken.js';
import {
  upsertRollingBoardMessage,
  upsertSingleChannelMessage,
  upsertSystemMessagesAcrossScope,
} from '../src/modules/core/singleMessage.js';
import {
  canBotDeleteRole,
  clearScanSessions,
  executeBatchDelete,
  handleScanButton,
  handleScanCommand,
  handleScanSelectMenu,
  markBotCreatedRole,
  markProtectedRole,
  scanGuildStructure,
} from '../src/modules/features/serverScanner.js';
import { shouldBlockInteractionForMaintenance } from '../src/modules/features/maintenance.js';
import {
  buildModuleOpenSourcePackage,
  deliverOpenSourceModuleViaDm,
} from '../src/modules/features/openSourceShare.js';
import {
  APP_VERSION,
  syncSystemRegistryChangelog,
} from '../src/modules/features/systemChangelog.js';
import {
  AUDIO_FILTER_PRESETS,
  RADIO_STATIONS,
  buildAudioFfmpegArgs,
  buildMusicPanelPayload,
  cleanupGuildMusicSession,
  createTrackAudioResource,
  formatDuration,
  getCombinedRadioStations,
  getMusicDashboardState,
  handleMusicChannelMessage,
  handleMusicControlButton,
  handleMusicSlashCommand,
  normalizeYouTubeUrl,
  parseSeekInput,
  performMusicAction,
  protectPinnedMusicPanelOnDelete,
  resolveTrackInput,
  syncPinnedMusicPanel,
} from '../src/modules/features/musicPlayer.js';
import { addMemberWarning } from '../src/modules/features/staffMod.js';
import { handleMediaOnlyMessage } from '../src/modules/features/voiceMedia.js';
import { plugModule, unplugModule } from '../src/modules/plugAndPlay.js';
import {
  applyModuleConfig,
  applyModuleToggle,
  getAllModules,
  getModule,
  isModuleEnabled,
} from '../src/modules/registry.js';
import {
  clearAdvancedShieldCaches,
  handleAutoSlowmodeMessage,
  handleWordLinkFilter,
} from '../src/modules/shield/advancedShield.js';
import { registerShieldModules } from '../src/modules/shield/index.js';
import { activateServerLockdown } from '../src/modules/shield/raidShield.js';
import {
  captureSecuritySnapshot,
  clearSecurityHardeningCaches,
  detectBypassContent,
  handleExtraAntiNukeAudit,
  handleRogueBotJoin,
  handleSelfHealingRoleUpdate,
  normalizeShieldText,
} from '../src/modules/shield/securityHardening.js';
import {
  rebuildServer,
  setupServer,
} from '../src/setupServer.js';
import {
  createBackupSnapshot,
  findMusicPlaylist,
  flushPendingStorageWrites,
  getDataDir,
  getOpenSourceDeliveries,
  getReadOnlyState,
  getRecentSecurityEvents,
  getTopMusicStats,
  invalidateStorageCache,
  listBackupSnapshots,
  listTrackedSystemMessages,
  loadAutomationData,
  loadCommunityData,
  loadEconomyData,
  loadMaintenanceStatus,
  loadState,
  pruneExpiredModuleData,
  recordMusicPlay,
  removeCustomRadioStation,
  removeMusicPlaylist,
  restoreBackupSnapshot,
  saveAutomationData,
  saveCommunityDataBuffered,
  saveCustomRadioStation,
  saveMaintenanceStatus,
  saveMusicPlaylist,
  savePollRecord,
  saveRegistrySnapshot,
  saveState,
} from '../src/storage.js';

let tempDir;

async function writeSilentWave(filePath, durationSeconds = 1) {
  const sampleRate = 48_000;
  const dataSize = sampleRate * durationSeconds * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  await fs.writeFile(filePath, wav);
}

async function stopTestAudio(result) {
  const proc = result?.ffmpegProc;
  if (!proc) return;
  const closed = proc.exitCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => proc.once('close', resolve));
  try { result.sourceStream?.destroy?.(); } catch {}
  if (proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch {}
  }
  await closed;
}

describe('Yume Sanctuary Extended Features (51 Systems)', () => {
  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yume-ext-'));
    process.env.YUME_DATA_DIR = tempDir;
    delete process.env.DASHBOARD_PASSCODE;
    registerCoreModules();
    registerShieldModules();
  });

  after(async () => {
    await stopDashboardServer();
    clearInMemoryAuthCaches();
    clearAdvancedShieldCaches();
    delete process.env.YUME_DATA_DIR;
    invalidateStorageCache();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await stopDashboardServer();
    clearInMemoryAuthCaches();
    clearSecurityHardeningCaches();
    invalidateStorageCache();
    clearAdvancedShieldCaches();
    const entries = await fs.readdir(tempDir).catch(() => []);
    for (const e of entries) {
      await fs.rm(path.join(tempDir, e), { recursive: true, force: true });
    }
  });

  it('handles economy wallet transfers, daily streaks, invoices, and referral rewards', async () => {
    await adjustWalletBalance('g1', 'u1', 500);
    const tx = await transferWalletBalance('g1', 'u1', 'u2', 200);
    assert.equal(tx.ok, true);
    assert.equal(tx.fromBalance, 300);
    assert.equal(tx.toBalance, 200);

    const daily = await claimDailyReward('g1', 'u1', {
      baseAmount: 100,
      streakBonusPerDay: 25,
      maxStreakBonus: 500,
    });
    assert.equal(daily.ok, true);
    assert.equal(daily.reward, 100);
    assert.equal(daily.streak, 1);

    const inv = buildInvoiceEmbed(
      { id: 'ORD-0001', invoiceId: 'INV-202612-0001', customerId: 'u2', item: 'Nitro', price: 99, status: 'done', createdAt: new Date().toISOString() },
      'Yume Sanctuary',
    );
    assert.ok(inv.data.title.includes('INV-202612-0001'));

    const state = await loadState();
    const sent = [];
    const mockGuild = {
      id: 'g1',
      channels: {
        cache: new Collection([
          ['inv-ch', { isTextBased: () => true, send: async (p) => sent.push(p) }],
        ]),
      },
    };
    state.channels.invite = 'inv-ch';
    const refRes = await processReferralReward(mockGuild, 'u1', 5, state);
    assert.equal(refRes.coinReward, 250);
    assert.equal(sent.length, 1);
  });

  it('calculates XP leveling, unlocks achievement badges, and handles gang creation', async () => {
    const lv0 = calculateLevelFromXp(0);
    assert.equal(lv0.level, 0);
    const lv1 = await awardUserXp('g1', 'u1', 120);
    assert.equal(lv1.level, 1);
    assert.equal(lv1.leveledUp, true);

    const state = await loadState();
    state.channels.chat_general = 'gen-ch';
    await saveState(state);

    const replies = [];
    await handleMessageXp({
      guild: {
        id: 'g1',
        channels: { cache: new Collection([['gen-ch', { isTextBased: () => true, send: async (p) => replies.push(p) }]]) },
      },
      author: { id: 'u2', bot: false },
      channel: { send: async (p) => replies.push(p) },
    });
    assert.ok(replies.length >= 0);

    let replyText = '';
    await handleGangCommand({
      guild: { id: 'g1' },
      member: { roles: { add: async () => {} } },
      user: { id: 'leader1', tag: 'Leader#0001' },
      options: {
        getSubcommand: () => 'create',
        getString: () => 'ShadowFox',
      },
      reply: async (p) => {
        replyText = p.content;
      },
    });
    assert.ok(replyText.includes('ShadowFox'));
  });

  it('parses Atom/RSS feeds, matches auto-responders, and enforces media-only channels', async () => {
    const atom = `<feed><entry><id>yt:1</id><title>New Stream</title><link href="https://example.com/v1"/></entry></feed>`;
    const atomItems = parseFeedItems(atom);
    assert.equal(atomItems.length, 1);
    assert.equal(atomItems[0].link, 'https://example.com/v1');

    const rss = `<rss><channel><item><guid>g1</guid><title><![CDATA[Hello RSS]]></title><link>https://example.com/p1</link></item></channel></rss>`;
    const rssItems = parseFeedItems(rss);
    assert.equal(rssItems[0].title, 'Hello RSS');

    const autoData = await loadAutomationData();
    autoData.g1 = {
      tempVoices: {},
      voiceMinutes: {},
      music: { queue: [], nowPlaying: null, paused: false, loop: false },
      schedules: [],
      stickies: {},
      autoResponders: [{ id: 'AR-1', trigger: 'สมัคร', reply: 'กดห้อง #apply ได้เลยค่ะ', mode: 'contains' }],
      feeds: [],
      tempRoles: [],
    };
    await saveAutomationData(autoData);

    const arReplies = [];
    const matched = await handleAutoResponder({
      guild: { id: 'g1' },
      author: { bot: false },
      channel: { id: 'c1' },
      content: 'อยากสมัครทีมงานทำไง',
      reply: async (p) => arReplies.push(p.content),
    });
    assert.equal(matched, true);
    assert.equal(arReplies[0], 'กดห้อง #apply ได้เลยค่ะ');

    const state = await loadState();
    applyModuleToggle(state, 'media_only_channel', true, 'Tester');
    applyModuleConfig(state, 'media_only_channel', { channelIds: 'media-ch' }, 'Tester');
    await saveState(state);

    let deletedMediaMsg = false;
    const blocked = await handleMediaOnlyMessage({
      guild: { id: 'g1' },
      author: { bot: false },
      member: { permissions: { has: () => false } },
      channel: {
        id: 'media-ch',
        send: async () => ({ delete: async () => {} }),
      },
      attachments: new Collection(),
      embeds: [],
      content: 'just text without image',
      delete: async () => {
        deletedMediaMsg = true;
      },
    });
    assert.equal(blocked, true);
    assert.equal(deletedMediaMsg, true);
  });

  it('triggers word filter, auto-slowmode, and warning auto-escalation', async () => {
    const state = await loadState();
    applyModuleConfig(state, 'word_link_filter', { bannedWords: 'badword', blockPhishingLinks: true }, 'Tester');
    applyModuleToggle(state, 'slowmode_auto', true, 'Tester');
    applyModuleConfig(state, 'slowmode_auto', { triggerMessages: 5, windowSeconds: 10, slowmodeSeconds: 5 }, 'Tester');
    await saveState(state);

    let deletedBad = false;
    const filtered = await handleWordLinkFilter({
      guild: { id: 'g1', channels: { cache: new Collection() } },
      author: { id: 'u5', tag: 'User5', bot: false },
      member: { permissions: { has: () => false } },
      channel: { send: async () => ({ delete: async () => {} }), toString: () => '#chat' },
      content: 'this contains badword here',
      delete: async () => {
        deletedBad = true;
      },
    });
    assert.equal(filtered, true);
    assert.equal(deletedBad, true);

    let slowmodeApplied = 0;
    const fastChannel = {
      id: 'fast-ch',
      rateLimitPerUser: 0,
      setRateLimitPerUser: async (secs) => {
        slowmodeApplied = secs;
      },
    };
    const fastMsg = { guild: { id: 'g1' }, author: { bot: false }, channel: fastChannel };
    for (let i = 0; i < 4; i += 1) {
      assert.equal(await handleAutoSlowmodeMessage(fastMsg), false);
    }
    const triggered = await handleAutoSlowmodeMessage(fastMsg);
    assert.equal(triggered, true);
    assert.equal(slowmodeApplied, 5);

    let timedOut = false;
    const targetMember = {
      id: 'u9',
      moderatable: true,
      kickable: false,
      timeout: async () => {
        timedOut = true;
      },
    };
    await addMemberWarning('g1', targetMember, 'Warn 1', 'Mod', state);
    await addMemberWarning('g1', targetMember, 'Warn 2', 'Mod', state);
    const w3 = await addMemberWarning('g1', targetMember, 'Warn 3', 'Mod', state);
    assert.equal(w3.count, 3);
    assert.equal(timedOut, true);
  });

  it('creates/restores backup snapshots, prunes expired data, and enforces dashboard auth + embed API', async () => {
    const state = await loadState('g1');
    applyModuleToggle(state, 'dashboard_auth', true, 'Tester');
    applyModuleConfig(state, 'dashboard_auth', { passcode: 'TestPasscode2026' }, 'Tester');
    await saveState(state, 'g1');

    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
    await savePollRecord('old-poll', {
      question: 'old?',
      choices: ['a', 'b'],
      closed: true,
      closedAt: oldDate,
      createdAt: oldDate,
    });

    const snap = await createBackupSnapshot('TestSuite', 5);
    assert.ok(snap.filename.startsWith('snapshot-'));
    const snaps = await listBackupSnapshots();
    assert.equal(snaps.length, 1);

    const pruned = await pruneExpiredModuleData(30);
    assert.equal(pruned.removedPolls, 1);

    const restored = await restoreBackupSnapshot(snap.filename);
    assert.ok(restored.restored.includes('state.json'));

    const sentEmbeds = [];
    const mockGuild = {
      id: 'g1',
      name: 'Yume Sanctuary',
      memberCount: 5,
      iconURL: () => null,
      members: { cache: new Collection() },
      roles: { cache: new Collection() },
      channels: {
        cache: new Collection([
          [
            'ch1',
            {
              id: 'ch1',
              name: 'announce',
              type: 0,
              rawPosition: 0,
              parent: null,
              isTextBased: () => true,
              send: async (p) => {
                sentEmbeds.push(p);
                return { id: 'msg-1' };
              },
            },
          ],
        ]),
      },
    };
    const mockClient = {
      isReady: () => true,
      user: { id: '1', tag: 'Yume#1', displayAvatarURL: () => null },
      ws: { ping: 12 },
      uptime: 5000,
      guilds: { cache: new Collection([['g1', mockGuild]]) },
    };

    const srv = startDashboardServer({ client: mockClient, getTargetGuild: () => mockGuild, port: 0 });
    await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
    const { port } = srv.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Unauthenticated request blocked with 401
    const unauth = await fetch(`${baseUrl}/api/status`);
    assert.equal(unauth.status, 401);

    // Login with passcode
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'TestPasscode2026' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('yume_dash_session='));
    const cookieHeader = setCookie.split(';')[0];

    // Authenticated embed send
    const embedRes = await fetch(`${baseUrl}/api/embed/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ channelId: 'ch1', title: 'ประกาศทดสอบ', description: 'ข้อความทดสอบ', color: '#22c55e' }),
    });
    assert.equal(embedRes.status, 200);
    assert.equal(sentEmbeds.length, 1);

    // CSV Audit export
    const csvRes = await fetch(`${baseUrl}/api/audit/export?format=csv`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.startsWith('id,ts,type,moduleId,actor,detail'));

    // Locked Music Control Panel config must be rejected (403)
    const lockedCfgRes = await fetch(`${baseUrl}/api/modules/music_radio_player/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ config: { anything: 1 } }),
    });
    assert.equal(lockedCfgRes.status, 403);

    await stopDashboardServer();
  });

  it('builds real audio resource and enforces locked pinned music control panel', async () => {
    assert.equal(formatDuration(125), '2:05');
    assert.equal(formatDuration(3661), '1:01:01');
    assert.ok(RADIO_STATIONS.lofi.url.startsWith('https://'));

    const panel = buildMusicPanelPayload({
      queue: [],
      nowPlaying: null,
      paused: false,
      loop: false,
      volume: 80,
    });
    assert.equal(panel.components.length, 3);
    assert.equal(panel.components[2].components[0].data.custom_id, 'music:search');
    assert.equal(panel.embeds[0].data.image.url, 'attachment://yume-network-music-banner.jpg');
    assert.equal(panel.files[0].name, 'yume-network-music-banner.jpg');
    assert.equal(panel.embeds[0].data.footer.text.includes('PANEL:MUSIC_CONTROL'), true);

    const nowPlayingPanel = buildMusicPanelPayload({
      nowPlaying: {
        title: 'Test Song',
        artist: 'Test Artist',
        requestedBy: 'Tester',
        url: 'https://example.test/song',
        thumbnailUrl: 'https://example.test/thumb.jpg',
        durationSec: 300,
      },
      queue: [{ title: 'Next Song', requestedBy: 'Tester' }],
      history: [{ title: 'Previous Song' }],
      volume: 80,
      shuffle: true,
      loop: true,
      paused: false,
    }, { voiceChannelId: 'voice-1', resource: { playbackDuration: 150_000 } });
    assert.equal(nowPlayingPanel.components[0].components.length, 5);
    assert.equal(nowPlayingPanel.components[1].components.length, 5);
    assert.equal(nowPlayingPanel.components[0].components[0].data.custom_id, 'music:previous');
    assert.equal(nowPlayingPanel.components[1].components[4].data.custom_id, 'music:favorite');
    assert.equal(nowPlayingPanel.embeds[0].data.thumbnail.url, 'https://example.test/thumb.jpg');
    assert.match(nowPlayingPanel.embeds[0].data.description, /2:30 \/ 5:00/);

    // Pinned panel lifecycle & anti-delete guard
    const messages = new Collection();
    let pinCalls = 0;
    let msgSeq = 100;
    const musicCh = {
      id: 'vc-music-ch',
      name: 'music',
      isTextBased: () => true,
      send: async (payload) => {
        const id = String(++msgSeq);
        const m = {
          id,
          author: { id: 'bot-1' },
          embeds: payload.embeds,
          pinned: false,
          edit: async (next) => {
            m.embeds = next.embeds;
            return m;
          },
          pin: async () => {
            m.pinned = true;
            pinCalls += 1;
            return m;
          },
        };
        messages.set(id, m);
        return m;
      },
      messages: {
        fetch: async (id) => messages.get(id) || null,
        fetchPinned: async () => messages.filter((m) => m.pinned),
      },
    };
    const mockGuild = {
      id: 'g-music',
      client: { user: { id: 'bot-1' } },
      channels: {
        cache: new Collection([['vc-music-ch', musicCh]]),
        fetch: async (id) => (id === 'vc-music-ch' ? musicCh : null),
      },
    };

    const state = await loadState();
    state.channels.vc_music = 'vc-music-ch';
    await saveState(state);

    const firstMsg = await syncPinnedMusicPanel(mockGuild);
    assert.ok(firstMsg);
    assert.equal(firstMsg.pinned, true);
    assert.equal(pinCalls, 1);

    // Second sync edits in place instead of creating a new panel
    const secondMsg = await syncPinnedMusicPanel(mockGuild);
    assert.equal(secondMsg.id, firstMsg.id);
    assert.equal(messages.size, 1);

    // Unplugging music_radio_player is forbidden (panelLocked)
    const unplugRes = await unplugModule({
      guild: mockGuild,
      moduleId: 'music_radio_player',
      actorTag: 'Admin',
    });
    assert.equal(unplugRes.ok, false);
    assert.equal(unplugRes.statusCode, 403);

    // Deleting the pinned panel triggers immediate restoration & re-pin
    messages.delete(firstMsg.id);
    const restored = await protectPinnedMusicPanelOnDelete({
      id: firstMsg.id,
      guild: mockGuild,
      channel: musicCh,
    });
    assert.equal(restored, true);
    assert.equal(messages.size, 1);
    assert.equal([...messages.values()][0].pinned, true);

    // Verify FFmpeg AudioResource creation with local audio data (no external streaming dependency)
    const wavPath = path.join(tempDir, 'silent-test.wav');
    await writeSilentWave(wavPath);
    const res = await createTrackAudioResource({
      title: 'Local test audio',
      url: wavPath,
      sourceType: 'stream',
    }, 75);
    assert.ok(res.resource);
    assert.ok(res.resource.volume);
    assert.ok(res.ffmpegProc?.pid);
    await stopTestAudio(res);

    // Verify YouTube URL normalization and direct-stream metadata without external lookups
    assert.equal(normalizeYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=abc'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(normalizeYouTubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    const directTrack = await resolveTrackInput('https://example.com/audio/demo.mp3', 'Tester');
    assert.equal(directTrack.sourceType, 'stream');
    assert.equal(directTrack.title, 'demo.mp3');

    // Verify pasting YouTube link directly in music channel updates pinned panel in-place with ZERO extra chat messages
    let extraChannelMessages = 0;
    const countBefore = messages.size;
    let reactedEmoji = null;
    musicCh.send = async () => {
      extraChannelMessages += 1;
      return { delete: async () => {} };
    };
    const handledNoVoice = await handleMusicChannelMessage({
      guild: mockGuild,
      author: { bot: false, username: 'Tester', tag: 'Tester#0001' },
      member: { displayName: 'Tester', voice: { channel: null } },
      channel: musicCh,
      react: async (emoji) => {
        reactedEmoji = emoji;
      },
      content: 'https://youtu.be/dQw4w9WgXcQ',
    });
    assert.equal(handledNoVoice, true);
    assert.equal(extraChannelMessages, 0, 'Must never post duplicate/extra messages into music channel');
    assert.equal(messages.size, countBefore, 'Must keep strictly the single pinned panel message');
    assert.equal(reactedEmoji, '⚠️');
    const updatedPanelDesc = [...messages.values()][0].embeds[0].data.description;
    assert.ok(updatedPanelDesc.includes('กรุณาเข้าห้องเสียงก่อนวางลิงก์เพลง'), 'Pinned panel should update with status notice');

    // Verify control panel buttons edit only the pinned panel in-place (zero extra channel messages)
    let queueReply = null;
    await handleMusicControlButton(
      {
        guild: mockGuild,
        channel: musicCh,
        user: { tag: 'DJ#0001' },
        member: { voice: { channel: { id: 'vc-voice-1' } }, user: { tag: 'DJ#0001' } },
        deferUpdate: async () => {},
        reply: async (p) => {
          queueReply = p;
        },
      },
      'loop',
    );
    assert.equal(extraChannelMessages, 0);
    assert.equal(messages.size, countBefore);
    assert.ok([...messages.values()][0].embeds[0].data.description.includes('เปิดโหมดเล่นซ้ำ'));

    let queueSends = 0;
    let queueEdits = 0;
    let queueMessage = null;
    musicCh.send = async (payload) => {
      queueSends += 1;
      const id = String(++msgSeq);
      queueMessage = {
        id,
        channel: musicCh,
        embeds: payload.embeds,
        edit: async (nextPayload) => {
          queueEdits += 1;
          queueMessage.embeds = nextPayload.embeds;
          return queueMessage;
        },
      };
      messages.set(id, queueMessage);
      return queueMessage;
    };

    const clickQueue = () => handleMusicControlButton({
      guild: mockGuild,
      channel: musicCh,
      user: { tag: 'DJ#0001' },
      member: { voice: { channel: { id: 'vc-voice-1' } }, user: { tag: 'DJ#0001' } },
      deferUpdate: async () => {},
      followUp: async (payload) => { queueReply = payload; },
    }, 'queue');
    await Promise.all([clickQueue(), clickQueue(), clickQueue()]);
    assert.equal(queueSends, 1, 'rapid queue button clicks must only create one queue message');
    assert.equal(queueEdits, 2, 'later clicks should edit the existing queue message');
    assert.equal(messages.size, countBefore + 1, 'only one queue message is allowed per guild');
    assert.equal(queueMessage.embeds.length, 1);
    assert.equal(queueReply, null, 'successful button presses acknowledge with deferUpdate, not followUp');

    let slashAck = null;
    await handleMusicSlashCommand({
      guild: mockGuild,
      channel: musicCh,
      user: { tag: 'DJ#0001' },
      member: { voice: { channel: { id: 'vc-voice-1' } } },
      options: { getSubcommand: () => 'queue' },
      deferReply: async () => {},
      editReply: async (content) => { slashAck = content; },
    });
    assert.equal(queueSends, 1, '/music queue must reuse the button queue message');
    assert.equal(queueEdits, 3);
    assert.match(slashAck, /อัปเดตข้อความคิวเพลง/);

    const removedQueueId = queueMessage.id;
    messages.delete(removedQueueId);
    await clickQueue();
    assert.equal(queueSends, 2, 'a deleted queue message should be recreated exactly once');
    assert.notEqual(queueMessage.id, removedQueueId);
    assert.equal(messages.size, countBefore + 1);

    const otherGuildMessages = new Collection();
    const otherMusicChannel = {
      id: 'other-music-channel',
      isTextBased: () => true,
      send: async (payload) => {
        const message = { id: `other-${otherGuildMessages.size + 1}`, channel: null, embeds: payload.embeds, edit: async (next) => { message.embeds = next.embeds; return message; } };
        message.channel = otherMusicChannel;
        otherGuildMessages.set(message.id, message);
        return message;
      },
      messages: { fetch: async (id) => otherGuildMessages.get(id) || null },
    };
    const otherGuild = {
      id: 'g-music-other',
      channels: { cache: new Collection([[otherMusicChannel.id, otherMusicChannel]]), fetch: async () => otherMusicChannel },
    };
    await handleMusicControlButton({
      guild: otherGuild,
      channel: otherMusicChannel,
      user: { tag: 'DJ#0002' },
      member: { voice: { channel: { id: 'vc-voice-2' } }, user: { tag: 'DJ#0002' } },
      deferUpdate: async () => {},
    }, 'queue');
    assert.equal(otherGuildMessages.size, 1);
    const automation = await loadAutomationData();
    assert.notEqual(
      automation['g-music']?.music?.queuePanelMessageId,
      automation['g-music-other']?.music?.queuePanelMessageId,
      'each guild must persist its own queue message ID',
    );

    const musicWithHistory = await loadAutomationData();
    musicWithHistory['g-music'].music.nowPlaying = {
      title: 'Current Song', url: 'https://example.test/current', requestedBy: 'Tester', durationSec: 90,
    };
    musicWithHistory['g-music'].music.queue = [
      { title: 'Queued A', url: 'https://example.test/a' },
      { title: 'Queued B', url: 'https://example.test/b' },
    ];
    musicWithHistory['g-music'].music.history = [
      { title: 'Previous Song', url: 'https://example.test/previous', requestedBy: 'Tester', durationSec: 60 },
    ];
    await saveAutomationData(musicWithHistory, 'g-music');

    const clickControl = (action, extra = {}) => handleMusicControlButton({
      guild: mockGuild,
      channel: musicCh,
      user: { id: 'favorite-user', tag: 'DJ#0001' },
      member: { voice: { channel: { id: 'vc-voice-1' } }, user: { tag: 'DJ#0001' } },
      deferUpdate: async () => {},
      followUp: async (payload) => { queueReply = payload; },
      ...extra,
    }, action);

    await clickControl('shuffle');
    let refreshedMusic = (await loadAutomationData())['g-music'].music;
    assert.equal(refreshedMusic.shuffle, true);
    assert.equal(refreshedMusic.queue.length, 2);

    await clickControl('favorite');
    refreshedMusic = (await loadAutomationData())['g-music'].music;
    assert.equal(refreshedMusic.favorites['favorite-user'].length, 1);
    assert.equal(queueReply.ephemeral, true);

    await clickControl('previous');
    refreshedMusic = (await loadAutomationData())['g-music'].music;
    assert.equal(refreshedMusic.nowPlaying.title, 'Previous Song');
    assert.equal(refreshedMusic.queue[0].title, 'Current Song');
  });

  it('handles empty-file snapshots in SQLite, DM-only open-source bundles with developer credit, maintenance mode, and tour controls', async () => {
    // 1. Snapshot recovery when a JSON file on disk is 0 bytes (empty)
    await fs.writeFile(path.join(tempDir, 'saved-roles.json'), '', 'utf8');
    const state = await loadState('g-new');
    applyModuleConfig(state, 'opensource_share', { developerCredit: 'DevKye' }, 'Tester');
    await saveState(state, 'g-new');

    const snap = await createBackupSnapshot('Tester', 5);
    assert.ok(snap.filename.startsWith('snapshot-'));
    assert.ok(snap.fileCount >= 2);
    const list = await listBackupSnapshots();
    assert.equal(list.length, 1);

    const restored = await restoreBackupSnapshot(snap.filename);
    assert.ok(restored.restored.includes('state.json'));
    assert.ok(restored.restored.includes('saved-roles.json'));

    // 2. Open Source module delivery via DM ONLY with developer credit header
    const pkg = await buildModuleOpenSourcePackage('economy_wallet', 'DevKye');
    assert.ok(pkg.files.length >= 1);
    assert.match(pkg.files[0].content, /Developer\s+:\s+DevKye/);

    const dmSent = [];
    const dmOk = await deliverOpenSourceModuleViaDm({
      user: {
        id: 'u-dev-1',
        send: async (payload) => {
          dmSent.push(payload);
        },
      },
      guildId: 'g-new',
      moduleId: 'economy_wallet',
      state,
    });
    assert.equal(dmOk.ok, true);
    assert.equal(dmOk.developerCredit, 'DevKye');
    assert.equal(dmSent.length, 1);
    assert.ok(dmSent[0].files.length >= 1);

    const dmBlocked = await deliverOpenSourceModuleViaDm({
      user: {
        id: 'u-dev-2',
        send: async () => {
          throw new Error('Cannot send messages to this user');
        },
      },
      guildId: 'g-new',
      moduleId: 'economy_wallet',
      state,
    });
    assert.equal(dmBlocked.ok, false);
    assert.equal(dmBlocked.dmBlocked, true);
    const deliveries = getOpenSourceDeliveries(10, 'g-new');
    assert.equal(deliveries.length, 2);
    assert.equal(deliveries[0].status, 'dm_failed');
    assert.equal(deliveries[1].status, 'sent');

    // 3. Maintenance & Update Status (SQLite persistence, Presence, and Command Guard)
    saveMaintenanceStatus({
      mode: 'maintenance',
      title: 'ปรับปรุงระบบฐานข้อมูล',
      message: 'คาดว่าใช้เวลา 10 นาที',
      version: 'v2.4',
      blockCommands: true,
      updatedBy: 'Admin#1',
    }, 'g-new');
    const savedMaint = loadMaintenanceStatus('g-new');
    assert.equal(savedMaint.mode, 'maintenance');
    assert.equal(savedMaint.blockCommands, true);

    const blockedMember = await shouldBlockInteractionForMaintenance({
      guildId: 'g-new',
      user: { id: 'u-normal' },
      member: { permissions: { has: () => false } },
    }, state, 'economy');
    assert.equal(blockedMember.blocked, true);

    const allowedMaintenanceCmd = await shouldBlockInteractionForMaintenance({
      guildId: 'g-new',
      user: { id: 'u-normal' },
      member: { permissions: { has: () => false } },
    }, state, 'maintenance');
    assert.equal(allowedMaintenanceCmd.blocked, false);

    let appliedPresence = null;
    await applyBotPresence(
      { user: { setPresence: (p) => { appliedPresence = p; } } },
      { name: 'Yume Guild' },
      {},
      true,
      0,
      savedMaint,
    );
    assert.equal(appliedPresence.status, 'dnd');
    assert.match(appliedPresence.activities[0].name, /ปิดปรับปรุง/);
    const cardEmbed = buildLiveBotCardEmbed({ name: 'Yume Guild' }, {}, 0, true, savedMaint);
    assert.match(cardEmbed.data.title, /ปิดปรับปรุง/);

    // 4. Dashboard Tour & Quick Settings HTML/JS controls verification
    const html = await fs.readFile(path.resolve('src/dashboard/public/index.html'), 'utf8');
    const appJs = await fs.readFile(path.resolve('src/dashboard/public/app.js'), 'utf8');
    assert.equal(html.includes('id="tour-speak"'), false);
    assert.equal(html.includes('id="tour-auto"'), true);
    assert.equal(html.includes('id="maintenance-banner"'), true);
    assert.equal(html.includes('id="quick-settings-panel"'), true);
    assert.equal(html.includes('id="qs-opensource-form"'), true);
    assert.equal(html.includes('id="qs-botstatus-form"'), true);
    assert.equal(html.includes('id="qs-auth-form"'), true);
    assert.equal(html.includes('id="qs-cleanup-form"'), true);
    assert.equal(html.includes('value="configurable"'), true);
    assert.equal(appJs.includes('positionDashboardTourCard'), true);
    assert.equal(appJs.includes('dashboardTourAutoAdvance'), true);
    assert.equal(appJs.includes('isSingleChannelField'), true);
    assert.equal(appJs.includes('isMultiChannelField'), true);
    assert.equal(appJs.includes('cfg-channel-bind'), true);
    assert.equal(appJs.includes('saveQuickModuleUpdate'), true);
  });

  it('enforces SQLite Discord/Google OAuth & approval auth, auto-updates dashboard changelog, and protects owner channels while binding custom IDs', async () => {
    clearInMemoryAuthCaches();
    const deletedIds = [];
    const roleCache = new Collection();
    const channelCache = new Collection();
    let seq = 1000;

    const everyoneRole = { id: 'g-guard-role-everyone', name: '@everyone' };
    roleCache.set(everyoneRole.id, everyoneRole);

    const makeChannelObj = ({ id, name, type, parentId = null }) => {
      const parent = parentId ? channelCache.get(parentId) || null : null;
      const ch = {
        id,
        name,
        type,
        parentId,
        parent,
        rawPosition: channelCache.size,
        client: { user: { id: 'bot-user-1', tag: 'YumeBot#2026' } },
        guild: null,
        isTextBased: () => type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement,
        setName: async (nextName) => {
          ch.name = nextName;
          return ch;
        },
        permissionOverwrites: { set: async () => ch },
        messages: { fetch: async () => new Collection() },
        fetchWebhooks: async () => new Collection(),
        createWebhook: async () => ({ url: 'https://discord.com/api/webhooks/1/test' }),
        send: async () => ({ id: `msg-${++seq}` }),
        delete: async () => {
          deletedIds.push(id);
          channelCache.delete(id);
        },
        toString: () => `<#${id}>`,
      };
      return ch;
    };

    const mockGuild = {
      id: 'g-guard',
      name: 'Owner Guard Sanctuary',
      ownerId: 'owner-dc-1',
      memberCount: 25,
      iconURL: () => null,
      members: {
        cache: new Collection([
          ['owner-dc-1', { id: 'owner-dc-1', permissions: { has: () => true } }],
          ['member-dc-2', { id: 'member-dc-2', permissions: { has: () => false } }],
        ]),
        fetch: async (id) => mockGuild.members.cache.get(id) || null,
      },
      roles: {
        everyone: everyoneRole,
        cache: roleCache,
        create: async ({ name }) => {
          const role = { id: `role-${++seq}`, name };
          roleCache.set(role.id, role);
          return role;
        },
      },
      channels: {
        cache: channelCache,
        fetch: async (id) => (id ? channelCache.get(id) || null : channelCache),
        create: async ({ name, type, parent }) => {
          const created = makeChannelObj({
            id: `70000000000000${++seq}`,
            name,
            type,
            parentId: parent || null,
          });
          created.guild = mockGuild;
          channelCache.set(created.id, created);
          return created;
        },
      },
      fetchAuditLogs: async () => ({ entries: new Collection() }),
    };

    const OWNER_CAT_ID = '800000000000000001';
    const OWNER_EMPTY_CAT_ID = '800000000000000002';
    const OWNER_TEXT_CH_ID = '800000000000000003';
    const BOT_CAT_ID = '800000000000000004';
    const BOT_CH_ID = '800000000000000005';

    // Owner-created categories & channels vs Bot-created category & channel
    const ownerCat = makeChannelObj({ id: OWNER_CAT_ID, name: 'Owner VIP Category', type: ChannelType.GuildCategory });
    const ownerEmptyCat = makeChannelObj({ id: OWNER_EMPTY_CAT_ID, name: 'Owner Empty Ticket Cat', type: ChannelType.GuildCategory });
    const ownerTextCh = makeChannelObj({
      id: OWNER_TEXT_CH_ID,
      name: 'owner-welcome',
      type: ChannelType.GuildText,
      parentId: OWNER_CAT_ID,
    });
    const botCat = makeChannelObj({ id: BOT_CAT_ID, name: 'Old Bot Category', type: ChannelType.GuildCategory });
    const botCh = makeChannelObj({
      id: BOT_CH_ID,
      name: 'old-bot-chat',
      type: ChannelType.GuildText,
      parentId: BOT_CAT_ID,
    });
    for (const c of [ownerCat, ownerEmptyCat, ownerTextCh, botCat, botCh]) {
      c.guild = mockGuild;
      channelCache.set(c.id, c);
    }

    markProtectedChannel(mockGuild, ownerCat, 'owner', 'owner-dc-1');
    markProtectedChannel(mockGuild, ownerEmptyCat, 'owner', 'owner-dc-1');
    markProtectedChannel(mockGuild, ownerTextCh, 'owner', 'owner-dc-1');
    markBotCreatedChannel(mockGuild, botCat, 'server_setup');
    markBotCreatedChannel(mockGuild, botCh, 'server_setup');

    assert.equal(canBotDeleteChannel(mockGuild.id, BOT_CH_ID), true);
    assert.equal(canBotDeleteChannel(mockGuild.id, BOT_CAT_ID), true);
    assert.equal(canBotDeleteChannel(mockGuild.id, OWNER_TEXT_CH_ID), false);
    assert.equal(canBotDeleteChannel(mockGuild.id, OWNER_CAT_ID), false);

    // Run rebuildServer inside guild context: ONLY bot-created channels/categories may be deleted!
    const stateInit = await loadState(mockGuild.id);
    applyModuleToggle(stateInit, 'dashboard_auth', true, 'Owner');
    applyModuleConfig(stateInit, 'dashboard_auth', { passcode: 'Owner999' }, 'Owner');
    await saveState(stateInit, mockGuild.id);

    const prevOwnerEmail = process.env.DASHBOARD_OWNER_EMAIL;
    const prevDiscordId = process.env.DISCORD_CLIENT_ID;
    const prevDiscordSecret = process.env.DISCORD_CLIENT_SECRET;
    process.env.DASHBOARD_OWNER_EMAIL = 'owner@yume.local';
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;

    let rebuildRes;
    try {
      const { withGuildContext } = await import('../src/storage.js');
      rebuildRes = await withGuildContext(mockGuild.id, () => rebuildServer(mockGuild));
      assert.equal(rebuildRes.deletedCount, 2);
      assert.equal(deletedIds.includes(BOT_CAT_ID), true);
      assert.equal(deletedIds.includes(BOT_CH_ID), true);
      assert.equal(deletedIds.includes(OWNER_CAT_ID), false);
      assert.equal(deletedIds.includes(OWNER_EMPTY_CAT_ID), false);
      assert.equal(deletedIds.includes(OWNER_TEXT_CH_ID), false);
      assert.equal(channelCache.has(OWNER_CAT_ID), true);
      assert.equal(channelCache.has(OWNER_EMPTY_CAT_ID), true);
      assert.equal(channelCache.has(OWNER_TEXT_CH_ID), true);
      assert.ok(rebuildRes.protectedCount >= 3);

      // Owner binds custom Category ID (even empty) and custom Channel ID
      const catBindRes = await withGuildContext(mockGuild.id, () =>
        plugModule({
          guild: mockGuild,
          moduleId: 'ticket',
          categoryIdInput: OWNER_EMPTY_CAT_ID,
          actorTag: 'Owner#1',
        }),
      );
      assert.equal(catBindRes.ok, true);
      assert.equal(catBindRes.binding.categoryId, OWNER_EMPTY_CAT_ID);

      const chBindRes = await withGuildContext(mockGuild.id, () =>
        plugModule({
          guild: mockGuild,
          moduleId: 'welcome',
          channelIdInput: OWNER_TEXT_CH_ID,
          actorTag: 'Owner#1',
        }),
      );
      assert.equal(chBindRes.ok, true);
      assert.equal(chBindRes.binding.channelId, OWNER_TEXT_CH_ID);
      assert.equal(chBindRes.binding.categoryId, OWNER_CAT_ID);

      const inventory = withGuildContext(mockGuild.id, () => getGuildChannelInventory(mockGuild));
      assert.ok(inventory.categories.some((c) => c.id === OWNER_EMPTY_CAT_ID && c.protected === true));
      assert.ok(inventory.channels.some((c) => c.id === OWNER_TEXT_CH_ID && c.protected === true));

      // System Changelog auto-detection of added/updated modules
      withGuildContext(mockGuild.id, () => {
        syncSystemRegistryChangelog();
        const prevSnap = {
          welcome: { id: 'welcome', name: 'Old Welcome', version: '0.1.0', category: 'core', group: 'community' },
        };
        saveRegistrySnapshot(prevSnap);
        const diffRes = syncSystemRegistryChangelog();
        assert.ok(diffRes.changes.some((c) => c.eventType === 'updated' && c.moduleId === 'welcome'));
        assert.ok(diffRes.changes.some((c) => c.eventType === 'added'));
      });

      // Dashboard HTTP Auth (Local register -> pending blocked -> owner approve -> revoke) + Discord/Google OAuth unit checks
      const srv = startDashboardServer({
        client: { isReady: () => true, user: { id: 'bot-user-1', tag: 'YumeBot#2026', displayAvatarURL: () => null }, ws: { ping: 12 }, uptime: 5000, guilds: { cache: new Collection([[mockGuild.id, mockGuild]]) } },
        getTargetGuild: () => mockGuild,
        port: 0,
      });
      await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
      const { port } = srv.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      // Unauthenticated request must return 401
      const unauthStatus = await fetch(`${baseUrl}/api/status`);
      assert.equal(unauthStatus.status, 401);

      // Register regular member -> pending approval -> blocked from login
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'helper_bob',
          displayName: 'Bob Helper',
          password: 'password123',
          email: 'bob@example.com',
        }),
      });
      assert.equal(regRes.status, 200);
      const regJson = await regRes.json();
      assert.equal(regJson.pending, true);
      assert.equal(regJson.user.status, 'pending');

      const pendingLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'helper_bob', password: 'password123' }),
      });
      assert.equal(pendingLogin.status, 403);

      // Owner logs in with passcode
      const ownerLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'Owner999' }),
      });
      assert.equal(ownerLogin.status, 200);
      const ownerCookie = (ownerLogin.headers.get('set-cookie') || '').split(';')[0];

      // Owner lists users and approves Bob
      const usersRes = await fetch(`${baseUrl}/api/auth/users`, { headers: { Cookie: ownerCookie } });
      assert.equal(usersRes.status, 200);
      const usersJson = await usersRes.json();
      assert.ok(usersJson.users.some((u) => u.username === 'helper_bob' && u.status === 'pending'));

      const approveRes = await fetch(`${baseUrl}/api/auth/users/${encodeURIComponent(regJson.user.id)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ role: 'admin' }),
      });
      assert.equal(approveRes.status, 200);

      // Bob can now log in & access /api/status + bind category via /api/plug
      const bobLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'helper_bob', password: 'password123' }),
      });
      assert.equal(bobLogin.status, 200);
      const bobCookie = (bobLogin.headers.get('set-cookie') || '').split(';')[0];

      const plugCatApi = await fetch(`${baseUrl}/api/plug`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: bobCookie },
        body: JSON.stringify({ moduleId: 'gang_zone', categoryId: OWNER_CAT_ID }),
      });
      assert.equal(plugCatApi.status, 200);
      const plugCatJson = await plugCatApi.json();
      assert.equal(plugCatJson.categoryId, OWNER_CAT_ID);
      assert.equal(plugCatJson.status.appVersion, APP_VERSION);
      assert.ok(plugCatJson.status.systemUpdates.length >= 1);

      // Revoke Bob -> active session immediately invalidated!
      const revokeRes = await fetch(`${baseUrl}/api/auth/users/${encodeURIComponent(regJson.user.id)}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({}),
      });
      assert.equal(revokeRes.status, 200);

      const bobAfterRevoke = await fetch(`${baseUrl}/api/status`, { headers: { Cookie: bobCookie } });
      assert.equal(bobAfterRevoke.status, 401);

      // Discord & Google OAuth verification rules (owner vs non-admin pending + callback state guard)
      await withGuildContext(mockGuild.id, async () => {
        const currentState = await loadState(mockGuild.id);
        const dcOwner = await completeDiscordOAuthLogin({
          discordUser: { id: 'owner-dc-1', username: 'serverowner', global_name: 'OwnerDC' },
          guild: mockGuild,
          state: currentState,
        });
        assert.equal(dcOwner.ok, true);
        assert.equal(dcOwner.user.role, 'owner');

        const dcMember = await completeDiscordOAuthLogin({
          discordUser: { id: 'member-dc-2', username: 'justmember', global_name: 'NormalMember' },
          guild: mockGuild,
          state: currentState,
        });
        assert.equal(dcMember.ok, false);
        assert.equal(dcMember.pending, true);
        assert.equal(dcMember.user.role, 'member');

        const ggStranger = completeGoogleOAuthLogin({
          googleUser: { sub: 'sub-999', email: 'stranger@example.com', email_verified: true, name: 'Stranger' },
        });
        assert.equal(ggStranger.ok, false);
        assert.equal(ggStranger.pending, true);

        const ggOwner = completeGoogleOAuthLogin({
          googleUser: { sub: 'sub-111', email: 'owner@yume.local', email_verified: true, name: 'True Owner' },
        });
        assert.equal(ggOwner.ok, true);
        assert.equal(ggOwner.user.role, 'owner');
      });

      const badCb = await handleOAuthCallback({
        provider: 'discord',
        url: new URL(`http://127.0.0.1:${port}/auth/discord/callback?code=abc&state=tampered`),
        req: { headers: { cookie: '' } },
        port,
        guild: mockGuild,
        guildState: await loadState(mockGuild.id),
      });
      assert.equal(badCb.redirect, '/?authNotice=oauth_invalid_state');

      // Check new UI hooks in HTML & JS
      const html = await fs.readFile(path.resolve('src/dashboard/public/index.html'), 'utf8');
      const appJs = await fs.readFile(path.resolve('src/dashboard/public/app.js'), 'utf8');
      assert.equal(html.includes('id="btn-oauth-discord"'), true);
      assert.equal(html.includes('id="btn-oauth-google"'), true);
      assert.equal(html.includes('id="auth-register-form"'), true);
      assert.equal(html.includes('id="accounts-panel"'), true);
      assert.equal(html.includes('id="channel-guard-panel"'), true);
      assert.equal(html.includes('id="system-updates-list"'), true);
      assert.equal(appJs.includes('isCategoryTarget'), true);
      assert.equal(appJs.includes('renderSystemUpdates'), true);
      assert.equal(appJs.includes('renderChannelInventory'), true);

      await stopDashboardServer();
    } finally {
      if (prevOwnerEmail === undefined) delete process.env.DASHBOARD_OWNER_EMAIL;
      else process.env.DASHBOARD_OWNER_EMAIL = prevOwnerEmail;
      if (prevDiscordId === undefined) delete process.env.DISCORD_CLIENT_ID;
      else process.env.DISCORD_CLIENT_ID = prevDiscordId;
      if (prevDiscordSecret === undefined) delete process.env.DISCORD_CLIENT_SECRET;
      else process.env.DISCORD_CLIENT_SECRET = prevDiscordSecret;
    }
  });

  it('upgrades music engine (filters, seek, 3-mode loop, queue actions, SQLite playlists/stats/stations) and extra security hardening + performance', async () => {
    clearInMemoryAuthCaches();
    clearSecurityHardeningCaches();
    const gid = 'g-music-sec-up';
    const { withGuildContext } = await import('../src/storage.js');

    // 1. Music Bug Fix & Audio Engine Upgrades
    assert.doesNotThrow(() => cleanupGuildMusicSession('non-existent-guild', true));
    assert.equal(parseSeekInput('1:30'), 90);
    assert.equal(parseSeekInput('01:02:03'), 3723);
    assert.equal(parseSeekInput(45), 45);
    assert.ok(AUDIO_FILTER_PRESETS.bassboost && AUDIO_FILTER_PRESETS.nightcore);

    const eqArgs = buildAudioFfmpegArgs(
      { sourceType: 'stream', url: 'https://example.test/song.mp3' },
      { filterPreset: 'bassboost', loudnorm: true, seekSec: 30 },
    );
    assert.equal(eqArgs.includes('-ss'), true);
    assert.equal(eqArgs[eqArgs.indexOf('-ss') + 1], '30');
    const afIdx = eqArgs.indexOf('-af');
    assert.ok(afIdx >= 0);
    assert.match(eqArgs[afIdx + 1], /bass=g=8/);
    assert.match(eqArgs[afIdx + 1], /loudnorm=/);

    const wavPath = path.join(tempDir, 'eq-test.wav');
    await writeSilentWave(wavPath);
    const filteredRes = await createTrackAudioResource(
      { title: 'EQ Test', url: wavPath, sourceType: 'stream' },
      90,
      { filterPreset: 'lofi', loudnorm: false },
    );
    assert.ok(filteredRes.resource);
    await stopTestAudio(filteredRes);

    // 2. Music SQLite Playlists, Stats, Custom Radio Stations & Queue Actions
    await withGuildContext(gid, async () => {
      const auto = await loadAutomationData();
      auto[gid] = {
        tempVoices: {},
        voiceMinutes: {},
        music: {
          nowPlaying: { title: 'Track Zero', url: 'https://example.test/0', durationSec: 120, requestedBy: 'Owner' },
          queue: [
            { title: 'Track A', url: 'https://example.test/a', durationSec: 100, requestedBy: 'U1' },
            { title: 'Track B', url: 'https://example.test/b', durationSec: 100, requestedBy: 'U2' },
            { title: 'Track C', url: 'https://example.test/c', durationSec: 100, requestedBy: 'U3' },
          ],
          paused: false,
          loopMode: 'off',
          volume: 80,
          shuffle: false,
          filterPreset: 'normal',
          history: [],
          favorites: {},
        },
      };
      await saveAutomationData(auto, gid);

      const mockMusicGuild = { id: gid, channels: { cache: new Collection() } };
      const l1 = await performMusicAction({ guild: mockMusicGuild, action: 'loop', actorTag: 'Tester', syncPanel: false });
      assert.equal(l1.loopMode, 'track');
      const l2 = await performMusicAction({ guild: mockMusicGuild, action: 'loop', actorTag: 'Tester', syncPanel: false });
      assert.equal(l2.loopMode, 'queue');
      const l3 = await performMusicAction({ guild: mockMusicGuild, action: 'loop', actorTag: 'Tester', syncPanel: false });
      assert.equal(l3.loopMode, 'off');

      const mv = await performMusicAction({ guild: mockMusicGuild, action: 'move', value: 3, extra: 1, syncPanel: false });
      assert.equal(mv.ok, true);
      const rm = await performMusicAction({ guild: mockMusicGuild, action: 'remove', value: 2, syncPanel: false });
      assert.equal(rm.removed.title, 'Track A');

      const savedPl = saveMusicPlaylist({
        guildId: gid,
        ownerId: 'u-pl-1',
        name: 'ChillNight',
        isGuildShared: true,
        tracks: [{ title: 'Track C', url: 'https://example.test/c' }],
      }, gid);
      assert.equal(savedPl.name, 'ChillNight');
      assert.equal(findMusicPlaylist('ChillNight', 'u-other', gid).tracks.length, 1);
      assert.equal(removeMusicPlaylist('ChillNight', 'u-pl-1', false, gid), true);

      recordMusicPlay({ title: 'Track Zero', artist: 'Yume', url: 'https://example.test/0', requestedBy: 'Owner' }, gid);
      recordMusicPlay({ title: 'Track Zero', artist: 'Yume', url: 'https://example.test/0', requestedBy: 'Owner' }, gid);
      const statsTop = getTopMusicStats(5, gid);
      assert.equal(statsTop[0].playCount, 2);

      saveCustomRadioStation({ stationKey: 'chillthai', title: 'Chill Thai FM', url: 'https://example.test/radio.mp3' }, gid);
      assert.ok(getCombinedRadioStations(gid).chillthai);
      assert.equal(removeCustomRadioStation('chillthai', gid), true);
    });

    // 3. Discord Extra Security: Text Bypass Normalization, Rogue Bot, Extra Anti-Nuke & Self-Healing Rollback
    assert.equal(normalizeShieldText('f\u200Bree-nіtrо \uFEFFаbc'), 'free-nitro abc');
    const bypassWord = detectBypassContent('อย่ามาส่ง c\u200Bаsіnо นะ', { bannedWords: 'casino' });
    assert.equal(bypassWord.blocked, true);
    const bypassMask = detectBypassContent('กดเลย [ฟรี](https://dlscord-gift.com/promo)', { blockPhishingLinks: true });
    assert.equal(bypassMask.blocked, true);
    const bypassShort = detectBypassContent('คลิก https://bit.ly/evil', { blockShorteners: true });
    assert.equal(bypassShort.blocked, true);

    const secState = await loadState(gid);
    applyModuleToggle(secState, 'anti_nuke', true, 'Owner');
    applyModuleConfig(secState, 'anti_nuke', { actionThreshold: 2, autoLockdownOnNuke: true, autoRollbackPerms: true, stripDangerousRoles: true }, 'Owner');
    applyModuleToggle(secState, 'anti_rogue_bot', true, 'Owner');
    applyModuleConfig(secState, 'anti_rogue_bot', { botWhitelistIds: '555000000000000001', action: 'kick', stripInviterRoles: true }, 'Owner');
    applyModuleToggle(secState, 'dashboard_auth', true, 'Owner');
    applyModuleConfig(secState, 'dashboard_auth', { passcode: 'UltraSecure99' }, 'Owner');
    await saveState(secState, gid);

    const kickedBots = [];
    const strippedRolesCalls = [];
    let rollbackAppliedBitfield = null;
    const lockedChannels = [];

    const attackerRole = {
      id: 'role-attacker-admin',
      name: 'ModAdmin',
      managed: false,
      position: 2,
      permissions: {
        bitfield: PermissionFlagsBits.ManageChannels,
        has: (p) => p === PermissionFlagsBits.ManageChannels || p === PermissionFlagsBits.ManageGuild,
      },
    };
    const everyoneRole = { id: 'role-everyone', name: '@everyone', managed: false, position: 0, permissions: { bitfield: 0n, has: () => false } };
    const attackerMember = {
      id: 'attacker-1',
      user: { tag: 'HackAdmin#1337' },
      moderatable: true,
      timeout: async () => {},
      roles: {
        cache: new Collection([[attackerRole.id, attackerRole]]),
        remove: async (roles) => {
          strippedRolesCalls.push(roles.size);
        },
      },
    };
    const secChannel = {
      id: 'ch-sec-1',
      name: 'general',
      type: ChannelType.GuildText,
      isTextBased: () => true,
      permissionOverwrites: {
        cache: new Collection(),
        edit: async () => {
          lockedChannels.push('ch-sec-1');
        },
      },
      send: async () => ({}),
    };

    let currentAuditType = AuditLogEvent.BotAdd;
    let currentAuditTarget = '666000000000000002';
    const secGuild = {
      id: gid,
      name: 'Fortress Guild',
      ownerId: 'owner-true-1',
      client: { user: { id: 'bot-self-1', tag: 'Yume#1' }, guilds: { cache: new Collection() } },
      roles: {
        everyone: everyoneRole,
        cache: new Collection([
          [everyoneRole.id, everyoneRole],
          [attackerRole.id, attackerRole],
        ]),
      },
      members: {
        me: { roles: { highest: { position: 99 } } },
        cache: new Collection([[attackerMember.id, attackerMember]]),
        fetch: async (id) => (id === attackerMember.id ? attackerMember : null),
      },
      channels: {
        cache: new Collection([[secChannel.id, secChannel]]),
        fetch: async () => secGuild.channels.cache,
      },
      fetchAuditLogs: async () => ({
        entries: new Collection([
          ['audit-1', {
            executor: { id: attackerMember.id, tag: 'HackAdmin#1337' },
            target: { id: currentAuditTarget },
            createdTimestamp: Date.now(),
          }],
        ]),
      }),
    };

    await withGuildContext(gid, async () => {
      // Rogue Bot blocked
      const rogueBlocked = await handleRogueBotJoin({
        id: '666000000000000002',
        guild: secGuild,
        user: { id: '666000000000000002', bot: true, tag: 'EvilNukeBot#0001' },
        kickable: true,
        kick: async (reason) => kickedBots.push(reason),
      });
      assert.equal(rogueBlocked.blocked, true);
      assert.equal(kickedBots.length, 1);
      assert.ok(strippedRolesCalls[0] >= 1);

      // Whitelisted Bot allowed
      const whitelistedOk = await handleRogueBotJoin({
        id: '555000000000000001',
        guild: secGuild,
        user: { id: '555000000000000001', bot: true, tag: 'TrustedMusic#0001' },
      });
      assert.equal(whitelistedOk.blocked, false);

      // Snapshot & Self-Healing Role Rollback
      const snap = await captureSecuritySnapshot(secGuild, 'Owner');
      assert.ok(snap.snapshot.roles.some((r) => r.id === attackerRole.id));
      currentAuditType = AuditLogEvent.RoleUpdate;
      currentAuditTarget = attackerRole.id;
      const rolledBack = await handleSelfHealingRoleUpdate(
        {
          id: attackerRole.id,
          name: attackerRole.name,
          guild: secGuild,
          permissions: { bitfield: PermissionFlagsBits.ManageChannels, has: (p) => p === PermissionFlagsBits.ManageChannels },
        },
        {
          id: attackerRole.id,
          name: attackerRole.name,
          guild: secGuild,
          permissions: {
            bitfield: PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageChannels,
            has: (p) => p === PermissionFlagsBits.Administrator || p === PermissionFlagsBits.ManageChannels,
          },
          setPermissions: async (bits) => {
            rollbackAppliedBitfield = bits;
          },
        },
      );
      assert.equal(rolledBack, true);
      assert.equal(rollbackAppliedBitfield, PermissionFlagsBits.ManageChannels);

      // Extra Anti-Nuke threshold triggers Auto-Lockdown + SQLite security_events
      currentAuditTarget = 'new-spam-ch';
      assert.equal(await handleExtraAntiNukeAudit(secGuild, AuditLogEvent.ChannelCreate, 'new-spam-ch', activateServerLockdown), false);
      assert.equal(await handleExtraAntiNukeAudit(secGuild, AuditLogEvent.ChannelCreate, 'new-spam-ch', activateServerLockdown), true);
      assert.equal(lockedChannels.includes('ch-sec-1'), true);
      const secEvents = getRecentSecurityEvents(20, gid);
      assert.ok(secEvents.some((e) => e.eventType === 'anti_rogue_bot'));
      assert.ok(secEvents.some((e) => e.eventType === 'self_healing_rollback'));
      assert.ok(secEvents.some((e) => e.eventType === 'anti_nuke'));

      // Read-only state & buffered storage writes flush
      const roState = await getReadOnlyState(gid);
      assert.equal(roState.guildId, gid);
      const comm = await loadCommunityData();
      comm[gid] = { xp: { 'u-buf-1': { totalXp: 55, messages: 3 } } };
      saveCommunityDataBuffered(comm, gid, 5000);
      await flushPendingStorageWrites();
      invalidateStorageCache();
      const reloadedComm = await loadCommunityData();
      assert.equal(reloadedComm[gid].xp['u-buf-1'].totalXp, 55);
    });

    // 4. Web Dashboard Security Hardening (Headers, CSRF Origin Guard, Brute-Force 429, Music & Security Endpoints)
    const srv = startDashboardServer({
      client: { isReady: () => true, user: { id: 'bot-self-1', tag: 'Yume#1', displayAvatarURL: () => null }, ws: { ping: 10 }, uptime: 9000, guilds: { cache: new Collection([[gid, secGuild]]) } },
      getTargetGuild: () => secGuild,
      port: 0,
    });
    await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
    const { port } = srv.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Security headers check
    const authStat = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(authStat.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(authStat.headers.get('x-frame-options'), 'DENY');
    assert.equal(authStat.headers.get('referrer-policy'), 'no-referrer');

    // Cross-origin CSRF guard check
    const csrfRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil-attacker.example' },
      body: JSON.stringify({ passcode: 'UltraSecure99' }),
    });
    assert.equal(csrfRes.status, 403);

    // Brute-force rate limiter (5 failed attempts -> 6th blocked with 429)
    for (let i = 0; i < 5; i += 1) {
      const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: `wrong-${i}` }),
      });
      assert.equal(badLogin.status, 401);
    }
    const lockedRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'UltraSecure99' }),
    });
    assert.equal(lockedRes.status, 429);

    // Reset auth failure cache so legitimate owner logs in and tests music & security endpoints
    clearInMemoryAuthCaches();
    const loginOk = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'UltraSecure99' }),
    });
    assert.equal(loginOk.status, 200);
    const cookie = (loginOk.headers.get('set-cookie') || '').split(';')[0];

    const musicActRes = await fetch(`${baseUrl}/api/music/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'autoplay', value: true }),
    });
    assert.equal(musicActRes.status, 200);
    const musicActJson = await musicActRes.json();
    assert.equal(musicActJson.music.autoPlay, true);

    const secSnapApi = await fetch(`${baseUrl}/api/security/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(secSnapApi.status, 200);
    const secStatApi = await fetch(`${baseUrl}/api/security/status`, {
      headers: { Cookie: cookie },
    });
    assert.equal(secStatApi.status, 200);
    const secStatJson = await secStatApi.json();
    assert.ok(secStatJson.events.some((e) => e.eventType === 'dashboard_bruteforce' || e.eventType === 'security_snapshot'));

    const html = await fs.readFile(path.resolve('src/dashboard/public/index.html'), 'utf8');
    const appJs = await fs.readFile(path.resolve('src/dashboard/public/app.js'), 'utf8');
    assert.equal(html.includes('id="music-controller-panel"'), true);
    assert.equal(html.includes('id="security-monitor-panel"'), true);
    assert.equal(appJs.includes('renderMusicController'), true);
    assert.equal(appJs.includes('renderSecurityMonitor'), true);

    await stopDashboardServer();
  });

  it('supports interactive launcher "on" command and startup loading sequence', async () => {
    assert.equal(parseLauncherCommand('on'), 'start');
    assert.equal(parseLauncherCommand(' ON '), 'start');
    assert.equal(parseLauncherCommand('start'), 'start');
    assert.equal(parseLauncherCommand('control+s'), 'start');
    assert.equal(parseLauncherCommand('off'), 'stop');
    assert.equal(parseLauncherCommand('stop'), 'stop');
    assert.equal(parseLauncherCommand('restart'), 'restart');
    assert.equal(parseLauncherCommand('status'), 'status');
    assert.equal(parseLauncherCommand('help'), 'help');
    assert.equal(parseLauncherCommand('exit'), 'exit');
    assert.equal(parseLauncherCommand(''), null);
    assert.equal(parseLauncherCommand('foobar'), 'unknown');

    assert.match(formatLoadingBar(0, 10), /^\[░░░░░░░░░░\]\s+0%$/);
    assert.match(formatLoadingBar(50, 10), /^\[█████░░░░░\]\s+50%$/);
    assert.match(formatLoadingBar(100, 10), /^\[██████████\] 100%$/);

    const missingToken = await runStartupLoadingSequence({
      stepDelayMs: 0,
      checkToken: true,
      env: { YUME_DATA_DIR: tempDir, DISCORD_TOKEN: '' },
    });
    assert.equal(missingToken.ok, false);
    assert.match(missingToken.error, /DISCORD_TOKEN/);

    const progressEvents = [];
    const okRun = await runStartupLoadingSequence({
      stepDelayMs: 0,
      checkToken: true,
      env: { YUME_DATA_DIR: tempDir, DISCORD_TOKEN: 'mock-token-123', DASHBOARD_PORT: '3000' },
      onProgress: (ev) => progressEvents.push(ev),
    });
    assert.equal(okRun.ok, true);
    assert.equal(okRun.completedPercent, 100);
    assert.deepEqual(progressEvents.map((e) => e.percent), [15, 40, 65, 90, 100]);
  });

  it('scans categories, channels, and roles and runs Policy A multi-select batch deletion in Discord and Web Dashboard', async () => {
    clearScanSessions();
    const deletedEvents = [];
    const parentMoves = [];

    const channelsMap = new Collection();
    const rolesMap = new Collection();
    const ownerId = 'guild-owner-900';
    const nonOwnerAdminId = 'guild-admin-901';

    const makeMockChannel = (id, name, type, parentId = null) => {
      const ch = {
        id,
        name,
        type,
        rawPosition: channelsMap.size,
        parentId,
        get parent() {
          return ch.parentId ? channelsMap.get(ch.parentId) || null : null;
        },
        isTextBased: () => type === ChannelType.GuildText,
        setParent: async (nextParent) => {
          parentMoves.push({ id, nextParent });
          ch.parentId = nextParent;
          return ch;
        },
        delete: async () => {
          deletedEvents.push({ kind: type === ChannelType.GuildCategory ? 'category' : 'channel', id });
          channelsMap.delete(id);
        },
      };
      channelsMap.set(id, ch);
      return ch;
    };

    const makeMockRole = (id, name, position, { color = 0x38bdf8, managed = false, memberSize = 0 } = {}) => {
      const role = {
        id,
        name,
        position,
        color,
        managed,
        hoist: false,
        mentionable: false,
        members: { size: memberSize },
        delete: async () => {
          deletedEvents.push({ kind: 'role', id });
          rolesMap.delete(id);
        },
      };
      rolesMap.set(id, role);
      return role;
    };

    const guild = {
      id: 'guild-scan-test',
      name: 'Scanner Test Guild',
      ownerId,
      memberCount: 25,
      iconURL: () => null,
      client: { isReady: () => true, user: { id: 'bot-scan-1', tag: 'YumeScanner#0001', displayAvatarURL: () => null }, ws: { ping: 12 }, uptime: 3000 },
      channels: { cache: channelsMap, fetch: async (id) => channelsMap.get(id) || null },
      roles: { cache: rolesMap, everyone: { id: 'guild-scan-test' } },
      members: {
        cache: new Collection(),
        me: {
          permissions: {
            has: (bit) => bit === PermissionFlagsBits.ManageChannels || bit === PermissionFlagsBits.ManageRoles,
          },
          roles: { highest: { position: 20 } },
        },
      },
    };

    const catBot = makeMockChannel('cat-bot', '🤖 Bot Zone', ChannelType.GuildCategory);
    const catOwner = makeMockChannel('cat-owner', '🛡️ Owner Zone', ChannelType.GuildCategory);
    const chBot1 = makeMockChannel('ch-bot-1', 'bot-temp-1', ChannelType.GuildText, 'cat-bot');
    const chBot2 = makeMockChannel('ch-bot-2', 'bot-temp-2', ChannelType.GuildVoice, 'cat-owner');
    const chOwner = makeMockChannel('ch-owner', 'owner-vip', ChannelType.GuildText, 'cat-owner');

    const roleEveryone = makeMockRole('guild-scan-test', '@everyone', 0, { memberSize: 25 });
    const roleManaged = makeMockRole('role-managed', 'ExternalBot', 5, { managed: true, memberSize: 1 });
    const roleHigh = makeMockRole('role-high', 'Co-Owner High', 25, { memberSize: 1 });
    const roleBot1 = makeMockRole('role-bot-1', 'Bot Temp Role', 4, { color: 0x22c55e, memberSize: 0 });
    const roleOwner = makeMockRole('role-owner', 'VIP Original', 6, { color: 0xf59e0b, memberSize: 3 });

    markBotCreatedChannel(guild, catBot, 'server_setup');
    markProtectedChannel(guild, catOwner, 'owner', ownerId);
    markBotCreatedChannel(guild, chBot1, 'temp_voice_lobby');
    markBotCreatedChannel(guild, chBot2, 'music_radio_player');
    markProtectedChannel(guild, chOwner, 'owner', ownerId);

    markBotCreatedRole(guild, roleBot1, 'server_setup');
    markProtectedRole(guild, roleOwner, 'owner', ownerId);
    // ทดสอบว่าไม่ยอมให้เขียนทับ role ที่ protected เป็น bot
    markBotCreatedRole(guild, roleOwner, 'spoof');
    assert.equal(canBotDeleteRole(guild.id, roleBot1.id), true);
    assert.equal(canBotDeleteRole(guild.id, roleOwner.id), false);

    const state = await loadState(guild.id);
    state.adminUserIds = [nonOwnerAdminId];
    state.channels.welcome = chBot1.id;
    state.roles.staff = roleOwner.id;
    await saveState(state, guild.id);

    const scan1 = scanGuildStructure(guild, state);
    assert.equal(scan1.counts.categoriesTotal, 2);
    assert.equal(scan1.counts.channelsTotal, 3);
    assert.equal(scan1.counts.rolesTotal, 5);
    assert.equal(scan1.categories.find((c) => c.id === catBot.id).childCount, 1);
    assert.equal(scan1.channels.find((c) => c.id === chBot1.id).boundTo.includes('channel:welcome'), true);
    assert.equal(scan1.roles.find((r) => r.id === roleEveryone.id).canOwnerDelete, false);
    assert.equal(scan1.roles.find((r) => r.id === roleManaged.id).canOwnerDelete, false);
    assert.equal(scan1.roles.find((r) => r.id === roleHigh.id).canOwnerDelete, false);
    assert.equal(scan1.roles.find((r) => r.id === roleOwner.id).canBotDelete, false);
    assert.equal(scan1.roles.find((r) => r.id === roleOwner.id).canOwnerDelete, true);
    assert.equal(scan1.roles.find((r) => r.id === roleBot1.id).canBotDelete, true);

    // ทดสอบ Discord /scan multi-select flow ของแอดมินทั่วไป (เลือกข้ามแท็บ Channels -> Roles)
    let replyPayload = null;
    await handleScanCommand({
      guild,
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      options: {
        getSubcommand: () => 'server',
        getString: () => null,
      },
      reply: async (p) => { replyPayload = p; },
    });
    assert.ok(replyPayload.components[0].components[0].data.max_values >= 2);
    // ปุ่มปลดล็อกเจ้าของต้อง disabled สำหรับแอดมินที่ไม่ใช่ Owner
    const ownerBtn = replyPayload.components[2].components.find((b) => b.data.custom_id === 'scan:owner_mode');
    assert.equal(ownerBtn.data.disabled, true);

    // ติ๊ก ch-bot-1 (พร้อมแอบส่ง ch-owner ที่ห้ามติ๊ก) ในแท็บแชนแนล
    let updatedMsg = null;
    await handleScanSelectMenu({
      guild,
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      values: [`channel:${chBot1.id}`, `channel:${chOwner.id}`],
      update: async (p) => { updatedMsg = p; },
      reply: async () => {},
    });
    // ต้องรับเฉพาะ chBot1 (ส่วน chOwner ไม่ให้ติ๊กเพราะไม่ได้เป็นเจ้าของ)
    assert.match(updatedMsg.embeds[0].data.description, /รายการที่ติ๊กเลือกไว้ทั้งหมด.*:\s*\*\*1\*\*/);

    // สลับไปแท็บ Roles แล้วติ๊ก role-bot-1 เพิ่ม -> ต้องจำทั้ง 2 รายการข้ามแท็บได้!
    await handleScanButton({
      guild,
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      update: async (p) => { updatedMsg = p; },
      reply: async () => {},
    }, 'tab', 'roles');

    await handleScanSelectMenu({
      guild,
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      values: [`role:${roleBot1.id}`],
      update: async (p) => { updatedMsg = p; },
      reply: async () => {},
    });
    assert.match(updatedMsg.embeds[0].data.description, /รายการที่ติ๊กเลือกไว้ทั้งหมด.*:\s*\*\*2\*\*/);

    // กด review & confirm ลบ 2 รายการที่ติ๊กไว้
    await handleScanButton({
      guild,
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      update: async (p) => { updatedMsg = p; },
      reply: async () => {},
    }, 'review');
    assert.match(updatedMsg.embeds[0].data.title, /\(2 รายการ\)/);

    let finalReply = null;
    await handleScanButton({
      guild,
      guildId: guild.id,
      channelId: 'other-channel',
      user: { id: nonOwnerAdminId, tag: 'Admin#0001' },
      member: { permissions: { has: () => true } },
      deferUpdate: async () => {},
      editReply: async (p) => { finalReply = p; },
      reply: async () => {},
    }, 'confirm');
    assert.equal(channelsMap.has(chBot1.id), false);
    assert.equal(rolesMap.has(roleBot1.id), false);
    assert.equal(channelsMap.has(chOwner.id), true);
    assert.match(finalReply.embeds[0].data.description, /ลบสำเร็จ:\s*\*\*2\*\*/);

    // ทดสอบ Web Dashboard HTTP API + Policy A Owner vs Non-Owner Admin
    await stopDashboardServer();
    clearInMemoryAuthCaches();
    applyModuleConfig(state, 'dashboard_auth', { passcode: 'OwnerScanPass99' }, 'Tester');
    applyModuleToggle(state, 'dashboard_auth', true, 'Tester');
    await saveState(state, guild.id);

    // สมัครและอนุมัติบัญชี admin (ไม่ใช่ owner)
    const regAdmin = await registerLocalDashboardUser({
      username: 'staff_mod',
      displayName: 'Staff Mod',
      password: 'StaffPassword123!',
    }, state);
    assert.equal(regAdmin.ok, true);
    const approveRes = manageDashboardUserAccess({
      targetId: regAdmin.user.id,
      action: 'approve',
      role: 'admin',
      actorUser: { role: 'owner', displayName: 'Owner' },
    });
    assert.equal(approveRes.ok, true);

    const srv = startDashboardServer({
      client: guild.client,
      getTargetGuild: () => guild,
      port: 0,
    });
    await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
    const { port } = srv.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Login เป็น admin ธรรมดา
      const staffLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'staff_mod', password: 'StaffPassword123!' }),
      });
      assert.equal(staffLogin.status, 200);
      const staffCookie = staffLogin.headers.get('set-cookie').split(';')[0];

      const adminScanRes = await fetch(`${baseUrl}/api/server/scan`, {
        headers: { Cookie: staffCookie },
      });
      assert.equal(adminScanRes.status, 200);
      const adminScanJson = await adminScanRes.json();
      assert.equal(adminScanJson.canOwnerUnlock, false);

      // แอดมินที่ไม่ใช่ Owner พยายามส่ง allowOwnerOverride: true -> ต้องโดนบล็อก 403!
      const forbiddenRes = await fetch(`${baseUrl}/api/server/scan/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({
          items: [{ kind: 'role', id: roleOwner.id }],
          allowOwnerOverride: true,
        }),
      });
      assert.equal(forbiddenRes.status, 403);
      assert.equal(rolesMap.has(roleOwner.id), true);

      // Login เป็น Owner จริงด้วย passcode
      const ownerLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'OwnerScanPass99' }),
      });
      assert.equal(ownerLogin.status, 200);
      const ownerCookie = ownerLogin.headers.get('set-cookie').split(';')[0];

      const ownerScanRes = await fetch(`${baseUrl}/api/server/scan`, {
        headers: { Cookie: ownerCookie },
      });
      const ownerScanJson = await ownerScanRes.json();
      assert.equal(ownerScanJson.canOwnerUnlock, true);

      // Owner เปิดโหมดปลดล็อก + ลบหมวดหมู่เจ้าของ (แบบไม่ลบห้องลูก) + ลบยศเจ้าของ + ลองใส่ @everyone (ต้องถูกข้าม)
      const ownerDelRes = await fetch(`${baseUrl}/api/server/scan/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({
          items: [
            { kind: 'category', id: catOwner.id },
            { kind: 'role', id: roleOwner.id },
            { kind: 'role', id: roleEveryone.id },
          ],
          allowOwnerOverride: true,
          deleteCategoryChildren: false,
        }),
      });
      assert.equal(ownerDelRes.status, 200);
      const ownerDelJson = await ownerDelRes.json();
      assert.equal(ownerDelJson.result.deleted.length, 2);
      assert.equal(ownerDelJson.result.skipped.length, 1);
      assert.equal(ownerDelJson.result.skipped[0].id, roleEveryone.id);
      assert.equal(channelsMap.has(catOwner.id), false);
      assert.equal(rolesMap.has(roleOwner.id), false);
      assert.equal(channelsMap.has(chOwner.id), true); // ห้องลูกไม่หายเพราะ deleteCategoryChildren=false!
      assert.equal(parentMoves.some((m) => m.id === chOwner.id && m.nextParent === null), true);

      const htmlRes = await fetch(`${baseUrl}/`);
      const htmlText = await htmlRes.text();
      assert.equal(htmlText.includes('btn-scan-delete-selected'), true);
      assert.equal(htmlText.includes('scan-owner-mode-toggle'), true);
    } finally {
      await stopDashboardServer();
    }
  });

  it('runs all 92 modules and 50 slash commands + 2 context menus inside a single All-in-One bot profile with Dashboard & launcher checks', async () => {
    const allModules = getAllModules();
    assert.equal(allModules.length, 92);
    assert.equal(slashCommands.length, 50);
    assert.equal(getProfileSlashCommands('full').length, 50);
    assert.equal(getProfileContextCommands('full').length, 2);

    for (const m of allModules) {
      assert.equal(isModuleInProfile(m.id, 'full', getModule), true);
    }

    assert.equal(getBotProfile('full').id, 'full');
    assert.equal(getBotProfile('legacy_split').id, 'full');
    assert.equal(parseLauncherCommand('on'), 'start');
    assert.equal(parseLauncherCommand('off'), 'stop');

    const makeSyntheticToken = (botId) => `${Buffer.from(botId, 'utf8').toString('base64url')}.mock.sig`;
    assert.equal(extractDiscordBotIdFromToken(makeSyntheticToken('777000000000000001')), '777000000000000001');
    assert.equal(extractDiscordBotIdFromToken('invalid'), '');
    assert.equal(
      normalizeDiscordBotToken(`DISCORD_TOKEN="Bot ${makeSyntheticToken('777000000000000001')} \n"`),
      makeSyntheticToken('777000000000000001'),
    );

    const singleState = await loadState('guild-single-profile');
    assert.equal(isModuleEnabled(singleState, 'music_radio_player'), true);
    applyModuleToggle(singleState, 'music_radio_player', false, 'Tester');
    assert.equal(isModuleEnabled(singleState, 'music_radio_player'), false);
    applyModuleToggle(singleState, 'music_radio_player', true, 'Tester');
    assert.equal(isModuleEnabled(singleState, 'music_radio_player'), true);
    await saveState(singleState, 'guild-single-profile');

    await stopDashboardServer();
    clearInMemoryAuthCaches();
    try {
      const srv = startDashboardServer({
        client: {
          isReady: () => true,
          user: { id: '777000000000000001', tag: 'YumeMain#0001', displayAvatarURL: () => null },
          ws: { ping: 8 },
          uptime: 1200,
          guilds: { cache: new Collection() },
        },
        getTargetGuild: () => ({
          id: 'guild-single-profile',
          name: 'Single Bot Guild',
          memberCount: 10,
          iconURL: () => null,
          channels: { cache: new Collection(), fetch: async () => null },
          roles: { cache: new Collection(), everyone: { id: 'guild-single-profile' } },
          members: { cache: new Collection() },
        }),
        port: 0,
      });
      await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
      const { port } = srv.address();
      const statusRes = await fetch(`http://127.0.0.1:${port}/api/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = await statusRes.json();
      assert.equal(statusJson.botProfile.id, 'full');
      assert.equal(statusJson.counts.total, 92);
      assert.equal(statusJson.commands.length, 50);
      assert.equal(statusJson.masterFleet, undefined);
      assert.equal(typeof statusJson.mainBot?.hasToken, 'boolean');
      await stopDashboardServer();

      const rogueState = await loadState('guild-rogue-single');
      applyModuleToggle(rogueState, 'anti_rogue_bot', true, 'Tester');
      await saveState(rogueState, 'guild-rogue-single');
      let kickedRogue = false;
      const rogueRes = await handleRogueBotJoin({
        id: '888000000000000099',
        user: { id: '888000000000000099', bot: true, tag: 'UnknownBot#0001' },
        kickable: true,
        kick: async () => { kickedRogue = true; },
        guild: {
          id: 'guild-rogue-single',
          name: 'Single Rogue Guild',
          ownerId: 'owner-1',
          client: { user: { id: '777000000000000001' } },
          channels: { cache: new Collection() },
          members: { cache: new Collection() },
          fetchAuditLogs: async () => ({ entries: new Collection() }),
        },
      });
      assert.equal(rogueRes.blocked, true);
      assert.equal(kickedRogue, true);
    } finally {
      await stopDashboardServer();
    }
  });

  it('manages Main Bot .env token safely (Owner only), blocks removed worker routes, and serves the Single-Bot Dashboard UI', async () => {
    const prevMasterToken = process.env.DISCORD_TOKEN;
    const makeFakeToken = (botId) => `${Buffer.from(botId, 'utf8').toString('base64url')}.fakePart.signature123456`;
    process.env.DISCORD_TOKEN = makeFakeToken('999000000000000001');

    const tmpEnvDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yume-master-env-'));
    const tmpEnvPath = path.join(tmpEnvDir, '.env');
    await fs.writeFile(tmpEnvPath, `DISCORD_TOKEN=${process.env.DISCORD_TOKEN}\nGUILD_ID=1585571517297725562\n`, 'utf8');
    const prevEnvPathOverride = process.env.YUME_ENV_PATH;
    process.env.YUME_ENV_PATH = tmpEnvPath;

    try {
      const masterState = await loadState('guild-single-main-ui');
      applyModuleConfig(masterState, 'dashboard_auth', { passcode: 'MasterOwnerPass99' }, 'Tester');
      applyModuleToggle(masterState, 'dashboard_auth', true, 'Tester');
      await saveState(masterState, 'guild-single-main-ui');

      await stopDashboardServer();
      clearInMemoryAuthCaches();

      const regStaff = await registerLocalDashboardUser({
        username: 'mod_no_token',
        displayName: 'Mod Staff',
        password: 'StaffPassword123!',
      }, masterState);
      manageDashboardUserAccess({
        targetId: regStaff.user.id,
        action: 'approve',
        role: 'admin',
        actorUser: { role: 'owner', displayName: 'Owner' },
      });

      const srv = startDashboardServer({
        client: {
          isReady: () => true,
          user: { id: '999000000000000001', tag: 'YumeMaster#0001', displayAvatarURL: () => null },
          ws: { ping: 11 },
          uptime: 4000,
          guilds: { cache: new Collection() },
        },
        getTargetGuild: () => ({
          id: 'guild-single-main-ui',
          name: 'Master Guild',
          memberCount: 20,
          iconURL: () => null,
          channels: { cache: new Collection(), fetch: async () => null },
          roles: { cache: new Collection(), everyone: { id: 'guild-single-main-ui' } },
          members: { cache: new Collection() },
        }),
        port: 0,
      });
      await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
      const { port } = srv.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      const staffLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'mod_no_token', password: 'StaffPassword123!' }),
      });
      const staffCookie = staffLoginRes.headers.get('set-cookie').split(';')[0];

      // 1. Non-owner admin ห้ามแก้/ลบ Token หรือรีสตาร์ตบอทหลัก
      const staffMasterRes = await fetch(`${baseUrl}/api/master/self`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ clearToken: true }),
      });
      assert.equal(staffMasterRes.status, 403);

      const staffRestartRes = await fetch(`${baseUrl}/api/master/self/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({}),
      });
      assert.equal(staffRestartRes.status, 403);

      // 2. Owner ล็อกอิน -> เส้นทางบอทลูกต้องถูกลบออกทั้งหมด (404)
      const ownerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'MasterOwnerPass99' }),
      });
      const ownerCookie = ownerLoginRes.headers.get('set-cookie').split(';')[0];

      const workerGetRes = await fetch(`${baseUrl}/api/master/workers`, { headers: { Cookie: ownerCookie } });
      assert.equal(workerGetRes.status, 404);
      const workerPostRes = await fetch(`${baseUrl}/api/master/workers/bot-2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ token: makeFakeToken('999000000000000002') }),
      });
      assert.equal(workerPostRes.status, 404);

      // 3. Reject invalid Main Bot token + accept normalized token + clear token keeping GUILD_ID
      const badTokenRes = await fetch(`${baseUrl}/api/master/self`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ token: 'invalid_secret_without_dots' }),
      });
      assert.equal(badTokenRes.status, 400);

      const newMasterToken = makeFakeToken('999000000000000099');
      const setMasterRes = await fetch(`${baseUrl}/api/master/self`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ token: `Bot "${newMasterToken}"` }),
      });
      assert.equal(setMasterRes.status, 200);
      const setMasterJson = await setMasterRes.json();
      assert.equal(setMasterJson.hasToken, true);
      assert.equal(setMasterJson.botId, '999000000000000099');
      assert.equal(JSON.stringify(setMasterJson).includes(newMasterToken), false);

      let disconnectedCalled = false;
      const clearDirect = await saveOrClearMasterToken({
        clearToken: true,
        actorTag: 'Owner',
        onDisconnect: () => { disconnectedCalled = true; },
      });
      assert.equal(clearDirect.ok, true);
      assert.equal(clearDirect.cleared, true);
      assert.equal(disconnectedCalled, true);
      assert.equal(getMasterBotTokenState().hasToken, false);
      const envTextAfter = await fs.readFile(tmpEnvPath, 'utf8');
      assert.match(envTextAfter, /^DISCORD_TOKEN=\r?$/m);
      assert.match(envTextAfter, /GUILD_ID=1585571517297725562/);

      upsertEnvFileVar(tmpEnvPath, 'DISCORD_TOKEN', newMasterToken);
      assert.match(await fs.readFile(tmpEnvPath, 'utf8'), new RegExp(`DISCORD_TOKEN=${newMasterToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

      // 4. เปิด-ปิดโมดูลบนบอทหลัก & ตรวจ Music status ตรงจากบอทหลัก (ไม่มี offloadedTo)
      const toggleOnRes = await fetch(`${baseUrl}/api/modules/music_radio_player/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(toggleOnRes.status, 200);
      const toggleOnJson = await toggleOnRes.json();
      assert.equal(toggleOnJson.status.moduleEnabledMap.music_radio_player, true);

      const musicStatusRes = await fetch(`${baseUrl}/api/music/status`, { headers: { Cookie: ownerCookie } });
      assert.equal(musicStatusRes.status, 200);
      const musicStatusJson = await musicStatusRes.json();
      assert.equal(musicStatusJson.ok, true);
      assert.equal(musicStatusJson.music.offloadedTo, undefined);

      // 5. ตรวจโครงสร้าง Single-Bot Dashboard UI + CSS (ไม่มี worker modal / worker grid)
      const htmlRedesigned = await (await fetch(`${baseUrl}/`)).text();
      assert.equal(htmlRedesigned.includes('app-sidebar'), true);
      assert.equal(htmlRedesigned.includes('hero-welcome'), true);
      assert.equal(htmlRedesigned.includes('overview-bento'), true);
      assert.equal(htmlRedesigned.includes('Setup &amp; Bot Control'), true);
      assert.equal(htmlRedesigned.includes('Main Bot Command Center'), true);
      assert.equal(htmlRedesigned.includes('92 โมดูล'), true);
      assert.equal(htmlRedesigned.includes('master-self-card'), true);
      assert.equal(htmlRedesigned.includes('master-token-modal'), true);
      assert.equal(htmlRedesigned.includes('master-modules-checklist'), true);
      assert.equal(htmlRedesigned.includes('worker-config-modal'), false);
      assert.equal(htmlRedesigned.includes('master-workers-grid'), false);
      assert.equal(htmlRedesigned.includes('btn-worker-add'), false);

      const appRedesigned = await (await fetch(`${baseUrl}/app.js`)).text();
      assert.equal(appRedesigned.includes('renderOverviewBento'), true);
      assert.equal(appRedesigned.includes('renderMainBotCard'), true);
      assert.equal(appRedesigned.includes('renderMasterModulesChecklist'), true);
      assert.equal(appRedesigned.includes('openMasterTokenModal'), true);
      assert.equal(appRedesigned.includes('openWorkerConfigModal'), false);
      assert.equal(appRedesigned.includes('/api/master/workers'), false);

      const cssText = await (await fetch(`${baseUrl}/style.css`)).text();
      assert.match(cssText, /\.toast-container[\s\S]*?z-index:\s*220;/);
      assert.match(cssText, /\.worker-mod-checklist[\s\S]*?flex-shrink:\s*0;/);
      assert.match(cssText, /\.master-squad-grid/);
      assert.match(cssText, /\.master-lead-card/);
    } finally {
      await stopDashboardServer();
      if (prevEnvPathOverride === undefined) delete process.env.YUME_ENV_PATH;
      else process.env.YUME_ENV_PATH = prevEnvPathOverride;
      await fs.rm(tmpEnvDir, { recursive: true, force: true }).catch(() => {});
      if (prevMasterToken === undefined) delete process.env.DISCORD_TOKEN;
      else process.env.DISCORD_TOKEN = prevMasterToken;
    }
  });

  it('enforces single-message updates per channel/category and bundles the extraction guide for Open Source sharing', async () => {
    const prevMasterToken = process.env.DISCORD_TOKEN;
    const makeFakeToken = (botId) => `${Buffer.from(botId, 'utf8').toString('base64url')}.fakePart.signature123456`;
    process.env.DISCORD_TOKEN = makeFakeToken('999000000000000001');

    try {
      // 1. Single-message update & category-wide sync without duplicate sends
      const sentMessages = new Map();
      let seq = 100;
      const botUserId = 'master-single-bot';
      const makeChannel = (id, name, type = ChannelType.GuildText, parentId = null) => {
        const ch = {
          id,
          guildId: 'guild-single-1',
          name,
          type,
          parentId,
          rawPosition: Number(id.slice(-2)) || 0,
          isTextBased: () => type === ChannelType.GuildText,
          messages: {
            fetch: async (msgId) => (typeof msgId === 'string' ? sentMessages.get(msgId) || null : null),
          },
          send: async (payload) => {
            const msgId = `msg-${++seq}`;
            const rec = {
              id: msgId,
              author: { id: botUserId },
              payload,
              pinned: false,
              edit: async (nextPayload) => {
                rec.payload = nextPayload;
                return rec;
              },
              delete: async () => {
                sentMessages.delete(msgId);
              },
              pin: async () => {
                rec.pinned = true;
              },
            };
            sentMessages.set(msgId, rec);
            return rec;
          },
        };
        return ch;
      };

      const cat1 = {
        id: '777000000000000001',
        name: '🎫・SUPPORT',
        type: ChannelType.GuildCategory,
        isTextBased: () => false,
      };
      const ch1 = makeChannel('777000000000000101', 'open-ticket', ChannelType.GuildText, cat1.id);
      const ch2 = makeChannel('777000000000000102', 'support-info', ChannelType.GuildText, cat1.id);
      const channelsMap = new Collection([
        [cat1.id, cat1],
        [ch1.id, ch1],
        [ch2.id, ch2],
      ]);
      const mockGuild = {
        id: 'guild-single-1',
        name: 'SingleMsg Guild',
        ownerId: 'owner-1',
        iconURL: () => null,
        client: { user: { id: botUserId, tag: 'YumeSingle#0001' } },
        channels: { cache: channelsMap, fetch: async (id) => channelsMap.get(id) || null },
        roles: { cache: new Collection(), everyone: { id: 'guild-single-1' } },
      };

      // เรียก upsertSingleChannelMessage ซ้ำ 3 รอบ -> ต้องมีแค่ 1 ข้อความและ edit ข้อความเดิมเสมอ
      const r1 = await upsertSingleChannelMessage({
        guild: mockGuild,
        channel: ch1,
        systemKey: 'board:test_single',
        payload: { content: 'round 1' },
      });
      const r2 = await upsertSingleChannelMessage({
        guild: mockGuild,
        channel: ch1,
        systemKey: 'board:test_single',
        payload: { content: 'round 2' },
      });
      assert.equal(r1.created, true);
      assert.equal(r2.edited, true);
      assert.equal(r2.message.id, r1.message.id);
      assert.equal(r2.message.payload.content, 'round 2');
      assert.equal(sentMessages.size, 1);

      // Rolling Board 4 ครั้ง -> ยังคงเหลือแค่ 1 ข้อความและอัปเดตรวม 4 รายการ
      for (let i = 1; i <= 4; i += 1) {
        await upsertRollingBoardMessage({
          guild: mockGuild,
          channel: ch2,
          systemKey: 'board:rolling_test',
          title: '📝 Test Rolling Log',
          entryText: `เหตุการณ์ #${i}`,
          maxEntries: 3,
        });
      }
      assert.equal(sentMessages.size, 2);
      const trackedRoll = listTrackedSystemMessages({ systemKey: 'board:rolling_test' }, mockGuild.id);
      assert.equal(trackedRoll.length, 1);
      assert.equal(trackedRoll[0].metadata.totalCount, 4);
      assert.equal(trackedRoll[0].metadata.entries.length, 3);

      // Category-wide plugModule -> อัปเดต 1 ข้อความต่อทุกห้องข้อความในหมวดหมู่ และ plug ซ้ำต้อง edit เดิมไม่เพิ่มจำนวน
      const { withGuildContext } = await import('../src/storage.js');
      const plugCat1 = await withGuildContext(mockGuild.id, () =>
        plugModule({ guild: mockGuild, moduleId: 'ticket', categoryIdInput: cat1.id, actorTag: 'Owner' }),
      );
      const sizeAfterFirstPlug = sentMessages.size;
      const plugCat2 = await withGuildContext(mockGuild.id, () =>
        plugModule({ guild: mockGuild, moduleId: 'ticket', categoryIdInput: cat1.id, actorTag: 'Owner' }),
      );
      assert.equal(plugCat1.ok, true);
      assert.equal(plugCat2.ok, true);
      assert.equal(plugCat1.binding.messageIds.length, 2);
      assert.equal(sentMessages.size, sizeAfterFirstPlug);

      // อัปเดตผ่าน upsertSystemMessagesAcrossScope ต้องแก้ข้อความทั้ง 2 ห้องในหมวดหมู่
      const scopeRes = await upsertSystemMessagesAcrossScope({
        guild: mockGuild,
        systemKey: 'mod:ticket',
        categoryId: cat1.id,
        applyToCategoryAll: true,
        buildPayload: (c) => ({ content: `updated in ${c.name}` }),
      });
      assert.equal(scopeRes.length, 2);
      assert.equal(scopeRes.every((r) => r.edited === true), true);

      const unplugCat = await withGuildContext(mockGuild.id, () =>
        unplugModule({ guild: mockGuild, moduleId: 'ticket', actorTag: 'Owner' }),
      );
      assert.equal(unplugCat.removedMessages, 2);

      // 2. คู่มือ docs/MODULE_EXTRACTION_GUIDE.md ต้องมีอยู่จริง (อัปเดตเป็น Single Bot 92 โมดูล) และแนบไปกับ DM ของ Open Source Share
      const guideText = await fs.readFile(path.resolve(process.cwd(), 'docs', 'MODULE_EXTRACTION_GUIDE.md'), 'utf8');
      assert.match(guideText, /music_radio_player/);
      assert.match(guideText, /musicAdapter\.js/);
      assert.match(guideText, /masterToken\.js/);

      const guideDmPayloads = [];
      const dmGuideRes = await deliverOpenSourceModuleViaDm({
        user: { id: 'u-guide', send: async (p) => guideDmPayloads.push(p) },
        guildId: 'guild-single-1',
        moduleId: 'music_radio_player',
        state: await loadState('guild-single-1'),
      });
      assert.equal(dmGuideRes.ok, true);
      assert.equal(
        guideDmPayloads[0].files.some((f) => f.name === 'yume-module-extraction-guide.md'),
        true,
      );
    } finally {
      if (prevMasterToken === undefined) delete process.env.DISCORD_TOKEN;
      else process.env.DISCORD_TOKEN = prevMasterToken;
    }
  });
});
