import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  PermissionsBitField,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { setupServer } from '../../setupServer.js';
import { updateServerStats } from '../../stats.js';
import { loadState, saveState } from '../../storage.js';

const REQUIRED_BOT_PERMISSIONS = [
  ['ViewChannel', 'ดูห้อง'],
  ['SendMessages', 'ส่งข้อความ'],
  ['ReadMessageHistory', 'อ่านข้อความย้อนหลัง'],
  ['EmbedLinks', 'ส่ง Embed'],
  ['AttachFiles', 'แนบไฟล์'],
  ['AddReactions', 'เพิ่มรีแอ็กชัน'],
  ['ManageChannels', 'สร้างและจัดการห้อง'],
  ['ManageRoles', 'สร้างและจัดการยศ'],
  ['ManageMessages', 'จัดการข้อความ'],
  ['ManageWebhooks', 'จัดการ Webhook'],
  ['ViewAuditLog', 'อ่าน Audit Log'],
  ['KickMembers', 'เตะสมาชิก'],
  ['BanMembers', 'แบนสมาชิก'],
  ['ModerateMembers', 'หมดเวลาสมาชิก'],
  ['Connect', 'เข้าห้องเสียง'],
  ['Speak', 'พูดในห้องเสียง'],
  ['MoveMembers', 'ย้ายสมาชิกในห้องเสียง'],
  ['MuteMembers', 'ปิดไมค์สมาชิก'],
  ['DeafenMembers', 'ปิดเสียงสมาชิก'],
];

const REQUIRED_PERMISSION_BITS = REQUIRED_BOT_PERMISSIONS.map(([name]) => PermissionFlagsBits[name]);
const ID_PATTERN = /^\d{17,20}$/;

export function isBotAdmin(interaction, state) {
  const id = interaction?.user?.id;
  if (!id || !interaction?.guild) return false;
  return interaction.guild.ownerId === id
    || (Array.isArray(state?.adminUserIds) && state.adminUserIds.includes(id))
    || Boolean(interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator));
}

export function getSetupPermissionReport(guild) {
  const botMember = guild?.members?.me;
  const granted = botMember?.permissions || new PermissionsBitField();
  const entries = REQUIRED_BOT_PERMISSIONS.map(([name, label]) => ({
    name,
    label,
    granted: granted.has(PermissionFlagsBits[name]),
  }));
  return {
    entries,
    missing: entries.filter((entry) => !entry.granted),
    invitePermissions: new PermissionsBitField(REQUIRED_PERMISSION_BITS).bitfield.toString(),
  };
}

function getInviteUrl(guild, clientId, permissions) {
  if (!clientId) return null;
  const query = new URLSearchParams({
    client_id: clientId,
    permissions,
    scope: 'bot applications.commands',
    guild_id: guild.id,
    disable_guild_select: 'true',
  });
  return `https://discord.com/oauth2/authorize?${query.toString()}`;
}

export function buildSetupWizardPayload(guild, state, clientId) {
  const report = getSetupPermissionReport(guild);
  const adminIds = Array.isArray(state.adminUserIds) ? state.adminUserIds.slice(0, 5) : [];
  const permissionLines = report.entries.map(({ label, granted }) => `${granted ? '✅' : '❌'} ${label}`);
  const inviteUrl = getInviteUrl(guild, clientId, report.invitePermissions);

  const embed = new EmbedBuilder()
    .setColor(report.missing.length ? 0xe67e22 : 0x57f287)
    .setTitle('🧭 ตั้งค่าบอทสำหรับเซิร์ฟเวอร์นี้')
    .setDescription([
      `สิทธิ์บอท: **${report.entries.length - report.missing.length}/${report.entries.length}** รายการพร้อมใช้งาน`,
      report.missing.length
        ? `ยังขาด **${report.missing.length}** รายการ กดปุ่มเชิญ/อัปเดตสิทธิ์ด้านล่าง แล้วตรวจอีกครั้ง`
        : 'สิทธิ์พื้นฐานครบแล้ว พร้อมเริ่มสร้างโครงสร้างเซิร์ฟเวอร์',
      '',
      permissionLines.join('\n'),
      '',
      `ผู้ดูแลที่ตั้งไว้: **${adminIds.length}/5** คน`,
      adminIds.length ? adminIds.map((id, i) => `${i + 1}. <@${id}>`).join('\n') : 'ยังไม่ได้เพิ่ม Admin ID',
      '',
      'เจ้าของเซิร์ฟเวอร์จัดการรายชื่อ Admin ID ได้ ผู้ดูแลที่เพิ่มแล้วใช้คำสั่งจัดการหลักได้',
    ].join('\n').slice(0, 4096))
    .setFooter({ text: `Guild ID: ${guild.id}` })
    .setTimestamp();

  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('setupwizard:refresh').setLabel('ตรวจสิทธิ์อีกครั้ง').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('setupwizard:admins').setLabel('ตั้ง Admin ID').setEmoji('👥').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('setupwizard:run').setLabel('เริ่มตั้งค่าเซิร์ฟเวอร์').setEmoji('🛠️').setStyle(ButtonStyle.Success).setDisabled(report.missing.length > 0),
  );
  const rows = [controls];
  if (inviteUrl && report.missing.length) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('ขอสิทธิ์บอท / อัปเดตสิทธิ์').setEmoji('🔐').setStyle(ButtonStyle.Link).setURL(inviteUrl),
    ));
  }
  return { embeds: [embed], components: rows, ephemeral: true };
}

export async function handleSetupWizardCommand(interaction) {
  if (!interaction.guild || interaction.guild.ownerId !== interaction.user.id) {
    return interaction.reply({ content: '❌ วิซาร์ดตั้งค่าและรายชื่อผู้ดูแลใช้ได้เฉพาะเจ้าของเซิร์ฟเวอร์', ephemeral: true });
  }
  const state = await loadState(interaction.guild.id);
  return interaction.reply(buildSetupWizardPayload(interaction.guild, state, interaction.client.user?.id));
}

export async function handleSetupWizardButton(interaction, action) {
  const state = await loadState(interaction.guild.id);
  if (action === 'admins') {
    if (interaction.guild.ownerId !== interaction.user.id) {
      return interaction.reply({ content: '❌ เฉพาะเจ้าของเซิร์ฟเวอร์เท่านั้นที่แก้รายชื่อ Admin ID ได้', ephemeral: true });
    }
    const modal = new ModalBuilder()
      .setCustomId('setupwizard:admins:save')
      .setTitle('กำหนดผู้ดูแลสูงสุด 5 คน');
    const input = new TextInputBuilder()
      .setCustomId('admin_ids')
      .setLabel('ใส่ User ID คั่นด้วยบรรทัดหรือจุลภาค')
      .setPlaceholder('123456789012345678\n234567890123456789')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(false)
      .setMaxLength(4000)
      .setValue((state.adminUserIds || []).join('\n'));
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  }

  if (!isBotAdmin(interaction, state)) {
    return interaction.reply({ content: '❌ ต้องเป็นเจ้าของเซิร์ฟเวอร์หรือ Admin ID ที่ตั้งไว้จึงใช้วิซาร์ดได้', ephemeral: true });
  }
  if (action === 'refresh') {
    return interaction.update(buildSetupWizardPayload(interaction.guild, state, interaction.client.user?.id));
  }
  if (action === 'run') {
    const report = getSetupPermissionReport(interaction.guild);
    if (report.missing.length) {
      return interaction.update(buildSetupWizardPayload(interaction.guild, state, interaction.client.user?.id));
    }
    await interaction.deferUpdate();
    const result = await setupServer(interaction.guild);
    await updateServerStats(interaction.guild).catch(() => {});
    await interaction.editReply(buildSetupWizardPayload(interaction.guild, await loadState(interaction.guild.id), interaction.client.user?.id));
    return interaction.followUp({
      content: `✅ ตั้งค่าเสร็จแล้ว: หมวดหมู่ใหม่ ${result.createdCategories.length} หมวด และห้องใหม่ ${result.createdChannels.length} ห้อง`,
      ephemeral: true,
    });
  }
}

export async function handleSetupWizardModal(interaction) {
  if (interaction.guild.ownerId !== interaction.user.id) {
    return interaction.reply({ content: '❌ เฉพาะเจ้าของเซิร์ฟเวอร์เท่านั้นที่แก้รายชื่อ Admin ID ได้', ephemeral: true });
  }
  const rawIds = interaction.fields.getTextInputValue('admin_ids');
  const ids = rawIds.split(/[\s,;]+/).filter(Boolean);
  if (ids.length > 5) {
    return interaction.reply({ content: '❌ ใส่ได้สูงสุด 5 User ID กรุณาลดจำนวนแล้วลองใหม่', ephemeral: true });
  }
  if (ids.some((id) => !ID_PATTERN.test(id))) {
    return interaction.reply({ content: '❌ User ID ต้องเป็นตัวเลข Discord 17–20 หลัก', ephemeral: true });
  }
  const uniqueIds = [...new Set(ids)];
  for (const id of uniqueIds) {
    const member = await interaction.guild.members.fetch(id).catch(() => null);
    if (!member) {
      return interaction.reply({ content: `❌ ไม่พบสมาชิก <@${id}> ในเซิร์ฟเวอร์นี้ จึงยังเพิ่มเป็น Admin ไม่ได้`, ephemeral: true });
    }
  }
  const state = await loadState(interaction.guild.id);
  state.adminUserIds = uniqueIds;
  await saveState(state, interaction.guild.id);
  return interaction.reply({
    content: uniqueIds.length
      ? `✅ บันทึก Admin ID ${uniqueIds.length}/5 คนแล้ว เฉพาะเซิร์ฟเวอร์นี้`
      : '✅ ล้างรายชื่อ Admin ID ของเซิร์ฟเวอร์นี้แล้ว',
    ephemeral: true,
  });
}
