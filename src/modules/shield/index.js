import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import {
  MODULE_GROUPS,
  getAllModules,
  getModuleChannelId,
  getModuleConfig,
  getModuleCounts,
  getModulesByCategory,
  getModulesByGroup,
  isModuleEnabled,
  registerModules,
} from '../registry.js';

export function buildShieldStatusPanel(guild, state) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const shieldMods = getModulesByCategory('shield');

  const lines = shieldMods.map((mod) => {
    const enabled = isModuleEnabled(state, mod.id);
    const badge = enabled ? '🟢' : '🔴';
    const chId = getModuleChannelId(state, mod.id);
    const chText = chId ? ` • <#${chId}>` : '';
    return `${badge} ${mod.emoji} **${mod.name}** (\`${mod.id}\`)${chText}`;
  });

  const spamCfg = getModuleConfig(state, 'spam_protection');
  const raidCfg = getModuleConfig(state, 'anti_raid');
  const nukeCfg = getModuleConfig(state, 'anti_nuke');
  lines.push(
    `\n⚙️ **เกณฑ์ป้องกัน:** Spam \`${spamCfg.maxMessages}/${spamCfg.windowSeconds}s\` • Anti-Raid \`${raidCfg.joinThreshold}/${raidCfg.windowSeconds}s\` • Anti-Nuke \`${nukeCfg.actionThreshold}/${nukeCfg.windowSeconds}s\``,
  );

  const lockdownActive = Boolean(state?.lockdown?.active);
  if (lockdownActive) {
    lines.push('🚨 **สถานะฉุกเฉิน:** เซิร์ฟเวอร์กำลังอยู่ในโหมด **LOCKDOWN**');
  }

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • Raid Shield (14 ระบบ)', iconURL: guildIcon })
    .setTitle('🛡️ สถานะระบบป้องกันความปลอดภัย (Shield Status)')
    .setDescription(lines.join('\n').slice(0, 4096))
    .setColor(lockdownActive ? 0xed4245 : 0x57f287)
    .setFooter({ text: 'PANEL:SHIELD_STATUS', iconURL: guildIcon })
    .setTimestamp();

  // Discord limit: max 5 ActionRows * 5 buttons = 25; 14 shield toggles = 3 rows + 1 control row = 4 rows!
  const toggleButtons = shieldMods.map((mod) => {
    const enabled = isModuleEnabled(state, mod.id);
    return new ButtonBuilder()
      .setCustomId(`shield:toggle:${mod.id}`)
      .setLabel(mod.name.replace(/^ระบบ/, '').slice(0, 16))
      .setEmoji(enabled ? '🟢' : '🔴')
      .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
  });

  const rows = [];
  for (let i = 0; i < toggleButtons.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(toggleButtons.slice(i, i + 5)));
  }

  const controlRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('shield:refresh')
      .setLabel('รีเฟรชสถานะ')
      .setEmoji('🔄')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(lockdownActive ? 'shield:unlock' : 'shield:lockdown')
      .setLabel(lockdownActive ? 'ปลดล็อกเซิร์ฟเวอร์' : 'ล็อกเซิร์ฟเวอร์ฉุกเฉิน')
      .setEmoji(lockdownActive ? '🔓' : '🚨')
      .setStyle(lockdownActive ? ButtonStyle.Success : ButtonStyle.Danger),
  );
  if (rows.length < 5) {
    rows.push(controlRow);
  }

  return { embeds: [embed], components: rows };
}

export async function syncShieldStatusMessage(guild, state) {
  const panel = state?.panels?.shieldStatus;
  if (!guild || !panel?.channelId || !panel?.messageId) return false;
  try {
    const channel = guild.channels.cache.get(panel.channelId)
      || await guild.channels.fetch(panel.channelId);
    if (!channel?.messages?.fetch) return false;
    const message = await channel.messages.fetch(panel.messageId);
    if (!message?.edit) return false;
    await message.edit(buildShieldStatusPanel(guild, state));
    return true;
  } catch {
    // Deleted or inaccessible panel: leave state intact so /shield status can replace it.
    return false;
  }
}

export function buildLockdownPanel(guild, state) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const active = Boolean(state?.lockdown?.active);

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • Emergency Control', iconURL: guildIcon })
    .setTitle(
      active
        ? '🚨 เซิร์ฟเวอร์กำลังถูกล็อกฉุกเฉิน (LOCKDOWN)'
        : '🔒 ระบบล็อกเซิร์ฟเวอร์ฉุกเฉิน (Server Lockdown)',
    )
    .setDescription(
      active
        ? '> ห้องแชททั้งหมดถูกระงับการส่งข้อความสำหรับ `@everyone` ชั่วคราว\n> กดปุ่ม **ปลดล็อกเซิร์ฟเวอร์** ด้านล่างเพื่อคืนค่าสิทธิ์เดิมทั้งหมด'
        : '> ใช้ในกรณีฉุกเฉินเมื่อถูกสแปมหรือถูกบุกเซิร์ฟเวอร์\n> กดปุ่มด้านล่างเพื่อระงับข้อความทั้งหมดทันที (ระบบจะจำสิทธิ์เดิมไว้เพื่อปลดล็อกได้)',
    )
    .setColor(active ? 0xed4245 : 0xe67e22)
    .setFooter({ text: 'PANEL:SERVER_LOCKDOWN', iconURL: guildIcon })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('shield:lockdown')
      .setLabel('ล็อกเซิร์ฟเวอร์ทันที')
      .setEmoji('🚨')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(active),
    new ButtonBuilder()
      .setCustomId('shield:unlock')
      .setLabel('ปลดล็อกและคืนค่าสิทธิ์เดิม')
      .setEmoji('🔓')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!active),
  );

  return { embeds: [embed], components: [row] };
}

export function buildAbilitySummaryPanel(guild, state) {
  const guildIcon = guild.iconURL({ size: 256 }) || undefined;
  const counts = getModuleCounts();
  const all = getAllModules();
  const shieldMods = getModulesByCategory('shield');

  const coreEnabled = getModulesByCategory('core').filter((m) => isModuleEnabled(state, m.id)).length;
  const shieldEnabled = shieldMods.filter((m) => isModuleEnabled(state, m.id)).length;
  const customizedCount = all.filter(
    (m) => state?.modules?.[m.id]?.config && Object.keys(state.modules[m.id].config).length > 0,
  ).length;
  const channelBoundCount = all.filter((m) => Boolean(getModuleChannelId(state, m.id))).length;

  const groupLines = Object.values(MODULE_GROUPS)
    .filter((g) => g.id !== 'security')
    .map((g) => {
      const mods = getModulesByGroup(g.id);
      const onCount = mods.filter((m) => isModuleEnabled(state, m.id)).length;
      return `${g.emoji} **${g.label}** — เปิด **${onCount}/${mods.length}** ระบบ`;
    });

  const shieldLines = shieldMods.map((mod) => {
    const enabled = isModuleEnabled(state, mod.id);
    const chId = getModuleChannelId(state, mod.id);
    return `${enabled ? '🟢' : '⚪'} ${mod.emoji} **${mod.name}** (\`${mod.id}\`)${chId ? ` → <#${chId}>` : ''}`;
  });

  const mid = Math.ceil(groupLines.length / 2);
  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • Ability Summary (v2.3)', iconURL: guildIcon })
    .setTitle(`📋 หน้าสรุปความสามารถทั้งหมด (${counts.total} ระบบ)`)
    .setDescription(
      `สถาปัตยกรรม **Modular Plug and Play** • รวมทั้งหมด **${counts.total}** ระบบ\n` +
        `• Core Functions: เปิด **${coreEnabled}/${counts.core}** ระบบ\n` +
        `• Raid Shield: เปิด **${shieldEnabled}/${counts.shield}** ระบบ\n` +
        `• ผูกห้อง/พร้อมใช้งาน: **${channelBoundCount}** ระบบ • ปรับแต่ง Config: **${customizedCount}** ระบบ`,
    )
    .addFields(
      { name: '🧩 หมวด Core Functions (ส่วนที่ 1)', value: groupLines.slice(0, mid).join('\n').slice(0, 1024) || '-', inline: false },
      { name: '🧩 หมวด Core Functions (ส่วนที่ 2)', value: groupLines.slice(mid).join('\n').slice(0, 1024) || '-', inline: false },
      { name: `🛡️ Raid Shield (${counts.shield} ระบบ)`, value: shieldLines.join('\n').slice(0, 1024) || '-', inline: false },
    )
    .setColor(0x5865f2)
    .setFooter({ text: 'PANEL:ABILITY_SUMMARY', iconURL: guildIcon })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('summary:refresh')
      .setLabel('อัปเดตสรุป')
      .setEmoji('🔄')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('mod:open:core1')
      .setLabel(`เปิด-ปิดทุกระบบ (${counts.total})`)
      .setEmoji('🎛️')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('shield:open_status')
      .setLabel(`ดูสถานะ Raid Shield (${counts.shield})`)
      .setEmoji('🛡️')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

// 14 Raid Shield Systems ของ Yume Network (7 หลัก + 7 ขั้นสูง)
export const SHIELD_MODULES = [
  {
    id: 'spam_protection',
    name: 'ระบบป้องกันสแปม',
    emoji: '🚫',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ตรวจจับข้อความซ้ำ ส่งถี่ ลิงก์เชิญ และแท็กจำนวนมาก พร้อมปรับเกณฑ์และ Timeout ได้',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: null,
    capabilities: ['auto-moderation', 'event', 'configurable'],
    configSchema: {
      windowSeconds: { type: 'number', label: 'ช่วงเวลาตรวจสอบ (วินาที)', default: 6, min: 2, max: 60 },
      maxMessages: { type: 'number', label: 'จำนวนข้อความสูงสุดในช่วงเวลา', default: 5, min: 2, max: 20 },
      duplicateThreshold: { type: 'number', label: 'จำนวนข้อความซ้ำที่ถือว่าสแปม', default: 3, min: 2, max: 10 },
      maxMentions: { type: 'number', label: 'จำนวนการแท็กผู้ใช้สูงสุดต่อข้อความ', default: 5, min: 2, max: 25 },
      blockInvites: { type: 'boolean', label: 'บล็อกลิงก์เชิญ Discord ภายนอก', default: true },
      blockEveryonePing: { type: 'boolean', label: 'บล็อกการแท็ก @everyone / @here โดยไม่ได้รับอนุญาต', default: true },
      warnBeforeTimeout: { type: 'number', label: 'จำนวนครั้งที่เตือนก่อน Timeout อัตโนมัติ', default: 3, min: 1, max: 10 },
      autoTimeoutMinutes: { type: 'number', label: 'ระยะเวลา Timeout อัตโนมัติ (นาที)', default: 5, min: 1, max: 1440 },
    },
  },
  {
    id: 'anti_raid',
    name: 'ระบบป้องกันการบุกเซิร์ฟเวอร์',
    emoji: '⚔️',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ตรวจจับการเข้าเซิร์ฟเวอร์ผิดปกติ กรองบัญชีสร้างใหม่ และเลือก Auto-Lockdown ได้',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: null,
    capabilities: ['auto-moderation', 'event', 'configurable'],
    configSchema: {
      windowSeconds: { type: 'number', label: 'ช่วงเวลาตรวจสอบการเข้าเซิร์ฟเวอร์ (วินาที)', default: 10, min: 3, max: 120 },
      joinThreshold: { type: 'number', label: 'จำนวนคนเข้าพร้อมกันที่แจ้งเตือน Raid', default: 6, min: 2, max: 50 },
      alertCooldownSeconds: { type: 'number', label: 'ระยะห่างการแจ้งเตือนซ้ำ (วินาที)', default: 30, min: 5, max: 300 },
      minAccountAgeHours: { type: 'number', label: 'แจ้งเตือนบัญชีที่สร้างใหม่กว่า (ชั่วโมง, 0 = ปิด)', default: 0, min: 0, max: 720 },
      autoLockdownOnRaid: { type: 'boolean', label: 'ล็อกเซิร์ฟเวอร์อัตโนมัติทันทีเมื่อพบ Raid Burst', default: false },
    },
  },
  {
    id: 'admin_management',
    name: 'ระบบเฝ้าระวังแอดมิน',
    emoji: '👁️',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ตรวจสอบและแจ้งเตือนการเพิ่มสิทธิ์ระดับสูง ลบช่อง หรือแบนสมาชิกจาก Audit Log',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: null,
    capabilities: ['audit', 'event', 'configurable'],
    configSchema: {
      watchRoleUpdates: { type: 'boolean', label: 'เฝ้าระวังการเพิ่มสิทธิ์อันตรายในยศ', default: true },
      watchMemberRoleEscalation: { type: 'boolean', label: 'เฝ้าระวังการมอบยศสิทธิ์สูงให้สมาชิก', default: true },
      watchChannelDeletes: { type: 'boolean', label: 'เฝ้าระวังการลบแชนแนล', default: true },
      watchBans: { type: 'boolean', label: 'เฝ้าระวังการแบนสมาชิกพร้อมดึงผู้ดำเนินการ', default: true },
    },
  },
  {
    id: 'intercept_logging',
    name: 'ระบบห้องดักแชท',
    emoji: '📡',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'บันทึกกิจกรรมที่น่าสงสัยทั้งหมดลงในแชนแนลที่กำหนด',
    defaultEnabled: true,
    requiresChannel: true,
    defaultChannelKey: 'mod_logs',
    capabilities: ['audit', 'configurable'],
    configSchema: {
      includeMessagePreview: { type: 'boolean', label: 'แนบตัวอย่างข้อความต้องสงสัยใน Log', default: true },
      logLockdownEvents: { type: 'boolean', label: 'บันทึกเหตุการณ์ Lockdown / Unlock ลงห้องดักแชท', default: true },
    },
  },
  {
    id: 'shield_status',
    name: 'ระบบตรวจสอบสถานะการป้องกัน',
    emoji: '🛡️',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'แผงควบคุมแสดงสถานะและเกณฑ์ป้องกันของแต่ละระบบแบบแยกรายตัว',
    defaultEnabled: true,
    requiresChannel: true,
    defaultChannelKey: 'mod_logs',
    capabilities: ['panel', 'button', 'slash-command'],
    commands: ['/shield'],
    panelBuilder: buildShieldStatusPanel,
  },
  {
    id: 'server_lockdown',
    name: 'ระบบล็อกเซิร์ฟเวอร์ฉุกเฉิน',
    emoji: '🚨',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ปุ่ม/คำสั่งระงับข้อความทั้งหมดทันที พร้อมปลดล็อกคืนค่าสิทธิ์เดิมและแจ้งเตือนห้องแชท',
    defaultEnabled: true,
    requiresChannel: true,
    defaultChannelKey: 'mod_logs',
    capabilities: ['panel', 'button', 'slash-command', 'configurable'],
    commands: ['/shield'],
    panelBuilder: buildLockdownPanel,
    configSchema: {
      notifyGeneralChat: { type: 'boolean', label: 'ส่งประกาศแจ้งสมาชิกในห้องแชทรวมเมื่อ Lockdown / Unlock', default: false },
      lockReason: { type: 'string', label: 'เหตุผลการล็อกฉุกเฉิน', default: 'ตรวจพบเหตุฉุกเฉินในเซิร์ฟเวอร์', maxLength: 200 },
    },
  },
  {
    id: 'ability_summary',
    name: 'หน้าสรุปความสามารถ',
    emoji: '📋',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'สรุปรายการคุณสมบัติทั้งหมด (86 ระบบ) และสถานะการทำงาน',
    defaultEnabled: true,
    requiresChannel: true,
    defaultChannelKey: 'mod_logs',
    capabilities: ['panel', 'button', 'slash-command'],
    commands: ['/yume'],
    panelBuilder: buildAbilitySummaryPanel,
  },
  // --- Advanced 7 Raid Shield Systems ---
  {
    id: 'anti_nuke',
    name: 'ระบบป้องกันยึดเซิร์ฟเวอร์ (Extra Anti-Nuke)',
    emoji: '☢️',
    category: 'shield',
    group: 'security',
    version: '2.5.0',
    description: 'ตรวจจับลบ/สร้างห้อง ยศ แบน เตะ แก้เซิร์ฟเวอร์ต่อเนื่อง พร้อม Auto-Lockdown, Quarantine, ถอดสิทธิ์ครบ 8 ตัว และ Self-Healing Rollback',
    defaultEnabled: false,
    requiresChannel: false,
    defaultChannelKey: 'mod_logs',
    capabilities: ['auto-moderation', 'audit', 'rollback', 'configurable'],
    configSchema: {
      windowSeconds: { type: 'number', label: 'ช่วงเวลาตรวจสอบ (วินาที)', default: 15, min: 3, max: 120 },
      actionThreshold: { type: 'number', label: 'จำนวนการลบ/แบนสูงสุดก่อนถอดสิทธิ์', default: 3, min: 2, max: 20 },
      stripDangerousRoles: { type: 'boolean', label: 'ถอดยศสิทธิ์สูงทันทีเมื่อทริกเกอร์', default: true },
      autoLockdownOnNuke: { type: 'boolean', label: 'เปิด Lockdown อัตโนมัติเมื่อโดน Nuke', default: true },
      autoRollbackPerms: { type: 'boolean', label: 'คืนค่าสิทธิ์ Role อัตโนมัติ (Self-Healing)', default: true },
      quarantineRoleId: { type: 'string', label: 'Role ID กักกัน (Quarantine)', default: '', maxLength: 30 },
      trustedRoleIds: { type: 'string', label: 'Role IDs ที่ยกเว้นใน Whitelist (คั่นด้วยจุลภาค)', default: '', maxLength: 200 },
      trustedUserIds: { type: 'string', label: 'User IDs ที่ยกเว้นใน Whitelist (คั่นด้วยจุลภาค)', default: '', maxLength: 200 },
    },
  },
  {
    id: 'anti_rogue_bot',
    name: 'ระบบป้องกันบอทแปลกปลอม (Anti-Rogue Bot)',
    emoji: '🤖',
    category: 'shield',
    group: 'security',
    version: '2.5.0',
    description: 'ตรวจจับบอทใหม่ที่ถูกแอบเชิญเข้าเซิร์ฟเวอร์โดยไม่อยู่ใน Whitelist แล้วเตะ/แบนบอทพร้อมถอดสิทธิ์ผู้เชิญทันที',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: 'mod_logs',
    capabilities: ['auto-moderation', 'audit', 'configurable'],
    configSchema: {
      botWhitelistIds: { type: 'string', label: 'Bot IDs ที่อนุญาต (คั่นด้วยจุลภาค)', default: '', maxLength: 400 },
      action: {
        type: 'select',
        label: 'การจัดการบอทแปลกปลอม',
        default: 'kick',
        options: [
          { value: 'kick', label: 'เตะบอทออกทันที (Kick)' },
          { value: 'ban', label: 'แบนบอทถาวร (Ban)' },
        ],
      },
      allowOwnerAdd: { type: 'boolean', label: 'อนุญาตถ้าเจ้าของเซิร์ฟเวอร์เชิญเอง', default: true },
      stripInviterRoles: { type: 'boolean', label: 'ถอดยศสิทธิ์สูงจากคนที่แอบเชิญบอท', default: true },
    },
  },
  {
    id: 'webhook_guard',
    name: 'ระบบเฝ้าระวัง Webhook แปลกปลอม',
    emoji: '🪝',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ตรวจจับการสร้างหรือแก้ไข Webhook และลบ Webhook ที่ไม่ได้รับอนุญาตได้อัตโนมัติ',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: 'mod_logs',
    capabilities: ['audit', 'event', 'configurable'],
    configSchema: {
      autoDeleteUnauthorized: { type: 'boolean', label: 'ลบ Webhook แปลกปลอมที่เพิ่งสร้างอัตโนมัติ', default: false },
    },
  },
  {
    id: 'word_link_filter',
    name: 'ระบบกรองคำหยาบและลิงก์อันตราย',
    emoji: '🤬',
    category: 'shield',
    group: 'security',
    version: '2.5.0',
    description: 'ตรวจจับคำต้องห้าม (กันเลี่ยงคำ Homoglyph/Zero-Width), ลิงก์ฟิชชิง Masked Links และลิงก์ย่อ URL',
    defaultEnabled: true,
    requiresChannel: false,
    defaultChannelKey: 'mod_logs',
    capabilities: ['auto-moderation', 'event', 'configurable'],
    configSchema: {
      bannedWords: { type: 'string', label: 'คำต้องห้าม (คั่นด้วยจุลภาค)', default: 'scam-nitro,free-nitro-scam', maxLength: 500 },
      blockPhishingLinks: { type: 'boolean', label: 'บล็อกลิงก์ฟิชชิงปลอมแปลง Discord/Steam', default: true },
      blockShorteners: { type: 'boolean', label: 'บล็อกลิงก์ย่อ URL (bit.ly, tinyurl ฯลฯ)', default: false },
    },
  },
  {
    id: 'captcha_verify',
    name: 'ระบบยืนยันตัวตนหลายชั้น (Captcha)',
    emoji: '🧩',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'เสริมด่านตอบคำถาม/โจทย์เลขผ่าน Modal เมื่อกดปุ่ม Verify เพื่อกันบอทคลิกอัตโนมัติ',
    defaultEnabled: false,
    requiresChannel: false,
    capabilities: ['modal', 'button'],
  },
  {
    id: 'alt_detector',
    name: 'ระบบตรวจจับบัญชีสำรอง (Alt Detector)',
    emoji: '🕵️',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'ประเมินคะแนนความเสี่ยงบัญชีใหม่และส่งปุ่ม อนุญาต/เตะ/แบน ให้ทีมงานตัดสิน',
    defaultEnabled: true,
    requiresChannel: true,
    defaultChannelKey: 'mod_logs',
    capabilities: ['event', 'button', 'configurable'],
    configSchema: {
      suspiciousAgeHours: { type: 'number', label: 'อายุบัญชีที่เข้าข่ายใหม่ผิดปกติ (ชม.)', default: 24, min: 1, max: 720 },
      alertScoreThreshold: { type: 'number', label: 'เกณฑ์คะแนนความเสี่ยงที่แจ้งเตือน (0–105)', default: 60, min: 20, max: 105 },
    },
  },
  {
    id: 'slowmode_auto',
    name: 'ระบบ Dynamic Auto-Slowmode',
    emoji: '🐢',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'เปิด Slowmode ชั่วคราวอัตโนมัติเมื่อห้องแชทไหลเร็วผิดปกติ แล้วคืนค่าเมื่อสงบลง',
    defaultEnabled: false,
    requiresChannel: false,
    capabilities: ['auto-moderation', 'event', 'configurable'],
    configSchema: {
      windowSeconds: { type: 'number', label: 'ช่วงเวลาวัดความเร็วแชท (วินาที)', default: 10, min: 3, max: 60 },
      triggerMessages: { type: 'number', label: 'จำนวนข้อความต่อช่วงเวลาที่เริ่มเปิด Slowmode', default: 15, min: 5, max: 100 },
      slowmodeSeconds: { type: 'number', label: 'หน่วงเวลา Slowmode (วินาที)', default: 5, min: 1, max: 120 },
      restoreAfterSeconds: { type: 'number', label: 'ปิด Slowmode อัตโนมัติหลังผ่านไป (วินาที)', default: 60, min: 10, max: 600 },
    },
  },
  {
    id: 'raid_panic_lock',
    name: 'ระบบขยายการล็อกฉุกเฉิน (Panic Lock)',
    emoji: '🔐',
    category: 'shield',
    group: 'security',
    version: '2.2.0',
    description: 'เสริมโหมด Lockdown ให้ระงับคำเชิญเซิร์ฟเวอร์, Reaction และ Thread ใหม่พร้อมกัน',
    defaultEnabled: true,
    requiresChannel: false,
    capabilities: ['auto-moderation'],
  },
];

export function registerShieldModules() {
  registerModules(SHIELD_MODULES);
}
