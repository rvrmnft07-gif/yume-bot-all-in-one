import {
  ChannelType,
  PermissionFlagsBits,
} from 'discord.js';
import { ENV, ROLE_DEFS, SERVER_STRUCTURE } from './config.js';
import {
  buildRoleSavePanel,
  buildRoomControlPanel,
  buildSelfRolesPanel,
  buildTicketPanel,
} from './modules/core/panels.js';
import { upsertSingleChannelMessage } from './modules/core/singleMessage.js';
import { syncPinnedMusicPanel } from './modules/features/musicPlayer.js';
import {
  canBotDeleteChannel,
  markBotCreatedChannel,
  markProtectedChannel,
} from './modules/features/channelGuard.js';
import {
  markBotCreatedRole,
  markProtectedRole,
} from './modules/features/serverScanner.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
  syncDefaultModuleChannels,
} from './modules/registry.js';
import {
  getTrackedChannelInfo,
  getTrackedRoleInfo,
  loadState,
  removeTrackedChannel,
  saveState,
} from './storage.js';

async function ensureRole(guild, savedId, def) {
  let role = savedId ? guild.roles.cache.get(savedId) : null;
  if (!role) {
    role = guild.roles.cache.find((r) => r.name.toLowerCase() === def.name.toLowerCase());
  }
  if (!role) {
    role = await guild.roles.create({
      name: def.name,
      color: def.color,
      hoist: Boolean(def.hoist),
      reason: 'Auto-setup server roles',
    });
    markBotCreatedRole(guild, role, 'server_setup');
  } else if (!getTrackedRoleInfo(role.id)) {
    markProtectedRole(guild, role, 'manual');
  }
  return role;
}

export function buildOverwrites(
  mode,
  guild,
  staffRoleId,
  gangRoleId,
  verifiedRoleId = null,
  statusManagerRoleId = null,
) {
  const everyone = guild.roles.everyone.id;
  const allowView = [PermissionFlagsBits.ViewChannel];
  const allowTextPost = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.EmbedLinks,
  ];
  const allowStaff = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.Speak,
  ];

  switch (mode) {
    case 'verify':
      return [
        {
          id: everyone,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
          deny: [PermissionFlagsBits.SendMessages],
        },
        { id: staffRoleId, allow: allowStaff },
      ];
    case 'stats':
      return [
        {
          id: everyone,
          ...(verifiedRoleId ? {} : { allow: [PermissionFlagsBits.ViewChannel] }),
          deny: verifiedRoleId
            ? [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]
            : [PermissionFlagsBits.Connect, PermissionFlagsBits.Speak],
        },
        ...(verifiedRoleId
          ? [{ id: verifiedRoleId, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect, PermissionFlagsBits.Speak] }]
          : []),
        { id: staffRoleId, allow: allowStaff },
      ];
    case 'readonly':
      return [
        {
          id: everyone,
          ...(verifiedRoleId
            ? { deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }
            : { allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages] }),
        },
        ...(verifiedRoleId
          ? [{ id: verifiedRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages] }]
          : []),
        {
          id: staffRoleId,
          allow: allowStaff,
        },
      ];
    case 'admin_only_post':
      return [
        {
          id: everyone,
          ...(verifiedRoleId
            ? { deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions] }
            : { allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions] }),
        },
        ...(verifiedRoleId
          ? [{ id: verifiedRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions] }]
          : []),
        { id: staffRoleId, allow: allowStaff },
      ];
    case 'gang_only':
      return [
        { id: everyone, deny: allowView },
        { id: gangRoleId, allow: allowTextPost },
        { id: staffRoleId, allow: allowStaff },
      ];
    case 'staff_only':
      return [
        { id: everyone, deny: allowView },
        { id: staffRoleId, allow: allowStaff },
      ];
    case 'bot_status':
      return [
        { id: everyone, deny: allowView },
        { id: staffRoleId, allow: allowStaff },
        ...(statusManagerRoleId
          ? [{ id: statusManagerRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] }]
          : []),
      ];
    case 'public':
    default:
      return [
        ...(verifiedRoleId
          ? [
              { id: everyone, deny: [PermissionFlagsBits.ViewChannel] },
              { id: verifiedRoleId, allow: [PermissionFlagsBits.ViewChannel] },
            ]
          : [{ id: everyone, allow: allowView }]),
        { id: staffRoleId, allow: allowStaff },
      ];
  }
}

async function ensurePanel(channel, marker, payload) {
  await upsertSingleChannelMessage({
    guild: channel.guild,
    channel,
    categoryId: channel.parentId || '',
    systemKey: `setup:${marker}`,
    payload,
    markerFooterText: marker,
  }).catch(() => {});
}

export async function setupServer(guild) {
  const state = await loadState();
  state.roles ??= {};
  state.categories ??= {};
  state.channels ??= {};
  state.webhooks ??= {};

  // 1. สร้าง/ดึงยศหลัก (Staff, Gang, Self-Roles)
  const staffRole = await ensureRole(
    guild,
    ENV.staffRoleId || state.roles.staff,
    ROLE_DEFS.staff,
  );
  const gangRole = await ensureRole(
    guild,
    ENV.gangRoleId || state.roles.gang,
    ROLE_DEFS.gang,
  );
  const botStatusManagerRole = await ensureRole(
    guild,
    state.roles.botStatusManager,
    ROLE_DEFS.botStatusManager,
  );

  state.roles.staff = staffRole.id;
  state.roles.gang = gangRole.id;
  state.roles.botStatusManager = botStatusManagerRole.id;
  state.roles.selfRoles = state.roles.selfRoles || {};

  for (const sr of ROLE_DEFS.selfRoles) {
    const role = await ensureRole(guild, state.roles.selfRoles[sr.key], {
      name: sr.roleName,
      color: sr.color,
      hoist: false,
    });
    state.roles.selfRoles[sr.key] = role.id;
  }

  const verificationEnabled = isModuleEnabled(state, 'verify');
  const verifiedRoleId = verificationEnabled ? state.roles.selfRoles.member : null;
  const customVerifyChannelId = verificationEnabled
    ? state.modules?.verify?.channelId || null
    : null;

  // 2. สร้าง/ดึง 13 หมวดหมู่และช่องต่างๆ
  const createdCategories = [];
  const createdChannels = [];

  for (const catDef of SERVER_STRUCTURE) {
    let category = state.categories[catDef.key]
      ? guild.channels.cache.get(state.categories[catDef.key])
      : null;

    if (!category) {
      category = guild.channels.cache.find(
        (c) =>
          c.type === ChannelType.GuildCategory &&
          c.name.toLowerCase() === catDef.name.toLowerCase(),
      );
    }

    const catOverwrites = buildOverwrites(
      catDef.permissions,
      guild,
      staffRole.id,
      gangRole.id,
      verifiedRoleId,
      botStatusManagerRole.id,
    );

    if (!category) {
      category = await guild.channels.create({
        name: catDef.name,
        type: ChannelType.GuildCategory,
        permissionOverwrites: catOverwrites,
        reason: 'Auto-setup server structure',
      });
      markBotCreatedChannel(guild, category, 'server_setup');
      createdCategories.push(catDef.name);
    } else {
      const catInfo = getTrackedChannelInfo(category.id);
      if (!catInfo) {
        markProtectedChannel(guild, category, 'manual');
      } else if (catInfo.source === 'bot' && !catInfo.protected) {
        if (category.name !== catDef.name) {
          await category.setName(catDef.name, 'Sync decorated category name').catch(() => {});
        }
        await category.permissionOverwrites.set(catOverwrites).catch(() => {});
      }
    }

    state.categories[catDef.key] = category.id;

    for (const chDef of catDef.channels) {
      const targetType =
        chDef.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText;

      let channel = state.channels[chDef.key]
        ? guild.channels.cache.get(state.channels[chDef.key])
        : null;

      if (!channel) {
        channel = guild.channels.cache.find(
          (c) =>
            c.parentId === category.id &&
            c.type === targetType &&
            c.name.toLowerCase() === chDef.name.toLowerCase(),
        );
      }

      const mode = chDef.staffOnly
        ? 'staff_only'
        : chDef.key === 'bot_status_panel'
          ? 'bot_status'
        : verificationEnabled &&
            (chDef.key === 'extra_roles' || channel?.id === customVerifyChannelId)
          ? 'verify'
        : chDef.readonly
          ? 'readonly'
          : catDef.permissions;
      const chOverwrites = buildOverwrites(
        mode,
        guild,
        staffRole.id,
        gangRole.id,
        verifiedRoleId,
        botStatusManagerRole.id,
      );

      if (!channel) {
        channel = await guild.channels.create({
          name: chDef.name,
          type: targetType,
          parent: category.id,
          permissionOverwrites: chOverwrites,
          reason: 'Auto-setup server structure',
        });
        markBotCreatedChannel(guild, channel, 'server_setup');
        createdChannels.push(chDef.name);
      } else {
        const chInfo = getTrackedChannelInfo(channel.id);
        if (!chInfo) {
          markProtectedChannel(guild, channel, 'manual');
        } else if (chInfo.source === 'bot' && !chInfo.protected) {
          if (!chDef.key.startsWith('stat_') && channel.name !== chDef.name) {
            await channel.setName(chDef.name, 'Sync decorated channel name').catch(() => {});
          }
          await channel.permissionOverwrites.set(chOverwrites).catch(() => {});
        }
      }

      state.channels[chDef.key] = channel.id;
    }
  }

  if (customVerifyChannelId && customVerifyChannelId !== state.channels.extra_roles) {
    const verifyChannel = await guild.channels.fetch(customVerifyChannelId).catch(() => null);
    if (verifyChannel) {
      await verifyChannel.permissionOverwrites
        .set(buildOverwrites('verify', guild, staffRole.id, gangRole.id, verifiedRoleId, botStatusManagerRole.id))
        .catch(() => {});
    }
  }

  // 3. สร้าง Webhook สำหรับแจ้งเตือนงานในห้อง webhook-แจ้งเตือนงาน
  const notifyCh = guild.channels.cache.get(state.channels.webhook_notify);
  if (notifyCh && !ENV.notifyWebhookUrl) {
    const webhooks = await notifyCh.fetchWebhooks().catch(() => null);
    let wh = webhooks?.find((w) => w.name === 'TaskNotifier');
    if (!wh) {
      wh = await notifyCh.createWebhook({
        name: 'TaskNotifier',
        reason: 'Webhook สำหรับแจ้งเตือนงาน',
      });
    }
    state.webhooks.notifyUrl = wh.url;
  } else if (ENV.notifyWebhookUrl) {
    state.webhooks.notifyUrl = ENV.notifyWebhookUrl;
  }

  const setupCfg = getModuleConfig(state, 'server_setup');
  if (setupCfg.autoSyncDefaultChannels) {
    syncDefaultModuleChannels(state, 'Auto-Setup');
  }

  await saveState(state);

  // 4. ส่ง Panel ปุ่มกดอัตโนมัติ (Self-Roles, Role Save, Ticket, Room Control)
  await postInteractivePanels(guild, state);

  return {
    state,
    createdCategories,
    createdChannels,
  };
}

export async function rebuildServer(guild) {
  // ดึงช่องล่าสุดทั้งหมดก่อนลบ แล้วกรองเฉพาะห้อง/หมวดหมู่ที่บอทสร้างเท่านั้น (ห้ามลบห้องที่เจ้าของสร้างเด็ดขาด)
  const fetched = await guild.channels.fetch().catch(() => guild.channels.cache);
  const allChannels = [...fetched.values()].filter(Boolean);

  const deletableChildren = allChannels.filter(
    (c) => c.type !== ChannelType.GuildCategory && canBotDeleteChannel(guild.id, c.id),
  );
  const deletableCategories = allChannels.filter(
    (c) => c.type === ChannelType.GuildCategory && canBotDeleteChannel(guild.id, c.id),
  );
  const protectedCount = allChannels.length - (deletableChildren.length + deletableCategories.length);

  let deletedCount = 0;
  const failedDeletes = [];

  for (const ch of [...deletableChildren, ...deletableCategories]) {
    try {
      await ch.delete('Rebuild bot-managed channels requested by Administrator');
      removeTrackedChannel(ch.id);
      deletedCount += 1;
    } catch (err) {
      failedDeletes.push({ name: ch.name, reason: err.message });
    }
  }

  // รีเซ็ตเฉพาะ ID ช่อง/หมวดหมู่ของบอทที่ถูกลบ โดยรักษาการผูกห้องของเจ้าของเดิมไว้
  const state = await loadState();
  state.categories = Object.fromEntries(
    Object.entries(state.categories || {}).filter(([, id]) => id && !canBotDeleteChannel(guild.id, id) && guild.channels.cache.has(id)),
  );
  state.channels = Object.fromEntries(
    Object.entries(state.channels || {}).filter(([, id]) => id && !canBotDeleteChannel(guild.id, id) && guild.channels.cache.has(id)),
  );
  state.webhooks = {};
  state.tickets = {};
  state.roomOwners = {};
  await saveState(state);

  const setupResult = await setupServer(guild);

  return {
    deletedCount,
    protectedCount,
    failedDeletes,
    ...setupResult,
  };
}

async function postInteractivePanels(guild, state) {
  const panels = [
    {
      channelId: getModuleChannelId(state, 'self_roles', 'self_roles'),
      marker: 'PANEL:SELF_ROLES',
      payload: () => buildSelfRolesPanel(guild, state),
    },
    {
      channelId: getModuleChannelId(state, 'role_save', 'role_save'),
      marker: 'PANEL:ROLE_SAVE',
      payload: () => buildRoleSavePanel(guild, state),
    },
    {
      channelId: getModuleChannelId(state, 'ticket', 'open_ticket'),
      marker: 'PANEL:TICKET',
      payload: () => buildTicketPanel(guild, state),
    },
    {
      channelId: getModuleChannelId(state, 'private_room', 'room_control'),
      marker: 'PANEL:ROOM_CONTROL',
      payload: () => buildRoomControlPanel(guild, state),
    },
  ];

  for (const item of panels) {
    if (!item.channelId) continue;
    const ch = guild.channels.cache.get(item.channelId);
    if (ch?.isTextBased()) {
      await ensurePanel(ch, item.marker, item.payload());
    }
  }

  // ปักหมุดแผงควบคุมเพลงถาวรไว้ในห้องเพลงของโมดูลเพลง
  await syncPinnedMusicPanel(guild).catch(() => {});
}
