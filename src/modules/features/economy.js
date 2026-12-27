import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  ensureGuildBucket,
  loadEconomyData,
  loadState,
  saveEconomyData,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { updateRollingBoardAcrossScope } from '../core/singleMessage.js';

function getEconomyBucket(root, guildId) {
  return ensureGuildBucket(root, guildId, () => ({
    wallets: {},
    streaks: {},
    shopItems: [],
    inventories: {},
    orders: {},
    orderSeq: 0,
    vouches: [],
    proofs: {},
    rewardedReferrals: {},
  }));
}

export async function getWalletBalance(guildId, userId) {
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guildId);
  return Number(bucket.wallets[userId] || 0);
}

export async function adjustWalletBalance(guildId, userId, delta) {
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guildId);
  const next = Math.max(0, Number(bucket.wallets[userId] || 0) + Number(delta || 0));
  bucket.wallets[userId] = next;
  await saveEconomyData(data);
  return next;
}

export async function transferWalletBalance(guildId, fromId, toId, amount) {
  const cleanAmount = Math.floor(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    return { ok: false, error: 'จำนวนเงินต้องมากกว่า 0' };
  }
  if (fromId === toId) {
    return { ok: false, error: 'ไม่สามารถโอนให้ตัวเองได้' };
  }
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guildId);
  const senderBal = Number(bucket.wallets[fromId] || 0);
  if (senderBal < cleanAmount) {
    return { ok: false, error: `ยอดเงินคงเหลือไม่พอ (มี ${senderBal})` };
  }
  bucket.wallets[fromId] = senderBal - cleanAmount;
  bucket.wallets[toId] = Number(bucket.wallets[toId] || 0) + cleanAmount;
  await saveEconomyData(data);
  return {
    ok: true,
    fromBalance: bucket.wallets[fromId],
    toBalance: bucket.wallets[toId],
  };
}

export async function claimDailyReward(guildId, userId, cfg) {
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guildId);
  const rec = bucket.streaks[userId] || { count: 0, lastClaimAt: 0 };
  const now = Date.now();
  const elapsed = now - (rec.lastClaimAt || 0);
  const oneDay = 86_400_000;

  if (elapsed < oneDay) {
    const nextTs = Math.floor((rec.lastClaimAt + oneDay) / 1000);
    return { ok: false, nextTs };
  }

  const nextStreak = elapsed <= oneDay * 2 ? (rec.count || 0) + 1 : 1;
  const bonus = Math.min(cfg.maxStreakBonus, (nextStreak - 1) * cfg.streakBonusPerDay);
  const reward = cfg.baseAmount + bonus;

  bucket.streaks[userId] = { count: nextStreak, lastClaimAt: now };
  bucket.wallets[userId] = Number(bucket.wallets[userId] || 0) + reward;
  await saveEconomyData(data);

  return {
    ok: true,
    reward,
    streak: nextStreak,
    bonus,
    balance: bucket.wallets[userId],
  };
}

export async function handleEconomyCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'economy_wallet')) {
    return interaction.reply({ content: '🔴 ระบบกระเป๋าเงินถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const cfg = getModuleConfig(state, 'economy_wallet');
  const currency = cfg.currencySymbol || '🪙';
  const sub = interaction.options.getSubcommand();

  if (sub === 'balance') {
    const target = interaction.options.getUser('user') || user;
    const bal = await getWalletBalance(guild.id, target.id);
    return interaction.reply({
      content: `${currency} ยอดเงินของ **${target.tag}**: **${bal.toLocaleString()}** ${cfg.currencyName}`,
      ephemeral: true,
    });
  }

  if (sub === 'pay') {
    const target = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const res = await transferWalletBalance(guild.id, user.id, target.id, amount);
    if (!res.ok) return interaction.reply({ content: `❌ ${res.error}`, ephemeral: true });
    return interaction.reply({
      content: `💸 โอน **${amount.toLocaleString()}** ${cfg.currencyName} ให้ ${target} เรียบร้อยแล้ว (คงเหลือ ${res.fromBalance.toLocaleString()})`,
      ephemeral: true,
    });
  }

  if (sub === 'grant') {
    if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้น', ephemeral: true });
    }
    const target = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const next = await adjustWalletBalance(guild.id, target.id, amount);
    return interaction.reply({
      content: `✅ ปรับยอดเงินของ ${target} (${amount >= 0 ? `+${amount}` : amount}) → คงเหลือ **${next.toLocaleString()}** ${cfg.currencyName}`,
      ephemeral: true,
    });
  }

  if (sub === 'top') {
    const data = await loadEconomyData();
    const bucket = getEconomyBucket(data, guild.id);
    const top = Object.entries(bucket.wallets)
      .map(([uid, bal]) => ({ uid, bal: Number(bal) || 0 }))
      .filter((x) => x.bal > 0)
      .sort((a, b) => b.bal - a.bal)
      .slice(0, 10);

    const embed = new EmbedBuilder()
      .setTitle(`🏆 อันดับผู้มั่งคั่ง (${cfg.currencyName})`)
      .setDescription(
        top.length
          ? top.map((x, i) => `**${i + 1}.** <@${x.uid}> — ${currency} **${x.bal.toLocaleString()}**`).join('\n')
          : 'ยังไม่มีข้อมูลยอดเงินในเซิร์ฟเวอร์นี้',
      )
      .setColor(0xf1c40f)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }
}

export async function handleDailyCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'daily_streak')) {
    return interaction.reply({ content: '🔴 ระบบเช็กอินรายวันถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const cfg = getModuleConfig(state, 'daily_streak');
  const ecoCfg = getModuleConfig(state, 'economy_wallet');
  const res = await claimDailyReward(interaction.guild.id, interaction.user.id, cfg);
  if (!res.ok) {
    return interaction.reply({
      content: `⏳ คุณรับรางวัลรายวันไปแล้ว สามารถรับได้อีกครั้ง <t:${res.nextTs}:R>`,
      ephemeral: true,
    });
  }

  return interaction.reply({
    content: `🎁 เช็กอินสำเร็จ! รับ **+${res.reward}** ${ecoCfg.currencyName} (Streak **${res.streak}** วัน • โบนัส +${res.bonus}) — ยอดรวม: **${res.balance.toLocaleString()}**`,
    ephemeral: true,
  });
}

// ==========================================
// Shop Store
// ==========================================
export async function handleShopCommand(interaction) {
  const { guild, member } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'shop_store')) {
    return interaction.reply({ content: '🔴 ระบบร้านค้าถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  const ecoCfg = getModuleConfig(state, 'economy_wallet');
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guild.id);

  if (sub === 'list') {
    const lines = bucket.shopItems.length
      ? bucket.shopItems.map(
          (item) =>
            `• \`${item.id}\` **${item.name}** — ${ecoCfg.currencySymbol} **${item.price.toLocaleString()}**${item.roleId ? ` (รับยศ <@&${item.roleId}>)` : ''}${item.description ? `\n  > ${item.description}` : ''}`,
        )
      : ['ยังไม่มีสินค้าในร้านค้า (แอดมินเพิ่มได้ด้วย `/shop add`)'];
    const embed = new EmbedBuilder()
      .setTitle('🛒 ร้านค้าประจำเซิร์ฟเวอร์')
      .setDescription(lines.join('\n'))
      .setColor(0x2ecc71)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'add') {
    if (!member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้น', ephemeral: true });
    }
    const name = interaction.options.getString('name', true).trim();
    const price = interaction.options.getInteger('price', true);
    const role = interaction.options.getRole('role');
    const description = interaction.options.getString('description') || '';
    const item = {
      id: `item-${Date.now().toString(36).slice(-5)}`,
      name,
      price,
      roleId: role?.id || null,
      description,
      createdAt: new Date().toISOString(),
    };
    bucket.shopItems.push(item);
    await saveEconomyData(data);
    return interaction.reply({
      content: `✅ เพิ่มสินค้า **${item.name}** (\`${item.id}\`) ราคา **${price}** แล้ว`,
      ephemeral: true,
    });
  }

  if (sub === 'remove') {
    if (!member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้น', ephemeral: true });
    }
    const itemId = interaction.options.getString('item_id', true).trim();
    const before = bucket.shopItems.length;
    bucket.shopItems = bucket.shopItems.filter((i) => i.id !== itemId);
    if (bucket.shopItems.length === before) {
      return interaction.reply({ content: '❌ ไม่พบรหัสสินค้านี้', ephemeral: true });
    }
    await saveEconomyData(data);
    return interaction.reply({ content: `🗑️ ลบสินค้า \`${itemId}\` เรียบร้อยแล้ว`, ephemeral: true });
  }

  if (sub === 'buy') {
    const itemId = interaction.options.getString('item_id', true).trim();
    const item = bucket.shopItems.find((i) => i.id === itemId);
    if (!item) {
      return interaction.reply({ content: '❌ ไม่พบรหัสสินค้านี้', ephemeral: true });
    }
    const bal = Number(bucket.wallets[member.id] || 0);
    if (bal < item.price) {
      return interaction.reply({
        content: `❌ ยอดเงินไม่พอ (ต้องใช้ ${item.price} แต่มี ${bal})`,
        ephemeral: true,
      });
    }
    bucket.wallets[member.id] = bal - item.price;
    bucket.inventories[member.id] ??= [];
    bucket.inventories[member.id].push({
      itemId: item.id,
      name: item.name,
      boughtAt: new Date().toISOString(),
    });
    await saveEconomyData(data);

    let roleNote = '';
    if (item.roleId) {
      await member.roles.add(item.roleId).catch(() => {
        roleNote = ' *(ไม่สามารถมอบยศอัตโนมัติได้ กรุณาเช็กอันดับยศบอท)*';
      });
    }

    return interaction.reply({
      content: `🛍️ ซื้อ **${item.name}** สำเร็จแล้ว! ยอดคงเหลือ **${bucket.wallets[member.id].toLocaleString()}**${roleNote}`,
      ephemeral: true,
    });
  }
}

// ==========================================
// Proof Exchange (กิจกรรมแลกยศ / ส่งหลักฐาน)
// ==========================================
export function buildProofExchangePanel(guild) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('exchange:open')
      .setLabel('ส่งหลักฐานแลกยศ')
      .setEmoji('📸')
      .setStyle(ButtonStyle.Primary),
  );
  const embed = new EmbedBuilder()
    .setAuthor({ name: guild.name, iconURL: guildIcon })
    .setTitle('📸 ระบบส่งหลักฐานแลกยศ (Proof Exchange)')
    .setDescription(
      '> ทำกิจกรรมครบตามเงื่อนไขแล้ว กดปุ่มด้านล่างเพื่อส่งหลักฐานให้ทีมงานตรวจสอบ\n' +
        '> เมื่อทีมงานกด **อนุมัติ** ระบบจะมอบยศให้โดยอัตโนมัติ',
    )
    .setThumbnail(guildIcon || null)
    .setColor(0x3498db)
    .setFooter({ text: 'PANEL:PROOF_EXCHANGE', iconURL: guildIcon });
  return { embeds: [embed], components: [row] };
}

function buildProofReviewPayload(proof) {
  const color =
    proof.status === 'approved' ? 0x57f287 : proof.status === 'rejected' ? 0xed4245 : 0xf1c40f;
  const statusLabel =
    proof.status === 'approved'
      ? `✅ อนุมัติแล้ว โดย ${proof.reviewedBy}`
      : proof.status === 'rejected'
        ? `❌ ปฏิเสธแล้ว โดย ${proof.reviewedBy}`
        : '⏳ รอทีมงานตรวจสอบ';

  const embed = new EmbedBuilder()
    .setTitle(`📸 คำขอแลกยศ #${proof.id}`)
    .addFields(
      { name: '👤 ผู้ส่ง', value: `<@${proof.userId}> (\`${proof.userTag}\`)`, inline: true },
      { name: '🎁 กิจกรรม', value: proof.activity, inline: true },
      { name: '📌 สถานะ', value: statusLabel, inline: true },
      { name: '🔗 หลักฐาน / รายละเอียด', value: proof.evidence, inline: false },
    )
    .setColor(color)
    .setTimestamp(new Date(proof.createdAt));

  const disabled = proof.status !== 'pending';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`exchange:approve:${proof.id}`)
      .setLabel('อนุมัติ & แจกยศ')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`exchange:reject:${proof.id}`)
      .setLabel('ปฏิเสธ')
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
  );
  return { embeds: [embed], components: [row] };
}

export async function handleExchangeButton(interaction, action, proofId) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'proof_exchange')) {
    return interaction.reply({ content: '🔴 ระบบส่งหลักฐานแลกยศถูกปิดใช้งานอยู่', ephemeral: true });
  }

  if (action === 'open') {
    const modal = new ModalBuilder()
      .setCustomId('exchange:submit_modal')
      .setTitle('ส่งหลักฐานกิจกรรมแลกยศ');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('activity')
          .setLabel('ชื่อกิจกรรม / ยศที่ต้องการแลก')
          .setStyle(TextInputStyle.Short)
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('evidence')
          .setLabel('ลิงก์รูปภาพหลักฐาน หรือรายละเอียด')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true),
      ),
    );
    return interaction.showModal(modal);
  }

  if (action === 'approve' || action === 'reject') {
    const staffRoleId = state.roles?.staff;
    const isStaff =
      interaction.member.permissions.has(PermissionFlagsBits.ManageRoles) ||
      (staffRoleId && interaction.member.roles.cache.has(staffRoleId));
    if (!isStaff) {
      return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้นที่พิจารณาคำขอได้', ephemeral: true });
    }

    const data = await loadEconomyData();
    const bucket = getEconomyBucket(data, interaction.guild.id);
    const proof = bucket.proofs[proofId];
    if (!proof) {
      return interaction.reply({ content: '⚠️ ไม่พบคำขอนี้ในระบบ', ephemeral: true });
    }

    proof.status = action === 'approve' ? 'approved' : 'rejected';
    proof.reviewedBy = interaction.user.tag;
    proof.reviewedAt = new Date().toISOString();
    await saveEconomyData(data);

    if (action === 'approve') {
      const cfg = getModuleConfig(state, 'proof_exchange');
      const roleId = state.roles?.selfRoles?.[cfg.rewardRoleKey] || state.roles?.selfRoles?.member;
      if (roleId) {
        const targetMember = await interaction.guild.members.fetch(proof.userId).catch(() => null);
        if (targetMember) await targetMember.roles.add(roleId).catch(() => {});
      }
    }

    return interaction.update(buildProofReviewPayload(proof));
  }
}

export async function handleExchangeModal(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'proof_exchange')) {
    return interaction.reply({ content: '🔴 ระบบส่งหลักฐานแลกยศถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const activity = interaction.fields.getTextInputValue('activity').trim();
  const evidence = interaction.fields.getTextInputValue('evidence').trim();

  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, interaction.guild.id);
  const id = Date.now().toString(36).slice(-6).toUpperCase();
  const proof = {
    id,
    userId: interaction.user.id,
    userTag: interaction.user.tag,
    activity,
    evidence,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  bucket.proofs[id] = proof;
  await saveEconomyData(data);

  const chId = getModuleChannelId(state, 'proof_exchange', 'submit_proof');
  const targetCh = (chId && interaction.guild.channels.cache.get(chId)) || interaction.channel;
  await targetCh.send(buildProofReviewPayload(proof));
  return interaction.reply({
    content: `✅ ส่งคำขอแลกยศ \`#${id}\` ไปยัง ${targetCh} เรียบร้อยแล้ว`,
    ephemeral: true,
  });
}

// ==========================================
// Order Queue, Slip Invoice & Vouch Review
// ==========================================
const ORDER_STATUS_META = {
  pending: { label: '⏳ รอคิว', color: 0xf59e0b },
  processing: { label: '⚙️ กำลังดำเนินการ', color: 0x3b82f6 },
  done: { label: '✅ ส่งมอบงานแล้ว', color: 0x22c55e },
  cancelled: { label: '❌ ยกเลิก', color: 0xef4444 },
};

function buildOrderPayload(order) {
  const meta = ORDER_STATUS_META[order.status] || ORDER_STATUS_META.pending;
  const embed = new EmbedBuilder()
    .setTitle(`📦 ออเดอร์ ${order.id} (${meta.label})`)
    .addFields(
      { name: '👤 ลูกค้า', value: `<@${order.customerId}>`, inline: true },
      { name: '🛍️ รายการ', value: order.item, inline: true },
      { name: '💸 ยอดชำระ', value: `${order.price} บาท`, inline: true },
      { name: '🧾 เลขที่ใบเสร็จ', value: `\`${order.invoiceId}\``, inline: true },
      { name: '🛠️ ผู้รับผิดชอบ', value: order.updatedBy || order.createdBy, inline: true },
    )
    .setColor(meta.color)
    .setTimestamp(new Date(order.createdAt));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`order:status:${order.id}:processing`)
      .setLabel('กำลังทำ')
      .setEmoji('⚙️')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(order.status === 'done' || order.status === 'cancelled'),
    new ButtonBuilder()
      .setCustomId(`order:status:${order.id}:done`)
      .setLabel('ส่งงานแล้ว')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success)
      .setDisabled(order.status === 'done' || order.status === 'cancelled'),
    new ButtonBuilder()
      .setCustomId(`order:status:${order.id}:cancelled`)
      .setLabel('ยกเลิก')
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(order.status === 'done' || order.status === 'cancelled'),
  );
  return { embeds: [embed], components: [row] };
}

export function buildInvoiceEmbed(order, guildName = 'Yume Network') {
  return new EmbedBuilder()
    .setTitle(`🧾 ใบเสร็จ / สรุปรายการ ${order.invoiceId}`)
    .setDescription(`> ขอบคุณที่ใช้บริการ **${guildName}**`)
    .addFields(
      { name: 'รหัสออเดอร์', value: `\`${order.id}\``, inline: true },
      { name: 'ลูกค้า', value: `<@${order.customerId}>`, inline: true },
      { name: 'สถานะ', value: ORDER_STATUS_META[order.status]?.label || order.status, inline: true },
      { name: 'สินค้า/บริการ', value: order.item, inline: true },
      { name: 'ยอดสุทธิ', value: `**${order.price}** บาท`, inline: true },
    )
    .setColor(0x6366f1)
    .setTimestamp(new Date(order.createdAt));
}

export async function handleOrderCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'order_queue')) {
    return interaction.reply({ content: '🔴 ระบบคิวส่งงานถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guild.id);

  if (sub === 'create') {
    const customer = interaction.options.getUser('customer', true);
    const item = interaction.options.getString('item', true);
    const price = interaction.options.getNumber('price') ?? 0;

    bucket.orderSeq = (bucket.orderSeq || 0) + 1;
    const seq = String(bucket.orderSeq).padStart(4, '0');
    const now = new Date();
    const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const order = {
      id: `ORD-${seq}`,
      invoiceId: `INV-${ym}-${seq}`,
      customerId: customer.id,
      customerTag: customer.tag,
      item,
      price,
      status: 'pending',
      createdBy: user.tag,
      createdAt: now.toISOString(),
    };
    bucket.orders[order.id] = order;
    await saveEconomyData(data);

    const chId = getModuleChannelId(state, 'order_queue', 'logo_delivery');
    const targetCh = (chId && guild.channels.cache.get(chId)) || interaction.channel;
    await targetCh.send(buildOrderPayload(order));

    if (isModuleEnabled(state, 'slip_invoice')) {
      const payChId = getModuleChannelId(state, 'slip_invoice', 'logo_payment');
      const payCh = payChId ? guild.channels.cache.get(payChId) : null;
      if (payCh?.isTextBased()) {
        await payCh.send({ embeds: [buildInvoiceEmbed(order, guild.name)] }).catch(() => {});
      }
    }

    return interaction.reply({
      content: `✅ สร้างออเดอร์ **${order.id}** (${order.invoiceId}) ใน ${targetCh} แล้ว`,
      ephemeral: true,
    });
  }

  if (sub === 'invoice') {
    if (!isModuleEnabled(state, 'slip_invoice')) {
      return interaction.reply({ content: '🔴 ระบบออกใบเสร็จถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const orderId = interaction.options.getString('order_id', true).trim().toUpperCase();
    const order = bucket.orders[orderId];
    if (!order) {
      return interaction.reply({ content: '❌ ไม่พบรหัสออเดอร์นี้', ephemeral: true });
    }
    return interaction.reply({ embeds: [buildInvoiceEmbed(order, guild.name)], ephemeral: true });
  }
}

export async function handleOrderButton(interaction, action, orderId, nextStatus) {
  if (action !== 'status') return;
  const state = await loadState();
  const staffRoleId = state.roles?.staff;
  const isStaff =
    interaction.member.permissions.has(PermissionFlagsBits.ManageMessages) ||
    (staffRoleId && interaction.member.roles.cache.has(staffRoleId));
  if (!isStaff) {
    return interaction.reply({ content: '❌ เฉพาะทีมงานเท่านั้น', ephemeral: true });
  }

  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, interaction.guild.id);
  const order = bucket.orders[orderId];
  if (!order) return interaction.reply({ content: '❌ ไม่พบออเดอร์นี้', ephemeral: true });

  order.status = nextStatus;
  order.updatedBy = interaction.user.tag;
  order.updatedAt = new Date().toISOString();
  await saveEconomyData(data);
  return interaction.update(buildOrderPayload(order));
}

export async function handleVouchCommand(interaction) {
  const { guild, user } = interaction;
  const state = await loadState();
  if (!isModuleEnabled(state, 'vouch_review')) {
    return interaction.reply({ content: '🔴 ระบบรีวิวเครดิตถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const rating = interaction.options.getInteger('rating', true);
  const comment = interaction.options.getString('comment', true);
  const staff = interaction.options.getUser('staff');

  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guild.id);
  bucket.vouches.push({
    userId: user.id,
    userTag: user.tag,
    staffId: staff?.id || null,
    rating,
    comment,
    createdAt: new Date().toISOString(),
  });
  const totalVouches = bucket.vouches.length;
  const avg = (
    bucket.vouches.reduce((sum, v) => sum + (v.rating || 5), 0) / Math.max(1, totalVouches)
  ).toFixed(2);
  await saveEconomyData(data);

  const stars = '⭐'.repeat(Math.max(1, Math.min(5, rating)));
  const chId = getModuleChannelId(state, 'vouch_review', 'logo_delivery');
  const targetCh = (chId && guild.channels.cache.get(chId)) || interaction.channel;
  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId: 'vouch_review',
    explicitChannel: targetCh,
    fallbackKey: 'logo_delivery',
    systemKey: 'board:vouch_review',
    title: `⭐ กระดานรีวิวเครดิตร้าน (เฉลี่ย ${avg}/5 จาก ${totalVouches} รีวิว)`,
    color: 0xf1c40f,
    entryText: `${stars} **#${totalVouches}** โดย ${user}${staff ? ` → ${staff}` : ''}: ${comment}`,
    footerMarker: 'BOARD:VOUCH_REVIEW',
    maxEntries: 10,
  });
  return interaction.reply({ content: `✅ บันทึกรีวิวลงกระดานใน ${targetCh} เรียบร้อยแล้วค่ะ`, ephemeral: true });
}

export async function processReferralReward(guild, inviterId, inviteCount, state) {
  if (!inviterId || !isModuleEnabled(state, 'referral_reward')) return null;
  const cfg = getModuleConfig(state, 'referral_reward');
  const step = Math.max(1, cfg.invitesPerReward || 5);
  if (inviteCount <= 0 || inviteCount % step !== 0) return null;

  const data = await loadEconomyData();
  const bucket = getEconomyBucket(data, guild.id);
  const key = `${inviterId}:${inviteCount}`;
  if (bucket.rewardedReferrals[key]) return null;
  bucket.rewardedReferrals[key] = new Date().toISOString();

  if (isModuleEnabled(state, 'economy_wallet') && cfg.coinReward > 0) {
    bucket.wallets[inviterId] = Number(bucket.wallets[inviterId] || 0) + cfg.coinReward;
  }
  await saveEconomyData(data);

  const chId = getModuleChannelId(state, 'referral_reward', 'invite');
  const ch = chId ? guild.channels.cache.get(chId) : null;
  if (ch?.isTextBased() || state?.modules?.referral_reward?.categoryId) {
    await updateRollingBoardAcrossScope({
      guild,
      state,
      moduleId: 'referral_reward',
      explicitChannel: ch,
      fallbackKey: 'invite',
      systemKey: 'board:referral_reward',
      title: '🏆 รางวัลเชิญเพื่อน (Referral Rewards)',
      color: 0xf1c40f,
      entryText: `<@${inviterId}> เชิญเพื่อนครบ **${inviteCount} คน** รับ **+${cfg.coinReward}** เหรียญ`,
      footerMarker: 'BOARD:REFERRAL',
      maxEntries: 8,
    }).catch(() => {});
  }
  return { inviterId, inviteCount, coinReward: cfg.coinReward };
}
