import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  getOpenSourceDeliveries,
  loadState,
  recordOpenSourceDelivery,
} from '../../storage.js';
import {
  MODULE_GROUPS,
  getAllModules,
  getModule,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import { isBotAdmin } from './setupWizard.js';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXTRACTION_GUIDE_PATH = path.resolve(SRC_ROOT, '..', 'docs', 'MODULE_EXTRACTION_GUIDE.md');

const MODULE_SOURCE_MAP = {
  // Core community / setup / logging / roles
  invite_tracker: ['inviteTracker.js'],
  server_stats: ['stats.js'],
  admin_commands: ['commands.js'],
  server_setup: ['setupServer.js'],
  role_manager: ['modules/features/roleManager.js'],
  temp_role_expiry: ['modules/features/automation.js'],

  // Economy
  economy_wallet: ['modules/features/economy.js'],
  daily_streak: ['modules/features/economy.js'],
  proof_exchange: ['modules/features/economy.js'],
  shop_store: ['modules/features/economy.js'],
  order_queue: ['modules/features/economy.js'],
  vouch_review: ['modules/features/economy.js'],
  slip_invoice: ['modules/features/economy.js'],
  referral_reward: ['modules/features/economy.js'],

  // Community & Engagement
  leveling_xp: ['modules/features/community.js'],
  custom_profile: ['modules/features/community.js'],
  achievement_badges: ['modules/features/community.js'],
  birthday_system: ['modules/features/community.js'],
  confession_box: ['modules/features/community.js'],
  qotd_system: ['modules/features/community.js'],
  minigames_pack: ['modules/features/community.js'],
  starboard: ['modules/features/community.js'],
  poll: ['modules/core/interactiveFeatures.js'],
  suggestion: ['modules/core/interactiveFeatures.js'],
  giveaway: ['modules/core/interactiveFeatures.js'],

  // Gang & Party
  gang_manager: ['modules/features/gang.js'],
  gang_bank_points: ['modules/features/gang.js'],
  gang_private_channels: ['modules/features/gang.js'],
  lfg_party_finder: ['modules/features/gang.js'],

  // Voice & Music
  temp_voice_lobby: ['modules/core/panels.js'],
  voice_time_tracker: ['modules/features/voiceMedia.js'],
  afk_mover: ['modules/features/voiceMedia.js'],
  media_only_channel: ['modules/features/voiceMedia.js'],
  music_radio_player: ['modules/features/musicPlayer.js', 'modules/features/voiceMedia.js'],

  // Support & Moderation
  warn_system: ['modules/features/staffMod.js'],
  context_report: ['modules/features/staffMod.js'],
  ticket_categories: ['modules/features/staffMod.js'],
  ticket_sla_rating: ['modules/features/staffMod.js'],
  staff_application: ['modules/features/staffMod.js'],
  staff_shift_tracker: ['modules/features/staffMod.js'],
  mod_notes: ['modules/features/staffMod.js'],

  // Automation
  scheduled_messages: ['modules/features/automation.js'],
  sticky_messages: ['modules/features/automation.js'],
  auto_responder: ['modules/features/automation.js'],
  auto_thread: ['modules/features/automation.js'],
  social_feed_alerts: ['modules/features/automation.js'],
  message_cleanup: ['modules/features/messageCleanup.js'],

  // Infra
  auto_backup_snapshot: ['modules/features/infra.js', 'storage.js'],
  data_retention_ttl: ['modules/features/infra.js', 'storage.js'],
  bot_health_monitor: ['modules/features/infra.js'],
  bot_status: ['modules/features/botPresence.js', 'modules/features/botPresencePanel.js'],
  dashboard_auth: ['dashboard/server.js'],
  embed_builder_ui: ['dashboard/server.js'],
  multi_guild_support: ['modules/registry.js', 'storage.js'],
  opensource_share: ['modules/features/openSourceShare.js'],
  maintenance_status: ['modules/features/maintenance.js'],
  channel_guard: ['modules/features/channelGuard.js'],
  server_scanner: ['modules/features/serverScanner.js', 'modules/features/channelGuard.js'],
};

const GROUP_FALLBACK_FILES = {
  community: ['modules/core/panels.js'],
  logging: ['modules/core/index.js'],
  roles: ['modules/core/panels.js'],
  support: ['modules/core/panels.js'],
  engagement: ['modules/core/panels.js'],
  automation: ['modules/features/automation.js'],
  admin: ['modules/core/index.js'],
  infra: ['modules/registry.js'],
  security: ['modules/shield/raidShield.js', 'modules/shield/index.js'],
};

const ADVANCED_SHIELD_IDS = new Set([
  'anti_nuke',
  'webhook_guard',
  'word_link_filter',
  'captcha_verify',
  'alt_detector',
  'slowmode_auto',
  'raid_panic_lock',
]);

export function resolveModuleSourcePaths(mod) {
  if (!mod) return [];
  if (MODULE_SOURCE_MAP[mod.id]) return MODULE_SOURCE_MAP[mod.id];
  if (ADVANCED_SHIELD_IDS.has(mod.id)) {
    return ['modules/shield/advancedShield.js', 'modules/shield/index.js'];
  }
  return GROUP_FALLBACK_FILES[mod.group] || ['modules/core/index.js'];
}

function resolveSafeSourcePath(relPath) {
  const resolved = path.resolve(SRC_ROOT, relPath);
  if (resolved !== SRC_ROOT && !resolved.startsWith(`${SRC_ROOT}${path.sep}`)) {
    throw new Error(`Invalid source path: ${relPath}`);
  }
  return resolved;
}

export function buildDeveloperCreditHeader(mod, developerCredit, relativePath) {
  const safeCredit = String(developerCredit || 'Yume Network').trim() || 'Yume Network';
  const lines = [
    '/**',
    ' * ============================================================================',
    ' * Yume Network — Open Source Module Release',
    ` * Module        : ${mod.name} (${mod.id})`,
    ` * Group         : ${mod.group} / ${mod.category}`,
    ` * Version       : ${mod.version || '2.3.0'}`,
    ` * Source File   : src/${relativePath.replaceAll('\\', '/')}`,
    ` * Developer     : ${safeCredit}`,
    ' * License Note  : Open Source สำหรับศึกษาและพัฒนาต่อยอด (กรุณาคงชื่อผู้พัฒนาไว้ในโค้ด)',
    ` * Exported At   : ${new Date().toISOString()}`,
    ' * ============================================================================',
    ' */',
    '',
  ];
  return lines.join('\n');
}

export async function buildModuleOpenSourcePackage(moduleId, developerCredit = 'Yume Network') {
  const mod = getModule(moduleId);
  if (!mod) return null;

  const relPaths = resolveModuleSourcePaths(mod);
  const files = [];
  for (const relPath of relPaths) {
    const absPath = resolveSafeSourcePath(relPath);
    const sourceText = await fs.readFile(absPath, 'utf8');
    const header = buildDeveloperCreditHeader(mod, developerCredit, relPath);
    const baseName = path.basename(relPath, '.js');
    const attachmentName = relPaths.length === 1
      ? `yume-${mod.id}.js`
      : `yume-${mod.id}-${baseName}.js`;
    files.push({
      relativePath: `src/${relPath.replaceAll('\\', '/')}`,
      filename: attachmentName,
      content: `${header}${sourceText}`,
    });
  }

  return { mod, files, developerCredit: String(developerCredit || 'Yume Network').trim() || 'Yume Network' };
}

export function isModuleAllowedByShareConfig(mod, cfg) {
  if (!mod) return false;
  if (cfg.allowCategories === 'core') return mod.category === 'core';
  if (cfg.allowCategories === 'shield') return mod.category === 'shield';
  return true;
}

export function buildOpenSourcePanel(guild, state) {
  const cfg = getModuleConfig(state, 'opensource_share');
  const credit = cfg.developerCredit || 'Yume Network';
  const enabled = isModuleEnabled(state, 'opensource_share');
  const icon = guild?.iconURL?.({ size: 128 }) || undefined;
  const allMods = getAllModules().filter((m) => isModuleAllowedByShareConfig(m, cfg));

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • Open Source Library', ...(icon ? { iconURL: icon } : {}) })
    .setTitle('📦 คลังแจก Open Source รายโมดูล')
    .setDescription(
      [
        'สมาชิกที่ต้องการนำโค้ดแต่ละโมดูลไปศึกษาและพัฒนาต่อยอด สามารถเลือกหมวดหมู่และโมดูลด้านล่างได้เลย',
        `• โมดูลที่พร้อมแจก: **${allMods.length}** ระบบ`,
        `• ช่องทางจัดส่ง: **ส่งไฟล์โค้ดเข้า DM ส่วนตัวเท่านั้น**`,
        `• เครดิตผู้พัฒนาในโค้ด: **${credit}**`,
        `• สถานะระบบ: ${enabled ? '🟢 เปิดให้บริการ' : '🔴 ปิดชั่วคราว'}`,
      ].join('\n'),
    )
    .setColor(enabled ? 0x0f9f78 : 0x64748b)
    .setFooter({ text: 'PANEL:OPENSOURCE • DM Delivery Only' })
    .setTimestamp();

  const groupOptions = Object.values(MODULE_GROUPS)
    .filter((g) => allMods.some((m) => m.group === g.id))
    .slice(0, 25)
    .map((g) => {
      const count = allMods.filter((m) => m.group === g.id).length;
      return {
        label: `${g.label} (${count})`.slice(0, 100),
        value: g.id,
        emoji: g.emoji,
        description: `ดูโมดูลในหมวด ${g.label}`.slice(0, 100),
      };
    });

  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('opensource:group_select')
      .setPlaceholder('เลือกหมวดหมู่โมดูลที่ต้องการรับโค้ดทาง DM...')
      .setDisabled(!enabled || groupOptions.length === 0)
      .addOptions(groupOptions.length ? groupOptions : [{ label: 'ไม่มีโมดูลที่เปิดให้ขอรับ', value: 'none' }]),
  );

  return { embeds: [embed], components: [row] };
}

export async function deliverOpenSourceModuleViaDm({ user, guildId, moduleId, state }) {
  const cfg = getModuleConfig(state, 'opensource_share');
  const mod = getModule(moduleId);
  if (!mod || !isModuleAllowedByShareConfig(mod, cfg)) {
    return { ok: false, error: `❌ ไม่พบโมดูล \`${moduleId}\` หรือไม่ได้เปิดให้ขอรับในหมวดนี้` };
  }

  const pkg = await buildModuleOpenSourcePackage(mod.id, cfg.developerCredit || 'Yume Network');
  if (!pkg || !pkg.files.length) {
    return { ok: false, error: `❌ ไม่พบไฟล์โค้ดสำหรับโมดูล \`${mod.id}\`` };
  }

  const attachments = pkg.files.map(
    (f) => new AttachmentBuilder(Buffer.from(f.content, 'utf8'), { name: f.filename }),
  );
  const guideContent = await fs.readFile(EXTRACTION_GUIDE_PATH, 'utf8').catch(() => null);
  if (guideContent) {
    attachments.push(
      new AttachmentBuilder(Buffer.from(guideContent, 'utf8'), {
        name: 'yume-module-extraction-guide.md',
      }),
    );
  }
  const noteText = cfg.noteText || 'สามารถนำโค้ดโมดูลนี้ไปศึกษาและพัฒนาต่อยอดได้ กรุณาคงเครดิตผู้พัฒนาไว้ในโค้ด';
  const dmEmbed = new EmbedBuilder()
    .setTitle(`📦 Open Source: ${mod.emoji} ${mod.name}`)
    .setDescription(
      [
        `• **Module ID:** \`${mod.id}\` (${mod.category.toUpperCase()} / ${mod.group})`,
        `• **Developer / Credit:** **${pkg.developerCredit}**`,
        `• **ไฟล์ต้นฉบับที่แนบ:** ${pkg.files.map((f) => `\`${f.filename}\``).join(', ')}`,
        '',
        `> ${noteText}`,
      ].join('\n'),
    )
    .setColor(0x10b981)
    .setFooter({ text: `Developer: ${pkg.developerCredit} • Sent via DM Only` })
    .setTimestamp();

  try {
    await user.send({ embeds: [dmEmbed], files: attachments });
    recordOpenSourceDelivery({
      guildId,
      userId: user.id,
      moduleId: mod.id,
      developerCredit: pkg.developerCredit,
      status: 'sent',
      detail: pkg.files.map((f) => f.filename).join(', '),
    });
    return { ok: true, mod, files: pkg.files, developerCredit: pkg.developerCredit };
  } catch (err) {
    recordOpenSourceDelivery({
      guildId,
      userId: user.id,
      moduleId: mod.id,
      developerCredit: pkg.developerCredit,
      status: 'dm_failed',
      detail: err.message,
    });
    return {
      ok: false,
      dmBlocked: true,
      error: '❌ ไม่สามารถส่งไฟล์ทาง DM ได้ กรุณาเปิดรับข้อความส่วนตัว (Direct Messages) จากสมาชิกเซิร์ฟเวอร์นี้ก่อนแล้วลองอีกครั้ง',
    };
  }
}

export async function handleOpenSourceCommand(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'opensource_share')) {
    return interaction.reply({ content: '🔴 ระบบแจก Open Source ถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  const cfg = getModuleConfig(state, 'opensource_share');

  if (sub === 'list') {
    const allowed = getAllModules().filter((m) => isModuleAllowedByShareConfig(m, cfg));
    const groupsSummary = Object.values(MODULE_GROUPS)
      .map((g) => {
        const mods = allowed.filter((m) => m.group === g.id);
        if (!mods.length) return null;
        const preview = mods.slice(0, 5).map((m) => `\`${m.id}\``).join(', ');
        const more = mods.length > 5 ? ` *(+${mods.length - 5})*` : '';
        return `${g.emoji} **${g.label} (${mods.length}):** ${preview}${more}`;
      })
      .filter(Boolean)
      .join('\n');

    const recent = getOpenSourceDeliveries(5, interaction.guildId);
    const embed = new EmbedBuilder()
      .setTitle('📦 รายการ Open Source โมดูลที่ขอรับทาง DM ได้')
      .setDescription(
        `${groupsSummary}\n\nใช้คำสั่ง \`/opensource get module:<ชื่อโมดูล>\` เพื่อรับไฟล์โค้ดทาง **DM เท่านั้น**\n👨‍💻 **ผู้พัฒนาในโค้ด:** ${cfg.developerCredit || 'Yume Network'}\n📊 ส่งโค้ดล่าสุดแล้ว: ${recent.length} รายการ`,
      )
      .setColor(0x0f9f78)
      .setTimestamp();
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (sub === 'panel') {
    const canPostPanel =
      interaction.member?.permissions?.has(PermissionFlagsBits.ManageChannels) ||
      isBotAdmin(interaction, state);
    if (!canPostPanel) {
      return interaction.reply({ content: '❌ เฉพาะแอดมินหรือผู้มีสิทธิ์ Manage Channels เท่านั้นที่ส่งแผงลงห้องได้', ephemeral: true });
    }
    const payload = buildOpenSourcePanel(interaction.guild, state);
    return interaction.reply({ ...payload, ephemeral: false });
  }

  if (sub === 'get') {
    const moduleId = interaction.options.getString('module', true).trim();
    await interaction.deferReply({ ephemeral: true });
    const result = await deliverOpenSourceModuleViaDm({
      user: interaction.user,
      guildId: interaction.guildId || interaction.guild?.id,
      moduleId,
      state,
    });
    if (!result.ok) {
      return interaction.editReply({ content: result.error });
    }
    return interaction.editReply({
      content: `📩 ส่งโค้ด Open Source ของ **${result.mod.name}** (\`${result.mod.id}\`) พร้อมเครดิตผู้พัฒนา **${result.developerCredit}** ไปทาง **DM** ของคุณแล้วครับ`,
    });
  }
}

export async function handleOpenSourceSelect(interaction) {
  const state = await loadState();
  if (!isModuleEnabled(state, 'opensource_share')) {
    return interaction.reply({ content: '🔴 ระบบแจก Open Source ถูกปิดใช้งานอยู่', ephemeral: true });
  }

  const cfg = getModuleConfig(state, 'opensource_share');

  if (interaction.customId === 'opensource:group_select') {
    const groupId = interaction.values[0];
    const mods = getAllModules()
      .filter((m) => m.group === groupId && isModuleAllowedByShareConfig(m, cfg))
      .slice(0, 25);

    if (!mods.length) {
      return interaction.reply({ content: '❌ ไม่พบโมดูลในหมวดนี้', ephemeral: true });
    }

    const row = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('opensource:module_select')
        .setPlaceholder('เลือกโมดูลที่จะส่งโค้ดเข้า DM...')
        .addOptions(
          mods.map((m) => ({
            label: `${m.name} (${m.id})`.slice(0, 100),
            value: m.id,
            description: m.description.slice(0, 100),
          })),
        ),
    );
    return interaction.reply({
      content: '📦 เลือกโมดูลที่ต้องการ ระบบจะส่งไฟล์ซอร์สโค้ดพร้อมชื่อผู้พัฒนาให้ทาง **DM เท่านั้น**:',
      components: [row],
      ephemeral: true,
    });
  }

  if (interaction.customId === 'opensource:module_select') {
    const moduleId = interaction.values[0];
    await interaction.deferUpdate();
    const result = await deliverOpenSourceModuleViaDm({
      user: interaction.user,
      guildId: interaction.guildId || interaction.guild?.id,
      moduleId,
      state,
    });
    return interaction.followUp({
      content: result.ok
        ? `📩 ส่งโค้ด Open Source ของ **${result.mod.name}** (\`${result.mod.id}\`) พร้อมเครดิต **${result.developerCredit}** เข้า **DM** เรียบร้อยแล้ว`
        : result.error,
      ephemeral: true,
    });
  }
}
