import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { ROLE_DEFS, SERVER_STRUCTURE } from './config.js';
import { buildTogglePanel, getModuleIdsForPage } from './modules/controlPanel.js';
import {
  handleGiveawayButton,
  handlePollButton,
  handleSuggestionButton,
} from './modules/core/interactiveFeatures.js';
import {
  handleConfessButton,
  handleConfessModal,
  handleMinigameButton,
  handleProfileEditModal,
} from './modules/features/community.js';
import {
  handleExchangeButton,
  handleExchangeModal,
  handleOrderButton,
} from './modules/features/economy.js';
import {
  handleGangButton,
  handlePartyButton,
} from './modules/features/gang.js';
import {
  handleApplyButton,
  handleApplyModal,
  handleReportActionButton,
  handleReportContextCommand,
  handleReportModal,
  handleTicketCategoryModal,
  handleTicketCategorySelect,
  handleTicketRatingButton,
} from './modules/features/staffMod.js';
import { handleMusicButton, handleMusicSearchModal, handleMusicSelectMenu } from './modules/features/voiceMedia.js';
import { installInteractionCleanup } from './modules/features/messageCleanup.js';
import { handleBotPresenceControl } from './modules/features/botPresencePanel.js';
import {
  canBotDeleteChannel,
  markBotCreatedChannel,
} from './modules/features/channelGuard.js';
import { shouldBlockInteractionForMaintenance } from './modules/features/maintenance.js';
import { handleOpenSourceSelect } from './modules/features/openSourceShare.js';
import {
  handleRoleCreateModal,
  handleRolePermissionInteraction,
} from './modules/features/roleManager.js';
import {
  handleScanButton,
  handleScanSelectMenu,
} from './modules/features/serverScanner.js';
import {
  handleSetupWizardButton,
  handleSetupWizardModal,
  isBotAdmin,
} from './modules/features/setupWizard.js';
import {
  applyModuleToggle,
  getAllModules,
  getModule,
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
  syncDefaultModuleChannels,
} from './modules/registry.js';
import {
  handleAltActionButton,
  handleCaptchaVerifyModal,
  handleCaptchaVerifyStart,
} from './modules/shield/advancedShield.js';
import {
  buildAbilitySummaryPanel,
  buildShieldStatusPanel,
  syncShieldStatusMessage,
} from './modules/shield/index.js';
import {
  activateServerLockdown,
  deactivateServerLockdown,
} from './modules/shield/raidShield.js';
import { rebuildServer } from './setupServer.js';
import { updateServerStats } from './stats.js';
import {
  appendAuditLog,
  getUserSavedRoles,
  loadState,
  saveState,
  saveUserRoles,
  withGuildContext,
} from './storage.js';

const rebuildingGuilds = new Set();

function findRoomChannelEntry(state, channelId) {
  if (!channelId || !state.channels) return null;
  return (
    Object.entries(state.channels).find(
      ([key, id]) => key.startsWith('room_3_') && id === channelId,
    ) || null
  );
}

function getOriginalRoomName(channelKey) {
  const roomCat = SERVER_STRUCTURE.find((c) => c.key === 'room_zone');
  const chDef = roomCat?.channels?.find((c) => c.key === channelKey);
  return chDef?.name || null;
}

export async function handleVoiceStateRoomOwner(oldState, newState) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'private_room')) return;

  const cfg = getModuleConfig(state, 'private_room');
  state.roomOwners ??= {};
  let changed = false;

  const oldEntry = oldState.channel ? findRoomChannelEntry(state, oldState.channelId) : null;
  if (oldEntry && oldState.channel.members.size === 0) {
    if (state.roomOwners[oldState.channelId]) {
      delete state.roomOwners[oldState.channelId];
      changed = true;
    }
    if (cfg.autoResetOnEmpty) {
      await oldState.channel.permissionOverwrites
        .edit(oldState.guild.roles.everyone.id, { Connect: null })
        .catch(() => {});
      await oldState.channel.setUserLimit(cfg.defaultUserLimit || 0).catch(() => {});
      const originalName = getOriginalRoomName(oldEntry[0]);
      if (originalName && oldState.channel.name !== originalName) {
        await oldState.channel.setName(originalName, 'Auto-reset empty private room').catch(() => {});
      }
    }
  }

  const newEntry = newState.channel ? findRoomChannelEntry(state, newState.channelId) : null;
  if (newEntry && newState.member && !state.roomOwners[newState.channelId]) {
    state.roomOwners[newState.channelId] = newState.member.id;
    changed = true;
  }

  if (changed) await saveState(state);
}

export function handleInteraction(interaction) {
  return withGuildContext(interaction.guildId || interaction.guild?.id, () => {
    installInteractionCleanup(interaction);
    return handleInteractionInGuild(interaction);
  });
}

async function handleInteractionInGuild(interaction) {
  try {
    const guildState = await loadState();
    const maintCheck = await shouldBlockInteractionForMaintenance(interaction, guildState);
    if (maintCheck.blocked) {
      return interaction.reply({ content: maintCheck.replyText, ephemeral: true });
    }

    if (interaction.isMessageContextMenuCommand() || interaction.isUserContextMenuCommand()) {
      return handleReportContextCommand(interaction);
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === 'ticket:cat_select') {
        return handleTicketCategorySelect(interaction);
      }
      if (interaction.customId === 'botstatus:preset') {
        return handleBotPresenceControl(interaction, 'preset', interaction.values[0]);
      }
      if (interaction.customId === 'opensource:group_select' || interaction.customId === 'opensource:module_select') {
        return handleOpenSourceSelect(interaction);
      }
      if (interaction.customId.startsWith('roleperm:select:')) {
        return handleRolePermissionInteraction(interaction, 'select', interaction.customId.split(':')[2]);
      }
      if (interaction.customId.startsWith('music:')) {
        return handleMusicSelectMenu(interaction);
      }
      if (interaction.customId.startsWith('scan:select:')) {
        return handleScanSelectMenu(interaction);
      }
    }

    if (interaction.isButton()) {
      const [prefix, action, extra, extra2] = interaction.customId.split(':');
      if (prefix === 'selfrole') return handleSelfRoleButton(interaction, action);
      if (prefix === 'verify') return handleVerifyButton(interaction);
      if (prefix === 'rolesave') return handleRoleSaveButton(interaction, action);
      if (prefix === 'ticket') return handleTicketButton(interaction, action);
      if (prefix === 'ticketrate') return handleTicketRatingButton(interaction, action, extra);
      if (prefix === 'room') return handleRoomButton(interaction, action);
      if (prefix === 'rebuild') return handleRebuildButton(interaction, action);
      if (prefix === 'setupwizard') return handleSetupWizardButton(interaction, action);
      if (prefix === 'shield') return handleShieldButton(interaction, action, extra);
      if (prefix === 'summary') return handleSummaryButton(interaction);
      if (prefix === 'poll') return handlePollButton(interaction, action, extra);
      if (prefix === 'suggest') return handleSuggestionButton(interaction, action);
      if (prefix === 'giveaway') return handleGiveawayButton(interaction);
      if (prefix === 'exchange') return handleExchangeButton(interaction, action, extra);
      if (prefix === 'order') return handleOrderButton(interaction, action, extra, extra2);
      if (prefix === 'confess') return handleConfessButton(interaction);
      if (prefix === 'game') return handleMinigameButton(interaction, action, extra, extra2);
      if (prefix === 'gang') return handleGangButton(interaction, action, extra, extra2);
      if (prefix === 'lfg') return handlePartyButton(interaction, action, extra);
      if (prefix === 'music') return handleMusicButton(interaction, action);
      if (prefix === 'botstatus') return handleBotPresenceControl(interaction, action);
      if (prefix === 'roleperm') return handleRolePermissionInteraction(interaction, action);
      if (prefix === 'report') return handleReportActionButton(interaction, action, extra, extra2);
      if (prefix === 'apply') return handleApplyButton(interaction, action, extra);
      if (prefix === 'alt') return handleAltActionButton(interaction, action, extra);
      if (prefix === 'scan') return handleScanButton(interaction, action, extra);
      if (prefix === 'mod') {
        return handleModuleControlButton(interaction, action, extra, extra2);
      }
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'music:search:submit') return handleMusicSearchModal(interaction);
      if (interaction.customId === 'setupwizard:admins:save') return handleSetupWizardModal(interaction);
      if (interaction.customId === 'rolecreate:modal') return handleRoleCreateModal(interaction);
      if (interaction.customId === 'room:limit_modal') return handleRoomLimitModal(interaction);
      if (interaction.customId === 'room:rename_modal') return handleRoomRenameModal(interaction);
      if (interaction.customId === 'exchange:submit_modal') return handleExchangeModal(interaction);
      if (interaction.customId === 'profile:edit_modal') return handleProfileEditModal(interaction);
      if (interaction.customId === 'confess:modal') return handleConfessModal(interaction);
      if (interaction.customId === 'apply:modal') return handleApplyModal(interaction);
      if (interaction.customId === 'verify:captcha_modal') return handleCaptchaVerifyModal(interaction);
      if (interaction.customId.startsWith('report:modal:')) return handleReportModal(interaction);
      if (interaction.customId.startsWith('ticket:cat_modal:')) return handleTicketCategoryModal(interaction);
    }
  } catch (err) {
    console.error('[INTERACTION]', err);
    const payload = { content: `❌ เกิดข้อผิดพลาด: ${err.message}`, ephemeral: true };
    if (interaction.deferred) {
      await interaction.editReply({ ...payload, embeds: [], components: [] }).catch(() => interaction.followUp(payload).catch(() => {}));
    } else if (interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
}

async function handleModuleControlButton(interaction, action, page = 'core1', moduleId = null) {
  const { guild, member, user } = interaction;
  if (action === 'noop') return interaction.deferUpdate();
  const state = await loadState();
  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({
      content: '❌ ต้องเป็น Administrator หรือ Admin ID ที่ตั้งไว้จึงเปิด-ปิดระบบได้',
      ephemeral: true,
    });
  }
  state.modules ??= {};

  if (action === 'open') {
    return interaction.reply({ ...buildTogglePanel(guild, state, page), ephemeral: true });
  }

  if (action === 'page' || action === 'refresh') {
    return interaction.update(buildTogglePanel(guild, state, page));
  }

  if (action === 'sync') {
    const synced = syncDefaultModuleChannels(state, user.tag);
    await saveState(state);
    if (synced.length) {
      await appendAuditLog({
        type: 'sync',
        actor: user.tag,
        detail: `ซิงค์ห้องค่าเริ่มต้น (${synced.length} โมดูล)`,
      }).catch(() => {});
    }
    return interaction.update(buildTogglePanel(guild, state, page));
  }

  if (action === 'toggle' && moduleId) {
    const mod = getModule(moduleId);
    if (!mod) {
      return interaction.reply({ content: `❌ ไม่พบโมดูล \`${moduleId}\``, ephemeral: true });
    }
    const next = !isModuleEnabled(state, mod.id);
    applyModuleToggle(state, mod.id, next, user.tag);
    await saveState(state);
    await appendAuditLog({
      type: 'toggle',
      moduleId: mod.id,
      actor: user.tag,
      detail: `${next ? 'เปิด' : 'ปิด'} ${mod.name}`,
    }).catch(() => {});
    return interaction.update(buildTogglePanel(guild, state, page));
  }

  if (action === 'page_on' || action === 'page_off') {
    const targetEnabled = action === 'page_on';
    const ids = getModuleIdsForPage(page);
    for (const id of ids) {
      applyModuleToggle(state, id, targetEnabled, user.tag);
    }
    await saveState(state);
    return interaction.update(buildTogglePanel(guild, state, page));
  }

  if (action === 'all_on' || action === 'all_off') {
    const targetEnabled = action === 'all_on';
    for (const mod of getAllModules()) {
      applyModuleToggle(state, mod.id, targetEnabled, user.tag);
    }
    await saveState(state);
    await appendAuditLog({
      type: 'bulk',
      actor: user.tag,
      detail: `${targetEnabled ? 'เปิด' : 'ปิด'}ทั้งหมด (${getAllModules().length} ระบบ)`,
    }).catch(() => {});
    return interaction.update(buildTogglePanel(guild, state, page));
  }
}

async function handleVerifyButton(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'verify')) {
    return interaction.reply({ content: '🔴 ระบบยืนยันตัวตนถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const memberRoleId = state.roles?.selfRoles?.member;
  const role = memberRoleId ? interaction.guild.roles.cache.get(memberRoleId) : null;
  if (!role) {
    return interaction.reply({
      content: '⚠️ ยังไม่พบยศ Member ในระบบ กรุณาให้แอดมินรัน `/setup` ก่อน',
      ephemeral: true,
    });
  }
  const botHighest = interaction.guild.members.me?.roles?.highest?.position ?? 0;
  if (role.position >= botHighest) {
    return interaction.reply({
      content: '⚠️ ยศของบอทอยู่ต่ำกว่ายศ Member จึงไม่สามารถมอบยศได้ (กรุณาเลื่อนยศบอทขึ้น)',
      ephemeral: true,
    });
  }
  if (interaction.member.roles.cache.has(role.id)) {
    return interaction.reply({ content: '✅ คุณยืนยันตัวตนเรียบร้อยแล้ว', ephemeral: true });
  }

  if (isModuleEnabled(state, 'captcha_verify')) {
    return handleCaptchaVerifyStart(interaction);
  }

  await interaction.member.roles.add(role.id);

  const cfg = getModuleConfig(state, 'verify');
  if (cfg.logVerification && isModuleEnabled(state, 'activity_log')) {
    const modLogId = getModuleChannelId(state, 'activity_log', 'mod_logs');
    const modLogCh = modLogId ? interaction.guild.channels.cache.get(modLogId) : null;
    if (modLogCh?.isTextBased()) {
      const embed = new EmbedBuilder()
        .setTitle('✅ สมาชิกยืนยันตัวตนแล้ว')
        .setDescription(`${interaction.user} (\`${interaction.user.id}\`)`)
        .setColor(0x57f287)
        .setTimestamp();
      await modLogCh.send({ embeds: [embed] }).catch(() => {});
    }
  }

  return interaction.reply({
    content: '✅ ยืนยันตัวตนสำเร็จ! คุณได้รับยศสมาชิกเรียบร้อยแล้ว',
    ephemeral: true,
  });
}

async function handleShieldButton(interaction, action, moduleId) {
  const { guild, member, user } = interaction;
  const state = await loadState();
  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({
      content: '❌ ต้องเป็น Administrator หรือ Admin ID ที่ตั้งไว้จึงควบคุม Raid Shield ได้',
      ephemeral: true,
    });
  }

  if (action === 'open_status') {
    return interaction.reply({ ...buildShieldStatusPanel(guild, state), ephemeral: true });
  }

  if (action === 'refresh') {
    return interaction.update(buildShieldStatusPanel(guild, state));
  }

  if (action === 'toggle' && moduleId) {
    const mod = getModule(moduleId);
    if (!mod || mod.category !== 'shield') {
      return interaction.reply({ content: '❌ ไม่พบโมดูล Raid Shield นี้', ephemeral: true });
    }
    const next = !isModuleEnabled(state, mod.id);
    applyModuleToggle(state, mod.id, next, user.tag);
    await saveState(state);
    await appendAuditLog({
      type: 'toggle',
      moduleId: mod.id,
      actor: user.tag,
      detail: `${next ? 'เปิด' : 'ปิด'} ${mod.name}`,
    }).catch(() => {});
    return interaction.update(buildShieldStatusPanel(guild, state));
  }

  if (action === 'lockdown') {
    await interaction.deferReply({ ephemeral: true });
    const res = await activateServerLockdown(guild, user);
    await syncShieldStatusMessage(guild, await loadState());
    return interaction.editReply(
      res.alreadyActive
        ? '⚠️ เซิร์ฟเวอร์อยู่ในโหมด LOCKDOWN อยู่แล้ว'
        : `🚨 ล็อกเซิร์ฟเวอร์ฉุกเฉินเรียบร้อยแล้ว (ระงับข้อความ **${res.lockedCount}** ห้อง)`,
    );
  }

  if (action === 'unlock') {
    await interaction.deferReply({ ephemeral: true });
    const res = await deactivateServerLockdown(guild, user);
    await syncShieldStatusMessage(guild, await loadState());
    return interaction.editReply(
      res.alreadyInactive
        ? 'ℹ️ เซิร์ฟเวอร์ไม่ได้อยู่ในโหมด LOCKDOWN'
        : `🔓 ปลดล็อกเซิร์ฟเวอร์และคืนค่าสิทธิ์เดิมแล้ว (**${res.unlockedCount}** ห้อง)`,
    );
  }
}

async function handleSummaryButton(interaction) {
  const state = await loadState();
  return interaction.update(buildAbilitySummaryPanel(interaction.guild, state));
}

async function handleSelfRoleButton(interaction, key) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'self_roles')) {
    return interaction.reply({ content: '🔴 ระบบกดรับยศอัตโนมัติถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const roleId = state.roles?.selfRoles?.[key];
  const def = ROLE_DEFS.selfRoles.find((r) => r.key === key);
  const role = roleId ? interaction.guild.roles.cache.get(roleId) : null;
  if (!role || !def) {
    return interaction.reply({ content: 'ไม่พบยศนี้ในระบบ กรุณาให้แอดมินรัน `/setup`', ephemeral: true });
  }

  const botHighest = interaction.guild.members.me?.roles?.highest?.position ?? 0;
  if (role.position >= botHighest) {
    return interaction.reply({
      content: `⚠️ ยศของบอทอยู่ต่ำกว่า **${def.roleName}** จึงไม่สามารถมอบ/ถอดยศนี้ได้`,
      ephemeral: true,
    });
  }

  const member = interaction.member;
  const hasRole = member.roles.cache.has(role.id);

  if (hasRole) {
    await member.roles.remove(role.id);
    return interaction.reply({ content: `➖ ถอดยศ **${def.roleName}** ออกจากคุณแล้ว`, ephemeral: true });
  }

  const cfg = getModuleConfig(state, 'self_roles');
  if (!cfg.allowMultiple) {
    const otherIds = ROLE_DEFS.selfRoles
      .filter((r) => r.key !== key && r.key !== 'member')
      .map((r) => state.roles?.selfRoles?.[r.key])
      .filter((id) => id && member.roles.cache.has(id));
    if (otherIds.length && key !== 'member') {
      await member.roles.remove(otherIds).catch(() => {});
    }
  }

  await member.roles.add(role.id);
  return interaction.reply({ content: `➕ เพิ่มยศ **${def.roleName}** ให้คุณเรียบร้อยแล้ว`, ephemeral: true });
}

async function handleRoleSaveButton(interaction, action) {
  const { guild, member } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'role_save')) {
    return interaction.reply({ content: '🔴 ระบบเซฟยศถูกปิดใช้งานอยู่', ephemeral: true });
  }
  if (action === 'save') {
    const roleIds = member.roles.cache
      .filter((r) => r.id !== guild.roles.everyone.id && !r.managed)
      .map((r) => r.id);

    await saveUserRoles(guild.id, member.id, roleIds, member.user.tag);
    return interaction.reply({
      content: `💾 เซฟยศของคุณเรียบร้อยแล้ว (${roleIds.length} ยศ)`,
      ephemeral: true,
    });
  }

  if (action === 'restore') {
    const saved = await getUserSavedRoles(guild.id, member.id);
    if (!saved || !saved.roleIds.length) {
      return interaction.reply({ content: '⚠️ ไม่พบข้อมูลยศที่คุณเซฟไว้', ephemeral: true });
    }

    const botHighest = guild.members.me.roles.highest.position;
    const validRoles = saved.roleIds.filter((id) => {
      const r = guild.roles.cache.get(id);
      return r && !r.managed && r.position < botHighest;
    });

    await member.roles.add(validRoles);
    return interaction.reply({
      content: `♻️ กู้คืนยศเรียบร้อยแล้ว (${validRoles.length}/${saved.roleIds.length} ยศ)`,
      ephemeral: true,
    });
  }
}

function buildTicketWelcomePayload(guild, user, meta) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:claim')
      .setLabel(meta.claimedBy ? `รับเคสแล้ว (${meta.claimedByTag || 'Staff'})` : 'รับเคส (Claim)')
      .setEmoji('🙋')
      .setStyle(meta.claimedBy ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(Boolean(meta.claimedBy)),
    new ButtonBuilder()
      .setCustomId('ticket:close')
      .setLabel('ปิด Ticket')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger),
  );

  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('🎫 เปิด Ticket เรียบร้อยแล้ว')
    .setDescription(
      `> สวัสดี ${user}\n` +
        `> กรุณาแจ้งรายละเอียดที่ต้องการให้ทีมงานช่วยเหลือไว้ได้เลยค่ะ\n\n` +
        `กดปุ่ม **ปิด Ticket** ด้านล่างเมื่อดำเนินการเสร็จสิ้น`,
    )
    .addFields(
      { name: '👤 ผู้เปิดเคส', value: `${user} (\`${user.id}\`)`, inline: true },
      {
        name: '📌 สถานะ',
        value: meta.claimedBy ? `\`กำลังดูแลโดย ${meta.claimedByTag}\`` : '`รอทีมงานรับเคส`',
        inline: true,
      },
    )
    .setThumbnail(user.displayAvatarURL({ size: 256 }))
    .setColor(meta.claimedBy ? 0x57f287 : 0x5865f2)
    .setFooter({ text: `Ticket • ${guild.name}`, iconURL: guildIcon })
    .setTimestamp(new Date(meta.createdAt));

  return { embeds: [embed], components: [row] };
}

async function handleTicketButton(interaction, action) {
  const { guild, user } = interaction;
  const state = await loadState();
  state.tickets ??= {};
  const ticketCfg = getModuleConfig(state, 'ticket');

  if (action === 'open') {
    if (!isModuleEnabled(state, 'ticket')) {
      return interaction.reply({ content: '🔴 ระบบทิกเก็ตถูกปิดใช้งานอยู่', ephemeral: true });
    }

    const userOpenTickets = Object.entries(state.tickets).filter(
      ([chId, meta]) => meta.ownerId === user.id && guild.channels.cache.has(chId),
    );
    if (userOpenTickets.length >= ticketCfg.maxOpenTicketsPerUser) {
      return interaction.reply({
        content: `⚠️ คุณมี Ticket ที่เปิดอยู่ครบโควตา (${userOpenTickets.length}/${ticketCfg.maxOpenTicketsPerUser}) แล้ว: <#${userOpenTickets[0][0]}>`,
        ephemeral: true,
      });
    }

    const categoryId = state.modules?.ticket?.categoryId || state.categories?.ticket;
    const staffRoleId = state.roles?.staff;
    const ticketName = `🎫・ticket-${user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user'}-${user.id.slice(-4)}`;

    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
        ],
      },
    ];
    if (staffRoleId) {
      overwrites.push({
        id: staffRoleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      });
    }

    const channel = await guild.channels.create({
      name: ticketName,
      type: ChannelType.GuildText,
      parent: categoryId || null,
      permissionOverwrites: overwrites,
      reason: `Ticket opened by ${user.tag}`,
    });
    markBotCreatedChannel(guild, channel, 'ticket');

    const meta = {
      ownerId: user.id,
      ownerTag: user.tag,
      claimedBy: null,
      claimedByTag: null,
      slaAlerted: false,
      createdAt: new Date().toISOString(),
    };
    state.tickets[channel.id] = meta;
    await saveState(state);

    const payload = buildTicketWelcomePayload(guild, user, meta);
    await channel.send({
      content: ticketCfg.pingStaffOnOpen && staffRoleId ? `${user} <@&${staffRoleId}>` : `${user}`,
      ...payload,
    });

    return interaction.reply({ content: `✅ สร้างห้อง Ticket ของคุณแล้ว: ${channel}`, ephemeral: true });
  }

  if (action === 'claim') {
    const channel = interaction.channel;
    const meta = state.tickets[channel.id];
    const staffRoleId = state.roles?.staff;
    const isStaff =
      interaction.member.permissions.has(PermissionFlagsBits.Administrator) ||
      interaction.member.permissions.has(PermissionFlagsBits.ManageMessages) ||
      (staffRoleId && interaction.member.roles.cache.has(staffRoleId));

    if (!isStaff) {
      return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้นที่กดรับเคสได้', ephemeral: true });
    }
    if (!meta) {
      return interaction.reply({ content: '⚠️ ไม่พบข้อมูล Ticket นี้', ephemeral: true });
    }
    if (meta.claimedBy) {
      return interaction.reply({ content: `ℹ️ เคสนี้มีผู้รับแล้ว (${meta.claimedByTag})`, ephemeral: true });
    }

    meta.claimedBy = user.id;
    meta.claimedByTag = user.tag;
    meta.claimedAt = new Date().toISOString();
    state.tickets[channel.id] = meta;
    await saveState(state);

    const ownerUser = await guild.client.users.fetch(meta.ownerId).catch(() => user);
    await interaction.update(buildTicketWelcomePayload(guild, ownerUser, meta));
    return;
  }

  if (action === 'close') {
    const channel = interaction.channel;
    const meta = state.tickets[channel.id];
    const staffRoleId = state.roles?.staff;
    const isStaff =
      interaction.member.permissions.has(PermissionFlagsBits.Administrator) ||
      (staffRoleId && interaction.member.roles.cache.has(staffRoleId));

    if (!meta && !channel.name.includes('ticket-')) {
      return interaction.reply({ content: 'คำสั่งนี้ใช้ได้เฉพาะในห้อง Ticket เท่านั้น', ephemeral: true });
    }
    if (meta && meta.ownerId !== user.id && !isStaff) {
      return interaction.reply({ content: 'เฉพาะเจ้าของ Ticket หรือทีมงานเท่านั้นที่ปิดได้', ephemeral: true });
    }

    await interaction.reply('🔒 กำลังบันทึก Log และปิด Ticket ในอีก 3 วินาที...');

    const msgs = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    const lines = msgs
      ? [...msgs.values()]
          .reverse()
          .map((m) => {
            const attach = m.attachments?.size
              ? ` [แนบไฟล์: ${m.attachments.map((a) => a.url).join(', ')}]`
              : '';
            return `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content || '(embed)'}${attach}`;
          })
      : ['(ไม่สามารถดึงข้อความได้)'];

    const logChannel = guild.channels.cache.get(state.channels?.ticket_logs);
    if (logChannel) {
      const guildIcon = guild.iconURL({ size: 256 }) || undefined;
      const embed = new EmbedBuilder()
        .setAuthor({ name: 'Ticket Logs', iconURL: guildIcon })
        .setTitle('🗂️ บันทึกการปิด Ticket')
        .setDescription(`> แนบไฟล์ Transcript บันทึกข้อความทั้งหมดของห้อง \`#${channel.name}\``)
        .addFields(
          { name: '👤 เจ้าของเคส', value: meta ? `<@${meta.ownerId}>\n\`${meta.ownerTag}\`` : '`ไม่ระบุ`', inline: true },
          { name: '🙋 ผู้รับเคส', value: meta?.claimedBy ? `<@${meta.claimedBy}>\n\`${meta.claimedByTag}\`` : '`ไม่มี`', inline: true },
          { name: '🔒 ปิดโดย', value: `${user}\n\`${user.tag}\``, inline: true },
          { name: '💬 จำนวนข้อความ', value: `**${lines.length}** ข้อความ`, inline: true },
        )
        .setColor(0xed4245)
        .setFooter({ text: guild.name, iconURL: guildIcon })
        .setTimestamp();

      const transcript = new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), {
        name: `${channel.name}-log.txt`,
      });
      await logChannel.send({ embeds: [embed], files: [transcript] }).catch(() => {});
    }

    if (meta?.ownerId && isModuleEnabled(state, 'ticket_sla_rating')) {
      const ownerUser = await guild.client.users.fetch(meta.ownerId).catch(() => null);
      if (ownerUser) {
        const rateRow = new ActionRowBuilder().addComponents(
          [1, 2, 3, 4, 5].map((n) =>
            new ButtonBuilder()
              .setCustomId(`ticketrate:${channel.id}:${n}`)
              .setLabel(`${n} ⭐`)
              .setStyle(n >= 4 ? ButtonStyle.Success : ButtonStyle.Secondary),
          ),
        );
        await ownerUser
          .send({
            content: `🎫 เคส **#${channel.name}** ใน **${guild.name}** ถูกปิดเรียบร้อยแล้ว — ช่วยให้คะแนนความพึงพอใจการดูแลของทีมงานหน่อยนะคะ:`,
            components: [rateRow],
          })
          .catch(() => {});
      }
    }

    delete state.tickets[channel.id];
    await saveState(state);

    setTimeout(() => {
      if (canBotDeleteChannel(guild.id, channel.id)) {
        channel.delete('Ticket closed').catch(() => {});
      }
    }, 3000);
  }
}

async function handleRoomButton(interaction, action) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'private_room')) {
    return interaction.reply({ content: '🔴 ระบบห้องเสียงส่วนตัวถูกปิดใช้งานอยู่', ephemeral: true });
  }
  state.roomOwners ??= {};
  const voiceChannel = interaction.member.voice?.channel;

  if (!voiceChannel || !findRoomChannelEntry(state, voiceChannel.id)) {
    return interaction.reply({
      content: '⚠️ กรุณาเข้าห้องเสียง **Room 3 - 1 ถึง 5** ก่อนใช้งานปุ่มนี้',
      ephemeral: true,
    });
  }

  const ownerId = state.roomOwners[voiceChannel.id];
  const isStaff = interaction.member.permissions.has(PermissionFlagsBits.Administrator);

  if (action === 'claim') {
    if (ownerId && voiceChannel.members.has(ownerId) && ownerId !== interaction.user.id) {
      return interaction.reply({ content: `ห้องนี้มีเจ้าของอยู่แล้ว (<@${ownerId}>)`, ephemeral: true });
    }
    state.roomOwners[voiceChannel.id] = interaction.user.id;
    await saveState(state);
    return interaction.reply({ content: `👑 คุณเป็นเจ้าของห้อง **${voiceChannel.name}** แล้ว`, ephemeral: true });
  }

  if (ownerId !== interaction.user.id && !isStaff) {
    return interaction.reply({ content: 'เฉพาะเจ้าของห้องหรือแอดมินเท่านั้นที่จัดการห้องนี้ได้', ephemeral: true });
  }

  if (action === 'rename') {
    const modal = new ModalBuilder()
      .setCustomId('room:rename_modal')
      .setTitle('เปลี่ยนชื่อห้องเสียงส่วนตัว');
    const input = new TextInputBuilder()
      .setCustomId('room_name')
      .setLabel('ชื่อห้องใหม่ (ไม่เกิน 40 ตัวอักษร)')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(40)
      .setPlaceholder('เช่น 🎙️・ปาร์ตี้เล่นเกม');
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  }

  if (action === 'lock') {
    await voiceChannel.permissionOverwrites.edit(interaction.guild.roles.everyone.id, { Connect: false });
    return interaction.reply({ content: `🔒 ล็อกห้อง **${voiceChannel.name}** แล้ว`, ephemeral: true });
  }

  if (action === 'unlock') {
    await voiceChannel.permissionOverwrites.edit(interaction.guild.roles.everyone.id, { Connect: true });
    return interaction.reply({ content: `🔓 ปลดล็อกห้อง **${voiceChannel.name}** แล้ว`, ephemeral: true });
  }

  if (action === 'limit') {
    const modal = new ModalBuilder()
      .setCustomId('room:limit_modal')
      .setTitle('ตั้งค่าจำกัดจำนวนคนในห้อง');
    const input = new TextInputBuilder()
      .setCustomId('limit_value')
      .setLabel('จำนวนคน (0 = ไม่จำกัด, สูงสุด 99)')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setPlaceholder('เช่น 5');
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  }
}

async function handleRoomRenameModal(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'private_room')) {
    return interaction.reply({ content: '🔴 ระบบห้องเสียงส่วนตัวถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const voiceChannel = interaction.member.voice?.channel;
  if (!voiceChannel || !findRoomChannelEntry(state, voiceChannel.id)) {
    return interaction.reply({ content: '⚠️ กรุณาอยู่ในห้อง Room 3 ก่อนตั้งค่า', ephemeral: true });
  }
  const ownerId = state.roomOwners?.[voiceChannel.id];
  const isStaff = interaction.member.permissions.has(PermissionFlagsBits.Administrator);
  if (ownerId !== interaction.user.id && !isStaff) {
    return interaction.reply({ content: 'เฉพาะเจ้าของห้องหรือแอดมินเท่านั้นที่เปลี่ยนชื่อได้', ephemeral: true });
  }

  const nextName = interaction.fields.getTextInputValue('room_name').trim().slice(0, 40);
  if (!nextName) {
    return interaction.reply({ content: '❌ กรุณาระบุชื่อห้องที่ถูกต้อง', ephemeral: true });
  }

  await voiceChannel.setName(nextName, `Renamed by ${interaction.user.tag}`);
  return interaction.reply({ content: `✏️ เปลี่ยนชื่อห้องเป็น **${nextName}** เรียบร้อยแล้ว`, ephemeral: true });
}

async function handleRoomLimitModal(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'private_room')) {
    return interaction.reply({ content: '🔴 ระบบห้องเสียงส่วนตัวถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const voiceChannel = interaction.member.voice?.channel;
  if (!voiceChannel || !findRoomChannelEntry(state, voiceChannel.id)) {
    return interaction.reply({ content: '⚠️ กรุณาอยู่ในห้อง Room 3 ก่อนตั้งค่า', ephemeral: true });
  }

  const raw = interaction.fields.getTextInputValue('limit_value').trim();
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 0 || limit > 99) {
    return interaction.reply({ content: 'กรุณากรอกตัวเลขระหว่าง 0 ถึง 99', ephemeral: true });
  }

  await voiceChannel.setUserLimit(limit);
  return interaction.reply({
    content: `👥 ตั้งค่าจำนวนคนสูงสุดของ **${voiceChannel.name}** เป็น **${limit === 0 ? 'ไม่จำกัด' : `${limit} คน`}**`,
    ephemeral: true,
  });
}

async function handleRebuildButton(interaction, action) {
  const { guild, member, user } = interaction;

  if (!member.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: '❌ เฉพาะ **Administrator** เท่านั้นที่ใช้คำสั่งนี้ได้',
      ephemeral: true,
    });
  }

  if (action === 'cancel') {
    return interaction.update({
      content: '✅ ยกเลิกการลบและสร้างแชนเนลใหม่แล้ว',
      embeds: [],
      components: [],
    });
  }

  if (action !== 'confirm') return;

  if (rebuildingGuilds.has(guild.id)) {
    return interaction.reply({
      content: '⏳ ระบบกำลังรีบิลด์เซิร์ฟเวอร์อยู่แล้ว กรุณารอสักครู่...',
      ephemeral: true,
    });
  }

  rebuildingGuilds.add(guild.id);
  try {
    await interaction.update({
      content:
        '🛠️ กำลังลบแชนเนลทั้งหมดและสร้างโครงสร้างใหม่พร้อมอีโมจิ... (อาจใช้เวลาสักครู่ เมื่อเสร็จจะส่งสรุปในห้อง `mod-logs` ใหม่)',
      embeds: [],
      components: [],
    });

    const result = await rebuildServer(guild);
    await updateServerStats(guild).catch(() => {});

    const logChannel =
      guild.channels.cache.get(result.state.channels?.mod_logs) ||
      guild.channels.cache.get(result.state.channels?.chat_general);

    if (logChannel) {
      const failedText = result.failedDeletes.length
        ? `\n\n⚠️ ช่องที่ลบไม่ได้ (${result.failedDeletes.length}):\n${result.failedDeletes
            .slice(0, 10)
            .map((f) => `• ${f.name} (${f.reason})`)
            .join('\n')}`
        : '';

      const embed = new EmbedBuilder()
        .setTitle('✅ รีบิลด์โครงสร้างเซิร์ฟเวอร์เสร็จสมบูรณ์')
        .setDescription(
          `ดำเนินการโดย ${user} (${user.tag})\n` +
            `• ลบแชนเนล/หมวดหมู่ที่บอทสร้าง: **${result.deletedCount}** รายการ\n` +
            `• ปกป้องห้อง/หมวดหมู่ที่ไม่ใช่บอทสร้าง (ห้ามลบ): **${result.protectedCount || 0}** รายการ\n` +
            `• สร้างหมวดหมู่ใหม่: **${result.createdCategories.length}** หมวด\n` +
            `• สร้างห้องใหม่: **${result.createdChannels.length}** ห้อง\n` +
            `• ยศและข้อมูลเซฟยศเดิมถูกเก็บรักษาไว้เรียบร้อย${failedText}`,
        )
        .setColor(0x2ecc71)
        .setTimestamp();

      await logChannel.send({ embeds: [embed] }).catch(() => {});
    }
  } finally {
    rebuildingGuilds.delete(guild.id);
  }
}
