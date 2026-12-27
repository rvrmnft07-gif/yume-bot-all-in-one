import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import {
  ensureGuildBucket,
  loadEconomyData,
  loadGangData,
  loadState,
  saveEconomyData,
  saveGangData,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { markBotCreatedChannel } from './channelGuard.js';

function getGangBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    gangs: {},
    memberGang: {},
    parties: {},
  }));
}

export async function handleGangCommand(interaction) {
  const { guild, member, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'gang_manager')) {
    return interaction.reply({ content: '🔴 ระบบจัดการแก๊งถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  const cfg = getModuleConfig(state, 'gang_manager');
  const data = await loadGangData();
  const bucket = getGangBucket(data, guild.id);

  if (sub === 'create') {
    if (bucket.memberGang[user.id]) {
      return interaction.reply({ content: '⚠️ คุณอยู่ในแก๊งอื่นอยู่แล้ว กรุณาออกจากแก๊งเดิมก่อน', ephemeral: true });
    }
    const rawName = interaction.options.getString('name', true).trim().slice(0, 30);
    const gangId = rawName.toLowerCase().replace(/[^a-z0-9ก-๙_-]/gi, '').slice(0, 20) || `g-${Date.now().toString(36).slice(-4)}`;
    if (bucket.gangs[gangId]) {
      return interaction.reply({ content: '❌ มีชื่อแก๊งนี้อยู่แล้ว', ephemeral: true });
    }

    const gang = {
      id: gangId,
      name: rawName,
      leaderId: user.id,
      members: [user.id],
      bankPoints: 0,
      textChannelId: null,
      voiceChannelId: null,
      createdAt: new Date().toISOString(),
    };
    bucket.gangs[gangId] = gang;
    bucket.memberGang[user.id] = gangId;
    await saveGangData(data);

    if (state.roles?.gang) {
      await member.roles.add(state.roles.gang).catch(() => {});
    }

    return interaction.reply({
      content: `🔥 สร้างแก๊ง **${gang.name}** (\`${gang.id}\`) เรียบร้อยแล้ว! ใช้ \`/gang room\` เพื่อสร้างห้องส่วนตัวประจำแก๊งได้`,
      ephemeral: true,
    });
  }

  if (sub === 'invite') {
    const gangId = bucket.memberGang[user.id];
    const gang = gangId ? bucket.gangs[gangId] : null;
    if (!gang || gang.leaderId !== user.id) {
      return interaction.reply({ content: '❌ เฉพาะหัวหน้าแก๊งเท่านั้นที่เชิญสมาชิกได้', ephemeral: true });
    }
    if (gang.members.length >= (cfg.maxMembersPerGang || 20)) {
      return interaction.reply({ content: '⚠️ แก๊งของคุณมีสมาชิกเต็มโควตาแล้ว', ephemeral: true });
    }
    const target = interaction.options.getUser('user', true);
    if (bucket.memberGang[target.id]) {
      return interaction.reply({ content: '⚠️ สมาชิกคนนี้มีแก๊งอยู่แล้ว', ephemeral: true });
    }

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`gang:accept:${gang.id}:${target.id}`)
        .setLabel('เข้าร่วมแก๊ง')
        .setEmoji('🔥')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`gang:decline:${gang.id}:${target.id}`)
        .setLabel('ปฏิเสธ')
        .setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({
      content: `${target} คุณได้รับคำเชิญเข้าแก๊ง **${gang.name}** จาก ${user}!`,
      components: [row],
    });
  }

  if (sub === 'kick') {
    const gangId = bucket.memberGang[user.id];
    const gang = gangId ? bucket.gangs[gangId] : null;
    if (!gang || gang.leaderId !== user.id) {
      return interaction.reply({ content: '❌ เฉพาะหัวหน้าแก๊งเท่านั้น', ephemeral: true });
    }
    const target = interaction.options.getUser('user', true);
    if (target.id === user.id || !gang.members.includes(target.id)) {
      return interaction.reply({ content: '❌ ไม่พบสมาชิกคนนี้ในแก๊งของคุณ', ephemeral: true });
    }
    gang.members = gang.members.filter((id) => id !== target.id);
    delete bucket.memberGang[target.id];
    await saveGangData(data);
    return interaction.reply({ content: `👢 ถอด ${target} ออกจากแก๊ง **${gang.name}** แล้ว`, ephemeral: true });
  }

  if (sub === 'leave') {
    const gangId = bucket.memberGang[user.id];
    const gang = gangId ? bucket.gangs[gangId] : null;
    if (!gang) return interaction.reply({ content: 'ℹ️ คุณไม่ได้สังกัดแก๊งใด', ephemeral: true });
    if (gang.leaderId === user.id) {
      delete bucket.gangs[gangId];
      for (const mid of gang.members) delete bucket.memberGang[mid];
      await saveGangData(data);
      return interaction.reply({ content: `🔥 ยุบแก๊ง **${gang.name}** เรียบร้อยแล้ว`, ephemeral: true });
    }
    gang.members = gang.members.filter((id) => id !== user.id);
    delete bucket.memberGang[user.id];
    await saveGangData(data);
    return interaction.reply({ content: `👋 ออกจากแก๊ง **${gang.name}** แล้ว`, ephemeral: true });
  }

  if (sub === 'info') {
    const nameQuery = interaction.options.getString('name')?.toLowerCase();
    const gang = nameQuery
      ? Object.values(bucket.gangs).find((g) => g.name.toLowerCase() === nameQuery || g.id === nameQuery)
      : bucket.gangs[bucket.memberGang[user.id]];
    if (!gang) {
      return interaction.reply({ content: '❌ ไม่พบข้อมูลแก๊ง', ephemeral: true });
    }
    const embed = new EmbedBuilder()
      .setTitle(`🔥 แก๊ง: ${gang.name}`)
      .addFields(
        { name: '👑 หัวหน้า', value: `<@${gang.leaderId}>`, inline: true },
        { name: '👥 สมาชิก', value: `**${gang.members.length}** คน`, inline: true },
        { name: '🏦 คลังแต้มแก๊ง', value: `**${gang.bankPoints.toLocaleString()}**`, inline: true },
        { name: 'รายชื่อสมาชิก', value: gang.members.map((id) => `<@${id}>`).join(', ').slice(0, 1024) },
      )
      .setColor(0x9b59b6)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'deposit') {
    if (!isModuleEnabled(state, 'gang_bank_points')) {
      return interaction.reply({ content: '🔴 ระบบคลังแต้มแก๊งถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const gangId = bucket.memberGang[user.id];
    const gang = gangId ? bucket.gangs[gangId] : null;
    if (!gang) return interaction.reply({ content: '❌ คุณยังไม่มีแก๊ง', ephemeral: true });
    const amount = interaction.options.getInteger('amount', true);

    const eco = await loadEconomyData();
    const ecoBucket = ensureGuildBucket(eco, guild.id, () => ({ wallets: {} }));
    const bal = Number(ecoBucket.wallets[user.id] || 0);
    if (bal < amount) {
      return interaction.reply({ content: `❌ ยอดเงินไม่พอ (มี ${bal})`, ephemeral: true });
    }
    ecoBucket.wallets[user.id] = bal - amount;
    await saveEconomyData(eco);

    gang.bankPoints += amount;
    await saveGangData(data);
    return interaction.reply({
      content: `🏦 ฝาก **${amount.toLocaleString()}** เข้าคลังแก๊ง **${gang.name}** แล้ว (รวม ${gang.bankPoints.toLocaleString()})`,
      ephemeral: true,
    });
  }

  if (sub === 'leaderboard') {
    if (!isModuleEnabled(state, 'gang_bank_points')) {
      return interaction.reply({ content: '🔴 ระบบคลังแต้มแก๊งถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const top = Object.values(bucket.gangs)
      .sort((a, b) => (b.bankPoints || 0) - (a.bankPoints || 0))
      .slice(0, 10);
    const embed = new EmbedBuilder()
      .setTitle('🏆 อันดับแก๊งยอดเยี่ยม')
      .setDescription(
        top.length
          ? top.map((g, i) => `**${i + 1}. ${g.name}** — 🏦 ${g.bankPoints.toLocaleString()} แต้ม (${g.members.length} คน)`).join('\n')
          : 'ยังไม่มีแก๊งในเซิร์ฟเวอร์นี้',
      )
      .setColor(0x9b59b6)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'room') {
    if (!isModuleEnabled(state, 'gang_private_channels')) {
      return interaction.reply({ content: '🔴 ระบบห้องส่วนตัวแก๊งถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const gangId = bucket.memberGang[user.id];
    const gang = gangId ? bucket.gangs[gangId] : null;
    if (!gang || gang.leaderId !== user.id) {
      return interaction.reply({ content: '❌ เฉพาะหัวหน้าแก๊งเท่านั้นที่สร้างห้องแก๊งได้', ephemeral: true });
    }
    if (gang.textChannelId && guild.channels.cache.has(gang.textChannelId)) {
      return interaction.reply({ content: `ℹ️ แก๊งของคุณมีห้องอยู่แล้ว: <#${gang.textChannelId}>`, ephemeral: true });
    }

    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      ...gang.members.map((mid) => ({
        id: mid,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.Connect,
          PermissionFlagsBits.Speak,
        ],
      })),
    ];
    if (state.roles?.staff) {
      overwrites.push({
        id: state.roles.staff,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels],
      });
    }

    const parent = state.modules?.gang_private_channels?.categoryId || state.categories?.gang_zone || null;
    const textCh = await guild.channels.create({
      name: `🔥・${gang.id}`,
      type: ChannelType.GuildText,
      parent,
      permissionOverwrites: overwrites,
    });
    markBotCreatedChannel(guild, textCh, 'gang_private_channels');
    const voiceCh = await guild.channels.create({
      name: `🔊・${gang.name}`,
      type: ChannelType.GuildVoice,
      parent,
      permissionOverwrites: overwrites,
    });
    markBotCreatedChannel(guild, voiceCh, 'gang_private_channels');

    gang.textChannelId = textCh.id;
    gang.voiceChannelId = voiceCh.id;
    await saveGangData(data);
    return interaction.reply({
      content: `✅ สร้างห้องส่วนตัวประจำแก๊ง **${gang.name}** แล้ว: ${textCh} และ ${voiceCh}`,
      ephemeral: true,
    });
  }
}

export async function handleGangButton(interaction, action, gangId, targetUserId) {
  if (interaction.user.id !== targetUserId) {
    return interaction.reply({ content: '❌ ปุ่มนี้สำหรับผู้ถูกเชิญเท่านั้น', ephemeral: true });
  }
  if (action === 'decline') {
    return interaction.update({ content: '❌ ปฏิเสธคำเชิญเข้าแก๊งแล้ว', components: [] });
  }
  if (action === 'accept') {
    const state = await loadState();
    const data = await loadGangData();
    const bucket = getGangBucket(data, interaction.guild.id);
    const gang = bucket.gangs[gangId];
    if (!gang) return interaction.update({ content: '⚠️ แก๊งนี้ไม่มีอยู่แล้ว', components: [] });
    if (bucket.memberGang[interaction.user.id]) {
      return interaction.reply({ content: '⚠️ คุณสังกัดแก๊งอื่นอยู่แล้ว', ephemeral: true });
    }
    gang.members.push(interaction.user.id);
    bucket.memberGang[interaction.user.id] = gangId;
    await saveGangData(data);

    if (state.roles?.gang) {
      await interaction.member.roles.add(state.roles.gang).catch(() => {});
    }
    return interaction.update({ content: `🔥 ${interaction.user} เข้าร่วมแก๊ง **${gang.name}** เรียบร้อยแล้ว!`, components: [] });
  }
}

// ==========================================
// LFG Party Finder
// ==========================================
function buildPartyPayload(party) {
  const membersText = party.members.length
    ? party.members.map((id, i) => `${i + 1}. <@${id}>`).join('\n')
    : 'ยังไม่มีผู้เข้าร่วม';
  const embed = new EmbedBuilder()
    .setTitle(`🎮 หาตี้: ${party.game} (${party.members.length}/${party.maxSlots})`)
    .setDescription(party.note ? `> ${party.note}` : 'กดปุ่มด้านล่างเพื่อเข้าร่วมหรือออกจากปาร์ตี้')
    .addFields(
      { name: '👑 หัวตี้', value: `<@${party.hostId}>`, inline: true },
      { name: '📌 สถานะ', value: party.closed ? '`ปิดรับแล้ว`' : '`กำลังเปิดรับ`', inline: true },
      { name: '👥 สมาชิกในตี้', value: membersText, inline: false },
    )
    .setColor(party.closed ? 0x95a5a6 : 0x22c55e)
    .setTimestamp(new Date(party.createdAt));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`lfg:join:${party.id}`)
      .setLabel('เข้าร่วมตี้')
      .setEmoji('🎮')
      .setStyle(ButtonStyle.Success)
      .setDisabled(party.closed || party.members.length >= party.maxSlots),
    new ButtonBuilder()
      .setCustomId(`lfg:leave:${party.id}`)
      .setLabel('ออกจากตี้')
      .setEmoji('🚪')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(party.closed),
    new ButtonBuilder()
      .setCustomId(`lfg:close:${party.id}`)
      .setLabel('ปิดตี้')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(party.closed),
  );
  return { embeds: [embed], components: [row] };
}

export async function handlePartyCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'lfg_party_finder')) {
    return interaction.reply({ content: '🔴 ระบบหาตี้เล่นเกมถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const game = interaction.options.getString('game', true);
  const maxSlots = interaction.options.getInteger('slots') || 5;
  const note = interaction.options.getString('note') || '';

  const data = await loadGangData();
  const bucket = getGangBucket(data, interaction.guild.id);
  const party = {
    id: Date.now().toString(36).slice(-6),
    game,
    maxSlots,
    note,
    hostId: interaction.user.id,
    members: [interaction.user.id],
    closed: false,
    createdAt: new Date().toISOString(),
  };
  bucket.parties[party.id] = party;
  await saveGangData(data);

  const chId = getModuleChannelId(state, 'lfg_party_finder', 'chat_general');
  const ch = (chId && interaction.guild.channels.cache.get(chId)) || interaction.channel;
  await ch.send(buildPartyPayload(party));
  return interaction.reply({ content: `✅ ประกาศหาตี้ **${game}** ใน ${ch} แล้ว`, ephemeral: true });
}

export async function handlePartyButton(interaction, action, partyId) {
  const data = await loadGangData();
  const bucket = getGangBucket(data, interaction.guild.id);
  const party = bucket.parties[partyId];
  if (!party) return interaction.reply({ content: '⚠️ ไม่พบข้อมูลปาร์ตี้นี้', ephemeral: true });

  if (action === 'close') {
    if (interaction.user.id !== party.hostId && !interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      return interaction.reply({ content: '❌ เฉพาะหัวตี้หรือทีมงานเท่านั้น', ephemeral: true });
    }
    party.closed = true;
    await saveGangData(data);
    return interaction.update(buildPartyPayload(party));
  }

  if (action === 'join') {
    if (party.members.includes(interaction.user.id)) {
      return interaction.reply({ content: 'ℹ️ คุณอยู่ในตี้นี้แล้ว', ephemeral: true });
    }
    if (party.members.length >= party.maxSlots) {
      return interaction.reply({ content: '⚠️ ปาร์ตี้เต็มแล้ว', ephemeral: true });
    }
    party.members.push(interaction.user.id);
    await saveGangData(data);
    return interaction.update(buildPartyPayload(party));
  }

  if (action === 'leave') {
    party.members = party.members.filter((id) => id !== interaction.user.id);
    await saveGangData(data);
    return interaction.update(buildPartyPayload(party));
  }
}
