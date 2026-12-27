import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Collection, PermissionFlagsBits, PermissionsBitField } from 'discord.js';

import { startDashboardServer, stopDashboardServer } from '../src/dashboard/server.js';
import { buildOverwrites } from '../src/setupServer.js';
import {
  buildLiveBotCardEmbed,
  computeFrameText,
  getPresenceFrames,
} from '../src/modules/features/botPresence.js';
import { buildBotPresencePanel } from '../src/modules/features/botPresencePanel.js';
import { isCleanupEligible } from '../src/modules/features/messageCleanup.js';
import {
  buildRolePermissions,
  getPermissionGroupCoverage,
  getGrantablePermissionNames,
  handleRoleCreateCommand,
  handleRoleCreateModal,
  handleRolePermissionInteraction,
  isGuildOwner,
  normalizeRoleColor,
} from '../src/modules/features/roleManager.js';
import { buildSetupWizardPayload, getSetupPermissionReport, isBotAdmin } from '../src/modules/features/setupWizard.js';
import { buildTogglePanel } from '../src/modules/controlPanel.js';
import { registerCoreModules } from '../src/modules/core/index.js';
import {
  buildGiveawayPayload,
  buildInteractivePollPayload,
  buildSuggestionPayload,
  handlePollButton,
  handleSuggestionButton,
  pickRandomWinners,
} from '../src/modules/core/interactiveFeatures.js';
import { plugModule, unplugModule } from '../src/modules/plugAndPlay.js';
import {
  applyModuleConfig,
  applyModuleToggle,
  getAllModules,
  getModule,
  getModuleChannelId,
  getModuleChannelInfo,
  getModuleConfig,
  getModuleCounts,
  isModuleEnabled,
  syncDefaultModuleChannels,
} from '../src/modules/registry.js';
import {
  buildAbilitySummaryPanel,
  buildShieldStatusPanel,
  registerShieldModules,
  syncShieldStatusMessage,
} from '../src/modules/shield/index.js';
import { clearShieldCaches, handleSpamCheck } from '../src/modules/shield/raidShield.js';
import {
  appendAuditLog,
  getPollRecord,
  getRecentAuditLogs,
  getSuggestionRecord,
  getTopInviters,
  invalidateStorageCache,
  loadState,
  onStateSaved,
  recordInviteJoin,
  savePollRecord,
  saveState,
  saveSuggestionRecord,
} from '../src/storage.js';

let tempDir;

function createMockGuild() {
  const sentMessages = new Map();
  let nextMsgId = 9000;
  const botId = '111111111111111111';

  const makeChannel = (id, name, parentName = 'GENERAL') => ({
    id,
    name,
    type: 0,
    rawPosition: 0,
    parent: { name: parentName },
    isTextBased: () => true,
    send: async (payload) => {
      const msgId = String(++nextMsgId);
      const msg = {
        id: msgId,
        author: { id: botId },
        payload,
        edit: async (nextPayload) => {
          msg.payload = nextPayload;
          return msg;
        },
        delete: async () => {
          sentMessages.delete(msgId);
        },
      };
      sentMessages.set(msgId, msg);
      return msg;
    },
    messages: {
      fetch: async (idToFetch) => sentMessages.get(idToFetch) || null,
    },
  });

  const chVerify = makeChannel('123456789012345678', 'รับยศเพิ่มเติม', 'IMPORTANT');
  const chWelcome = makeChannel('223456789012345678', 'welcome', 'SERVER');

  const channelsMap = new Collection([
    [chVerify.id, chVerify],
    [chWelcome.id, chWelcome],
  ]);

  return {
    id: '555555555555555555',
    name: 'Test Guild',
    memberCount: 10,
    iconURL: () => null,
    client: { user: { id: botId, tag: 'YumeTest#0001' } },
    members: { cache: new Collection() },
    roles: { cache: new Collection(), everyone: { id: '555555555555555555' } },
    channels: {
      cache: channelsMap,
      fetch: async (id) => channelsMap.get(id) || null,
    },
    _sentMessages: sentMessages,
  };
}

describe('Yume Network Modular System v2.1', () => {
  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yume-test-'));
    process.env.YUME_DATA_DIR = tempDir;
    registerCoreModules();
    registerShieldModules();
  });

  after(async () => {
    await stopDashboardServer();
    delete process.env.YUME_DATA_DIR;
    invalidateStorageCache();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    invalidateStorageCache();
    await fs.rm(path.join(tempDir, 'state.json'), { force: true });
    await fs.rm(path.join(tempDir, 'modules-data.json'), { force: true });
    await fs.rm(path.join(tempDir, 'invites.json'), { force: true });
    await fs.rm(path.join(tempDir, 'yume.db'), { force: true });
    await fs.rm(path.join(tempDir, 'yume.db-wal'), { force: true });
    await fs.rm(path.join(tempDir, 'yume.db-shm'), { force: true });
  });

  it('registers all 92 modules (77 Core + 15 Raid Shield) with metadata', () => {
    const counts = getModuleCounts();
    assert.equal(counts.core, 77);
    assert.equal(counts.shield, 15);
    assert.equal(counts.total, 92);

    const cleanup = getModule('message_cleanup');
    assert.equal(cleanup.defaultEnabled, true);
    assert.equal(cleanup.configSchema.delayMinutes.default, 5);
    assert.equal(cleanup.configSchema.delayMinutes.min, 1);
    assert.equal(cleanup.configSchema.delayMinutes.max, 1440);
    assert.equal(isCleanupEligible({ content: 'temporary response', ephemeral: true }), true);
    assert.equal(isCleanupEligible({ content: 'temporary response' }), true);
    assert.equal(isCleanupEligible({ content: 'panel', components: [{ type: 1 }] }), false);
    assert.equal(isCleanupEligible({ content: 'important card', embeds: [{}] }), false);

    for (const mod of getAllModules()) {
      assert.ok(mod.id);
      assert.ok(mod.name);
      assert.ok(mod.version);
      assert.ok(mod.group);
    }
  });

  it('limits role creation to the guild owner and validates complete Discord permission/color selections', async () => {
    assert.equal(isGuildOwner({ guild: { ownerId: 'owner-1' }, user: { id: 'owner-1' } }), true);
    assert.equal(isGuildOwner({ guild: { ownerId: 'owner-1' }, user: { id: 'other-1' } }), false);

    const colors = [normalizeRoleColor('#5865F2'), normalizeRoleColor('5865f2'), normalizeRoleColor('red')];
    assert.deepEqual(colors[0], { ok: true, color: 0x5865f2 });
    assert.deepEqual(colors[1], { ok: true, color: 0x5865f2 });
    assert.equal(colors[2].ok, false);

    const permissionCoverage = getPermissionGroupCoverage();
    assert.equal(new Set(permissionCoverage).size, Object.keys(PermissionFlagsBits).length);
    assert.deepEqual([...permissionCoverage].sort(), Object.keys(PermissionFlagsBits).sort());

    const allowedPermissions = getGrantablePermissionNames(new PermissionsBitField([
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ViewChannel,
    ]));
    const valid = buildRolePermissions({ text: ['ViewChannel', 'SendMessages'] }, allowedPermissions);
    const invalid = buildRolePermissions({ server: ['Administrator'] }, allowedPermissions);
    assert.equal(valid.ok, true);
    assert.equal(valid.names.length, 2);
    assert.equal(invalid.ok, false);

    let openedModal = false;
    const result = await handleRoleCreateCommand({
      guild: {
        id: 'guild-1',
        ownerId: 'owner-1',
        members: { me: { permissions: new PermissionsBitField([PermissionFlagsBits.ManageRoles]) } },
      },
      user: { id: 'owner-1' },
      showModal: async () => { openedModal = true; },
      reply: async (payload) => payload,
    });
    assert.equal(openedModal, true);
    assert.equal(result, undefined);

    const denied = await handleRoleCreateCommand({
      guild: { id: 'guild-1', ownerId: 'owner-1' },
      user: { id: 'other-1' },
      reply: async (payload) => payload,
    });
    assert.match(denied.content, /เจ้าของเซิร์ฟเวอร์/);
  });

  it('creates a no-permission role first, then saves only the owner-selected grantable permissions', async () => {
    const botPermissions = new PermissionsBitField([
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
    ]);
    let createdOptions;
    let savedPermissions;
    const role = {
      id: 'role-new',
      name: 'Community Helper',
      color: 0x123456,
      position: 2,
      setPermissions: async (permissions) => { savedPermissions = permissions; },
    };
    const guild = {
      id: 'guild-role-flow',
      ownerId: 'owner-role-flow',
      roles: {
        cache: new Collection(),
        create: async (options) => {
          createdOptions = options;
          guild.roles.cache.set(role.id, role);
          return role;
        },
      },
      members: { me: { permissions: botPermissions, roles: { highest: { position: 10 } } } },
    };
    let panel;
    const modalInteraction = {
      guild,
      user: { id: guild.ownerId },
      fields: { getTextInputValue: (id) => (id === 'name' ? role.name : '#123456') },
      deferReply: async () => {},
      editReply: async (payload) => { panel = payload; },
      reply: async (payload) => payload,
    };
    await handleRoleCreateModal(modalInteraction);
    assert.equal(createdOptions.name, role.name);
    assert.equal(createdOptions.color, 0x123456);
    assert.deepEqual(createdOptions.permissions, []);
    assert.equal(panel.components.length, 5);

    let selectUpdate;
    await handleRolePermissionInteraction({
      guild,
      user: { id: guild.ownerId },
      values: ['ViewChannel', 'SendMessages'],
      update: async (payload) => { selectUpdate = payload; },
      reply: async (payload) => payload,
    }, 'select', 'text');
    assert.equal(selectUpdate.components.length, 5);

    let finalUpdate;
    await handleRolePermissionInteraction({
      guild,
      user: { id: guild.ownerId },
      update: async (payload) => { finalUpdate = payload; },
      reply: async (payload) => payload,
    }, 'save');
    assert.deepEqual(savedPermissions, [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
    assert.match(finalUpdate.content, /ตั้งค่ายศ/);
  });

  it('builds a least-privilege setup wizard and scopes up to five trusted admin IDs per guild', () => {
    const guild = {
      id: 'wizard-guild',
      ownerId: 'owner-user',
      members: { me: { permissions: new PermissionsBitField([PermissionFlagsBits.ViewChannel]) } },
    };
    const report = getSetupPermissionReport(guild);
    assert.ok(report.missing.length > 0);
    assert.equal(report.entries.length, 19);
    assert.match(report.invitePermissions, /^\d+$/);

    const payload = buildSetupWizardPayload(guild, { adminUserIds: ['admin-1', 'admin-2'] }, 'bot-client');
    assert.equal(payload.ephemeral, true);
    assert.equal(payload.components[0].components.find((button) => button.data.custom_id === 'setupwizard:run').data.disabled, true);
    assert.match(payload.components[1].components[0].data.url, /discord\.com\/oauth2\/authorize/);

    assert.equal(isBotAdmin({ guild, user: { id: 'owner-user' } }, {}), true);
    assert.equal(isBotAdmin({ guild, user: { id: 'admin-2' } }, { adminUserIds: ['admin-2'] }), true);
    assert.equal(isBotAdmin({ guild, user: { id: 'other-user' } }, { adminUserIds: ['admin-2'] }), false);
    assert.equal(isBotAdmin({ guild, user: { id: 'native-admin', permissions: {} }, member: { permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]) } }, {}), true);
  });

  it('resolves default channel keys and syncs default module channels', async () => {
    const state = await loadState();
    state.channels.welcome = '223456789012345678';
    state.channels.mod_logs = '323456789012345678';

    const infoBefore = getModuleChannelInfo(state, 'welcome');
    assert.equal(infoBefore.source, 'default');
    assert.equal(infoBefore.channelId, '223456789012345678');
    assert.equal(getModuleChannelId(state, 'message_log'), '323456789012345678');

    const synced = syncDefaultModuleChannels(state, 'TestRunner');
    assert.ok(synced.some((s) => s.moduleId === 'welcome'));
    assert.equal(getModuleChannelInfo(state, 'welcome').source, 'bound');
  });

  it('isolates module settings and channel bindings by Guild ID', async () => {
    const guildA = await loadState('multi-guild-a');
    guildA.channels.welcome = 'channel-a';
    applyModuleToggle(guildA, 'welcome', false, 'owner-a');
    await saveState(guildA, 'multi-guild-a');

    const guildB = await loadState('multi-guild-b');
    assert.equal(guildB.channels.welcome, undefined);
    assert.equal(isModuleEnabled(guildB, 'welcome'), true);
    guildB.channels.welcome = 'channel-b';
    applyModuleToggle(guildB, 'welcome', true, 'owner-b');
    await saveState(guildB, 'multi-guild-b');

    const restoredA = await loadState('multi-guild-a');
    const restoredB = await loadState('multi-guild-b');
    assert.equal(restoredA.channels.welcome, 'channel-a');
    assert.equal(isModuleEnabled(restoredA, 'welcome'), false);
    assert.equal(restoredB.channels.welcome, 'channel-b');
    assert.equal(isModuleEnabled(restoredB, 'welcome'), true);

    await appendAuditLog({ guildId: 'multi-guild-a', type: 'test', detail: 'A only' });
    await appendAuditLog({ guildId: 'multi-guild-b', type: 'test', detail: 'B only' });
    const logsA = await getRecentAuditLogs(20, 'multi-guild-a');
    const logsB = await getRecentAuditLogs(20, 'multi-guild-b');
    assert.ok(logsA.some((entry) => entry.detail === 'A only'));
    assert.ok(!logsA.some((entry) => entry.detail === 'B only'));
    assert.ok(logsB.some((entry) => entry.detail === 'B only'));
    assert.ok(!logsB.some((entry) => entry.detail === 'A only'));
  });

  it('refreshes the tracked Shield status message after a dashboard state change', async () => {
    const state = await loadState('shield-sync-guild');
    state.panels = { shieldStatus: { channelId: 'shield-channel', messageId: 'shield-message' } };
    applyModuleToggle(state, 'anti_raid', false, 'Dashboard');
    let editedPayload;
    const message = { edit: async (payload) => { editedPayload = payload; } };
    const channel = { messages: { fetch: async (id) => id === 'shield-message' ? message : null } };
    const guild = {
      id: 'shield-sync-guild',
      iconURL: () => null,
      channels: { cache: new Map([['shield-channel', channel]]), fetch: async () => channel },
    };

    assert.equal(await syncShieldStatusMessage(guild, state), true);
    const embedText = editedPayload.embeds[0].data.description;
    assert.match(embedText, /🔴 .*anti_raid/);
  });

  it('hides regular channels from unverified members while keeping the verify channel visible', () => {
    const guild = { roles: { everyone: { id: 'everyone' } } };
    const regular = buildOverwrites('public', guild, 'staff', 'gang', 'verified');
    const verify = buildOverwrites('verify', guild, 'staff', 'gang', 'verified');

    assert.deepEqual(regular.find((overwrite) => overwrite.id === 'everyone').deny, [
      PermissionFlagsBits.ViewChannel,
    ]);
    assert.deepEqual(regular.find((overwrite) => overwrite.id === 'verified').allow, [
      PermissionFlagsBits.ViewChannel,
    ]);
    assert.ok(verify.find((overwrite) => overwrite.id === 'everyone').allow.includes(PermissionFlagsBits.ViewChannel));
  });

  it('limits the bot status panel to its manager role and renders configurable presence frames', async () => {
    const guild = {
      name: 'Community Test',
      memberCount: 42,
      roles: { everyone: { id: 'everyone' } },
      iconURL: () => null,
    };
    const panelOverwrites = buildOverwrites('bot_status', guild, 'staff', 'gang', null, 'bot-status-manager');
    const manager = panelOverwrites.find((overwrite) => overwrite.id === 'bot-status-manager');
    assert.ok(manager.allow.includes(PermissionFlagsBits.ViewChannel));
    assert.ok(manager.allow.includes(PermissionFlagsBits.ReadMessageHistory));
    assert.ok(!manager.allow.includes(PermissionFlagsBits.SendMessages));
    assert.ok(panelOverwrites.find((overwrite) => overwrite.id === 'everyone').deny.includes(PermissionFlagsBits.ViewChannel));

    const config = { mode: 'rotate', framesText: 'First {guild}\nSecond {members}' };
    assert.deepEqual(getPresenceFrames(config), ['First {guild}', 'Second {members}']);
    assert.equal(computeFrameText(config, guild, 1), 'Second 42');
    assert.ok(buildLiveBotCardEmbed(guild, config, 0, true).data.title.includes('First Community Test'));

    const state = await loadState();
    const applied = applyModuleConfig(state, 'bot_status', { framesText: 'One {guild}\nTwo {members}' }, 'Tester');
    assert.deepEqual(applied.errors, []);
    assert.equal(getModuleConfig(state, 'bot_status').framesText, 'One {guild}\nTwo {members}');
    assert.equal(buildBotPresencePanel(guild, state).components.length, 2);
  });

  it('validates, clamps, applies, and resets per-module config schema', async () => {
    const state = await loadState();
    const defaults = getModuleConfig(state, 'spam_protection');
    assert.equal(defaults.maxMessages, 5);
    assert.equal(defaults.blockInvites, true);

    const { config: updated, errors } = applyModuleConfig(
      state,
      'spam_protection',
      { maxMessages: 999, blockInvites: false, windowSeconds: 12 },
      'Tester',
    );
    assert.equal(errors.length, 0);
    assert.equal(updated.maxMessages, 20); // clamped to schema max 20
    assert.equal(updated.blockInvites, false);
    assert.equal(updated.windowSeconds, 12);

    const bad = applyModuleConfig(state, 'spam_protection', { maxMessages: 'abc' }, 'Tester');
    assert.equal(bad.errors.length, 1);

    const resetRes = applyModuleConfig(state, 'spam_protection', {}, 'Tester', true);
    assert.equal(resetRes.config.maxMessages, 5);
    assert.equal(resetRes.config.blockInvites, true);
  });

  it('supports storage pub/sub notifications and top inviters leaderboard', async () => {
    let notified = 0;
    const unsub = onStateSaved(() => {
      notified += 1;
    });
    const state = await loadState();
    applyModuleToggle(state, 'verify', true, 'Tester');
    await saveState(state);
    unsub();
    assert.equal(notified, 1);

    const reloaded = await loadState();
    assert.equal(isModuleEnabled(reloaded, 'verify'), true);

    await recordInviteJoin('g1', 'u1', 'm1');
    await recordInviteJoin('g1', 'u1', 'm2');
    await recordInviteJoin('g1', 'u2', 'm3');
    const top = await getTopInviters('g1', 5);
    assert.deepEqual(top, [
      { userId: 'u1', count: 2 },
      { userId: 'u2', count: 1 },
    ]);
  });

  it('builds interactive poll, suggestion, giveaway, and control panels', async () => {
    const guild = createMockGuild();
    const state = await loadState();

    const pollPayload = buildInteractivePollPayload({
      question: 'อัปเกรดดีไหม?',
      choices: ['ดีมาก', 'เฉยๆ'],
      votes: { 0: ['u1', 'u2'], 1: ['u3'] },
      closed: false,
      authorTag: 'Admin#0001',
      createdAt: new Date().toISOString(),
    });
    assert.equal(pollPayload.embeds.length, 1);
    assert.equal(pollPayload.components.length, 2);

    const suggestPayload = buildSuggestionPayload({
      idea: 'เพิ่มห้องกิจกรรม',
      status: 'pending',
      upvotes: ['u1'],
      downvotes: [],
      authorTag: 'Member#0001',
      createdAt: new Date().toISOString(),
    });
    assert.equal(suggestPayload.components[0].components.length, 4);

    const winners = pickRandomWinners(['a', 'b', 'c', 'a'], 2);
    assert.equal(winners.length, 2);
    assert.equal(new Set(winners).size, 2);

    const giveawayPayload = buildGiveawayPayload({
      prize: 'Nitro Classic',
      winnerCount: 1,
      hostId: '123',
      participants: ['u1', 'u2'],
      ended: false,
      endsAt: new Date(Date.now() + 60_000).toISOString(),
      messageId: '777',
    });
    assert.equal(giveawayPayload.components[0].components[0].data.label, 'เข้าร่วมกิจกรรม (2)');

    assert.ok(buildTogglePanel(guild, state, 'core1').embeds.length);
    assert.ok(buildShieldStatusPanel(guild, state).embeds.length);
    assert.ok(buildAbilitySummaryPanel(guild, state).embeds.length);
  });

  it('plugs and unplugs modules safely without deleting server channels', async () => {
    const guild = createMockGuild();
    const plugRes = await plugModule({
      guild,
      moduleId: 'verify',
      channelIdInput: '123456789012345678',
      actorTag: 'Tester#0001',
    });
    assert.equal(plugRes.ok, true);
    assert.equal(plugRes.sentPanel, true);
    assert.equal(guild._sentMessages.size, 1);

    const unplugRes = await unplugModule({
      guild,
      moduleId: 'verify',
      actorTag: 'Tester#0001',
    });
    assert.equal(unplugRes.ok, true);
    assert.equal(unplugRes.removedMessages, 1);
    assert.equal(guild._sentMessages.size, 0);
    assert.equal(guild.channels.cache.has('123456789012345678'), true);

    const logs = await getRecentAuditLogs(10);
    assert.ok(logs.length >= 2);
  });

  it('serves upgraded Web Dashboard HTTP API for status, toggle, config, and sync', async () => {
    const guild = createMockGuild();
    const state = await loadState(guild.id);
    state.channels.welcome = '223456789012345678';
    const shieldChannel = guild.channels.cache.get('223456789012345678');
    const shieldMessage = await shieldChannel.send(buildShieldStatusPanel(guild, state));
    state.panels = { shieldStatus: { channelId: shieldChannel.id, messageId: shieldMessage.id } };
    await saveState(state, guild.id);

    const mockClient = {
      isReady: () => true,
      user: { id: '111111111111111111', tag: 'YumeBot#2026', displayAvatarURL: () => null },
      ws: { ping: 24 },
      uptime: 120_000,
    };

    const srv = startDashboardServer({
      client: mockClient,
      getTargetGuild: () => guild,
      port: 0,
    });
    await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
    const { port } = srv.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const mascotRes = await fetch(`${baseUrl}/assets/yume-guide.jpg`);
    assert.equal(mascotRes.status, 200);
    assert.match(mascotRes.headers.get('content-type') || '', /image\/jpeg/);

    const tourAudioRes = await fetch(`${baseUrl}/assets/yume-tour-guide.mp3`);
    assert.equal(tourAudioRes.status, 200);
    assert.match(tourAudioRes.headers.get('content-type') || '', /audio\/mpeg/);
    assert.equal(tourAudioRes.headers.get('accept-ranges'), 'bytes');

    const tourAudioRangeRes = await fetch(`${baseUrl}/assets/yume-tour-guide.mp3`, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(tourAudioRangeRes.status, 206);
    assert.match(tourAudioRangeRes.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
    assert.equal((await tourAudioRangeRes.arrayBuffer()).byteLength, 1024);

    const badRangeRes = await fetch(`${baseUrl}/assets/yume-tour-guide.mp3`, {
      headers: { Range: 'bytes=99999999-100000000' },
    });
    assert.equal(badRangeRes.status, 416);

    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.counts.total, 92);
    assert.equal(statusJson.commands.length, 50);
    assert.equal(statusJson.appVersion, 'v2.5');
    assert.ok(statusJson.music && Array.isArray(statusJson.music.stations));
    assert.ok(statusJson.security && Array.isArray(statusJson.security.events));
    assert.equal(statusJson.health.dbWriteMode, 'sqlite-wal');
    assert.ok(Array.isArray(statusJson.systemUpdates));
    assert.ok(Array.isArray(statusJson.categories));
    assert.ok(statusJson.channelInventory && statusJson.channelInventory.counts);
    assert.ok(Array.isArray(statusJson.groups));
    assert.ok(Array.isArray(statusJson.openSourceDeliveries));
    assert.equal(statusJson.maintenance.mode, 'normal');

    const prevEnvPass = process.env.DASHBOARD_PASSCODE;
    process.env.DASHBOARD_PASSCODE = 'OldEnvPass';
    try {
      const authCfgRes = await fetch(`${baseUrl}/api/modules/dashboard_auth/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { passcode: 'NewDashPass99' } }),
      });
      assert.equal(authCfgRes.status, 200);
      const authToggleRes = await fetch(`${baseUrl}/api/modules/dashboard_auth/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(authToggleRes.status, 200);

      const oldPassAttempt = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'OldEnvPass' }),
      });
      assert.equal(oldPassAttempt.status, 401);

      const newPassAttempt = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'NewDashPass99' }),
      });
      assert.equal(newPassAttempt.status, 200);
      const dashCookie = (newPassAttempt.headers.get('set-cookie') || '').split(';')[0];

      await fetch(`${baseUrl}/api/modules/dashboard_auth/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: dashCookie },
        body: JSON.stringify({ enabled: false }),
      });
    } finally {
      if (prevEnvPass === undefined) delete process.env.DASHBOARD_PASSCODE;
      else process.env.DASHBOARD_PASSCODE = prevEnvPass;
    }

    const maintRes = await fetch(`${baseUrl}/api/maintenance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'updating',
        version: 'v2.4',
        title: 'เพิ่มระบบ Open Source DM',
        message: 'กำลังอัปเดตโมดูลใหม่',
        blockCommands: false,
      }),
    });
    assert.equal(maintRes.status, 200);
    const maintJson = await maintRes.json();
    assert.equal(maintJson.maintenance.mode, 'updating');
    assert.equal(maintJson.status.maintenance.version, 'v2.4');

    const toggleRes = await fetch(`${baseUrl}/api/modules/giveaway/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleJson = await toggleRes.json();
    assert.equal(toggleJson.enabled, true);

    const shieldToggleRes = await fetch(`${baseUrl}/api/modules/anti_raid/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(shieldToggleRes.status, 200);
    assert.match(shieldMessage.payload.embeds[0].data.description, /🔴 .*anti_raid/);

    const cfgRes = await fetch(`${baseUrl}/api/modules/anti_raid/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { joinThreshold: 9, autoLockdownOnRaid: true } }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.equal(cfgJson.config.joinThreshold, 9);
    assert.equal(cfgJson.config.autoLockdownOnRaid, true);

    const syncRes = await fetch(`${baseUrl}/api/modules/sync-channels`, { method: 'POST' });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.ok(syncJson.syncedCount >= 1);

    await stopDashboardServer();
  });

  it('enforces configurable spam thresholds and interactive poll/suggestion voting', async () => {
    clearShieldCaches();
    const guild = createMockGuild();
    const state = await loadState();
    applyModuleConfig(state, 'spam_protection', { maxMessages: 2, windowSeconds: 10 }, 'Tester');
    await saveState(state);

    let deletedCount = 0;
    const makeMsg = (content) => ({
      guild,
      author: { id: 'u99', tag: 'Spammer#0001', bot: false },
      member: { permissions: { has: () => false }, moderatable: false },
      channel: {
        toString: () => '#general',
        send: async () => ({ delete: async () => {} }),
      },
      content,
      mentions: { everyone: false, users: new Collection() },
      delete: async () => {
        deletedCount += 1;
      },
    });

    assert.equal(await handleSpamCheck(makeMsg('hello 1')), false);
    assert.equal(await handleSpamCheck(makeMsg('hello 2')), true);
    assert.equal(deletedCount, 1);
    clearShieldCaches();

    // Poll vote & switch
    await savePollRecord('poll-1', {
      question: 'เลือกสี',
      choices: ['แดง', 'น้ำเงิน'],
      votes: {},
      closed: false,
      authorId: 'u1',
      authorTag: 'Admin',
      createdAt: new Date().toISOString(),
    });
    let updatedPayload = null;
    await handlePollButton(
      {
        message: { id: 'poll-1' },
        user: { id: 'voter-1', tag: 'Voter' },
        member: { permissions: { has: () => false } },
        update: async (p) => {
          updatedPayload = p;
        },
        reply: async () => {},
      },
      'vote',
      '0',
    );
    assert.ok(updatedPayload);
    const savedPoll = await getPollRecord('poll-1');
    assert.deepEqual(savedPoll.votes[0], ['voter-1']);

    // Suggestion upvote
    await saveSuggestionRecord('sug-1', {
      idea: 'เพิ่มช่องเพลง',
      status: 'pending',
      upvotes: [],
      downvotes: [],
      authorId: 'u1',
      authorTag: 'Member',
      createdAt: new Date().toISOString(),
    });
    await handleSuggestionButton(
      {
        message: { id: 'sug-1' },
        user: { id: 'voter-2', tag: 'Voter2' },
        member: { permissions: { has: () => false }, roles: { cache: new Collection() } },
        update: async () => {},
        reply: async () => {},
      },
      'up',
    );
    const savedSug = await getSuggestionRecord('sug-1');
    assert.deepEqual(savedSug.upvotes, ['voter-2']);
  });
});

