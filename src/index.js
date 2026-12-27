import { spawn } from 'node:child_process';
import {
  AuditLogEvent,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  Partials,
} from 'discord.js';
import { ENV } from './config.js';
import {
  getBotProfile,
  getAllowedModulesEnvSet,
  getRequiredIntentsForModules,
  isModuleInProfile,
} from './botProfiles.js';
import {
  notifyDashboardUpdate,
  startDashboardServer,
  stopDashboardServer,
} from './dashboard/server.js';
import {
  handleAutocomplete,
  handleSlashCommand,
  registerCommands,
} from './commands.js';
import { handleInteraction, handleVoiceStateRoomOwner } from './interactions.js';
import {
  cacheGuildInvites,
  handleMemberJoin,
  handleMemberLeave,
  trackInviteCreate,
  trackInviteDelete,
} from './inviteTracker.js';
import { registerCoreModules } from './modules/core/index.js';
import {
  startGiveawayScheduler,
  stopGiveawayScheduler,
} from './modules/core/interactiveFeatures.js';
import {
  handleAutoResponder,
  handleAutoThreadMessage,
  handleStickyMessage,
  startAutomationSchedulers,
  stopAutomationSchedulers,
} from './modules/features/automation.js';
import {
  startBotPresenceScheduler,
  stopBotPresenceScheduler,
} from './modules/features/botPresence.js';
import {
  syncGuildChannelsInventory,
  trackObservedChannelCreate,
  trackObservedChannelDelete,
} from './modules/features/channelGuard.js';
import {
  syncGuildRolesInventory,
  trackObservedRoleCreate,
  trackObservedRoleDelete,
} from './modules/features/serverScanner.js';
import { syncSystemRegistryChangelog } from './modules/features/systemChangelog.js';
import {
  handleMessageXp,
  handleStarboardReaction,
  startCommunitySchedulers,
  stopCommunitySchedulers,
} from './modules/features/community.js';
import {
  reportBotErrorAlert,
  startInfraSchedulers,
  stopInfraSchedulers,
} from './modules/features/infra.js';
import {
  startStaffSchedulers,
  stopStaffSchedulers,
} from './modules/features/staffMod.js';
import { handleBotMessageCleanup } from './modules/features/messageCleanup.js';
import {
  clearVoiceMediaTimers,
  handleExtendedVoiceState,
  handleMediaOnlyMessage,
} from './modules/features/voiceMedia.js';
import {
  handleMusicChannelMessage,
  protectPinnedMusicPanelOnDelete,
  shutdownAllMusicPlayers,
  syncPinnedMusicPanel,
} from './modules/features/musicPlayer.js';
import {
  getAllModules,
  getModule,
  getModuleChannelId,
  getModuleConfig,
  getModuleCounts,
  isModuleEnabled,
} from './modules/registry.js';
import {
  clearAdvancedShieldCaches,
  handleAltDetectorJoin,
  handleAntiNukeAudit,
  handleAutoSlowmodeMessage,
  handleWebhookGuardUpdate,
  handleWordLinkFilter,
} from './modules/shield/advancedShield.js';
import {
  captureSecuritySnapshot,
  handleRogueBotJoin,
  handleSelfHealingRoleUpdate,
} from './modules/shield/securityHardening.js';
import { registerShieldModules } from './modules/shield/index.js';
import {
  clearShieldCaches,
  fetchRecentAuditExecutor,
  handleAdminBanAdd,
  handleAdminChannelDelete,
  handleAdminMemberUpdate,
  handleAdminRoleUpdate,
  handleAntiRaidJoin,
  handleSpamCheck,
} from './modules/shield/raidShield.js';
import { setupServer } from './setupServer.js';
import { updateRollingBoardAcrossScope } from './modules/core/singleMessage.js';
import {
  scheduleStatsUpdate,
  startStatsScheduler,
  stopStatsScheduler,
} from './stats.js';
import {
  flushPendingStorageWrites,
  getReadOnlyState,
  invalidateStorageCache,
  loadSecuritySnapshot,
  loadState,
  saveUserRoles,
  setDefaultGuildId,
  withGuildContext,
} from './storage.js';

// โหลดและลงทะเบียนโมดูลทั้งหมด (77 Core Functions + 15 Raid Shield Systems = 92 ระบบ)
registerCoreModules();
registerShieldModules();
const activeBotProfile = getBotProfile(ENV.botProfile);
const counts = getModuleCounts();
const profileMods = getAllModules({ respectProfile: true, profileId: activeBotProfile.id });
const isActiveProfileMod = (modId) => isModuleInProfile(modId, activeBotProfile.id, getModule);

const envAllowedSet = getAllowedModulesEnvSet();
const clientIntentNames = envAllowedSet
  ? getRequiredIntentsForModules([...envAllowedSet], getAllModules())
  : activeBotProfile.intents;

console.log(
  `${activeBotProfile.emoji} โหลดโปรไฟล์ ${activeBotProfile.name} (${profileMods.length}/${counts.total} โมดูล • ${counts.core} Core + ${counts.shield} Shield ทั้งชุด)`,
);

const isSetupMode = process.argv.includes('--setup');

const client = new Client({
  intents: clientIntentNames.map((name) => GatewayIntentBits[name]).filter(Boolean),
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember, Partials.Reaction],
});

async function syncActiveProfileSchedulers(c) {
  if (!c?.isReady?.()) return;
  if (isActiveProfileMod('server_stats')) {
    for (const joinedGuild of c.guilds.cache.values()) startStatsScheduler(joinedGuild);
  } else {
    stopStatsScheduler();
  }

  if (isActiveProfileMod('giveaway')) {
    await startGiveawayScheduler(c).catch((err) =>
      console.warn('[GIVEAWAY] โหลดรายการแจกรางวัลไม่สำเร็จ:', err.message),
    );
  } else {
    stopGiveawayScheduler();
  }

  if (isActiveProfileMod('birthday_system') || isActiveProfileMod('qotd_system')) {
    startCommunitySchedulers(c);
  } else {
    stopCommunitySchedulers();
  }

  if (isActiveProfileMod('ticket_sla_rating') || isActiveProfileMod('staff_shift_tracker')) {
    startStaffSchedulers(c);
  } else {
    stopStaffSchedulers();
  }

  if (
    isActiveProfileMod('scheduled_messages') ||
    isActiveProfileMod('temp_role_expiry') ||
    isActiveProfileMod('social_feed_alerts')
  ) {
    startAutomationSchedulers(c);
  } else {
    stopAutomationSchedulers();
  }

  if (
    isActiveProfileMod('auto_backup_snapshot') ||
    isActiveProfileMod('data_retention_ttl') ||
    isActiveProfileMod('bot_health_monitor')
  ) {
    startInfraSchedulers(c);
  } else {
    stopInfraSchedulers();
  }

  if (isActiveProfileMod('bot_status')) {
    startBotPresenceScheduler(c, () => currentTargetGuild);
  } else {
    stopBotPresenceScheduler();
  }
}

async function postRollingLogBoard(guild, state, { moduleId, title, color = 0x5865f2, entryText, fallbackKey = 'mod_logs', maxEntries = 10 }) {
  const chId = getModuleChannelId(state, moduleId, fallbackKey);
  const logCh = chId ? guild.channels.cache.get(chId) : null;
  if (!logCh?.isTextBased?.() && !state?.modules?.[moduleId]?.categoryId) return;
  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId,
    explicitChannel: logCh?.isTextBased?.() ? logCh : null,
    fallbackKey,
    systemKey: `board:${moduleId}`,
    title,
    color,
    entryText,
    footerMarker: `BOARD:${moduleId.toUpperCase()}`,
    maxEntries,
  }).catch(() => {});
}

async function sendModLog(guild, embed, moduleId = 'activity_log') {
  const state = await loadState(guild.id);
  if (!isModuleEnabled(state, moduleId)) return;
  const rawTitle = embed?.data?.title || '📝 Activity Log';
  const rawDesc = embed?.data?.description ? ` — ${embed.data.description}` : '';
  const fieldParts = (embed?.data?.fields || [])
    .slice(0, 3)
    .map((f) => `${f.name}: ${String(f.value || '').replace(/\n+/g, ' ')}`);
  const entryText = `**${rawTitle}**${rawDesc}${fieldParts.length ? ` (${fieldParts.join(' • ')})` : ''}`.slice(0, 380);
  await postRollingLogBoard(guild, state, {
    moduleId,
    title: '📝 บันทึกกิจกรรมเซิร์ฟเวอร์ (Activity Log)',
    color: embed?.data?.color || 0x5865f2,
    entryText,
  });
}

let currentTargetGuild = null;

client.once(Events.ClientReady, async (c) => {
  console.log(`✅ Logged in as ${c.user.tag}`);

  const targetGuild = ENV.guildId
    ? c.guilds.cache.get(ENV.guildId)
    : c.guilds.cache.first();

  currentTargetGuild = targetGuild || null;

  if (!targetGuild) {
    console.error('❌ ไม่พบเซิร์ฟเวอร์เป้าหมาย กรุณาตรวจสอบ GUILD_ID และเชิญบอทเข้าเซิร์ฟเวอร์');
    if (isSetupMode) process.exit(1);
    return;
  }
  setDefaultGuildId(targetGuild.id);

  if (isSetupMode) {
    console.log(`🛠️ กำลังสร้างโครงสร้างเซิร์ฟเวอร์บน: ${targetGuild.name}`);
    const result = await setupServer(targetGuild);
    console.log(
      `✅ เสร็จสิ้น! สร้างหมวดหมู่ใหม่ ${result.createdCategories.length} หมวด, ห้องใหม่ ${result.createdChannels.length} ห้อง`,
    );
    await c.destroy();
    process.exit(0);
  }

  syncSystemRegistryChangelog();

  for (const joinedGuild of c.guilds.cache.values()) {
    await withGuildContext(joinedGuild.id, async () => {
      if (isActiveProfileMod('channel_guard') || isActiveProfileMod('server_scanner')) {
        syncGuildChannelsInventory(joinedGuild);
        syncGuildRolesInventory(joinedGuild);
      }
      if (isActiveProfileMod('anti_nuke') && !loadSecuritySnapshot(joinedGuild.id)) {
        await captureSecuritySnapshot(joinedGuild, 'Boot Baseline').catch(() => {});
      }
      await registerCommands(joinedGuild).catch((err) =>
        console.warn(`[COMMANDS:${joinedGuild.id}] ลงทะเบียน Slash Command ไม่สำเร็จ:`, err.message),
      );
      if (isActiveProfileMod('invite_tracker')) {
        await cacheGuildInvites(joinedGuild).catch((err) =>
          console.warn(`[INVITES:${joinedGuild.id}] โหลดคำเชิญไม่สำเร็จ:`, err.message),
        );
      }
    });
  }
  await syncActiveProfileSchedulers(c);
  if (isActiveProfileMod('music_radio_player')) {
    for (const joinedGuild of c.guilds.cache.values()) {
      await withGuildContext(joinedGuild.id, () => syncPinnedMusicPanel(joinedGuild)).catch(() => {});
    }
  }

  startMasterDashboardHttp();
  console.log(`🚀 Yume Network พร้อมทำงานบนเซิร์ฟเวอร์: ${targetGuild.name}`);
});

function disconnectMasterDiscordClient() {
  try {
    stopStatsScheduler();
    stopGiveawayScheduler();
    stopCommunitySchedulers();
    stopStaffSchedulers();
    stopAutomationSchedulers();
    stopInfraSchedulers();
    stopBotPresenceScheduler();
    shutdownAllMusicPlayers();
    clearVoiceMediaTimers();
    currentTargetGuild = null;
    if (client.user) {
      client.user.setStatus('invisible');
    }
    client.destroy();
  } catch (err) {
    console.warn('[DISCONNECT_MASTER]', err.message);
  }
}

function triggerMasterRestart() {
  if (process.env.YUME_SUPERVISED === '1' && typeof process.send === 'function') {
    try {
      process.send({ type: 'request_restart' }, () => {});
      return;
    } catch {
      // fallback to self restart
    }
  }
  void gracefulShutdown('DASHBOARD_RESTART', true);
}

function startMasterDashboardHttp() {
  startDashboardServer({
    client,
    getTargetGuild: () => currentTargetGuild,
    setTargetGuild: (guildId) => {
      const found = client.guilds.cache.get(guildId);
      if (found) {
        currentTargetGuild = found;
        setDefaultGuildId(found.id);
      }
      return currentTargetGuild;
    },
    port: ENV.dashboardPort,
    onDisconnectMasterClient: disconnectMasterDiscordClient,
    onRestartMasterProcess: triggerMasterRestart,
  });
}

function onGuildEvent(event, handler) {
  client.on(event, (...args) => {
    const guildId = args
      .map((arg) => arg?.guildId || arg?.guild?.id || arg?.message?.guildId || arg?.message?.guild?.id)
      .find(Boolean);
    return withGuildContext(guildId, () => handler(...args));
  });
}

onGuildEvent(Events.InviteCreate, (invite) => {
  if (isActiveProfileMod('invite_tracker')) return trackInviteCreate(invite);
});
onGuildEvent(Events.InviteDelete, (invite) => {
  if (isActiveProfileMod('invite_tracker')) return trackInviteDelete(invite);
});
client.on(Events.GuildCreate, async (guild) => {
  await withGuildContext(guild.id, async () => {
    await registerCommands(guild).catch((err) =>
      console.warn(`[COMMANDS:${guild.id}] ลงทะเบียน Slash Command ไม่สำเร็จ:`, err.message),
    );
    if (isActiveProfileMod('invite_tracker')) {
      await cacheGuildInvites(guild).catch((err) =>
        console.warn(`[INVITES:${guild.id}] โหลดคำเชิญไม่สำเร็จ:`, err.message),
      );
    }
    if (isActiveProfileMod('server_stats')) startStatsScheduler(guild);
    if (!currentTargetGuild) {
      currentTargetGuild = guild;
      setDefaultGuildId(guild.id);
    }
  });
});
client.on(Events.GuildDelete, (guild) => {
  stopStatsScheduler(guild.id);
  if (currentTargetGuild?.id === guild.id) {
    currentTargetGuild = client.guilds.cache.first() || null;
    setDefaultGuildId(currentTargetGuild?.id || 'default');
  }
});

onGuildEvent(Events.MessageCreate, async (message) => {
  if (message.author?.bot) {
    if (isActiveProfileMod('message_cleanup')) {
      await handleBotMessageCleanup(message).catch((err) => console.error('[MESSAGE_CLEANUP]', err));
    }
    return;
  }

  const state = await getReadOnlyState(message.guild?.id);

  if (isActiveProfileMod('spam_protection')) {
    const blockedSpam = await handleSpamCheck(message, state).catch((err) => {
      console.error('[SHIELD:SPAM]', err);
      return false;
    });
    if (blockedSpam) return;
  }

  if (isActiveProfileMod('word_link_filter')) {
    const blockedFilter = await handleWordLinkFilter(message, state).catch((err) => {
      console.error('[SHIELD:FILTER]', err);
      return false;
    });
    if (blockedFilter) return;
  }

  if (isActiveProfileMod('media_only_channel')) {
    const blockedMedia = await handleMediaOnlyMessage(message, state).catch((err) => {
      console.error('[MEDIA]', err);
      return false;
    });
    if (blockedMedia) return;
  }

  if (isActiveProfileMod('music_radio_player')) {
    const handledMusic = await handleMusicChannelMessage(message).catch((err) => {
      console.error('[MUSIC:MSG]', err);
      return false;
    });
    if (handledMusic) return;
  }

  const tasks = [];
  if (isActiveProfileMod('slowmode_auto')) {
    tasks.push(handleAutoSlowmodeMessage(message, state).catch((err) => console.error('[SHIELD:SLOWMODE]', err)));
  }
  if (isActiveProfileMod('auto_thread')) {
    tasks.push(handleAutoThreadMessage(message, state).catch((err) => console.error('[AUTO_THREAD]', err)));
  }
  if (isActiveProfileMod('auto_responder')) {
    tasks.push(handleAutoResponder(message, state).catch((err) => console.error('[AUTO_RESPOND]', err)));
  }
  if (isActiveProfileMod('sticky_messages')) {
    tasks.push(handleStickyMessage(message, state).catch((err) => console.error('[STICKY]', err)));
  }
  if (isActiveProfileMod('leveling_xp')) {
    tasks.push(handleMessageXp(message, state).catch((err) => console.error('[XP]', err)));
  }
  if (tasks.length) await Promise.allSettled(tasks);
});

onGuildEvent(Events.MessageReactionAdd, async (reaction, user) => {
  if (user?.bot || !isActiveProfileMod('starboard')) return;
  await handleStarboardReaction(reaction).catch((err) => console.error('[STARBOARD]', err));
});

onGuildEvent(Events.WebhooksUpdate, async (channel) => {
  if (!isActiveProfileMod('webhook_guard')) return;
  await handleWebhookGuardUpdate(channel).catch((err) => console.error('[SHIELD:WEBHOOK]', err));
});

onGuildEvent(Events.GuildMemberAdd, async (member) => {
  if (member.user?.bot && isActiveProfileMod('anti_rogue_bot')) {
    const rogue = await handleRogueBotJoin(member).catch((err) => {
      console.error('[SHIELD:ROGUE_BOT]', err);
      return { blocked: false };
    });
    if (rogue.blocked) return;
  }

  if (isActiveProfileMod('anti_raid')) {
    await handleAntiRaidJoin(member).catch((err) => console.error('[SHIELD:RAID]', err));
  }
  if (isActiveProfileMod('alt_detector')) {
    await handleAltDetectorJoin(member).catch((err) => console.error('[SHIELD:ALT]', err));
  }

  if (isActiveProfileMod('auto_role')) {
    const state = await getReadOnlyState(member.guild.id);
    const verificationRequired = isModuleEnabled(state, 'verify');
    if (!verificationRequired && isModuleEnabled(state, 'auto_role')) {
      const autoCfg = getModuleConfig(state, 'auto_role');
      if (!autoCfg.ignoreBots || !member.user?.bot) {
        const roleId = state.roles?.selfRoles?.[autoCfg.roleKey] || state.roles?.selfRoles?.member;
        if (roleId) {
          await member.roles.add(roleId).catch(() => {});
        }
      }
    }
  }

  if (isActiveProfileMod('welcome') || isActiveProfileMod('invite_tracker')) {
    await handleMemberJoin(member).catch((err) => console.error('[JOIN]', err));
  }
  if (isActiveProfileMod('server_stats')) scheduleStatsUpdate(member.guild);
});

onGuildEvent(Events.GuildMemberRemove, async (member) => {
  const state = await loadState();
  if (isActiveProfileMod('role_save') && isModuleEnabled(state, 'role_save') && !member.user?.bot) {
    const saveCfg = getModuleConfig(state, 'role_save');
    if (saveCfg.autoSaveOnLeave && member.roles?.cache) {
      const roleIds = member.roles.cache
        .filter((r) => r.id !== member.guild.roles.everyone.id && !r.managed)
        .map((r) => r.id);
      if (roleIds.length > 0) {
        await saveUserRoles(member.guild.id, member.id, roleIds, member.user.tag).catch(() => {});
      }
    }
  }

  if (isActiveProfileMod('goodbye')) {
    await handleMemberLeave(member).catch((err) => console.error('[LEAVE]', err));
  }
  if (isActiveProfileMod('server_stats')) scheduleStatsUpdate(member.guild);
  if (!member.user?.bot && isActiveProfileMod('anti_nuke')) {
    await handleAntiNukeAudit(member.guild, AuditLogEvent.MemberKick, member.id).catch((err) =>
      console.error('[SHIELD:NUKE_KICK]', err),
    );
  }

  if (isActiveProfileMod('activity_log') && isModuleEnabled(state, 'activity_log') && getModuleConfig(state, 'activity_log').logMemberLeave) {
    const embed = new EmbedBuilder()
      .setTitle('📤 สมาชิกออกจากเซิร์ฟเวอร์')
      .setDescription(`${member.user.tag} (\`${member.id}\`)`)
      .setColor(0xe67e22)
      .setTimestamp();
    await sendModLog(member.guild, embed, 'activity_log');
  }
});

onGuildEvent(Events.GuildBanAdd, async (ban) => {
  if (isActiveProfileMod('admin_management')) {
    await handleAdminBanAdd(ban).catch((err) => console.error('[SHIELD:BAN]', err));
  }
  if (isActiveProfileMod('anti_nuke')) {
    await handleAntiNukeAudit(ban.guild, AuditLogEvent.MemberBanAdd).catch((err) =>
      console.error('[SHIELD:NUKE_BAN]', err),
    );
  }
  if (!isActiveProfileMod('activity_log')) return;
  const state = await loadState();
  if (isModuleEnabled(state, 'activity_log') && getModuleConfig(state, 'activity_log').logBans) {
    const embed = new EmbedBuilder()
      .setTitle('🔨 สมาชิกถูกแบน')
      .addFields(
        { name: 'ผู้ใช้', value: `${ban.user.tag} (\`${ban.user.id}\`)`, inline: true },
        ...(ban.reason ? [{ name: 'เหตุผล', value: ban.reason, inline: true }] : []),
      )
      .setColor(0xed4245)
      .setTimestamp();
    await sendModLog(ban.guild, embed, 'activity_log');
  }
});

onGuildEvent(Events.GuildBanRemove, async (ban) => {
  if (!isActiveProfileMod('activity_log')) return;
  const state = await loadState();
  if (isModuleEnabled(state, 'activity_log') && getModuleConfig(state, 'activity_log').logBans) {
    const embed = new EmbedBuilder()
      .setTitle('🔓 ปลดแบนสมาชิก')
      .setDescription(`${ban.user.tag} (\`${ban.user.id}\`)`)
      .setColor(0x57f287)
      .setTimestamp();
    await sendModLog(ban.guild, embed, 'activity_log');
  }
});

onGuildEvent(Events.GuildRoleUpdate, async (oldRole, newRole) => {
  if (isActiveProfileMod('admin_management')) {
    await handleAdminRoleUpdate(oldRole, newRole).catch((err) =>
      console.error('[SHIELD:ADMIN_ROLE]', err),
    );
  }
  if (isActiveProfileMod('anti_nuke')) {
    await handleSelfHealingRoleUpdate(oldRole, newRole).catch((err) =>
      console.error('[SHIELD:ROLLBACK_ROLE]', err),
    );
    await handleAntiNukeAudit(newRole.guild, AuditLogEvent.RoleUpdate, newRole.id).catch((err) =>
      console.error('[SHIELD:NUKE_ROLE_UPDATE]', err),
    );
  }
});

onGuildEvent(Events.ChannelCreate, async (channel) => {
  if (isActiveProfileMod('channel_guard') || isActiveProfileMod('server_scanner')) {
    await trackObservedChannelCreate(channel).catch((err) =>
      console.error('[CHANNEL_GUARD:CREATE]', err),
    );
  }
  if (channel.guild && isActiveProfileMod('anti_nuke')) {
    await handleAntiNukeAudit(channel.guild, AuditLogEvent.ChannelCreate, channel.id).catch((err) =>
      console.error('[SHIELD:NUKE_CH_CREATE]', err),
    );
  }
  notifyDashboardUpdate();
});

onGuildEvent(Events.ChannelDelete, (channel) => {
  if (isActiveProfileMod('channel_guard') || isActiveProfileMod('server_scanner')) {
    trackObservedChannelDelete(channel);
  }
  notifyDashboardUpdate();
});

onGuildEvent(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  if (isActiveProfileMod('admin_management')) {
    await handleAdminMemberUpdate(oldMember, newMember).catch((err) =>
      console.error('[SHIELD:ADMIN_MEMBER]', err),
    );
  }

  if (!isActiveProfileMod('role_log')) return;
  const state = await loadState();
  if (isModuleEnabled(state, 'role_log')) {
    const added = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
    const removed = oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id));
    if (added.size || removed.size) {
      const chId = getModuleChannelId(state, 'role_log', 'mod_logs');
      const logCh = chId ? newMember.guild.channels.cache.get(chId) : null;
      if ((logCh && logCh.isTextBased()) || state?.modules?.role_log?.categoryId) {
        const cfg = getModuleConfig(state, 'role_log');
        const executorText = cfg.fetchExecutor
          ? await fetchRecentAuditExecutor(
              newMember.guild,
              AuditLogEvent.MemberRoleUpdate,
              newMember.id,
            )
          : null;
        const parts = [
          `**${newMember.user.tag}**`,
          added.size ? `➕ ${added.map((r) => `${r}`).join(', ')}` : '',
          removed.size ? `➖ ${removed.map((r) => `${r}`).join(', ')}` : '',
          executorText ? `โดย ${executorText}` : '',
        ].filter(Boolean);
        await postRollingLogBoard(newMember.guild, state, {
          moduleId: 'role_log',
          title: '🏷️ บันทึกการเปลี่ยนแปลงยศ (Role Log)',
          color: 0x3498db,
          entryText: parts.join(' • '),
        });
      }
    }
  }
});

onGuildEvent(Events.ChannelCreate, (channel) => {
  if (channel.guild && isActiveProfileMod('server_stats')) scheduleStatsUpdate(channel.guild);
});

onGuildEvent(Events.ChannelDelete, async (channel) => {
  if (channel.guild) {
    if (isActiveProfileMod('server_stats')) scheduleStatsUpdate(channel.guild);
    if (isActiveProfileMod('admin_management')) {
      await handleAdminChannelDelete(channel).catch((err) =>
        console.error('[SHIELD:CHANNEL_DELETE]', err),
      );
    }
    if (isActiveProfileMod('anti_nuke')) {
      await handleAntiNukeAudit(channel.guild, AuditLogEvent.ChannelDelete).catch((err) =>
        console.error('[SHIELD:NUKE_CH]', err),
      );
    }
  }
});

onGuildEvent(Events.GuildRoleCreate, async (role) => {
  if (isActiveProfileMod('server_scanner')) {
    await trackObservedRoleCreate(role).catch((err) =>
      console.error('[SERVER_SCANNER:ROLE_CREATE]', err),
    );
  }
  if (isActiveProfileMod('server_stats')) scheduleStatsUpdate(role.guild);
  if (isActiveProfileMod('anti_nuke')) {
    await handleAntiNukeAudit(role.guild, AuditLogEvent.RoleCreate, role.id).catch((err) =>
      console.error('[SHIELD:NUKE_ROLE_CREATE]', err),
    );
  }
  notifyDashboardUpdate();
});
onGuildEvent(Events.GuildRoleDelete, async (role) => {
  if (isActiveProfileMod('server_scanner')) trackObservedRoleDelete(role);
  if (isActiveProfileMod('server_stats')) scheduleStatsUpdate(role.guild);
  if (isActiveProfileMod('anti_nuke')) {
    await handleAntiNukeAudit(role.guild, AuditLogEvent.RoleDelete, role.id).catch((err) =>
      console.error('[SHIELD:NUKE_ROLE]', err),
    );
  }
  notifyDashboardUpdate();
});
onGuildEvent(Events.GuildUpdate, async (oldGuild, newGuild) => {
  if (!isActiveProfileMod('anti_nuke')) return;
  await handleAntiNukeAudit(newGuild, AuditLogEvent.GuildUpdate, newGuild.id).catch((err) =>
    console.error('[SHIELD:NUKE_GUILD]', err),
  );
});
onGuildEvent(Events.GuildEmojiDelete, async (emoji) => {
  if (!isActiveProfileMod('anti_nuke')) return;
  await handleAntiNukeAudit(emoji.guild, AuditLogEvent.EmojiDelete, emoji.id).catch((err) =>
    console.error('[SHIELD:NUKE_EMOJI]', err),
  );
});

onGuildEvent(Events.VoiceStateUpdate, async (oldState, newState) => {
  if (isActiveProfileMod('private_room')) {
    await handleVoiceStateRoomOwner(oldState, newState).catch((err) =>
      console.error('[ROOM]', err),
    );
  }
  if (
    isActiveProfileMod('temp_voice_lobby') ||
    isActiveProfileMod('voice_time_tracker') ||
    isActiveProfileMod('afk_mover') ||
    isActiveProfileMod('music_radio_player')
  ) {
    await handleExtendedVoiceState(oldState, newState).catch((err) =>
      console.error('[VOICE_EXT]', err),
    );
  }

  if (!isActiveProfileMod('voice_log')) return;
  const state = await loadState();
  if (!isModuleEnabled(state, 'voice_log')) return;
  const guild = newState.guild || oldState.guild;
  const member = newState.member || oldState.member;
  if (!member) return;

  let text = null;
  let color = 0x3498db;
  if (!oldState.channel && newState.channel) {
    text = `🔊 **${member.user.tag}** เข้าห้องเสียง ${newState.channel}`;
    color = 0x57f287;
  } else if (oldState.channel && !newState.channel) {
    text = `🔇 **${member.user.tag}** ออกจากห้องเสียง ${oldState.channel}`;
    color = 0xe67e22;
  } else if (oldState.channelId !== newState.channelId) {
    text = `🔁 **${member.user.tag}** ย้ายจาก ${oldState.channel} → ${newState.channel}`;
    color = 0x5865f2;
  }
  if (!text) return;

  await postRollingLogBoard(guild, state, {
    moduleId: 'voice_log',
    title: '🎙️ บันทึกกิจกรรมห้องเสียง (Voice Log)',
    color,
    entryText: text,
  });
});

onGuildEvent(Events.MessageDelete, async (message) => {
  if (!message.guild) return;
  if (isActiveProfileMod('music_radio_player')) {
    await protectPinnedMusicPanelOnDelete(message).catch(() => {});
  }
  if (message.author?.bot || !isActiveProfileMod('message_log')) return;
  const state = await loadState();
  if (!isModuleEnabled(state, 'message_log')) return;
  const cfg = getModuleConfig(state, 'message_log');
  if (!cfg.logDeletes) return;

  const attachInfo = message.attachments?.size
    ? ` [📎 ${message.attachments.map((a) => a.name).join(', ')}]`
    : '';
  await postRollingLogBoard(message.guild, state, {
    moduleId: 'message_log',
    title: '💬 บันทึกการลบ/แก้ไขข้อความ (Message Log)',
    color: 0xe74c3c,
    entryText: `🗑️ **ลบข้อความ** ใน ${message.channel} โดย ${message.author ? message.author.tag : 'ไม่ทราบ'}: ${(message.content || '(ไม่มีข้อความ)').slice(0, 140)}${attachInfo}`,
  });
});

onGuildEvent(Events.MessageUpdate, async (oldMessage, newMessage) => {
  if (!newMessage.guild || newMessage.author?.bot) return;
  if (isActiveProfileMod('word_link_filter')) {
    await handleWordLinkFilter(newMessage).catch(() => {});
  }

  if (!isActiveProfileMod('message_log')) return;
  if (oldMessage.content === newMessage.content) return;
  if (!oldMessage.content && !newMessage.content) return;

  const state = await loadState();
  if (!isModuleEnabled(state, 'message_log')) return;
  const cfg = getModuleConfig(state, 'message_log');
  if (!cfg.logEdits) return;

  await postRollingLogBoard(newMessage.guild, state, {
    moduleId: 'message_log',
    title: '💬 บันทึกการลบ/แก้ไขข้อความ (Message Log)',
    color: 0xf1c40f,
    entryText: `✏️ **แก้ไขข้อความ** ใน ${newMessage.channel} โดย ${newMessage.author ? newMessage.author.tag : 'ไม่ทราบ'}: \`${(oldMessage.content || '').slice(0, 70)}\` → \`${(newMessage.content || '').slice(0, 90)}\``,
  });
});

onGuildEvent(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    return handleAutocomplete(interaction).catch((err) =>
      console.error('[AUTOCOMPLETE]', err),
    );
  }
  if (interaction.isChatInputCommand()) {
    return handleSlashCommand(interaction).catch((err) => {
      console.error('[COMMAND]', err);
      const msg = { content: `❌ เกิดข้อผิดพลาด: ${err.message}`, ephemeral: true };
      if (interaction.deferred) {
        interaction.editReply({ ...msg, embeds: [], components: [] }).catch(() => interaction.followUp(msg).catch(() => {}));
      } else if (interaction.replied) {
        interaction.followUp(msg).catch(() => {});
      } else {
        interaction.reply(msg).catch(() => {});
      }
    });
  }
  return handleInteraction(interaction);
});

client.on(Events.Error, (error) => {
  console.error('[CLIENT ERROR]', error);
  reportBotErrorAlert(client, error).catch(() => {});
});

// Graceful Shutdown (ห้ามตัดออกเด็ดขาด): เคลียร์ timer/cache ตั้งสถานะออฟไลน์ และปิดการเชื่อมต่ออย่างปลอดภัย
let shutdownStarted = false;
async function gracefulShutdown(signal, restart = false) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`🛑 ได้รับ ${signal} — กำลังเคลียร์สถานะและ${restart ? 'รีสตาร์ต' : 'ปิด'} Yume Network อย่างปลอดภัย...`);
  try {
    stopStatsScheduler();
    stopGiveawayScheduler();
    stopCommunitySchedulers();
    stopStaffSchedulers();
    stopAutomationSchedulers();
    stopInfraSchedulers();
    stopBotPresenceScheduler();
    shutdownAllMusicPlayers();
    clearVoiceMediaTimers();
    clearShieldCaches();
    clearAdvancedShieldCaches();
    await stopDashboardServer();
    await flushPendingStorageWrites();
    if (client.user) {
      client.user.setStatus('invisible');
    }
    await client.destroy();
    invalidateStorageCache();
  } catch (err) {
    console.warn('[SHUTDOWN]', err.message);
  } finally {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    }
    if (restart) {
      try {
        const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
          cwd: process.cwd(),
          env: process.env,
          stdio: 'inherit',
          windowsHide: false,
        });
        child.once('error', (err) => console.error('[RESTART]', err.message));
        console.log('🔄 เริ่มโปรเซสบอทใหม่แล้ว');
      } catch (err) {
        console.error('[RESTART]', err.message);
      }
    }
    process.exit(0);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));

if (process.env.YUME_SUPERVISED !== '1' && process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
  try {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (key) => {
      for (const byte of key) {
        if (byte === 3) {
          void gracefulShutdown('CTRL+C');
          return;
        }
        if (byte === 18) {
          void gracefulShutdown('CTRL+R', true);
          return;
        }
      }
    });
    console.log('⌨️ Ctrl+C ปิดบอท • Ctrl+R รีสตาร์ตบอท');
  } catch (err) {
    console.warn('[KEYBOARD_CONTROLS]', err.message);
  }
}

if (process.env.YUME_SUPERVISED === '1') {
  process.on('message', async (message) => {
    if (message?.type === 'shutdown') void gracefulShutdown('SUPERVISOR');
  });
}

process.once('exit', () => {
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    try {
      process.stdin.setRawMode(false);
    } catch {
      // Ignore terminal state cleanup errors during exit.
    }
  }
});

if (!ENV.token) {
  console.warn(`⚠️ ยังไม่ได้ตั้งค่า DISCORD_TOKEN — เปิดเฉพาะ Web Dashboard รอใส่ Token บอทหลักที่ http://127.0.0.1:${ENV.dashboardPort}`);
  startMasterDashboardHttp();
} else {
  client.login(ENV.token);
}
