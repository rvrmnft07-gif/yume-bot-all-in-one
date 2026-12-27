import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  ensureGuildBucket,
  loadModerationData,
  loadState,
  saveModerationData,
  saveState,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { updateRollingBoardAcrossScope } from '../core/singleMessage.js';
import { markBotCreatedChannel } from './channelGuard.js';

let slaTimer = null;

function getModBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    warnings: {},
    modNotes: {},
    reports: {},
    applications: {},
    shifts: { active: {}, totals: {} },
    ticketRatings: [],
  }));
}

// ==========================================
// 1. Warn System (เตือนสะสมโทษ)
// ==========================================
export async function addMemberWarning(guildId, targetMember, reason, actorTag, state) {
  const data = await loadModerationData();
  const bucket = getModBucket(data, guildId);
  const uid = targetMember.id;
  bucket.warnings[uid] ??= [];
  bucket.warnings[uid].push({
    id: `W-${Date.now().toString(36).slice(-5).toUpperCase()}`,
    reason,
    by: actorTag,
    createdAt: new Date().toISOString(),
  });
  const count = bucket.warnings[uid].length;
  await saveModerationData(data);

  const cfg = getModuleConfig(state, 'warn_system');
  let escalatedAction = null;
  if (count >= (cfg.kickThreshold || 5) && targetMember.kickable) {
    await targetMember.kick(`Auto-escalation: สะสมครบ ${count} Warn`).catch(() => {});
    escalatedAction = `เตะออกจากเซิร์ฟเวอร์อัตโนมัติ (ครบ ${count} Warn)`;
  } else if (count >= (cfg.timeoutThreshold || 3) && targetMember.moderatable) {
    const mins = cfg.timeoutMinutes || 15;
    await targetMember.timeout(mins * 60_000, `Auto-escalation: สะสมครบ ${count} Warn`).catch(() => {});
    escalatedAction = `Timeout อัตโนมัติ ${mins} นาที (ครบ ${count} Warn)`;
  }

  return { count, escalatedAction };
}

export async function handleWarnCommand(interaction) {
  const { guild, member, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'warn_system')) {
    return interaction.reply({ content: '🔴 ระบบเตือนสะสมโทษถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const targetUser = interaction.options.getUser('user', true);
  const data = await loadModerationData();
  const bucket = getModBucket(data, guild.id);

  if (sub === 'list') {
    const list = bucket.warnings[targetUser.id] || [];
    const embed = new EmbedBuilder()
      .setTitle(`⚠️ ประวัติคำเตือนของ ${targetUser.tag}`)
      .setDescription(
        list.length
          ? list.map((w, i) => `**${i + 1}.** \`${w.id}\` ${w.reason} *(โดย ${w.by})*`).join('\n')
          : 'ไม่มีประวัติคำเตือน',
      )
      .setColor(0xf59e0b)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'clear') {
    delete bucket.warnings[targetUser.id];
    await saveModerationData(data);
    return interaction.reply({ content: `🧹 ล้างประวัติคำเตือนของ **${targetUser.tag}** แล้ว`, ephemeral: true });
  }

  if (sub === 'add') {
    const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) {
      return interaction.reply({ content: '❌ ไม่พบสมาชิกคนนี้ในเซิร์ฟเวอร์', ephemeral: true });
    }
    if (guild.ownerId !== member.id && member.roles.highest.position <= targetMember.roles.highest.position) {
      return interaction.reply({ content: '❌ ไม่สามารถเตือนสมาชิกที่มียศสูงกว่าหรือเท่ากับคุณได้', ephemeral: true });
    }
    const reason = interaction.options.getString('reason', true);
    const res = await addMemberWarning(guild.id, targetMember, reason, user.tag, state);

    const modLogId = getModuleChannelId(state, 'warn_system', 'mod_logs');
    const logCh = modLogId ? guild.channels.cache.get(modLogId) : null;
    if (logCh?.isTextBased() || state?.modules?.warn_system?.categoryId) {
      await updateRollingBoardAcrossScope({
        guild,
        state,
        moduleId: 'warn_system',
        explicitChannel: logCh,
        fallbackKey: 'mod_logs',
        systemKey: 'board:warn_system',
        title: '⚠️ บันทึกการเตือนสมาชิก (Warn Log)',
        color: 0xf59e0b,
        entryText: `**${targetUser.tag}** (สะสม **${res.count}** ครั้ง) โดย ${user.tag} — ${reason}${res.escalatedAction ? ` • 🚨 ${res.escalatedAction}` : ''}`,
        footerMarker: 'BOARD:WARN_LOG',
        maxEntries: 10,
      }).catch(() => {});
    }

    return interaction.reply({
      content: `⚠️ เตือน **${targetUser.tag}** แล้ว (สะสม **${res.count}** ครั้ง)${res.escalatedAction ? `\n🚨 ${res.escalatedAction}` : ''}`,
      ephemeral: true,
    });
  }
}

// ==========================================
// 2. Mod Notes
// ==========================================
export async function handleModNoteCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'mod_notes')) {
    return interaction.reply({ content: '🔴 ระบบหมายเหตุทีมงานถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const target = interaction.options.getUser('user', true);
  const data = await loadModerationData();
  const bucket = getModBucket(data, guild.id);
  bucket.modNotes[target.id] ??= [];

  if (sub === 'add') {
    const note = interaction.options.getString('note', true).trim();
    bucket.modNotes[target.id].push({
      note,
      by: user.tag,
      createdAt: new Date().toISOString(),
    });
    await saveModerationData(data);
    return interaction.reply({ content: `🗒️ บันทึกหมายเหตุของ **${target.tag}** แล้ว`, ephemeral: true });
  }

  if (sub === 'list') {
    const notes = bucket.modNotes[target.id];
    return interaction.reply({
      content: notes.length
        ? notes.map((n, i) => `**${i + 1}.** ${n.note} *(โดย ${n.by})*`).join('\n')
        : `ℹ️ ยังไม่มีหมายเหตุสำหรับ **${target.tag}**`,
      ephemeral: true,
    });
  }

  if (sub === 'delete') {
    const idx = interaction.options.getInteger('index', true) - 1;
    if (idx < 0 || idx >= bucket.modNotes[target.id].length) {
      return interaction.reply({ content: '❌ ไม่พบลำดับหมายเหตุนี้', ephemeral: true });
    }
    bucket.modNotes[target.id].splice(idx, 1);
    await saveModerationData(data);
    return interaction.reply({ content: '🗑️ ลบหมายเหตุเรียบร้อยแล้ว', ephemeral: true });
  }
}

// ==========================================
// 3. Context Menu Report
// ==========================================
export async function handleReportContextCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'context_report')) {
    return interaction.reply({ content: '🔴 ระบบแจ้งรีพอร์ตถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const isMessage = interaction.isMessageContextMenuCommand();
  const targetId = isMessage
    ? `${interaction.targetMessage.channelId}:${interaction.targetMessage.id}:${interaction.targetMessage.author.id}`
    : `${interaction.targetUser.id}`;

  const modal = new ModalBuilder()
    .setCustomId(`report:modal:${isMessage ? 'msg' : 'user'}:${targetId}`)
    .setTitle(isMessage ? 'รายงานข้อความไม่เหมาะสม' : 'รายงานพฤติกรรมสมาชิก');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('เหตุผลในการรายงาน')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(500),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleReportModal(interaction) {
  const parts = interaction.customId.split(':'); // report:modal:msg:chId:msgId:authorId | report:modal:user:userId
  const kind = parts[2];
  const reason = interaction.fields.getTextInputValue('reason').trim();
  const state = await loadState();

  const targetUserId = kind === 'msg' ? parts[5] : parts[3];
  const channelId = kind === 'msg' ? parts[3] : null;
  const messageId = kind === 'msg' ? parts[4] : null;

  const chId = getModuleChannelId(state, 'context_report', 'staff_chat') || state.channels?.mod_logs;
  const staffCh = chId ? interaction.guild.channels.cache.get(chId) : null;
  if (!staffCh?.isTextBased()) {
    return interaction.reply({ content: '⚠️ ไม่พบห้องทีมงานสำหรับรับรีพอร์ต', ephemeral: true });
  }

  const embed = new EmbedBuilder()
    .setTitle(`🚨 รายงาน${kind === 'msg' ? 'ข้อความ' : 'สมาชิก'}ใหม่`)
    .addFields(
      { name: 'ผู้แจ้ง', value: `${interaction.user} (\`${interaction.user.id}\`)`, inline: true },
      { name: 'ผู้ถูกรายงาน', value: `<@${targetUserId}> (\`${targetUserId}\`)`, inline: true },
      ...(channelId ? [{ name: 'ห้อง', value: `<#${channelId}>`, inline: true }] : []),
      { name: 'เหตุผล', value: reason },
    )
    .setColor(0xef4444)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('report:dismiss')
      .setLabel('รับทราบ / ปิดเรื่อง')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`report:timeout:${targetUserId}`)
      .setLabel('Timeout 10 นาที')
      .setEmoji('⏳')
      .setStyle(ButtonStyle.Danger),
    ...(channelId && messageId
      ? [
          new ButtonBuilder()
            .setCustomId(`report:delmsg:${channelId}:${messageId}`)
            .setLabel('ลบข้อความ')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger),
        ]
      : []),
  );

  await staffCh.send({ embeds: [embed], components: [row] });
  return interaction.reply({ content: '✅ ส่งรายงานถึงทีมงานเรียบร้อยแล้ว ขอบคุณที่ช่วยดูแลชุมชนค่ะ', ephemeral: true });
}

export async function handleReportActionButton(interaction, action, arg1, arg2) {
  if (!interaction.member.permissions.has(PermissionFlagsBits.ModerateMessages)) {
    return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้น', ephemeral: true });
  }
  if (action === 'dismiss') {
    return interaction.update({ content: `✅ ตรวจสอบและปิดเคสโดย ${interaction.user.tag}`, components: [] });
  }
  if (action === 'timeout') {
    const m = await interaction.guild.members.fetch(arg1).catch(() => null);
    if (m?.moderatable) await m.timeout(10 * 60_000, `Reported & actioned by ${interaction.user.tag}`).catch(() => {});
    return interaction.update({ content: `⏳ Timeout <@${arg1}> 10 นาที โดย ${interaction.user.tag}`, components: [] });
  }
  if (action === 'delmsg') {
    const ch = interaction.guild.channels.cache.get(arg1);
    const msg = ch?.isTextBased() ? await ch.messages.fetch(arg2).catch(() => null) : null;
    if (msg) await msg.delete().catch(() => {});
    return interaction.update({ content: `🗑️ ลบข้อความที่ถูกรายงานแล้ว โดย ${interaction.user.tag}`, components: [] });
  }
}

// ==========================================
// 4. Ticket Categories & SLA + Rating
// ==========================================
const TICKET_CATS = {
  support: { label: 'แจ้งปัญหาทั่วไป', emoji: '🛠️', prefix: 'support' },
  order: { label: 'สั่งซื้อ / เติมบริการ', emoji: '💎', prefix: 'order' },
  report: { label: 'ร้องเรียน / แจ้งสแปม', emoji: '⚖️', prefix: 'report' },
  partner: { label: 'ติดต่อพาร์ทเนอร์', emoji: '🤝', prefix: 'partner' },
};

export function buildTicketCategoryPanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const menu = new StringSelectMenuBuilder()
    .setCustomId('ticket:cat_select')
    .setPlaceholder('เลือกหมวดหมู่ที่ต้องการเปิด Ticket...')
    .addOptions(
      Object.entries(TICKET_CATS).map(([value, meta]) => ({
        label: meta.label,
        value,
        emoji: meta.emoji,
      })),
    );

  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('🎫 ศูนย์ช่วยเหลือแยกหมวดหมู่ (Ticket Categories)')
    .setDescription('> เลือกหัวข้อที่ต้องการติดต่อจากเมนูด้านล่าง เพื่อกรอกรายละเอียดและเปิดห้องกับทีมงาน')
    .setColor(0x5865f2)
    .setFooter({ text: 'PANEL:TICKET_CATEGORIES', iconURL: guildIcon });

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] };
}

export async function handleTicketCategorySelect(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'ticket_categories')) {
    return interaction.reply({ content: '🔴 ระบบ Ticket แยกหมวดหมู่ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const catKey = interaction.values[0];
  const cat = TICKET_CATS[catKey] || TICKET_CATS.support;
  const modal = new ModalBuilder()
    .setCustomId(`ticket:cat_modal:${catKey}`)
    .setTitle(`เปิด Ticket: ${cat.label}`);
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('subject')
        .setLabel('หัวข้อเรื่อง')
        .setStyle(TextInputStyle.Short)
        .setRequired(true),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('details')
        .setLabel('รายละเอียดเพิ่มเติม')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleTicketCategoryModal(interaction) {
  const catKey = interaction.customId.split(':')[2] || 'support';
  const cat = TICKET_CATS[catKey] || TICKET_CATS.support;
  const subject = interaction.fields.getTextInputValue('subject').trim();
  const details = interaction.fields.getTextInputValue('details').trim();

  const { guild, user } = interaction;
  const state = await loadState();
  state.tickets ??= {};
  const staffRoleId = state.roles?.staff;
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
  ];
  if (staffRoleId) {
    overwrites.push({
      id: staffRoleId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages],
    });
  }

  const channel = await guild.channels.create({
    name: `${cat.emoji}・${cat.prefix}-${user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'user'}`,
    type: ChannelType.GuildText,
    parent: state.modules?.ticket_categories?.categoryId || state.modules?.ticket?.categoryId || state.categories?.ticket || null,
    permissionOverwrites: overwrites,
  });
  markBotCreatedChannel(guild, channel, 'ticket_categories');

  state.tickets[channel.id] = {
    ownerId: user.id,
    ownerTag: user.tag,
    category: catKey,
    subject,
    claimedBy: null,
    slaAlerted: false,
    createdAt: new Date().toISOString(),
  };
  await saveState(state);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:claim').setLabel('รับเคส (Claim)').setEmoji('🙋').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ticket:close').setLabel('ปิด Ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  );
  const embed = new EmbedBuilder()
    .setTitle(`${cat.emoji} ${cat.label}: ${subject}`)
    .setDescription(`> ${details}`)
    .addFields(
      { name: '👤 ผู้เปิดเคส', value: `${user}`, inline: true },
      { name: '📌 หมวดหมู่', value: cat.label, inline: true },
    )
    .setColor(0x5865f2)
    .setTimestamp();

  await channel.send({ content: staffRoleId ? `${user} <@&${staffRoleId}>` : `${user}`, embeds: [embed], components: [row] });
  return interaction.reply({ content: `✅ สร้างห้อง Ticket หมวด **${cat.label}** แล้ว: ${channel}`, ephemeral: true });
}

export async function handleTicketRatingButton(interaction, ticketChannelId, scoreStr) {
  const score = Math.max(1, Math.min(5, Number(scoreStr) || 5));
  const data = await loadModerationData();
  const bucket = getModBucket(data, interaction.guild?.id || 'global');
  bucket.ticketRatings.push({
    ticketChannelId,
    userId: interaction.user.id,
    score,
    createdAt: new Date().toISOString(),
  });
  await saveModerationData(data);
  return interaction.update({
    content: `⭐ ขอบคุณสำหรับการประเมินความพึงพอใจ **${score}/5 ดาว** ค่ะ!`,
    components: [],
  });
}

// ==========================================
// 5. Staff Application & Shift Tracker
// ==========================================
export function buildStaffApplicationPanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('apply:open')
      .setLabel('กรอกใบสมัครทีมงาน')
      .setEmoji('📝')
      .setStyle(ButtonStyle.Primary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('📝 เปิดรับสมัครทีมงาน (Staff Application)')
    .setDescription('> กดปุ่มด้านล่างเพื่อกรอกใบสมัครเข้าทีมงานของเซิร์ฟเวอร์')
    .setColor(0x6366f1)
    .setFooter({ text: 'PANEL:STAFF_APPLICATION', iconURL: guildIcon });
  return { embeds: [embed], components: [row] };
}

function buildApplicationReviewPayload(app) {
  const up = app.upvotes?.length || 0;
  const down = app.downvotes?.length || 0;
  const color = app.status === 'accepted' ? 0x22c55e : app.status === 'rejected' ? 0xef4444 : 0x6366f1;
  const embed = new EmbedBuilder()
    .setTitle(`📝 ใบสมัครทีมงาน #${app.id}`)
    .addFields(
      { name: '👤 ผู้สมัคร', value: `<@${app.userId}> (\`${app.userTag}\`)`, inline: true },
      { name: '📌 สถานะ', value: app.status === 'pending' ? '⏳ รอพิจารณา' : app.status === 'accepted' ? `✅ รับเข้าทีม (${app.reviewedBy})` : `❌ ไม่ผ่าน (${app.reviewedBy})`, inline: true },
      { name: 'อายุ / เวลาที่สะดวก', value: app.availability },
      { name: 'ประสบการณ์และเหตุผลที่อยากร่วมทีม', value: app.experience },
    )
    .setColor(color)
    .setTimestamp(new Date(app.createdAt));

  const closed = app.status !== 'pending';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`apply:up:${app.id}`).setLabel(`เห็นด้วย (${up})`).setEmoji('👍').setStyle(ButtonStyle.Success).setDisabled(closed),
    new ButtonBuilder().setCustomId(`apply:down:${app.id}`).setLabel(`ไม่เห็นด้วย (${down})`).setEmoji('👎').setStyle(ButtonStyle.Danger).setDisabled(closed),
    new ButtonBuilder().setCustomId(`apply:accept:${app.id}`).setLabel('รับเข้าทีม').setEmoji('✅').setStyle(ButtonStyle.Primary).setDisabled(closed),
    new ButtonBuilder().setCustomId(`apply:reject:${app.id}`).setLabel('ไม่ผ่าน').setEmoji('✖️').setStyle(ButtonStyle.Secondary).setDisabled(closed),
  );
  return { embeds: [embed], components: [row] };
}

export async function handleApplyCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'staff_application')) {
    return interaction.reply({ content: '🔴 ระบบใบสมัครทีมงานถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const modal = new ModalBuilder().setCustomId('apply:modal').setTitle('ใบสมัครเข้าทีมงาน');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('availability').setLabel('อายุ และช่วงเวลาที่ออนไลน์ได้').setStyle(TextInputStyle.Short).setRequired(true),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('experience').setLabel('ประสบการณ์ดูแลเซิร์ฟเวอร์ และเหตุผลที่สมัคร').setStyle(TextInputStyle.Paragraph).setRequired(true),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleApplyModal(interaction) {
  const availability = interaction.fields.getTextInputValue('availability').trim();
  const experience = interaction.fields.getTextInputValue('experience').trim();
  const state = await loadState();
  const data = await loadModerationData();
  const bucket = getModBucket(data, interaction.guild.id);
  const id = Date.now().toString(36).slice(-5).toUpperCase();
  const app = {
    id,
    userId: interaction.user.id,
    userTag: interaction.user.tag,
    availability,
    experience,
    upvotes: [],
    downvotes: [],
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  bucket.applications[id] = app;
  await saveModerationData(data);

  const chId = getModuleChannelId(state, 'staff_application', 'staff_chat') || state.channels?.mod_logs;
  const ch = (chId && interaction.guild.channels.cache.get(chId)) || interaction.channel;
  await ch.send(buildApplicationReviewPayload(app));
  return interaction.reply({ content: `✅ ส่งใบสมัคร \`#${id}\` ให้ทีมงานพิจารณาเรียบร้อยแล้ว`, ephemeral: true });
}

export async function handleApplyButton(interaction, action, appId) {
  const state = await loadState();
  if (action === 'open') return handleApplyCommand(interaction);

  if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้น', ephemeral: true });
  }
  const data = await loadModerationData();
  const bucket = getModBucket(data, interaction.guild.id);
  const app = bucket.applications[appId];
  if (!app) return interaction.reply({ content: '⚠️ ไม่พบใบสมัครนี้', ephemeral: true });

  if (action === 'up' || action === 'down') {
    const uid = interaction.user.id;
    app.upvotes = app.upvotes.filter((id) => id !== uid);
    app.downvotes = app.downvotes.filter((id) => id !== uid);
    if (action === 'up') app.upvotes.push(uid);
    else app.downvotes.push(uid);
    await saveModerationData(data);
    return interaction.update(buildApplicationReviewPayload(app));
  }

  if (action === 'accept' || action === 'reject') {
    if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้นที่ตัดสินใบสมัครได้', ephemeral: true });
    }
    app.status = action === 'accept' ? 'accepted' : 'rejected';
    app.reviewedBy = interaction.user.tag;
    await saveModerationData(data);

    if (action === 'accept' && state.roles?.staff) {
      const m = await interaction.guild.members.fetch(app.userId).catch(() => null);
      if (m) await m.roles.add(state.roles.staff).catch(() => {});
    }
    return interaction.update(buildApplicationReviewPayload(app));
  }
}

export async function handleShiftCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'staff_shift_tracker')) {
    return interaction.reply({ content: '🔴 ระบบตอกบัตรเข้าเวรทีมงานถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadModerationData();
  const bucket = getModBucket(data, guild.id);

  if (sub === 'start') {
    if (bucket.shifts.active[user.id]) {
      return interaction.reply({ content: 'ℹ️ คุณกำลังอยู่ในเวรอยู่แล้ว', ephemeral: true });
    }
    bucket.shifts.active[user.id] = Date.now();
    await saveModerationData(data);
    return interaction.reply({ content: '🟢 ตอกบัตร **เข้าเวร** เรียบร้อยแล้วค่ะ', ephemeral: true });
  }

  if (sub === 'end') {
    const started = bucket.shifts.active[user.id];
    if (!started) {
      return interaction.reply({ content: '⚠️ คุณยังไม่ได้ตอกบัตรเข้าเวร', ephemeral: true });
    }
    delete bucket.shifts.active[user.id];
    const mins = Math.max(1, Math.round((Date.now() - started) / 60_000));
    bucket.shifts.totals[user.id] = (bucket.shifts.totals[user.id] || 0) + mins;
    await saveModerationData(data);
    return interaction.reply({
      content: `🔴 ตอกบัตร **ออกเวร** แล้ว — รอบนี้ **${mins}** นาที (สะสมรวม **${bucket.shifts.totals[user.id]}** นาที)`,
      ephemeral: true,
    });
  }

  if (sub === 'stats') {
    const target = interaction.options.getUser('user') || user;
    const total = bucket.shifts.totals[target.id] || 0;
    const onShift = Boolean(bucket.shifts.active[target.id]);
    return interaction.reply({
      content: `⏱️ เวลาเข้าเวรสะสมของ **${target.tag}**: **${total}** นาที (${onShift ? '🟢 กำลังเข้าเวร' : '⚪ นอกเวลาเวร'})`,
      ephemeral: true,
    });
  }
}

export function startStaffSchedulers(client) {
  stopStaffSchedulers();
  slaTimer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const state = await loadState(guild.id);
      if (!isModuleEnabled(state, 'ticket_sla_rating')) continue;
      const cfg = getModuleConfig(state, 'ticket_sla_rating');
      const slaMs = Math.max(1, cfg.slaMinutes || 30) * 60_000;
      const staffChId = state.channels?.staff_chat || state.channels?.mod_logs;
      let changed = false;

      for (const [chId, meta] of Object.entries(state.tickets || {})) {
        if (meta.claimedBy || meta.slaAlerted) continue;
        if (Date.now() - Date.parse(meta.createdAt || '') < slaMs) continue;
        if (!guild.channels.cache.has(chId)) continue;
        const staffCh = staffChId ? guild.channels.cache.get(staffChId) : null;
        if (staffCh?.isTextBased() || state?.modules?.ticket_sla_rating?.categoryId) {
          await updateRollingBoardAcrossScope({
            guild,
            state,
            moduleId: 'ticket_sla_rating',
            explicitChannel: staffCh,
            fallbackKey: 'staff_chat',
            systemKey: 'board:ticket_sla_rating',
            title: '⏰ Ticket SLA Alert: เคสที่รอทีมงานรับดูแล',
            color: 0xf59e0b,
            entryText: `ห้อง <#${chId}> รอทีมงานรับเคสเกิน **${cfg.slaMinutes}** นาทีแล้ว`,
            footerMarker: 'BOARD:TICKET_SLA',
            maxEntries: 10,
          }).catch(() => {});
        }
        meta.slaAlerted = true;
        changed = true;
      }
      if (changed) await saveState(state, guild.id);
    }
  }, 60_000);
}

export function stopStaffSchedulers() {
  if (slaTimer) {
    clearInterval(slaTimer);
    slaTimer = null;
  }
}
