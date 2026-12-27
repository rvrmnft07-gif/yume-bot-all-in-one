import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { ROLE_DEFS } from '../../config.js';
import { getModuleConfig } from '../registry.js';

export function buildSelfRolesPanel(guild, state = {}) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const cfg = getModuleConfig(state, 'self_roles');

  const row = new ActionRowBuilder().addComponents(
    ROLE_DEFS.selfRoles.map((sr) =>
      new ButtonBuilder()
        .setCustomId(`selfrole:${sr.key}`)
        .setLabel(sr.label)
        .setEmoji(sr.emoji)
        .setStyle(ButtonStyle.Primary),
    ),
  );

  const roleList = ROLE_DEFS.selfRoles
    .map((sr) => `> ${sr.emoji} **${sr.label}** — \`${sr.roleName}\``)
    .join('\n');

  const modeHint = cfg.allowMultiple
    ? 'สามารถเลือกรับได้หลายยศพร้อมกัน'
    : 'โหมดสลับยศเดี่ยว (รับยศใหม่จะถอดยศกลุ่มอื่นให้อัตโนมัติ)';

  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle(cfg.panelTitle || '🎭 ระบบกดรับยศอัตโนมัติ (Self-Roles)')
    .setDescription(
      `กดปุ่มด้านล่างเพื่อ **รับ** หรือ **ถอด** ยศที่คุณต้องการได้ทันที\n• *${modeHint}*\n\n${roleList}`,
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x3498db)
    .setFooter({ text: 'PANEL:SELF_ROLES', iconURL: guildIcon });

  return { embeds: [embed], components: [row] };
}

export function buildVerifyPanel(guild, state = {}) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const cfg = getModuleConfig(state, 'verify');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('verify:confirm')
      .setLabel(cfg.buttonLabel || 'ยืนยันตัวตน')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
  );

  const embed = new EmbedBuilder()
    .setAuthor({ name: `Yume Network • ${guild.name}`, iconURL: guildIcon })
    .setTitle(cfg.panelTitle || '✅ ระบบยืนยันตัวตนสมาชิก (Verification)')
    .setDescription(
      '> กดปุ่มด้านล่างเพื่อยืนยันตัวตน รับยศสมาชิก และปลดล็อกการใช้งานเซิร์ฟเวอร์\n' +
        '> ช่วยป้องกันบอทและบัญชีสแปมเข้าสู่ระบบโดยอัตโนมัติ',
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x57f287)
    .setFooter({ text: 'PANEL:VERIFY', iconURL: guildIcon });

  return { embeds: [embed], components: [row] };
}

export function buildRoleSavePanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('rolesave:save')
      .setLabel('เซฟยศปัจจุบัน')
      .setEmoji('💾')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('rolesave:restore')
      .setLabel('กู้คืนยศที่เซฟไว้')
      .setEmoji('♻️')
      .setStyle(ButtonStyle.Secondary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('💾 ระบบเซฟยศ (Role Save System)')
    .setDescription(
      '> ป้องกันยศหายเมื่อหลุดหรือออกจากเซิร์ฟเวอร์\n' +
        '> กดเซฟเก็บไว้และกู้คืนได้ทุกเมื่อ (รองรับ Auto-Save ตอนออกเซิร์ฟเวอร์)',
    )
    .addFields(
      { name: '💾 เซฟยศปัจจุบัน', value: 'บันทึกยศทั้งหมดที่คุณถืออยู่ลงระบบ', inline: true },
      { name: '♻️ กู้คืนยศ', value: 'เรียกคืนยศเดิมที่เคยบันทึกไว้อัตโนมัติ', inline: true },
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x2ecc71)
    .setFooter({ text: 'PANEL:ROLE_SAVE', iconURL: guildIcon });

  return { embeds: [embed], components: [row] };
}

export function buildTicketPanel(guild, state = {}) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const cfg = getModuleConfig(state, 'ticket');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:open')
      .setLabel('เปิด Ticket')
      .setEmoji('🎫')
      .setStyle(ButtonStyle.Primary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle(cfg.panelTitle || '🎫 ศูนย์ช่วยเหลือ (Support Ticket)')
    .setDescription(
      '> หากพบปัญหา สอบถามข้อมูล หรือต้องการติดต่อทีมงาน\n' +
        '> กดปุ่ม **เปิด Ticket** ด้านล่างเพื่อสร้างห้องสนทนาส่วนตัวได้เลย',
    )
    .addFields(
      { name: '🔒 เป็นส่วนตัว', value: 'เห็นเฉพาะคุณกับทีมงานเท่านั้น', inline: true },
      { name: '🙋 ระบบรับเคส', value: 'ทีมงานกด Claim เพื่อดูแลเคสได้ทันที', inline: true },
      { name: '🗂️ บันทึกอัตโนมัติ', value: 'เก็บ Transcript Log ทุกเคสเมื่อปิด', inline: true },
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x5865f2)
    .setFooter({ text: 'PANEL:TICKET', iconURL: guildIcon });

  return { embeds: [embed], components: [row] };
}

export function buildRoomControlPanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('room:claim')
      .setLabel('รับสิทธิ์เจ้าของ')
      .setEmoji('👑')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('room:rename')
      .setLabel('เปลี่ยนชื่อห้อง')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('room:lock')
      .setLabel('ล็อกห้อง')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('room:unlock')
      .setLabel('ปลดล็อก')
      .setEmoji('🔓')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('room:limit')
      .setLabel('จำกัดคน')
      .setEmoji('👥')
      .setStyle(ButtonStyle.Secondary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('🔊 แผงควบคุมห้องส่วนตัว (Room Zone)')
    .setDescription(
      '> เข้าห้องเสียง **🎙️・Room 3 - 1 ถึง 5** ก่อนกดปุ่มด้านล่าง\n' +
        '> คนแรกที่เข้าห้องจะได้รับสิทธิ์เจ้าของห้องโดยอัตโนมัติ และรีเซ็ตเมื่อห้องว่าง',
    )
    .addFields(
      { name: '👑 รับสิทธิ์ / ✏️ เปลี่ยนชื่อ', value: 'รับช่วงต่อหรือตั้งชื่อห้องเองได้', inline: true },
      { name: '🔒 ล็อก/ปลดล็อก', value: 'ควบคุมการเข้าห้องเสียง', inline: true },
      { name: '👥 จำกัดจำนวนคน', value: 'กำหนดคนสูงสุด `0-99`', inline: true },
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x9b59b6)
    .setFooter({ text: 'PANEL:ROOM_CONTROL', iconURL: guildIcon });

  return { embeds: [embed], components: [row] };
}

export function buildInfoBannerPanel(title, description, color, footer) {
  return (guild) => {
    const guildIcon = guild.iconURL({ size: 256 }) || undefined;
    const embed = new EmbedBuilder()
      .setAuthor({ name: `Yume Network • ${guild.name}`, iconURL: guildIcon })
      .setTitle(title)
      .setDescription(description)
      .setThumbnail(guildIcon || null)
      .setColor(color)
      .setFooter({ text: footer, iconURL: guildIcon })
      .setTimestamp();
    return { embeds: [embed], components: [] };
  };
}

export function buildNitroZonePanel(guild, state = {}) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const ch = state.channels || {};
  const links = [
    ch.logo_nitro ? `• 💎 โลโก้ไนโต: <#${ch.logo_nitro}>` : null,
    ch.logo_payment ? `• 💸 แจ้งเตือนเงิน: <#${ch.logo_payment}>` : null,
    ch.logo_delivery ? `• 📦 ห้องส่งงาน: <#${ch.logo_delivery}>` : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setAuthor({ name: `Yume Network • ${guild.name}`, iconURL: guildIcon })
    .setTitle('💎 โซนแถมไนโตและส่งงาน (Nitro Zone)')
    .setDescription(
      '> ศูนย์รวมบริการโลโก้ไนโต การแจ้งเตือนชำระเงิน และการส่งมอบงาน\n\n' +
        (links.length ? `**ช่องทางที่เกี่ยวข้อง**\n${links.join('\n')}` : ''),
    )
    .setThumbnail(guildIcon || null)
    .setColor(0xa855f7)
    .setFooter({ text: 'PANEL:NITRO_ZONE', iconURL: guildIcon })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}
