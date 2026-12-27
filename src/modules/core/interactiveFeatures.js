import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import {
  getActiveGiveaways,
  getGiveawayRecord,
  getPollRecord,
  getSuggestionRecord,
  loadState,
  saveGiveawayRecord,
  savePollRecord,
  saveSuggestionRecord,
} from '../../storage.js';
import { getModuleConfig, isModuleEnabled } from '../registry.js';

const POLL_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const activeGiveawayTimers = new Map();

export function renderProgressBar(percent, width = 10) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

// ==========================================
// 1. Interactive Polls
// ==========================================
export function buildInteractivePollPayload(record, showPercentages = true) {
  const totalVotes = record.choices.reduce(
    (sum, _, idx) => sum + (record.votes?.[idx]?.length || 0),
    0,
  );

  const lines = record.choices.map((label, idx) => {
    const count = record.votes?.[idx]?.length || 0;
    const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
    const bar = renderProgressBar(pct, 10);
    const statText = showPercentages
      ? `\`[${bar}]\` **${pct}%** (${count} โหวต)`
      : `**${count}** โหวต`;
    return `${POLL_EMOJIS[idx]} **${label}**\n> ${statText}`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`🗳️ ${record.question}`)
    .setDescription(lines.join('\n\n'))
    .addFields(
      { name: '👥 ผู้โหวตรวม', value: `**${totalVotes}** เสียง`, inline: true },
      {
        name: '📌 สถานะ',
        value: record.closed ? '`ปิดโหวตแล้ว`' : '`กำลังเปิดโหวต`',
        inline: true,
      },
    )
    .setColor(record.closed ? 0x95a5a6 : 0x5865f2)
    .setFooter({ text: `สร้างโพลล์โดย ${record.authorTag}` })
    .setTimestamp(new Date(record.createdAt));

  const rows = [];
  if (!record.closed) {
    for (let i = 0; i < record.choices.length; i += 5) {
      const slice = record.choices.slice(i, i + 5);
      rows.push(
        new ActionRowBuilder().addComponents(
          slice.map((label, offset) => {
            const idx = i + offset;
            return new ButtonBuilder()
              .setCustomId(`poll:vote:${idx}`)
              .setLabel(label.slice(0, 40))
              .setEmoji(POLL_EMOJIS[idx])
              .setStyle(ButtonStyle.Primary);
          }),
        ),
      );
    }
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('poll:close')
          .setLabel('ปิดโพลล์')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  return { embeds: [embed], components: rows };
}

export async function handlePollButton(interaction, action, extra) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'poll')) {
    return interaction.reply({ content: '🔴 ระบบโพลล์โหวตถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const record = await getPollRecord(interaction.message.id);
  if (!record) {
    return interaction.reply({ content: '⚠️ ไม่พบข้อมูลโพลล์นี้ในระบบ', ephemeral: true });
  }

  const cfg = getModuleConfig(state, 'poll');

  if (action === 'close') {
    const isAdmin = interaction.member.permissions.has(PermissionFlagsBits.ManageMessages);
    if (record.authorId !== interaction.user.id && !isAdmin) {
      return interaction.reply({
        content: '❌ เฉพาะผู้สร้างโพลล์หรือทีมงานเท่านั้นที่ปิดโพลล์ได้',
        ephemeral: true,
      });
    }
    record.closed = true;
    record.closedBy = interaction.user.tag;
    record.closedAt = new Date().toISOString();
    await savePollRecord(interaction.message.id, record);
    return interaction.update(buildInteractivePollPayload(record, cfg.showPercentages));
  }

  if (action === 'vote') {
    if (record.closed) {
      return interaction.reply({ content: '🔒 โพลล์นี้ปิดรับโหวตแล้ว', ephemeral: true });
    }
    const idx = Number(extra);
    if (!Number.isInteger(idx) || idx < 0 || idx >= record.choices.length) {
      return interaction.reply({ content: '❌ ตัวเลือกไม่ถูกต้อง', ephemeral: true });
    }

    record.votes ??= {};
    let previousChoice = null;
    for (let i = 0; i < record.choices.length; i += 1) {
      const list = Array.isArray(record.votes[i]) ? record.votes[i] : [];
      if (list.includes(interaction.user.id)) {
        previousChoice = i;
        break;
      }
    }

    if (previousChoice !== null && !cfg.allowVoteChange) {
      return interaction.reply({
        content: `⚠️ โพลล์นี้ไม่อนุญาตให้เปลี่ยนคะแนนโหวต (คุณเลือกข้อ **${record.choices[previousChoice]}** ไปแล้ว)`,
        ephemeral: true,
      });
    }

    for (let i = 0; i < record.choices.length; i += 1) {
      if (Array.isArray(record.votes[i])) {
        record.votes[i] = record.votes[i].filter((uid) => uid !== interaction.user.id);
      }
    }

    if (previousChoice !== idx) {
      record.votes[idx] = [...(record.votes[idx] || []), interaction.user.id];
    }

    await savePollRecord(interaction.message.id, record);
    return interaction.update(buildInteractivePollPayload(record, cfg.showPercentages));
  }
}

// ==========================================
// 2. Interactive Suggestions
// ==========================================
const SUGGEST_STATUS_META = {
  pending: { label: '⏳ รอทีมงานพิจารณา', color: 0xf1c40f },
  approved: { label: '✅ อนุมัติแล้ว', color: 0x57f287 },
  rejected: { label: '❌ ปฏิเสธแล้ว', color: 0xed4245 },
};

export function buildSuggestionPayload(record) {
  const upCount = record.upvotes?.length || 0;
  const downCount = record.downvotes?.length || 0;
  const statusMeta = SUGGEST_STATUS_META[record.status] || SUGGEST_STATUS_META.pending;

  const fields = [
    { name: '📌 สถานะ', value: statusMeta.label, inline: true },
    { name: '👍 เห็นด้วย', value: `**${upCount}**`, inline: true },
    { name: '👎 ไม่เห็นด้วย', value: `**${downCount}**`, inline: true },
  ];

  if (record.reviewedBy) {
    fields.push({ name: '🛡️ พิจารณาโดย', value: record.reviewedBy, inline: false });
  }

  const embed = new EmbedBuilder()
    .setTitle('💡 ข้อเสนอแนะใหม่')
    .setDescription(`> ${String(record.idea || '').split('\n').join('\n> ')}`)
    .addFields(fields)
    .setColor(statusMeta.color)
    .setFooter({
      text: `เสนอโดย ${record.authorTag}`,
      iconURL: record.authorAvatar || undefined,
    })
    .setTimestamp(new Date(record.createdAt));

  const closed = record.status !== 'pending';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('suggest:up')
      .setLabel(`เห็นด้วย (${upCount})`)
      .setEmoji('👍')
      .setStyle(ButtonStyle.Success)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId('suggest:down')
      .setLabel(`ไม่เห็นด้วย (${downCount})`)
      .setEmoji('👎')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId('suggest:approve')
      .setLabel('อนุมัติ')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId('suggest:reject')
      .setLabel('ปฏิเสธ')
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(closed),
  );

  return { embeds: [embed], components: [row] };
}

export async function handleSuggestionButton(interaction, action) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'suggestion')) {
    return interaction.reply({ content: '🔴 ระบบกล่องข้อเสนอแนะถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const record = await getSuggestionRecord(interaction.message.id);
  if (!record) {
    return interaction.reply({ content: '⚠️ ไม่พบข้อมูลข้อเสนอแนะนี้ในระบบ', ephemeral: true });
  }

  if (action === 'approve' || action === 'reject') {
    const staffRoleId = state.roles?.staff;
    const isStaff =
      interaction.member.permissions.has(PermissionFlagsBits.ManageMessages) ||
      (staffRoleId && interaction.member.roles.cache.has(staffRoleId));
    if (!isStaff) {
      return interaction.reply({
        content: '❌ เฉพาะทีมงานเท่านั้นที่อนุมัติหรือปฏิเสธข้อเสนอแนะได้',
        ephemeral: true,
      });
    }
    record.status = action === 'approve' ? 'approved' : 'rejected';
    record.reviewedBy = interaction.user.tag;
    record.reviewedAt = new Date().toISOString();
    await saveSuggestionRecord(interaction.message.id, record);
    return interaction.update(buildSuggestionPayload(record));
  }

  if (action === 'up' || action === 'down') {
    if (record.status !== 'pending') {
      return interaction.reply({ content: '🔒 ข้อเสนอแนะนี้ถูกพิจารณาเรียบร้อยแล้ว', ephemeral: true });
    }
    const cfg = getModuleConfig(state, 'suggestion');
    record.upvotes = Array.isArray(record.upvotes) ? record.upvotes : [];
    record.downvotes = Array.isArray(record.downvotes) ? record.downvotes : [];

    const uid = interaction.user.id;
    const wasUp = record.upvotes.includes(uid);
    const wasDown = record.downvotes.includes(uid);

    if ((wasUp || wasDown) && !cfg.allowVoteChange) {
      return interaction.reply({ content: '⚠️ ระบบปิดการเปลี่ยนคะแนนโหวตไว้', ephemeral: true });
    }

    record.upvotes = record.upvotes.filter((id) => id !== uid);
    record.downvotes = record.downvotes.filter((id) => id !== uid);

    if (action === 'up' && !wasUp) record.upvotes.push(uid);
    if (action === 'down' && !wasDown) record.downvotes.push(uid);

    await saveSuggestionRecord(interaction.message.id, record);
    return interaction.update(buildSuggestionPayload(record));
  }
}

// ==========================================
// 3. Interactive Giveaways
// ==========================================
export function pickRandomWinners(participants = [], winnerCount = 1) {
  const pool = [...new Set(participants)];
  const winners = [];
  const target = Math.min(Math.max(1, winnerCount), pool.length);
  while (winners.length < target && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    winners.push(pool.splice(idx, 1)[0]);
  }
  return winners;
}

export function buildGiveawayPayload(record) {
  const count = record.participants?.length || 0;
  const endTs = Math.floor(new Date(record.endsAt).getTime() / 1000);
  const winnersText = record.ended
    ? record.winners?.length
      ? record.winners.map((id) => `<@${id}>`).join(', ')
      : '`ไม่มีผู้เข้าร่วม`'
    : '`กำลังเปิดรับสิทธิ์...`';

  const embed = new EmbedBuilder()
    .setTitle(`🎉 กิจกรรมแจกรางวัล: ${record.prize}`)
    .setDescription(
      record.ended
        ? `> 🏁 **กิจกรรมสิ้นสุดแล้ว!**\n> 🏆 ผู้โชคดี: ${winnersText}`
        : `> กดปุ่ม **เข้าร่วมกิจกรรม** ด้านล่างเพื่อรับสิทธิ์ลุ้นรางวัล!\n> ⏰ สิ้นสุด: <t:${endTs}:R> (<t:${endTs}:f>)`,
    )
    .addFields(
      { name: '🎁 จำนวนรางวัล', value: `**${record.winnerCount}** รางวัล`, inline: true },
      { name: '👥 ผู้เข้าร่วม', value: `**${count}** คน`, inline: true },
      { name: '👤 ผู้จัดกิจกรรม', value: `<@${record.hostId}>`, inline: true },
    )
    .setColor(record.ended ? 0x95a5a6 : 0xe91e63)
    .setFooter({ text: `Giveaway ID: ${record.messageId || 'pending'}` })
    .setTimestamp(new Date(record.endsAt));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('giveaway:join')
      .setLabel(record.ended ? `สิ้นสุดแล้ว (${count})` : `เข้าร่วมกิจกรรม (${count})`)
      .setEmoji('🎉')
      .setStyle(record.ended ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(Boolean(record.ended)),
  );

  return { embeds: [embed], components: [row] };
}

export async function finalizeGiveaway(client, messageId, forcedBy = null) {
  const record = await getGiveawayRecord(messageId);
  if (!record || record.ended) return null;

  const timer = activeGiveawayTimers.get(messageId);
  if (timer) {
    clearTimeout(timer);
    activeGiveawayTimers.delete(messageId);
  }

  record.ended = true;
  record.endedAt = new Date().toISOString();
  if (forcedBy) record.endedBy = forcedBy;
  record.winners = pickRandomWinners(record.participants || [], record.winnerCount);
  await saveGiveawayRecord(messageId, record);

  const guild = client.guilds.cache.get(record.guildId);
  const channel = guild?.channels.cache.get(record.channelId);
  if (channel?.isTextBased()) {
    const msg = await channel.messages.fetch(messageId).catch(() => null);
    if (msg) {
      await msg.edit(buildGiveawayPayload(record)).catch(() => {});
    }
  }

  return record;
}

export function scheduleGiveawayFinish(client, record) {
  if (!record || record.ended || !record.messageId) return;
  const existing = activeGiveawayTimers.get(record.messageId);
  if (existing) clearTimeout(existing);

  const msRemaining = new Date(record.endsAt).getTime() - Date.now();
  // Node setTimeout สูงสุด ~24.8 วัน (2^31 - 1 ms)
  const delay = Math.max(0, Math.min(2_000_000_000, msRemaining));
  const timer = setTimeout(() => {
    if (new Date(record.endsAt).getTime() - Date.now() > 1000) {
      scheduleGiveawayFinish(client, record);
      return;
    }
    finalizeGiveaway(client, record.messageId).catch((err) =>
      console.error('[GIVEAWAY]', err),
    );
  }, delay);
  activeGiveawayTimers.set(record.messageId, timer);
}

export async function startGiveawayScheduler(client) {
  const active = await getActiveGiveaways();
  for (const record of active) {
    scheduleGiveawayFinish(client, record);
  }
}

export function stopGiveawayScheduler() {
  for (const timer of activeGiveawayTimers.values()) {
    clearTimeout(timer);
  }
  activeGiveawayTimers.clear();
}

export async function handleGiveawayButton(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'giveaway')) {
    return interaction.reply({ content: '🔴 ระบบแจกรางวัลถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const record = await getGiveawayRecord(interaction.message.id);
  if (!record) {
    return interaction.reply({ content: '⚠️ ไม่พบข้อมูลกิจกรรมนี้ในระบบ', ephemeral: true });
  }
  if (record.ended) {
    return interaction.reply({ content: '🏁 กิจกรรมนี้สิ้นสุดแล้ว', ephemeral: true });
  }

  record.participants = Array.isArray(record.participants) ? record.participants : [];
  const uid = interaction.user.id;
  if (record.participants.includes(uid)) {
    record.participants = record.participants.filter((id) => id !== uid);
    await saveGiveawayRecord(interaction.message.id, record);
    await interaction.update(buildGiveawayPayload(record));
    return interaction.followUp({ content: '➖ ถอนตัวจากกิจกรรมแจกรางวัลนี้แล้ว', ephemeral: true });
  }

  record.participants.push(uid);
  await saveGiveawayRecord(interaction.message.id, record);
  await interaction.update(buildGiveawayPayload(record));
  return interaction.followUp({
    content: `🎉 ลงทะเบียนร่วมลุ้น **${record.prize}** เรียบร้อยแล้ว!`,
    ephemeral: true,
  });
}
