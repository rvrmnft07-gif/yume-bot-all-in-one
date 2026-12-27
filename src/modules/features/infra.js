import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import {
  appendAuditLog,
  createBackupSnapshot,
  listBackupSnapshots,
  loadState,
  pruneExpiredModuleData,
  restoreBackupSnapshot,
} from '../../storage.js';
import {
  getModuleChannelId,
  getModuleConfig,
  getModuleCounts,
  isModuleEnabled,
} from '../registry.js';
import { updateRollingBoardAcrossScope } from '../core/singleMessage.js';

let backupTimer = null;
let retentionTimer = null;
let healthTimer = null;

export function stopInfraSchedulers() {
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
  if (retentionTimer) {
    clearInterval(retentionTimer);
    retentionTimer = null;
  }
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
}

export async function reportBotErrorAlert(client, error) {
  for (const guild of client.guilds.cache.values()) {
    const state = await loadState(guild.id);
    if (!isModuleEnabled(state, 'bot_health_monitor')) continue;
    const cfg = getModuleConfig(state, 'bot_health_monitor');
    if (!cfg.alertOnErrors) continue;
    const chId = getModuleChannelId(state, 'bot_health_monitor', 'staff_chat') || state.channels?.mod_logs;
    await updateRollingBoardAcrossScope({
      guild,
      state,
      moduleId: 'bot_health_monitor',
      explicitChannel: chId ? guild.channels.cache.get(chId) : null,
      fallbackKey: 'staff_chat',
      systemKey: 'board:bot_health_monitor',
      title: '🩺 Bot Health Monitor: รายงานสุขภาพระบบและข้อผิดพลาด',
      color: 0xef4444,
      entryText: `❌ **Error Alert:** \`${String(error?.message || error).slice(0, 260)}\``,
      footerMarker: 'BOARD:BOT_HEALTH',
      maxEntries: 8,
    }).catch(() => {});
  }
}

export function startInfraSchedulers(client) {
  stopInfraSchedulers();

  // Auto Backup Snapshot (ตามรอบที่ตั้งไว้)
  backupTimer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const state = await loadState(guild.id);
      if (!isModuleEnabled(state, 'auto_backup_snapshot')) continue;
      const cfg = getModuleConfig(state, 'auto_backup_snapshot');
      await createBackupSnapshot(`Auto-Backup Scheduler (${guild.id})`, cfg.maxSnapshots || 15).catch(() => {});
    }
  }, 86_400_000);

  // Data Retention TTL Cleanup
  retentionTimer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const state = await loadState(guild.id);
      if (!isModuleEnabled(state, 'data_retention_ttl')) continue;
      const retentionDays = getModuleConfig(state, 'data_retention_ttl').retentionDays || 30;
      await pruneExpiredModuleData(retentionDays, guild.id).catch(() => {});
    }
  }, 21_600_000);

  // Health Monitor Check
  healthTimer = setInterval(async () => {
    const rssMb = Math.round(process.memoryUsage().rss / 1_048_576);
    for (const guild of client.guilds.cache.values()) {
      const state = await loadState(guild.id);
      if (!isModuleEnabled(state, 'bot_health_monitor')) continue;
      const cfg = getModuleConfig(state, 'bot_health_monitor');
      if (rssMb >= (cfg.memoryAlertMb || 512)) {
        const chId = getModuleChannelId(state, 'bot_health_monitor', 'staff_chat') || state.channels?.mod_logs;
        await updateRollingBoardAcrossScope({
          guild,
          state,
          moduleId: 'bot_health_monitor',
          explicitChannel: chId ? guild.channels.cache.get(chId) : null,
          fallbackKey: 'staff_chat',
          systemKey: 'board:bot_health_monitor',
          title: '🩺 Bot Health Monitor: รายงานสุขภาพระบบและข้อผิดพลาด',
          color: 0xef4444,
          entryText: `⚠️ **Memory สูง:** ใช้ RAM **${rssMb} MB** (เกณฑ์ ${cfg.memoryAlertMb} MB)`,
          footerMarker: 'BOARD:BOT_HEALTH',
          maxEntries: 8,
        }).catch(() => {});
      }
    }
  }, 600_000);
}

export async function handleBackupCommand(interaction) {
  if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({ content: '❌ เฉพาะ Administrator เท่านั้น', ephemeral: true });
  }
  const state = await loadState();
  const sub = interaction.options.getSubcommand();

  if (sub === 'create') {
    if (!isModuleEnabled(state, 'auto_backup_snapshot')) {
      return interaction.reply({ content: '🔴 ระบบสำรองข้อมูลถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const cfg = getModuleConfig(state, 'auto_backup_snapshot');
    const res = await createBackupSnapshot(interaction.user.tag, cfg.maxSnapshots || 15);
    await appendAuditLog({
      type: 'backup',
      moduleId: 'auto_backup_snapshot',
      actor: interaction.user.tag,
      detail: `สร้าง Snapshot ${res.filename} (${res.fileCount} ไฟล์)`,
    }).catch(() => {});
    return interaction.reply({
      content: `💾 สำรองข้อมูลสำเร็จ: \`${res.filename}\` (${res.fileCount} ไฟล์)`,
      ephemeral: true,
    });
  }

  if (sub === 'list') {
    const list = await listBackupSnapshots();
    return interaction.reply({
      content: list.length
        ? list.slice(0, 10).map((b) => `• \`${b.filename}\` (${Math.ceil(b.sizeBytes / 1024)} KB)`).join('\n')
        : 'ยังไม่มีไฟล์ Snapshot สำรองข้อมูล',
      ephemeral: true,
    });
  }

  if (sub === 'restore') {
    const filename = interaction.options.getString('filename', true).trim();
    const res = await restoreBackupSnapshot(filename);
    await appendAuditLog({
      type: 'restore',
      moduleId: 'auto_backup_snapshot',
      actor: interaction.user.tag,
      detail: `กู้คืนจาก ${res.filename} (${res.restored.length} ไฟล์)`,
    }).catch(() => {});
    return interaction.reply({
      content: `♻️ กู้คืนข้อมูลจาก \`${res.filename}\` แล้ว (${res.restored.join(', ')})`,
      ephemeral: true,
    });
  }

  if (sub === 'prune') {
    if (!isModuleEnabled(state, 'data_retention_ttl')) {
      return interaction.reply({ content: '🔴 ระบบล้างข้อมูลเก่าถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const cfg = getModuleConfig(state, 'data_retention_ttl');
    const res = await pruneExpiredModuleData(cfg.retentionDays || 30);
    return interaction.reply({
      content: `🧹 ล้างข้อมูลเก่ากว่า ${cfg.retentionDays} วันเรียบร้อยแล้ว (Polls: ${res.removedPolls}, Suggestions: ${res.removedSuggestions}, Giveaways: ${res.removedGiveaways}, Audit: ${res.removedAudit})`,
      ephemeral: true,
    });
  }
}

export async function handleHealthCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'bot_health_monitor')) {
    return interaction.reply({ content: '🔴 ระบบเฝ้าระวังสถานะบอทถูกปิดใช้งานอยู่', ephemeral: true });
  }
  const mem = process.memoryUsage();
  const rssMb = (mem.rss / 1_048_576).toFixed(1);
  const heapMb = (mem.heapUsed / 1_048_576).toFixed(1);
  const uptimeSec = Math.floor(process.uptime());
  const counts = getModuleCounts();
  const backups = await listBackupSnapshots();

  const embed = new EmbedBuilder()
    .setTitle('🩺 สถานะสุขภาพบอท (Bot Health Monitor)')
    .addFields(
      { name: '📡 WebSocket Ping', value: `${Math.round(interaction.client.ws.ping)} ms`, inline: true },
      { name: '⏱️ Uptime', value: `${uptimeSec} วินาที`, inline: true },
      { name: '🧠 Memory (RSS / Heap)', value: `${rssMb} / ${heapMb} MB`, inline: true },
      { name: '🧩 โมดูลที่ลงทะเบียน', value: `${counts.total} (${counts.core} Core + ${counts.shield} Shield)`, inline: true },
      { name: '🌐 เซิร์ฟเวอร์ที่เชื่อมต่อ', value: `${interaction.client.guilds.cache.size}`, inline: true },
      { name: '💾 ไฟล์ Snapshot', value: `${backups.length} ไฟล์`, inline: true },
    )
    .setColor(0x22c55e)
    .setTimestamp();
  return interaction.reply({ embeds: [embed], ephemeral: true });
}
