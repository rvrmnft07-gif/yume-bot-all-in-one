import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  ensureGuildBucket,
  loadCommunityData,
  loadInviteStats,
  loadState,
  saveCommunityData,
  saveCommunityDataBuffered,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { updateRollingBoardAcrossScope } from '../core/singleMessage.js';
import { adjustWalletBalance } from './economy.js';

const xpCooldowns = new Map();
const QOTD_BANK = [
  'วันนี้มีเกมหรือเพลงอะไรที่อยากแนะนำให้เพื่อนๆ ในเซิร์ฟเวอร์ลองไหมคะ?',
  'ถ้ามีพลังวิเศษได้ 1 อย่างสำหรับทำงานหรือเล่นเกม อยากได้พลังอะไร?',
  'ฟีเจอร์ไหนในเซิร์ฟเวอร์ Discord ที่คุณชอบใช้มากที่สุด?',
  'สุดสัปดาห์นี้มีแพลนทำอะไรสนุกๆ บ้างคะ?',
  'เป้าหมายใหญ่ที่สุดที่คุณอยากทำสำเร็จภายในปีนี้คืออะไร?',
];

const TRIVIA_BANK = [
  { q: 'โปรโตคอลใดที่ใช้ส่งข้อมูลเว็บแบบเข้ารหัส?', choices: ['HTTP', 'HTTPS', 'FTP'], ans: 1 },
  { q: 'Node.js รันโค้ด JavaScript ด้วย Engine ชื่ออะไร?', choices: ['V8', 'SpiderMonkey', 'Chakra'], ans: 0 },
  { q: 'Discord เปิดตัวครั้งแรกในปี ค.ศ. ใด?', choices: ['2012', '2015', '2018'], ans: 1 },
];

let birthdayTimer = null;
let qotdTimer = null;

function getCommunityBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    xp: {},
    profiles: {},
    badges: {},
    birthdays: {},
    confessions: [],
    starboard: {},
    qotdIndex: 0,
  }));
}

export function calculateLevelFromXp(xp) {
  let level = 0;
  let remaining = Math.max(0, Number(xp) || 0);
  while (remaining >= 100 * (level + 1)) {
    remaining -= 100 * (level + 1);
    level += 1;
  }
  return { level, currentXp: remaining, neededXp: 100 * (level + 1) };
}

export async function awardUserXp(guildId, userId, amount, { buffered = false } = {}) {
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, guildId);
  const rec = bucket.xp[userId] || { totalXp: 0, messages: 0 };
  const prevLevel = calculateLevelFromXp(rec.totalXp).level;
  rec.totalXp += amount;
  rec.messages = (rec.messages || 0) + 1;
  bucket.xp[userId] = rec;

  const next = calculateLevelFromXp(rec.totalXp);
  const leveledUp = next.level > prevLevel;

  // Achievement auto-unlock check
  bucket.badges[userId] ??= [];
  const badges = new Set(bucket.badges[userId]);
  if (rec.messages >= 1) badges.add('💬 First Chat');
  if (rec.messages >= 100) badges.add('🔥 Chatter 100');
  if (next.level >= 5) badges.add('⭐ Rising Star (Lv.5)');
  if (next.level >= 10) badges.add('👑 Community Legend (Lv.10)');
  bucket.badges[userId] = [...badges];

  if (buffered) {
    saveCommunityDataBuffered(data, guildId);
  } else {
    await saveCommunityData(data, guildId);
  }
  return { totalXp: rec.totalXp, ...next, leveledUp, messages: rec.messages };
}

export async function handleMessageXp(message, preloadedState = null) {
  if (!message.guild || message.author?.bot) return null;
  const state = preloadedState || (await loadState());
  if (!isModuleEnabled(state, 'leveling_xp')) return null;
  const cfg = getModuleConfig(state, 'leveling_xp');

  const key = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  const cooldownMs = (cfg.xpCooldownSeconds || 30) * 1000;
  if (xpCooldowns.size > 1000) {
    for (const [k, ts] of xpCooldowns) {
      if (now - ts >= cooldownMs) xpCooldowns.delete(k);
    }
  }
  if (now - (xpCooldowns.get(key) || 0) < cooldownMs) return null;
  xpCooldowns.set(key, now);

  const xpGain = cfg.xpPerMessage || 15;
  const res = await awardUserXp(message.guild.id, message.author.id, xpGain, { buffered: true });
  if (res.leveledUp && cfg.announceLevelUp) {
    const chId = getModuleChannelId(state, 'leveling_xp', 'chat_general');
    const targetCh = (chId && message.guild.channels.cache.get(chId)) || message.channel;
    await updateRollingBoardAcrossScope({
      guild: message.guild,
      state,
      moduleId: 'leveling_xp',
      explicitChannel: targetCh,
      fallbackKey: 'chat_general',
      systemKey: 'board:leveling_xp',
      title: '🎉 บันทึกการอัปเลเวลล่าสุด (Level-Up Board)',
      color: 0x22c55e,
      entryText: `🎉 ${message.author} เลื่อนขั้นเป็น **Level ${res.level}** แล้ว!`,
      footerMarker: 'BOARD:LEVELING_XP',
      maxEntries: 10,
    }).catch(() => {});
  }
  return res;
}

export async function handleRankCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'leveling_xp')) {
    return interaction.reply({ content: '🔴 ระบบเลเวล & XP ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const target = interaction.options.getUser('user') || interaction.user;
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const rec = bucket.xp[target.id] || { totalXp: 0, messages: 0 };
  const lv = calculateLevelFromXp(rec.totalXp);

  const embed = new EmbedBuilder()
    .setTitle(`📊 ระดับของ ${target.username}`)
    .setThumbnail(target.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: '🏅 Level', value: `**${lv.level}**`, inline: true },
      { name: '✨ XP รวม', value: `**${rec.totalXp.toLocaleString()}**`, inline: true },
      { name: '📈 ความคืบหน้า', value: `${lv.currentXp} / ${lv.neededXp} XP`, inline: true },
    )
    .setColor(0x6366f1)
    .setTimestamp();
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

export async function handleLeaderboardCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'leveling_xp')) {
    return interaction.reply({ content: '🔴 ระบบเลเวล & XP ถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const top = Object.entries(bucket.xp)
    .map(([uid, r]) => ({ uid, xp: r?.totalXp || 0, level: calculateLevelFromXp(r?.totalXp || 0).level }))
    .sort((a, b) => b.xp - a.xp)
    .slice(0, 10);

  const embed = new EmbedBuilder()
    .setTitle('🏆 ตารางอันดับ Level & XP')
    .setDescription(
      top.length
        ? top.map((x, i) => `**${i + 1}.** <@${x.uid}> — Lv.**${x.level}** (${x.xp.toLocaleString()} XP)`).join('\n')
        : 'ยังไม่มีข้อมูล XP ในเซิร์ฟเวอร์นี้',
    )
    .setColor(0xf1c40f)
    .setTimestamp();
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

// ==========================================
// Custom Profile & Achievement Badges
// ==========================================
export async function handleProfileCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'custom_profile')) {
    return interaction.reply({ content: '🔴 ระบบโปรไฟล์สมาชิกถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'edit') {
    const modal = new ModalBuilder()
      .setCustomId('profile:edit_modal')
      .setTitle('แก้ไขการ์ดโปรไฟล์ของคุณ');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('ฉายา / ตำแหน่งสั้นๆ')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(40),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('bio')
          .setLabel('แนะนำตัว (Bio)')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(200),
      ),
    );
    return interaction.showModal(modal);
  }

  const target = interaction.options.getUser('user') || interaction.user;
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const prof = bucket.profiles[target.id] || {};
  const xpRec = bucket.xp[target.id] || { totalXp: 0 };
  const lv = calculateLevelFromXp(xpRec.totalXp);
  const badges = bucket.badges[target.id] || [];
  const invites = await loadInviteStats();
  const inviteCount = invites[interaction.guild.id]?.counts?.[target.id] || 0;

  const embed = new EmbedBuilder()
    .setTitle(`🪪 โปรไฟล์: ${target.username}${prof.title ? ` — ${prof.title}` : ''}`)
    .setDescription(prof.bio || '*ยังไม่ได้ตั้งข้อความแนะนำตัว (ใช้ `/profile edit`)*')
    .setThumbnail(target.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: '🏅 Level', value: `**${lv.level}** (${xpRec.totalXp} XP)`, inline: true },
      { name: '📨 ยอดเชิญ', value: `**${inviteCount}** คน`, inline: true },
      { name: '🎖️ เหรียญตรา', value: badges.length ? badges.join(' • ') : '`ยังไม่มี`', inline: false },
    )
    .setColor(0x8b5cf6)
    .setTimestamp();
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

export async function handleProfileEditModal(interaction) {
  const title = interaction.fields.getTextInputValue('title').trim();
  const bio = interaction.fields.getTextInputValue('bio').trim();
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  bucket.profiles[interaction.user.id] = { title, bio, updatedAt: new Date().toISOString() };
  await saveCommunityData(data);
  return interaction.reply({ content: '✅ บันทึกโปรไฟล์ของคุณเรียบร้อยแล้ว', ephemeral: true });
}

export async function handleBadgesCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'achievement_badges')) {
    return interaction.reply({ content: '🔴 ระบบเหรียญตราความสำเร็จถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const target = interaction.options.getUser('user') || interaction.user;
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const badges = bucket.badges[target.id] || [];
  return interaction.reply({
    content: badges.length
      ? `🎖️ เหรียญตราของ **${target.tag}**: ${badges.join(', ')}`
      : `ℹ️ **${target.tag}** ยังไม่มีเหรียญตราความสำเร็จ`,
    ephemeral: true,
  });
}

// ==========================================
// Birthday System
// ==========================================
export async function handleBirthdayCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'birthday_system')) {
    return interaction.reply({ content: '🔴 ระบบวันเกิดถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);

  if (sub === 'set') {
    const day = interaction.options.getInteger('day', true);
    const month = interaction.options.getInteger('month', true);
    bucket.birthdays[interaction.user.id] = { day, month, lastWishedYear: null };
    await saveCommunityData(data);
    return interaction.reply({
      content: `🎂 บันทึกวันเกิดของคุณเป็นวันที่ **${day}/${month}** เรียบร้อยแล้ว`,
      ephemeral: true,
    });
  }

  if (sub === 'list') {
    const entries = Object.entries(bucket.birthdays);
    return interaction.reply({
      content: entries.length
        ? entries.slice(0, 20).map(([uid, b]) => `• <@${uid}> — ${b.day}/${b.month}`).join('\n')
        : 'ยังไม่มีข้อมูลวันเกิดในระบบ',
      ephemeral: true,
    });
  }
}

export async function runBirthdaySweep(client) {
  const data = await loadCommunityData();
  const now = new Date();
  const todayDay = now.getDate();
  const todayMonth = now.getMonth() + 1;
  const year = now.getFullYear();

  for (const guild of client.guilds.cache.values()) {
    const state = await loadState(guild.id);
    if (!isModuleEnabled(state, 'birthday_system')) continue;
    const bucket = getCommunityBucket(data, guild.id);
    const chId = getModuleChannelId(state, 'birthday_system', 'chat_general');
    const ch = chId ? guild.channels.cache.get(chId) : null;

    let changed = false;
    for (const [uid, b] of Object.entries(bucket.birthdays)) {
      if (b.day === todayDay && b.month === todayMonth && b.lastWishedYear !== year) {
        b.lastWishedYear = year;
        changed = true;
        if (ch?.isTextBased() || state?.modules?.birthday_system?.categoryId) {
          await updateRollingBoardAcrossScope({
            guild,
            state,
            moduleId: 'birthday_system',
            explicitChannel: ch,
            fallbackKey: 'chat_general',
            systemKey: 'board:birthday_system',
            title: '🎂 สุขสันต์วันเกิดสมาชิก',
            color: 0xec4899,
            entryText: `🎂🎉 สุขสันต์วันเกิด <@${uid}>! ขอให้มีความสุขมากๆ นะคะ`,
            footerMarker: 'BOARD:BIRTHDAY',
            maxEntries: 8,
          }).catch(() => {});
        }
      }
    }
    if (changed) await saveCommunityData(data, guild.id);
  }
}

// ==========================================
// Confession Box & QOTD
// ==========================================
export function buildConfessionPanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('confess:open')
      .setLabel('ส่งข้อความลับ')
      .setEmoji('🤫')
      .setStyle(ButtonStyle.Primary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('🤫 กล่องข้อความลับ (Confession Box)')
    .setDescription('> กดปุ่มด้านล่างเพื่อส่งข้อความแบบไม่ระบุตัวตนเข้าสู่ห้อง')
    .setColor(0x9b59b6)
    .setFooter({ text: 'PANEL:CONFESSION_BOX', iconURL: guildIcon });
  return { embeds: [embed], components: [row] };
}

export async function handleConfessButton(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'confession_box')) {
    return interaction.reply({ content: '🔴 ระบบข้อความลับถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const modal = new ModalBuilder().setCustomId('confess:modal').setTitle('ส่งข้อความลับ (ไม่ระบุตัวตน)');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('content')
        .setLabel('ข้อความของคุณ')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1000),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleConfessModal(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'confession_box')) {
    return interaction.reply({ content: '🔴 ระบบข้อความลับถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const content = interaction.fields.getTextInputValue('content').trim();
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const num = bucket.confessions.length + 1;
  bucket.confessions.push({
    id: num,
    authorId: interaction.user.id,
    content,
    createdAt: new Date().toISOString(),
  });
  await saveCommunityData(data);

  const chId = getModuleChannelId(state, 'confession_box', 'chat_general');
  const ch = (chId && interaction.guild.channels.cache.get(chId)) || interaction.channel;
  const embed = new EmbedBuilder()
    .setTitle(`🤫 ข้อความลับ #${num}`)
    .setDescription(`> ${content.split('\n').join('\n> ')}`)
    .setColor(0x9b59b6)
    .setTimestamp();
  await ch.send({ embeds: [embed] });
  return interaction.reply({ content: `✅ ส่งข้อความลับ #${num} เรียบร้อยแล้ว`, ephemeral: true });
}

export async function handleQotdCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'qotd_system')) {
    return interaction.reply({ content: '🔴 ระบบคำถามประจำวันถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const customQuestion = interaction.options.getString('question');
  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, interaction.guild.id);
  const question = customQuestion || QOTD_BANK[bucket.qotdIndex % QOTD_BANK.length];
  bucket.qotdIndex = (bucket.qotdIndex || 0) + 1;
  await saveCommunityData(data);

  const chId = getModuleChannelId(state, 'qotd_system', 'chat_general');
  const ch = (chId && interaction.guild.channels.cache.get(chId)) || interaction.channel;
  const embed = new EmbedBuilder()
    .setTitle('💭 คำถามประจำวัน (QOTD)')
    .setDescription(`> **${question}**`)
    .setColor(0x14b8a6)
    .setTimestamp();
  const msg = await ch.send({ embeds: [embed] });
  await msg.startThread?.({ name: `💬 QOTD: ${question.slice(0, 60)}` }).catch(() => {});
  return interaction.reply({ content: `✅ โพสต์ QOTD ใน ${ch} แล้ว`, ephemeral: true });
}

// ==========================================
// Minigames Pack (RPS, Coinflip, Guess, Trivia)
// ==========================================
export async function handleMinigameCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'minigames_pack')) {
    return interaction.reply({ content: '🔴 ระบบมินิเกมถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const game = interaction.options.getString('game', true);

  if (game === 'rps') {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('game:rps:rock').setLabel('ค้อน').setEmoji('✊').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('game:rps:paper').setLabel('กระดาษ').setEmoji('✋').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('game:rps:scissors').setLabel('กรรไกร').setEmoji('✌️').setStyle(ButtonStyle.Primary),
    );
    return interaction.reply({ content: '🎮 **เป่ายิ้งฉุบ!** เลือกอาวุธของคุณ:', components: [row], ephemeral: true });
  }

  if (game === 'coinflip') {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('game:coin:heads').setLabel('หัว').setEmoji('🪙').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('game:coin:tails').setLabel('ก้อย').setEmoji('🦅').setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({ content: '🪙 **ทายหัว-ก้อย!** เลือกฝั่งได้เลย:', components: [row], ephemeral: true });
  }

  if (game === 'guess') {
    const secret = Math.floor(Math.random() * 5) + 1;
    const row = new ActionRowBuilder().addComponents(
      [1, 2, 3, 4, 5].map((n) =>
        new ButtonBuilder()
          .setCustomId(`game:guess:${n}:${secret}`)
          .setLabel(String(n))
          .setStyle(ButtonStyle.Primary),
      ),
    );
    return interaction.reply({ content: '🔢 **ทายตัวเลข 1–5** ลองเดาใจบอทดูค่ะ:', components: [row], ephemeral: true });
  }

  // trivia
  const qIdx = Math.floor(Math.random() * TRIVIA_BANK.length);
  const item = TRIVIA_BANK[qIdx];
  const row = new ActionRowBuilder().addComponents(
    item.choices.map((c, idx) =>
      new ButtonBuilder()
        .setCustomId(`game:trivia:${qIdx}:${idx}`)
        .setLabel(c)
        .setStyle(ButtonStyle.Primary),
    ),
  );
  return interaction.reply({ content: `🧠 **Trivia:** ${item.q}`, components: [row], ephemeral: true });
}

export async function handleMinigameButton(interaction, game, arg1, arg2) {
  const state = await loadState();
  const cfg = getModuleConfig(state, 'minigames_pack');
  const ecoOn = isModuleEnabled(state, 'economy_wallet');
  let won = false;
  let resultText = '';

  if (game === 'rps') {
    const choices = ['rock', 'paper', 'scissors'];
    const labels = { rock: '✊ ค้อน', paper: '✋ กระดาษ', scissors: '✌️ กรรไกร' };
    const bot = choices[Math.floor(Math.random() * 3)];
    if (arg1 === bot) {
      resultText = `เสมอ! คุณเลือก ${labels[arg1]} — บอทเลือก ${labels[bot]}`;
    } else if (
      (arg1 === 'rock' && bot === 'scissors') ||
      (arg1 === 'paper' && bot === 'rock') ||
      (arg1 === 'scissors' && bot === 'paper')
    ) {
      won = true;
      resultText = `🎉 คุณชนะ! คุณเลือก ${labels[arg1]} — บอทเลือก ${labels[bot]}`;
    } else {
      resultText = `😅 บอทชนะ! คุณเลือก ${labels[arg1]} — บอทเลือก ${labels[bot]}`;
    }
  } else if (game === 'coin') {
    const flip = Math.random() < 0.5 ? 'heads' : 'tails';
    won = arg1 === flip;
    resultText = won
      ? `🎉 ออก **${flip === 'heads' ? 'หัว' : 'ก้อย'}** คุณทายถูก!`
      : `😅 ออก **${flip === 'heads' ? 'หัว' : 'ก้อย'}** ลองใหม่อีกครั้งนะคะ`;
  } else if (game === 'guess') {
    won = arg1 === arg2;
    resultText = won
      ? `🎯 ถูกต้อง! เลขที่ออกคือ **${arg2}**`
      : `❌ เลขที่ออกคือ **${arg2}** (คุณเลือก ${arg1})`;
  } else if (game === 'trivia') {
    const item = TRIVIA_BANK[Number(arg1)];
    if (!item) return;
    won = Number(arg2) === item.ans;
    resultText = won
      ? `✅ เก่งมาก! คำตอบคือ **${item.choices[item.ans]}**`
      : `❌ ผิดค่ะ คำตอบที่ถูกคือ **${item.choices[item.ans]}**`;
  }

  let rewardNote = '';
  if (won && ecoOn && cfg.winCoins > 0) {
    await adjustWalletBalance(interaction.guild.id, interaction.user.id, cfg.winCoins);
    rewardNote = ` (+${cfg.winCoins} เหรียญ)`;
  }
  return interaction.update({ content: `${resultText}${rewardNote}`, components: [] });
}

// ==========================================
// Starboard
// ==========================================
export async function handleStarboardReaction(reaction) {
  if (reaction.partial) await reaction.fetch().catch(() => {});
  const message = reaction.message;
  if (!message?.guild || message.author?.bot) return;
  if (reaction.emoji?.name !== '⭐') return;

  const state = await loadState();
  if (!isModuleEnabled(state, 'starboard')) return;
  const cfg = getModuleConfig(state, 'starboard');
  const count = reaction.count || 0;
  if (count < (cfg.threshold || 3)) return;

  const chId = getModuleChannelId(state, 'starboard', 'chat_general');
  const starCh = chId ? message.guild.channels.cache.get(chId) : null;
  if (!starCh?.isTextBased() || starCh.id === message.channel.id) return;

  const data = await loadCommunityData();
  const bucket = getCommunityBucket(data, message.guild.id);
  const existingMsgId = bucket.starboard[message.id];

  const embed = new EmbedBuilder()
    .setAuthor({
      name: message.author?.tag || 'Member',
      iconURL: message.author?.displayAvatarURL?.({ size: 128 }),
    })
    .setDescription(`${message.content || '(ข้อความมีไฟล์แนบ)'}\n\n[ไปยังข้อความต้นฉบับ](${message.url})`)
    .addFields({ name: 'ห้อง', value: `${message.channel}`, inline: true })
    .setColor(0xfacc15)
    .setTimestamp(message.createdAt);

  if (existingMsgId) {
    const starMsg = await starCh.messages.fetch(existingMsgId).catch(() => null);
    if (starMsg) {
      await starMsg.edit({ content: `⭐ **${count}** | ${message.channel}`, embeds: [embed] }).catch(() => {});
      return;
    }
  }

  const sent = await starCh.send({ content: `⭐ **${count}** | ${message.channel}`, embeds: [embed] }).catch(() => null);
  if (sent) {
    bucket.starboard[message.id] = sent.id;
    await saveCommunityData(data);
  }
}

export function startCommunitySchedulers(client) {
  stopCommunitySchedulers();
  birthdayTimer = setInterval(() => {
    runBirthdaySweep(client).catch((err) => console.error('[BIRTHDAY]', err));
  }, 3_600_000);
  qotdTimer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const state = await loadState(guild.id);
      if (!isModuleEnabled(state, 'qotd_system')) continue;
      const cfg = getModuleConfig(state, 'qotd_system');
      if (!cfg.autoPostDaily) continue;
      const chId = getModuleChannelId(state, 'qotd_system', 'chat_general');
      const ch = chId ? guild.channels.cache.get(chId) : null;
      if (!ch?.isTextBased() && !state?.modules?.qotd_system?.categoryId) continue;
      const data = await loadCommunityData();
      const bucket = getCommunityBucket(data, guild.id);
      const q = QOTD_BANK[bucket.qotdIndex % QOTD_BANK.length];
      bucket.qotdIndex += 1;
      await saveCommunityData(data, guild.id);
      await updateRollingBoardAcrossScope({
        guild,
        state,
        moduleId: 'qotd_system',
        explicitChannel: ch,
        fallbackKey: 'chat_general',
        systemKey: 'board:qotd_system',
        title: '💭 คำถามประจำวัน (QOTD)',
        color: 0x14b8a6,
        entryText: `**${q}**`,
        footerMarker: 'BOARD:QOTD',
        maxEntries: 5,
      }).catch(() => {});
    }
  }, 86_400_000);
}

export function stopCommunitySchedulers() {
  if (birthdayTimer) {
    clearInterval(birthdayTimer);
    birthdayTimer = null;
  }
  if (qotdTimer) {
    clearInterval(qotdTimer);
    qotdTimer = null;
  }
}
