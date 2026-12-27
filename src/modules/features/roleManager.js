import {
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
import { markProtectedRole } from './serverScanner.js';

const PERMISSION_GROUPS = [
  {
    id: 'server',
    label: 'เซิร์ฟเวอร์และการดูแล',
    permissions: [
      'CreateInstantInvite', 'Administrator', 'ManageChannels', 'ManageGuild',
      'ViewAuditLog', 'ManageRoles', 'ManageWebhooks', 'ManageEmojisAndStickers',
      'ManageGuildExpressions', 'CreateGuildExpressions', 'ViewGuildInsights',
      'UseApplicationCommands', 'ManageEvents', 'CreateEvents',
      'ViewCreatorMonetizationAnalytics', 'UseExternalApps', 'PinMessages', 'BypassSlowmode',
    ],
  },
  {
    id: 'members',
    label: 'สมาชิก',
    permissions: ['KickMembers', 'BanMembers', 'ModerateMembers', 'ChangeNickname', 'ManageNicknames'],
  },
  {
    id: 'text',
    label: 'ห้องข้อความ',
    permissions: [
      'AddReactions', 'ViewChannel', 'SendMessages', 'SendTTSMessages', 'ManageMessages',
      'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'MentionEveryone', 'UseExternalEmojis',
      'ManageThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'UseExternalStickers',
      'SendMessagesInThreads', 'SendPolls',
    ],
  },
  {
    id: 'voice',
    label: 'ห้องเสียง',
    permissions: [
      'PrioritySpeaker', 'Stream', 'Connect', 'Speak', 'MuteMembers', 'DeafenMembers',
      'MoveMembers', 'UseVAD', 'RequestToSpeak', 'UseEmbeddedActivities', 'UseSoundboard',
      'UseExternalSounds', 'SendVoiceMessages', 'SetVoiceChannelStatus',
    ],
  },
];

const PERMISSION_LABELS = {
  CreateInstantInvite: 'สร้างคำเชิญ', Administrator: 'ผู้ดูแลระบบ', ManageChannels: 'จัดการห้อง',
  ManageGuild: 'จัดการเซิร์ฟเวอร์', ViewAuditLog: 'ดูบันทึกการตรวจสอบ', ManageRoles: 'จัดการยศ',
  ManageWebhooks: 'จัดการ Webhook', ManageEmojisAndStickers: 'จัดการอีโมจิและสติกเกอร์',
  ManageGuildExpressions: 'จัดการสื่อของเซิร์ฟเวอร์', CreateGuildExpressions: 'สร้างสื่อของเซิร์ฟเวอร์',
  ViewGuildInsights: 'ดูข้อมูลเชิงลึกเซิร์ฟเวอร์', UseApplicationCommands: 'ใช้คำสั่งแอป',
  ManageEvents: 'จัดการกิจกรรม', CreateEvents: 'สร้างกิจกรรม',
  ViewCreatorMonetizationAnalytics: 'ดูสถิติผู้สร้าง', UseExternalApps: 'ใช้แอปภายนอก',
  PinMessages: 'ปักหมุดข้อความ', BypassSlowmode: 'ข้ามโหมดช้า', KickMembers: 'เตะสมาชิก',
  BanMembers: 'แบนสมาชิก', ModerateMembers: 'หมดเวลาสมาชิก', ChangeNickname: 'เปลี่ยนชื่อเล่นตนเอง',
  ManageNicknames: 'จัดการชื่อเล่น', AddReactions: 'เพิ่มรีแอ็กชัน', ViewChannel: 'ดูห้อง',
  SendMessages: 'ส่งข้อความ', SendTTSMessages: 'ส่งข้อความ TTS', ManageMessages: 'จัดการข้อความ',
  EmbedLinks: 'แนบลิงก์แบบฝัง', AttachFiles: 'แนบไฟล์', ReadMessageHistory: 'ดูประวัติข้อความ',
  MentionEveryone: 'แท็กทุกคนและยศ', UseExternalEmojis: 'ใช้อีโมจิภายนอก', ManageThreads: 'จัดการกระทู้',
  CreatePublicThreads: 'สร้างกระทู้สาธารณะ', CreatePrivateThreads: 'สร้างกระทู้ส่วนตัว',
  UseExternalStickers: 'ใช้สติกเกอร์ภายนอก', SendMessagesInThreads: 'ส่งข้อความในกระทู้',
  SendPolls: 'สร้างโพล', PrioritySpeaker: 'ผู้พูดสำคัญ', Stream: 'แชร์หน้าจอ', Connect: 'เชื่อมต่อเสียง',
  Speak: 'พูดในห้องเสียง', MuteMembers: 'ปิดไมค์สมาชิก', DeafenMembers: 'ปิดเสียงสมาชิก',
  MoveMembers: 'ย้ายสมาชิกในห้องเสียง', UseVAD: 'ใช้ตรวจจับเสียง', RequestToSpeak: 'ขอพูดบนเวที',
  UseEmbeddedActivities: 'ใช้กิจกรรมในเสียง', UseSoundboard: 'ใช้ Soundboard',
  UseExternalSounds: 'ใช้เสียงภายนอก', SendVoiceMessages: 'ส่งข้อความเสียง',
  SetVoiceChannelStatus: 'ตั้งสถานะห้องเสียง',
};

const roleDrafts = new Map();

function draftKey(guildId, ownerId) {
  return `${guildId}:${ownerId}`;
}

export function isGuildOwner(interaction) {
  return Boolean(interaction?.guild && interaction.user?.id && interaction.guild.ownerId === interaction.user.id);
}

export function normalizeRoleColor(value) {
  const color = String(value || '').trim();
  if (!color) return { ok: true, color: 0 };
  const normalized = color.startsWith('#') ? color.slice(1) : color;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return { ok: false, error: 'สีต้องเป็น HEX 6 หลัก เช่น #5865F2' };
  return { ok: true, color: Number.parseInt(normalized, 16) };
}

export function getPermissionGroupCoverage() {
  return PERMISSION_GROUPS.flatMap((group) => group.permissions);
}

export function getGrantablePermissionNames(permissions) {
  return Object.keys(PermissionFlagsBits).filter((name) => permissions?.has(PermissionFlagsBits[name]));
}

export function buildRolePermissions(selectedByGroup = {}, allowedNames = Object.keys(PermissionFlagsBits)) {
  const allowed = new Set(allowedNames);
  const selected = new Set(PERMISSION_GROUPS.flatMap((group) => selectedByGroup[group.id] || []));
  const invalid = [...selected].filter((name) => !allowed.has(name) || !PermissionFlagsBits[name]);
  if (invalid.length) return { ok: false, invalid };
  const names = [...selected].filter((name) => allowed.has(name));
  return { ok: true, names, permissions: names.map((name) => PermissionFlagsBits[name]) };
}

function ownerDenied(interaction) {
  return interaction.reply({
    content: '⛔ คำสั่งสร้างยศนี้ใช้ได้เฉพาะเจ้าของเซิร์ฟเวอร์เท่านั้น',
    ephemeral: true,
  });
}

async function getBotMember(guild) {
  return guild.members.me || guild.members.fetchMe();
}

function buildRoleCreateModal() {
  const nameInput = new TextInputBuilder()
    .setCustomId('name')
    .setLabel('ชื่อยศ')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(100)
    .setRequired(true);
  const colorInput = new TextInputBuilder()
    .setCustomId('color')
    .setLabel('สี HEX เช่น #5865F2 (เว้นว่างได้)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(7)
    .setRequired(false);
  return new ModalBuilder()
    .setCustomId('rolecreate:modal')
    .setTitle('สร้างยศใหม่')
    .addComponents(new ActionRowBuilder().addComponents(nameInput), new ActionRowBuilder().addComponents(colorInput));
}

export async function handleRoleCreateCommand(interaction) {
  if (!isGuildOwner(interaction)) return ownerDenied(interaction);
  if (!interaction.guild) return interaction.reply({ content: '⛔ คำสั่งนี้ใช้ได้ในเซิร์ฟเวอร์เท่านั้น', ephemeral: true });
  let botMember;
  try {
    botMember = await getBotMember(interaction.guild);
  } catch {
    return interaction.reply({ content: '⛔ ตรวจสอบสิทธิ์ของบอตไม่สำเร็จ', ephemeral: true });
  }
  if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return interaction.reply({ content: '⛔ ต้องให้บอตมีสิทธิ์ Manage Roles ก่อน', ephemeral: true });
  }
  return interaction.showModal(buildRoleCreateModal());
}

function buildPermissionPanel(guild, ownerId, draft) {
  const botPermissions = draft.botPermissions;
  const selected = draft.selected;
  const selectedNames = new Set(PERMISSION_GROUPS.flatMap((group) => selected[group.id] || []));
  const hasAdministrator = selectedNames.has('Administrator');
  const role = guild.roles.cache.get(draft.roleId);
  const embed = new EmbedBuilder()
    .setTitle(`🛠️ ตั้งค่าสิทธิ์ยศ: ${role?.name || 'ยศใหม่'}`)
    .setDescription([
      `เลือกสิทธิ์จากเมนู **${selectedNames.size} รายการที่เลือก** แล้วกดบันทึก`,
      'สิทธิ์ที่บอตไม่มีจะไม่แสดงให้เลือก',
      hasAdministrator ? '⚠️ ยศนี้เปิด Administrator ซึ่งเข้าถึงและจัดการได้เกือบทุกส่วนของเซิร์ฟเวอร์' : 'ยังไม่มีสิทธิ์ Administrator ถูกเลือก',
    ].join('\n'))
    .setColor(role?.color || 0x5865f2);

  const rows = PERMISSION_GROUPS.map((group) => {
    const available = group.permissions.filter((name) => botPermissions.has(PermissionFlagsBits[name]));
    const options = available.map((name) => ({
      label: (PERMISSION_LABELS[name] || name).slice(0, 100),
      value: name,
      default: (selected[group.id] || []).includes(name),
    }));
    const select = new StringSelectMenuBuilder()
      .setCustomId(`roleperm:select:${group.id}`)
      .setPlaceholder(`${group.label} (${(selected[group.id] || []).length} เลือก)`)
      .setMinValues(0)
      .setMaxValues(Math.max(1, options.length))
      .setDisabled(options.length === 0);
    if (options.length) select.addOptions(options);
    else select.addOptions({ label: 'บอตไม่มีสิทธิ์ในหมวดนี้', value: 'unavailable' });
    return new ActionRowBuilder().addComponents(select);
  });
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('roleperm:save')
      .setLabel('บันทึกสิทธิ์')
      .setEmoji('💾')
      .setStyle(hasAdministrator ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('roleperm:close')
      .setLabel('ปิดตัวตั้งค่า')
      .setStyle(ButtonStyle.Secondary),
  ));
  return { embeds: [embed], components: rows };
}

export async function handleRoleCreateModal(interaction) {
  if (!isGuildOwner(interaction)) return ownerDenied(interaction);
  const name = interaction.fields.getTextInputValue('name').trim();
  const colorResult = normalizeRoleColor(interaction.fields.getTextInputValue('color'));
  if (!name) return interaction.reply({ content: '⛔ กรุณาใส่ชื่อยศ', ephemeral: true });
  if (!colorResult.ok) return interaction.reply({ content: `⛔ ${colorResult.error}`, ephemeral: true });

  let botMember;
  try {
    botMember = await getBotMember(interaction.guild);
  } catch {
    return interaction.reply({ content: '⛔ ตรวจสอบสิทธิ์ของบอตไม่สำเร็จ', ephemeral: true });
  }
  if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return interaction.reply({ content: '⛔ ต้องให้บอตมีสิทธิ์ Manage Roles ก่อน', ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const role = await interaction.guild.roles.create({
      name,
      color: colorResult.color,
      permissions: [],
      reason: `Role created by server owner ${interaction.user.id}`,
    });
    markProtectedRole(interaction.guild, role, 'owner', interaction.user.id);
    const key = draftKey(interaction.guild.id, interaction.user.id);
    const botPermissions = botMember.permissions;
    const selected = Object.fromEntries(PERMISSION_GROUPS.map((group) => [group.id, []]));
    roleDrafts.set(key, { roleId: role.id, selected, botPermissions, createdAt: Date.now() });
    return interaction.editReply(buildPermissionPanel(interaction.guild, interaction.user.id, roleDrafts.get(key)));
  } catch (error) {
    return interaction.editReply(`⛔ สร้างยศไม่สำเร็จ: ${error.message}`);
  }
}

export async function handleRolePermissionInteraction(interaction, action, groupId = null) {
  if (!isGuildOwner(interaction)) return ownerDenied(interaction);
  const key = draftKey(interaction.guild.id, interaction.user.id);
  const draft = roleDrafts.get(key);
  if (!draft) return interaction.reply({ content: '⏳ ตัวตั้งค่ายศหมดอายุหรือบอตเริ่มใหม่แล้ว ให้ใช้ /role-create อีกครั้ง', ephemeral: true });
  const role = interaction.guild.roles.cache.get(draft.roleId)
    || await interaction.guild.roles.fetch(draft.roleId).catch(() => null);
  if (!role) {
    roleDrafts.delete(key);
    return interaction.reply({ content: '⛔ ไม่พบยศที่กำลังตั้งค่า กรุณาใช้ /role-create อีกครั้ง', ephemeral: true });
  }

  if (action === 'select') {
    const group = PERMISSION_GROUPS.find((item) => item.id === groupId);
    if (!group) return interaction.reply({ content: '⛔ ไม่รู้จักหมวดสิทธิ์นี้', ephemeral: true });
    const allowed = new Set(group.permissions.filter((name) => draft.botPermissions.has(PermissionFlagsBits[name])));
    draft.selected[groupId] = interaction.values.filter((name) => allowed.has(name));
    return interaction.update(buildPermissionPanel(interaction.guild, interaction.user.id, draft));
  }

  if (action === 'close') {
    roleDrafts.delete(key);
    return interaction.update({
      content: `ปิดตัวตั้งค่าแล้ว ยศ <@&${role.id}> ยังคงอยู่โดยไม่มีสิทธิ์เพิ่มเติม`,
      embeds: [],
      components: [],
    });
  }

  if (action === 'save') {
    const botMember = await getBotMember(interaction.guild).catch(() => null);
    if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ content: '⛔ บอตไม่มีสิทธิ์ Manage Roles แล้ว จึงบันทึกไม่ได้', ephemeral: true });
    }
    if (role.position >= botMember.roles.highest.position) {
      return interaction.reply({ content: '⛔ ยศบอตต้องอยู่สูงกว่ายศนี้ในลำดับ Roles', ephemeral: true });
    }
    const result = buildRolePermissions(draft.selected, getGrantablePermissionNames(botMember.permissions));
    if (!result.ok) return interaction.reply({ content: `⛔ บอตไม่มีสิทธิ์มอบสิทธิ์: ${result.invalid.join(', ')}`, ephemeral: true });
    try {
      await role.setPermissions(result.permissions, `Permissions configured by server owner ${interaction.user.id}`);
      roleDrafts.delete(key);
      return interaction.update({
        content: `✅ ตั้งค่ายศ <@&${role.id}> เรียบร้อย\nเลือกสิทธิ์ ${result.names.length} รายการ`,
        embeds: [],
        components: [],
      });
    } catch (error) {
      return interaction.reply({ content: `⛔ บันทึกสิทธิ์ไม่สำเร็จ: ${error.message}`, ephemeral: true });
    }
  }
  return interaction.reply({ content: '⛔ ไม่รู้จักคำสั่งตั้งค่ายศนี้', ephemeral: true });
}

export function clearRoleManagerDrafts() {
  roleDrafts.clear();
}
