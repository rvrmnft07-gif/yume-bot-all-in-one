import {
  ActionRowBuilder,
  ApplicationCommandType,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContextMenuCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  WebhookClient,
} from 'discord.js';
import { ENV } from './config.js';
import { getCommandsForProfile } from './botProfiles.js';
import { getGuildChannelInventory } from './modules/features/channelGuard.js';
import { installInteractionCleanup } from './modules/features/messageCleanup.js';
import { recordDashboardSystemEvent } from './modules/features/systemChangelog.js';
import {
  updateRollingBoardAcrossScope,
  upsertSystemMessagesAcrossScope,
} from './modules/core/singleMessage.js';
import { buildTogglePanel } from './modules/controlPanel.js';
import {
  buildGiveawayPayload,
  buildInteractivePollPayload,
  buildSuggestionPayload,
  finalizeGiveaway,
  pickRandomWinners,
  scheduleGiveawayFinish,
} from './modules/core/interactiveFeatures.js';
import {
  handleAutoRespondCommand,
  handleFeedCommand,
  handleScheduleCommand,
  handleStickyCommand,
  handleTempRoleCommand,
} from './modules/features/automation.js';
import {
  handleBadgesCommand,
  handleBirthdayCommand,
  handleLeaderboardCommand,
  handleMinigameCommand,
  handleProfileCommand,
  handleQotdCommand,
  handleRankCommand,
} from './modules/features/community.js';
import {
  handleDailyCommand,
  handleEconomyCommand,
  handleOrderCommand,
  handleShopCommand,
  handleVouchCommand,
} from './modules/features/economy.js';
import {
  handleGangCommand,
  handlePartyCommand,
} from './modules/features/gang.js';
import {
  handleBackupCommand,
  handleHealthCommand,
} from './modules/features/infra.js';
import { refreshBotPresence } from './modules/features/botPresence.js';
import {
  handleMaintenanceCommand,
  shouldBlockInteractionForMaintenance,
} from './modules/features/maintenance.js';
import { handleOpenSourceCommand } from './modules/features/openSourceShare.js';
import {
  handleApplyCommand,
  handleModNoteCommand,
  handleShiftCommand,
  handleWarnCommand,
} from './modules/features/staffMod.js';
import {
  handleMusicCommand,
  handleVoiceCommand,
} from './modules/features/voiceMedia.js';
import { handleRoleCreateCommand } from './modules/features/roleManager.js';
import { handleScanCommand } from './modules/features/serverScanner.js';
import {
  getSetupPermissionReport,
  handleSetupWizardCommand,
  isBotAdmin,
} from './modules/features/setupWizard.js';
import { disableModuleSafely, enableModuleWithLoading, plugModule } from './modules/plugAndPlay.js';
import {
  applyModuleToggle,
  getAllModules,
  getModule,
  getModuleChannelId,
  getModuleConfig,
  getModulesByCategory,
  isModuleEnabled,
  syncDefaultModuleChannels,
} from './modules/registry.js';
import {
  buildAbilitySummaryPanel,
  buildShieldStatusPanel,
  syncShieldStatusMessage,
} from './modules/shield/index.js';
import {
  activateServerLockdown,
  deactivateServerLockdown,
} from './modules/shield/raidShield.js';
import { setupServer } from './setupServer.js';
import { updateServerStats } from './stats.js';
import {
  appendAuditLog,
  getGiveawayRecord,
  getInviteCount,
  getTopInviters,
  getUserSavedRoles,
  loadState,
  saveGiveawayRecord,
  savePollRecord,
  saveState,
  saveSuggestionRecord,
  saveUserRoles,
  withGuildContext,
} from './storage.js';

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('role-create')
    .setDescription('เจ้าของเซิร์ฟเวอร์สร้างยศ เลือกสี และกำหนดสิทธิ์แบบทีละหมวด'),

  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('สร้างโครงสร้าง 13 หมวดหมู่, ห้องต่างๆ, ยศ และปุ่มกดอัตโนมัติ'),

  new SlashCommandBuilder()
    .setName('bot-setup')
    .setDescription('วิซาร์ดตรวจสิทธิ์บอท ตั้ง Admin ID สูงสุด 5 คน และเริ่มติดตั้งเซิร์ฟเวอร์'),

  new SlashCommandBuilder()
    .setName('plug')
    .setDescription('Plug & Play: เชื่อมโยงฟังก์ชันเข้ากับแชนแนลหรือหมวดหมู่ปลายทางด้วย ID')
    .addStringOption((opt) =>
      opt.setName('module').setDescription('เลือกฟังก์ชันที่ต้องการเปิดใช้งาน').setRequired(true).setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt.setName('channel_id').setDescription('วาง Channel ID หรือ Category ID (เว้นว่าง = ค่าเริ่มต้น)').setRequired(false),
    ),

  new SlashCommandBuilder()
    .setName('unplug')
    .setDescription('ปิดฟังก์ชันและลบเฉพาะข้อความ/ปุ่มของบอท (ไม่ลบแชนแนลเดิมของเซิร์ฟเวอร์)')
    .addStringOption((opt) =>
      opt.setName('module').setDescription('เลือกฟังก์ชันที่ต้องการปิด').setRequired(true).setAutocomplete(true),
    ),

  new SlashCommandBuilder()
    .setName('yume')
    .setDescription('เปิดหน้าสรุปความสามารถทั้งหมดของ Yume Network (91 ระบบ)'),

  new SlashCommandBuilder()
    .setName('modules')
    .setDescription('แผงเปิด-ปิดทุกระบบแบบแยกเดี่ยว, ซิงค์ห้อง และดูรายละเอียด (91 ระบบ)')
    .addSubcommand((sub) => sub.setName('panel').setDescription('เปิดแผงปุ่มกดเปิด-ปิดทุกระบบ'))
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('สลับเปิด-ปิดระบบที่เลือก')
        .addStringOption((opt) => opt.setName('module').setDescription('เลือกระบบ').setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('info')
        .setDescription('ดูเวอร์ชัน, ห้องที่ผูก และการตั้งค่าปัจจุบันของโมดูล')
        .addStringOption((opt) => opt.setName('module').setDescription('เลือกระบบ').setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sub) => sub.setName('sync').setDescription('ผูกห้องค่าเริ่มต้นให้อัตโนมัติสำหรับโมดูลที่ยังไม่ได้ผูกห้อง'))
    .addSubcommand((sub) => sub.setName('all-on').setDescription('เปิดใช้งานครบทุกระบบทันที'))
    .addSubcommand((sub) => sub.setName('all-off').setDescription('ปิดใช้งานทุกระบบ (ไม่ลบแชนแนลเดิม)')),

  new SlashCommandBuilder()
    .setName('shield')
    .setDescription('จัดการระบบป้องกันความปลอดภัย Raid Shield (15 ระบบ)')
    .addSubcommand((sub) => sub.setName('status').setDescription('แสดงสถานะเปิด-ปิดของแต่ละระบบแบบแยกรายตัว'))
    .addSubcommand((sub) => sub.setName('lockdown').setDescription('ล็อกเซิร์ฟเวอร์ฉุกเฉินทันที (ระงับข้อความทั้งหมด)'))
    .addSubcommand((sub) => sub.setName('unlock').setDescription('ปลดล็อกเซิร์ฟเวอร์และคืนค่าสิทธิ์เดิมทั้งหมด'))
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('สลับเปิด-ปิดระบบ Raid Shield แบบรายตัว')
        .addStringOption((opt) => opt.setName('module').setDescription('เลือกระบบ Raid Shield').setRequired(true).setAutocomplete(true)),
    ),

  new SlashCommandBuilder()
    .setName('admin')
    .setDescription('คำสั่งแอดมินสำหรับจัดการเซิร์ฟเวอร์')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) =>
      sub
        .setName('clear')
        .setDescription('ลบข้อความล่าสุดในห้องนี้')
        .addIntegerOption((opt) => opt.setName('amount').setDescription('จำนวนข้อความ (1–100)').setRequired(true).setMinValue(1).setMaxValue(100)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('timeout')
        .setDescription('ระงับการพิมพ์สมาชิกชั่วคราว')
        .addUserOption((opt) => opt.setName('user').setDescription('สมาชิก').setRequired(true))
        .addIntegerOption((opt) => opt.setName('minutes').setDescription('จำนวนนาที (1–10080)').setRequired(true).setMinValue(1).setMaxValue(10080))
        .addStringOption((opt) => opt.setName('reason').setDescription('เหตุผล')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('kick')
        .setDescription('เตะสมาชิกออกจากเซิร์ฟเวอร์')
        .addUserOption((opt) => opt.setName('user').setDescription('สมาชิก').setRequired(true))
        .addStringOption((opt) => opt.setName('reason').setDescription('เหตุผล')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('ban')
        .setDescription('แบนสมาชิกออกจากเซิร์ฟเวอร์')
        .addUserOption((opt) => opt.setName('user').setDescription('สมาชิก').setRequired(true))
        .addStringOption((opt) => opt.setName('reason').setDescription('เหตุผล')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('slowmode')
        .setDescription('ตั้งค่าโหมดช้า (Slowmode) ให้ห้องปัจจุบัน')
        .addIntegerOption((opt) => opt.setName('seconds').setDescription('วินาที (0 = ปิด, สูงสุด 21600)').setRequired(true).setMinValue(0).setMaxValue(21600)),
    ),

  new SlashCommandBuilder()
    .setName('poll')
    .setDescription('สร้างโพลล์โหวตแบบปุ่มกด Interactive พร้อมแถบเปอร์เซ็นต์')
    .addStringOption((opt) => opt.setName('question').setDescription('คำถาม').setRequired(true))
    .addStringOption((opt) => opt.setName('choices').setDescription('ตัวเลือกคั่นด้วย | เช่น ใช่|ไม่ใช่').setRequired(true)),

  new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('ส่งข้อเสนอแนะแบบ Interactive พร้อมปุ่มโหวตและปุ่มอนุมัติ')
    .addStringOption((opt) => opt.setName('idea').setDescription('รายละเอียดข้อเสนอแนะ').setRequired(true)),

  new SlashCommandBuilder()
    .setName('announce')
    .setDescription('ส่งประกาศข่าวสารทางการไปยังห้องประกาศ')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((opt) => opt.setName('title').setDescription('หัวข้อประกาศ').setRequired(true))
    .addStringOption((opt) => opt.setName('message').setDescription('เนื้อหาประกาศ').setRequired(true))
    .addBooleanOption((opt) => opt.setName('mention_everyone').setDescription('แท็ก @everyone พร้อมประกาศหรือไม่')),

  new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('จัดการกิจกรรมแจกรางวัลแบบปุ่มกดและนับถอยหลังอัตโนมัติ')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('start')
        .setDescription('เริ่มกิจกรรมแจกรางวัลใหม่')
        .addStringOption((opt) => opt.setName('prize').setDescription('ของรางวัล').setRequired(true))
        .addIntegerOption((opt) => opt.setName('minutes').setDescription('ระยะเวลา (นาที)').setMinValue(1).setMaxValue(10080))
        .addIntegerOption((opt) => opt.setName('winners').setDescription('จำนวนผู้โชคดี').setMinValue(1).setMaxValue(20)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('end')
        .setDescription('ปิดกิจกรรมและสุ่มผู้โชคดีทันที')
        .addStringOption((opt) => opt.setName('message_id').setDescription('ID ข้อความกิจกรรม').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('reroll')
        .setDescription('สุ่มผู้โชคดีใหม่จากกิจกรรมที่จบแล้ว')
        .addStringOption((opt) => opt.setName('message_id').setDescription('ID ข้อความกิจกรรม').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('notify')
    .setDescription('ส่งแจ้งเตือนงานผ่าน Webhook ไปยังห้อง webhook-แจ้งเตือนงาน')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((opt) => opt.setName('title').setDescription('หัวข้อแจ้งเตือน').setRequired(true))
    .addStringOption((opt) => opt.setName('message').setDescription('รายละเอียดงาน').setRequired(true)),

  new SlashCommandBuilder().setName('save-roles').setDescription('บันทึกยศปัจจุบันของคุณไว้ในระบบ Role Save'),
  new SlashCommandBuilder().setName('restore-roles').setDescription('กู้คืนยศที่คุณเคยบันทึกไว้'),

  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('ดูจำนวนยอดเชิญสมาชิก หรืออันดับผู้เชิญสูงสุด')
    .addUserOption((opt) => opt.setName('user').setDescription('ผู้ใช้ที่ต้องการตรวจสอบ'))
    .addBooleanOption((opt) => opt.setName('leaderboard').setDescription('แสดงตารางอันดับผู้เชิญสูงสุด')),

  new SlashCommandBuilder()
    .setName('stats')
    .setDescription('บังคับอัปเดตตัวเลขในหมวด SERVER STATS ทันที')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

  new SlashCommandBuilder()
    .setName('rebuild')
    .setDescription('ลบแชนเนลทั้งหมดแล้วสร้างใหม่ทั้งหมดพร้อมตกแต่งอีโมจิ (Administrator เท่านั้น)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  // --- Extended Commands ---
  new SlashCommandBuilder()
    .setName('economy')
    .setDescription('ระบบกระเป๋าเงินและเหรียญประจำเซิร์ฟเวอร์')
    .addSubcommand((sub) =>
      sub.setName('balance').setDescription('เช็กยอดเหรียญ').addUserOption((o) => o.setName('user').setDescription('ผู้ใช้')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('pay')
        .setDescription('โอนเหรียญให้สมาชิกอื่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('grant')
        .setDescription('เพิ่ม/ลดเหรียญสมาชิก (Admin)')
        .addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน (+/-)').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('top').setDescription('อันดับผู้มั่งคั่ง')),

  new SlashCommandBuilder().setName('daily').setDescription('เช็กอินรับเหรียญรายวันพร้อมโบนัส Streak'),

  new SlashCommandBuilder()
    .setName('shop')
    .setDescription('ร้านค้าแลกยศและไอเทมด้วยเหรียญ')
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการสินค้าในร้านค้า'))
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มสินค้าใหม่ (Admin)')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อสินค้า').setRequired(true))
        .addIntegerOption((o) => o.setName('price').setDescription('ราคา (เหรียญ)').setRequired(true).setMinValue(1))
        .addRoleOption((o) => o.setName('role').setDescription('ยศที่ได้รับเมื่อซื้อ'))
        .addStringOption((o) => o.setName('description').setDescription('รายละเอียดสินค้า')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('ลบสินค้า (Admin)')
        .addStringOption((o) => o.setName('item_id').setDescription('รหัสสินค้า').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('buy')
        .setDescription('ซื้อสินค้าจากร้านค้า')
        .addStringOption((o) => o.setName('item_id').setDescription('รหัสสินค้า').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('order')
    .setDescription('จัดการคิวสั่งซื้อส่งงานและออกใบเสร็จ')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('สร้างคิวออเดอร์และใบเสร็จใหม่')
        .addUserOption((o) => o.setName('customer').setDescription('ลูกค้า').setRequired(true))
        .addStringOption((o) => o.setName('item').setDescription('รายการสั่งซื้อ').setRequired(true))
        .addNumberOption((o) => o.setName('price').setDescription('ยอดเงิน (บาท)').setMinValue(0)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('invoice')
        .setDescription('เรียกดูใบเสร็จจากรหัสออเดอร์')
        .addStringOption((o) => o.setName('order_id').setDescription('รหัสออเดอร์ เช่น ORD-0001').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('vouch')
    .setDescription('ให้คะแนนดาวและรีวิวเครดิตร้านค้า')
    .addIntegerOption((o) => o.setName('rating').setDescription('คะแนน (1–5 ดาว)').setRequired(true).setMinValue(1).setMaxValue(5))
    .addStringOption((o) => o.setName('comment').setDescription('ข้อความรีวิว').setRequired(true))
    .addUserOption((o) => o.setName('staff').setDescription('ทีมงานที่ให้บริการ')),

  new SlashCommandBuilder()
    .setName('rank')
    .setDescription('ตรวจสอบระดับ Level และค่า XP')
    .addUserOption((o) => o.setName('user').setDescription('สมาชิก')),

  new SlashCommandBuilder().setName('leaderboard').setDescription('ดูตารางอันดับ Level & XP ของเซิร์ฟเวอร์'),

  new SlashCommandBuilder()
    .setName('profile')
    .setDescription('ดูหรือแก้ไขการ์ดโปรไฟล์สมาชิก')
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('ดูโปรไฟล์').addUserOption((o) => o.setName('user').setDescription('สมาชิก')),
    )
    .addSubcommand((sub) => sub.setName('edit').setDescription('แก้ไขฉายาและแนะนำตัวของคุณ')),

  new SlashCommandBuilder()
    .setName('badges')
    .setDescription('ดูเหรียญตราความสำเร็จของสมาชิก')
    .addUserOption((o) => o.setName('user').setDescription('สมาชิก')),

  new SlashCommandBuilder()
    .setName('birthday')
    .setDescription('จัดการวันเกิดสมาชิก')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('บันทึกวันเกิดของคุณ')
        .addIntegerOption((o) => o.setName('day').setDescription('วันที่ (1–31)').setRequired(true).setMinValue(1).setMaxValue(31))
        .addIntegerOption((o) => o.setName('month').setDescription('เดือน (1–12)').setRequired(true).setMinValue(1).setMaxValue(12)),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการวันเกิดสมาชิก')),

  new SlashCommandBuilder()
    .setName('qotd')
    .setDescription('โพสต์คำถามประจำวัน (QOTD)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((o) => o.setName('question').setDescription('คำถาม (เว้นว่างเพื่อสุ่มจากระบบ)')),

  new SlashCommandBuilder()
    .setName('minigame')
    .setDescription('เล่นมินิเกมในแชทชิงเหรียญรางวัล')
    .addStringOption((o) =>
      o
        .setName('game')
        .setDescription('เลือกเกม')
        .setRequired(true)
        .addChoices(
          { name: '✊ เป่ายิ้งฉุบ', value: 'rps' },
          { name: '🪙 ทายหัว-ก้อย', value: 'coinflip' },
          { name: '🔢 ทายตัวเลข 1–5', value: 'guess' },
          { name: '🧠 ตอบคำถาม Trivia', value: 'trivia' },
        ),
    ),

  new SlashCommandBuilder()
    .setName('gang')
    .setDescription('ระบบสร้างและบริหารจัดการแก๊ง')
    .addSubcommand((sub) =>
      sub.setName('create').setDescription('สร้างแก๊งใหม่').addStringOption((o) => o.setName('name').setDescription('ชื่อแก๊ง').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('invite').setDescription('เชิญสมาชิกเข้าแก๊ง').addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('kick').setDescription('ถอดสมาชิกออกจากแก๊ง').addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('leave').setDescription('ออกจากแก๊งปัจจุบัน (หัวหน้าจะยุบแก๊ง)'))
    .addSubcommand((sub) =>
      sub.setName('info').setDescription('ดูข้อมูลแก๊ง').addStringOption((o) => o.setName('name').setDescription('ชื่อแก๊ง')),
    )
    .addSubcommand((sub) =>
      sub.setName('deposit').setDescription('ฝากเหรียญเข้าคลังแต้มแก๊ง').addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) => sub.setName('leaderboard').setDescription('ตารางอันดับแก๊งยอดเยี่ยม'))
    .addSubcommand((sub) => sub.setName('room').setDescription('สร้างห้องแชทและห้องเสียงส่วนตัวประจำแก๊ง')),

  new SlashCommandBuilder()
    .setName('party')
    .setDescription('ประกาศหาตี้เล่นเกม (LFG)')
    .addStringOption((o) => o.setName('game').setDescription('ชื่อเกม').setRequired(true))
    .addIntegerOption((o) => o.setName('slots').setDescription('จำนวนคนสูงสุด').setMinValue(2).setMaxValue(20))
    .addStringOption((o) => o.setName('note').setDescription('หมายเหตุ / แรงค์')),

  new SlashCommandBuilder()
    .setName('voice')
    .setDescription('สถิติเวลาห้องเสียงและตั้งค่า Lobby ห้องชั่วคราว')
    .addSubcommand((sub) => sub.setName('top').setDescription('อันดับเวลาออนไลน์ห้องเสียง'))
    .addSubcommand((sub) => sub.setName('create-lobby').setDescription('สร้างห้อง Join-to-Create Lobby (Admin)')),

  new SlashCommandBuilder()
    .setName('music')
    .setDescription('เล่นเพลง/เพลย์ลิสต์/วิทยุ 24/7, เอฟเฟกต์ EQ, เนื้อเพลง และสถิติ (พร้อมแผงปักหมุดถาวร)')
    .addSubcommand((sub) =>
      sub.setName('play').setDescription('เล่นเพลงจากชื่อเพลง, YouTube/Playlist, Spotify/SoundCloud หรือ URL').addStringOption((o) => o.setName('query').setDescription('ชื่อเพลงหรือลิงก์').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('search').setDescription('ค้นหาเพลง 5 อันดับแรกแล้วเลือกเวอร์ชันที่ต้องการ').addStringOption((o) => o.setName('query').setDescription('คำค้นหาเพลง').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('radio')
        .setDescription('เปิดสถานีวิทยุ 24/7 ในห้องเสียง')
        .addStringOption((o) =>
          o
            .setName('station')
            .setDescription('รหัสสถานี (lofi, jpop, tpop, gaming หรือรหัสสถานีที่เพิ่มเอง)')
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('pause').setDescription('พักหรือเล่นเพลงต่อ'))
    .addSubcommand((sub) =>
      sub
        .setName('volume')
        .setDescription('ปรับระดับเสียงเครื่องเล่นเพลง (0–200%)')
        .addIntegerOption((o) => o.setName('percent').setDescription('ระดับเสียง (%)').setRequired(true).setMinValue(0).setMaxValue(200)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('seek')
        .setDescription('กรอเพลงไปที่เวลาที่กำหนด (เช่น 1:30 หรือ 90)')
        .addStringOption((o) => o.setName('time').setDescription('เวลาเช่น 90 หรือ 1:30').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('filter')
        .setDescription('เปลี่ยนเอฟเฟกต์เสียง FFmpeg EQ แบบเรียลไทม์')
        .addStringOption((o) =>
          o
            .setName('preset')
            .setDescription('เลือก Preset เสียง')
            .setRequired(true)
            .addChoices(
              { name: 'ปกติ (Normal)', value: 'normal' },
              { name: 'Bass Boost (เบสหนัก)', value: 'bassboost' },
              { name: 'Nightcore (เร็วใส)', value: 'nightcore' },
              { name: '8D Surround', value: '8d' },
              { name: 'Lo-Fi Warm', value: 'lofi' },
              { name: 'Karaoke', value: 'karaoke' },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('loop')
        .setDescription('ตั้งค่าโหมดเล่นซ้ำ (ปิด / เพลงเดียว / ทั้งคิว)')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('โหมดเล่นซ้ำ (เว้นว่างเพื่อสลับวน)')
            .addChoices(
              { name: 'ปิดเล่นซ้ำ', value: 'off' },
              { name: 'วนเพลงเดียว', value: 'track' },
              { name: 'วนทั้งคิว', value: 'queue' },
            ),
        ),
    )
    .addSubcommand((sub) => sub.setName('shuffle').setDescription('เปิด/ปิดการสุ่มลำดับคิวเพลง'))
    .addSubcommand((sub) => sub.setName('skip').setDescription('ข้ามเพลงปัจจุบัน (รองรับ Vote Skip)'))
    .addSubcommand((sub) =>
      sub
        .setName('skipto')
        .setDescription('กระโดดข้ามไปยังลำดับเพลงในคิว')
        .addIntegerOption((o) => o.setName('position').setDescription('ลำดับในคิว (1, 2, ...)').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('ลบเพลงออกจากคิวตามลำดับ')
        .addIntegerOption((o) => o.setName('position').setDescription('ลำดับในคิว (1, 2, ...)').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('move')
        .setDescription('ย้ายลำดับเพลงในคิว')
        .addIntegerOption((o) => o.setName('from').setDescription('ตำแหน่งเดิม').setRequired(true).setMinValue(1))
        .addIntegerOption((o) => o.setName('to').setDescription('ตำแหน่งใหม่').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) => sub.setName('clear').setDescription('ล้างคิวเพลงที่รออยู่ทั้งหมด'))
    .addSubcommand((sub) => sub.setName('queue').setDescription('แสดงคิวเพลงปัจจุบัน'))
    .addSubcommand((sub) => sub.setName('favorites').setDescription('ดูและกดเล่นเพลงจากรายการโปรด'))
    .addSubcommand((sub) =>
      sub
        .setName('playlist')
        .setDescription('บันทึก/โหลด Custom Playlist ในฐานข้อมูล SQLite')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('คำสั่ง Playlist')
            .setRequired(true)
            .addChoices(
              { name: 'บันทึกคิวปัจจุบัน (save)', value: 'save' },
              { name: 'โหลดมาเล่น (load)', value: 'load' },
              { name: 'ดูรายการทั้งหมด (list)', value: 'list' },
              { name: 'ลบเพลย์ลิสต์ (delete)', value: 'delete' },
            ),
        )
        .addStringOption((o) => o.setName('name').setDescription('ชื่อ Playlist'))
        .addBooleanOption((o) => o.setName('shared').setDescription('แชร์ให้ทุกคนในเซิร์ฟเวอร์ใช้ร่วมกัน (เฉพาะ save)')),
    )
    .addSubcommand((sub) => sub.setName('lyrics').setDescription('แสดงเนื้อเพลงของเพลงที่กำลังเล่น'))
    .addSubcommand((sub) => sub.setName('stats').setDescription('ดูอันดับเพลงที่ถูกเปิดบ่อยที่สุดในเซิร์ฟเวอร์'))
    .addSubcommand((sub) => sub.setName('autoplay').setDescription('เปิด/ปิด AutoPlay เพลงใกล้เคียงเมื่อคิวหมด'))
    .addSubcommand((sub) => sub.setName('247').setDescription('เปิด/ปิด โหมดอยู่ในห้องเสียง 24/7'))
    .addSubcommand((sub) => sub.setName('stop').setDescription('หยุดเล่นและล้างคิว (คงแผงควบคุมไว้)'))
    .addSubcommand((sub) => sub.setName('leave').setDescription('ออกจากห้องเสียงและล้างคิว'))
    .addSubcommand((sub) => sub.setName('panel').setDescription('ปักหมุดแผงควบคุมเพลงในห้องเพลง')),

  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('ระบบเตือนสะสมโทษสมาชิก')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มคำเตือนสมาชิก')
        .addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('เหตุผล').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('ดูประวัติคำเตือน').addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('clear').setDescription('ล้างคำเตือนทั้งหมด').addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('modnote')
    .setDescription('บันทึกหมายเหตุลับเฉพาะทีมงาน')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มหมายเหตุ')
        .addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true))
        .addStringOption((o) => o.setName('note').setDescription('ข้อความ').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('ดูหมายเหตุ').addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('ลบหมายเหตุ')
        .addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true))
        .addIntegerOption((o) => o.setName('index').setDescription('ลำดับที่').setRequired(true).setMinValue(1)),
    ),

  new SlashCommandBuilder().setName('apply').setDescription('กรอกใบสมัครเข้าทีมงานเซิร์ฟเวอร์'),

  new SlashCommandBuilder()
    .setName('shift')
    .setDescription('ตอกบัตรเข้า-ออกเวรของทีมงาน')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) => sub.setName('start').setDescription('ตอกบัตรเข้าเวร'))
    .addSubcommand((sub) => sub.setName('end').setDescription('ตอกบัตรออกเวร'))
    .addSubcommand((sub) =>
      sub.setName('stats').setDescription('ดูชั่วโมงเข้าเวรสะสม').addUserOption((o) => o.setName('user').setDescription('ทีมงาน')),
    ),

  new SlashCommandBuilder()
    .setName('schedule')
    .setDescription('ตั้งเวลาส่งข้อความอัตโนมัติซ้ำตามรอบ')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มรายการตั้งเวลา')
        .addChannelOption((o) => o.setName('channel').setDescription('ห้องปลายทาง').setRequired(true))
        .addIntegerOption((o) => o.setName('minutes').setDescription('ส่งซ้ำทุก (นาที)').setRequired(true).setMinValue(1).setMaxValue(10080))
        .addStringOption((o) => o.setName('message').setDescription('ข้อความ').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการทั้งหมด'))
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('ลบรายการตั้งเวลา').addStringOption((o) => o.setName('id').setDescription('รหัสรายการ').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('sticky')
    .setDescription('จัดการข้อความปักหมุดท้ายห้อง (Sticky Message)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('ตั้งค่า Sticky Message')
        .addStringOption((o) => o.setName('message').setDescription('ข้อความ').setRequired(true))
        .addChannelOption((o) => o.setName('channel').setDescription('ห้อง (เว้นว่างใช้ห้องปัจจุบัน)')),
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('ลบ Sticky Message').addChannelOption((o) => o.setName('channel').setDescription('ห้อง')),
    ),

  new SlashCommandBuilder()
    .setName('autorespond')
    .setDescription('ตั้งค่าตอบกลับอัตโนมัติตามคีย์เวิร์ด (FAQ)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มกฎตอบกลับ')
        .addStringOption((o) => o.setName('trigger').setDescription('คำค้นหา').setRequired(true))
        .addStringOption((o) => o.setName('reply').setDescription('ข้อความตอบกลับ').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('รูปแบบการจับคำ')
            .addChoices(
              { name: 'มีคำนี้อยู่ในประโยค', value: 'contains' },
              { name: 'ตรงทั้งประโยค', value: 'exact' },
              { name: 'ขึ้นต้นด้วยคำนี้', value: 'startsWith' },
            ),
        ),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการกฎทั้งหมด'))
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('ลบกฎตอบกลับ').addStringOption((o) => o.setName('id').setDescription('รหัสกฎ').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('feed')
    .setDescription('ติดตามแจ้งเตือนฟีดโซเชียล / RSS / YouTube / GitHub')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('เพิ่มฟีดติดตาม')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อฟีด').setRequired(true))
        .addStringOption((o) => o.setName('url').setDescription('ลิงก์ RSS/Atom XML').setRequired(true))
        .addChannelOption((o) => o.setName('channel').setDescription('ห้องแจ้งเตือน')),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการฟีดทั้งหมด'))
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('ลบฟีด').addStringOption((o) => o.setName('id').setDescription('รหัสฟีด').setRequired(true)),
    ),

  new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('มอบยศชั่วคราวแบบกำหนดวัน/เวลาหมดอายุ')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((sub) =>
      sub
        .setName('assign')
        .setDescription('มอบยศชั่วคราวให้สมาชิก')
        .addUserOption((o) => o.setName('user').setDescription('สมาชิก').setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription('ยศ').setRequired(true))
        .addIntegerOption((o) => o.setName('minutes').setDescription('ระยะเวลา (นาที)').setRequired(true).setMinValue(1).setMaxValue(43200)),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการยศชั่วคราวที่กำลังใช้งาน')),

  new SlashCommandBuilder()
    .setName('backup')
    .setDescription('สำรอง กู้คืน และล้างข้อมูลเก่าของระบบ')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) => sub.setName('create').setDescription('สร้างไฟล์สำรองข้อมูล Snapshot ทันที'))
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการไฟล์สำรองข้อมูล'))
    .addSubcommand((sub) =>
      sub.setName('restore').setDescription('กู้คืนข้อมูลจาก Snapshot').addStringOption((o) => o.setName('filename').setDescription('ชื่อไฟล์ snapshot-*.json').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('prune').setDescription('ล้างข้อมูลประวัติเก่าที่ปิดจบแล้ว')),

  new SlashCommandBuilder()
    .setName('health')
    .setDescription('ตรวจสอบสถานะสุขภาพ หน่วยความจำ และ Ping ของบอท')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  new SlashCommandBuilder()
    .setName('opensource')
    .setDescription('เลือกขอรับซอร์สโค้ด Open Source รายโมดูล (ส่งผ่าน DM เท่านั้น)')
    .addSubcommand((sub) => sub.setName('list').setDescription('ดูรายการหมวดหมู่และโมดูลที่ขอรับโค้ดได้'))
    .addSubcommand((sub) =>
      sub
        .setName('get')
        .setDescription('ขอรับซอร์สโค้ดของโมดูลพร้อมเครดิตผู้พัฒนาทาง DM')
        .addStringOption((o) =>
          o.setName('module').setDescription('ชื่อหรือ ID ของโมดูล').setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('panel').setDescription('ส่งแผงเลือกโมดูล Open Source ลงในห้องนี้ (ส่งโค้ดเข้า DM)'),
    ),

  new SlashCommandBuilder()
    .setName('maintenance')
    .setDescription('จัดการสถานะปิดปรับปรุงและอัปเดตระบบบอท')
    .addSubcommand((sub) => sub.setName('status').setDescription('ดูสถานะปิดปรับปรุง/อัปเดตปัจจุบัน'))
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('ตั้งค่าสถานะปิดปรับปรุงหรืออัปเดตระบบ (เฉพาะแอดมิน)')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('โหมดสถานะระบบ')
            .setRequired(true)
            .addChoices(
              { name: '🟢 ปกติ (Normal)', value: 'normal' },
              { name: '🔧 ปิดปรับปรุง (Maintenance)', value: 'maintenance' },
              { name: '🔄 กำลังอัปเดต / เพิ่มระบบ (Updating)', value: 'updating' },
              { name: '✨ อัปเดตเรียบร้อยแล้ว (Updated)', value: 'updated' },
            ),
        )
        .addStringOption((o) => o.setName('title').setDescription('หัวข้อสถานะ/การอัปเดต').setMaxLength(120))
        .addStringOption((o) => o.setName('message').setDescription('รายละเอียดเพิ่มเติม').setMaxLength(600))
        .addStringOption((o) => o.setName('version').setDescription('เวอร์ชัน เช่น v2.4').setMaxLength(40))
        .addBooleanOption((o) => o.setName('block_commands').setDescription('ระงับคำสั่งสมาชิกทั่วไปขณะปิดปรับปรุง'))
        .addBooleanOption((o) => o.setName('announce').setDescription('ส่งการ์ดประกาศเข้าห้องแจ้งเตือนด้วย')),
    ),

  new SlashCommandBuilder()
    .setName('channel-bind')
    .setDescription('ผูกห้อง/หมวดหมู่ที่สร้างเองกับระบบ และตรวจดูสถานะบอทสร้าง vs เจ้าของสร้าง (ห้ามลบ)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((sub) =>
      sub
        .setName('bind')
        .setDescription('นำ Channel ID หรือ Category ID ที่เจ้าของสร้างมาผูกกับโมดูล')
        .addStringOption((o) => o.setName('module').setDescription('เลือกโมดูล').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('target_id').setDescription('วาง Channel ID หรือ Category ID').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('ดูรายการหมวดหมู่และห้อง พร้อมสถานะ [บอทสร้าง] vs [เจ้าของสร้าง • ห้ามลบ]'),
    ),

  new SlashCommandBuilder()
    .setName('scan')
    .setDescription('สแกนหมวดหมู่ แชนแนล และยศทั้งหมดของเซิร์ฟเวอร์ พร้อมติ๊กเลือกเพื่อลบอย่างปลอดภัย')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((sub) =>
      sub
        .setName('server')
        .setDescription('เปิดหน้าสแกนแบบติ๊กเลือกหลายรายการได้ (หมวดหมู่ / แชนแนล / ยศ)')
        .addStringOption((o) =>
          o
            .setName('view')
            .setDescription('หมวดเริ่มต้นที่ต้องการดู')
            .addChoices(
              { name: '💬 แชนแนล (Channels)', value: 'channels' },
              { name: '📂 หมวดหมู่ (Categories)', value: 'categories' },
              { name: '🎭 ยศ (Roles)', value: 'roles' },
            ),
        )
        .addStringOption((o) =>
          o
            .setName('filter')
            .setDescription('ตัวกรองเริ่มต้น')
            .addChoices(
              { name: 'ทั้งหมด', value: 'all' },
              { name: '🤖 เฉพาะที่บอทสร้าง', value: 'bot' },
              { name: '🫧 ว่าง / ไม่ได้ใช้งาน', value: 'unused' },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('สั่งลบแชนแนล หมวดหมู่ หรือยศรายตัวด้วย ID (มีปุ่มยืนยันก่อนลบ)')
        .addStringOption((o) =>
          o
            .setName('type')
            .setDescription('ประเภทที่จะลบ')
            .setRequired(true)
            .addChoices(
              { name: '💬 แชนแนล (Channel)', value: 'channel' },
              { name: '📂 หมวดหมู่ (Category)', value: 'category' },
              { name: '🎭 ยศ (Role)', value: 'role' },
            ),
        )
        .addStringOption((o) => o.setName('target_id').setDescription('วาง Channel / Category / Role ID').setRequired(true))
        .addBooleanOption((o) => o.setName('delete_children').setDescription('กรณีลบหมวดหมู่: ลบห้องลูกข้างในด้วยหรือไม่')),
    ),
];

export const contextCommands = [
  new ContextMenuCommandBuilder()
    .setName('Report Message')
    .setType(ApplicationCommandType.Message),
  new ContextMenuCommandBuilder()
    .setName('Report User')
    .setType(ApplicationCommandType.User),
];

export function getProfileSlashCommands(profileId = ENV.botProfile) {
  return getCommandsForProfile(slashCommands, contextCommands, profileId).slashCommands;
}

export function getProfileContextCommands(profileId = ENV.botProfile) {
  return getCommandsForProfile(slashCommands, contextCommands, profileId).contextCommands;
}

export async function registerCommands(guild) {
  const { slashCommands: scopedSlash, contextCommands: scopedCtx } = getCommandsForProfile(
    slashCommands,
    contextCommands,
    ENV.botProfile,
  );
  await guild.commands.set([...scopedSlash, ...scopedCtx].map((c) => c.toJSON()));
}

export async function handleAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'module') return interaction.respond([]);

  const query = String(focused.value || '').toLowerCase();
  const isShieldOnly = interaction.commandName === 'shield';
  const rawPool = isShieldOnly ? getModulesByCategory('shield') : getAllModules({ respectProfile: true });
  const pool = isShieldOnly ? rawPool.filter((m) => getAllModules({ respectProfile: true }).some((p) => p.id === m.id)) : rawPool;

  const matches = pool
    .filter(
      (m) =>
        m.id.toLowerCase().includes(query) ||
        m.name.toLowerCase().includes(query) ||
        m.category.toLowerCase().includes(query) ||
        (m.group || '').toLowerCase().includes(query),
    )
    .slice(0, 25)
    .map((m) => ({
      name: `${m.emoji} [${m.category === 'shield' ? 'SHIELD' : 'CORE'}] ${m.name} (${m.id})`.slice(0, 100),
      value: m.id,
    }));

  return interaction.respond(matches);
}

async function logAdminCommandAction(guild, state, title, detail, actorTag) {
  const cfg = getModuleConfig(state, 'admin_commands');
  if (!cfg.logAdminActions) return;
  const chId = getModuleChannelId(state, 'activity_log', 'mod_logs') || state.channels?.mod_logs;
  const logCh = chId ? guild.channels.cache.get(chId) : null;
  if (!logCh?.isTextBased() && !state?.modules?.activity_log?.categoryId) return;

  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId: 'activity_log',
    explicitChannel: logCh?.isTextBased?.() ? logCh : null,
    fallbackKey: 'mod_logs',
    systemKey: 'board:activity_log',
    title: '📝 บันทึกกิจกรรมเซิร์ฟเวอร์ (Activity Log)',
    color: 0xe67e22,
    entryText: `🛠️ **${title}** — ${detail} (โดย ${actorTag})`,
    footerMarker: 'BOARD:ACTIVITY_LOG',
    maxEntries: 10,
  }).catch(() => {});
}

export function handleSlashCommand(interaction) {
  return withGuildContext(interaction.guildId || interaction.guild?.id, () => {
    installInteractionCleanup(interaction);
    return handleSlashCommandInGuild(interaction);
  });
}

async function handleSlashCommandInGuild(interaction) {
  const { commandName, guild, member } = interaction;

  const currentState = await loadState();
  const maintCheck = await shouldBlockInteractionForMaintenance(interaction, currentState, commandName);
  if (maintCheck.blocked) {
    return interaction.reply({ content: maintCheck.replyText, ephemeral: true });
  }

  const botAdminCommands = new Set(['setup', 'plug', 'unplug', 'modules', 'shield', 'channel-bind']);
  if (commandName === 'bot-setup') return handleSetupWizardCommand(interaction);
  if (botAdminCommands.has(commandName)) {
    const adminState = await loadState();
    if (!isBotAdmin(interaction, adminState)) {
      return interaction.reply({ content: '❌ ต้องเป็น Administrator หรือ Admin ID ที่เจ้าของเซิร์ฟเวอร์ตั้งไว้ก่อน', ephemeral: true });
    }
  }

  // Extended feature routing
  if (commandName === 'role-create') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'role_manager')) {
      return interaction.reply({ content: '🔴 ระบบสร้างยศถูกปิดใช้งานอยู่', ephemeral: true });
    }
    return handleRoleCreateCommand(interaction);
  }
  if (commandName === 'economy') return handleEconomyCommand(interaction);
  if (commandName === 'daily') return handleDailyCommand(interaction);
  if (commandName === 'shop') return handleShopCommand(interaction);
  if (commandName === 'order') return handleOrderCommand(interaction);
  if (commandName === 'vouch') return handleVouchCommand(interaction);
  if (commandName === 'rank') return handleRankCommand(interaction);
  if (commandName === 'leaderboard') return handleLeaderboardCommand(interaction);
  if (commandName === 'profile') return handleProfileCommand(interaction);
  if (commandName === 'badges') return handleBadgesCommand(interaction);
  if (commandName === 'birthday') return handleBirthdayCommand(interaction);
  if (commandName === 'qotd') return handleQotdCommand(interaction);
  if (commandName === 'minigame') return handleMinigameCommand(interaction);
  if (commandName === 'gang') return handleGangCommand(interaction);
  if (commandName === 'party') return handlePartyCommand(interaction);
  if (commandName === 'voice') return handleVoiceCommand(interaction);
  if (commandName === 'music') return handleMusicCommand(interaction);
  if (commandName === 'warn') return handleWarnCommand(interaction);
  if (commandName === 'modnote') return handleModNoteCommand(interaction);
  if (commandName === 'apply') return handleApplyCommand(interaction);
  if (commandName === 'shift') return handleShiftCommand(interaction);
  if (commandName === 'schedule') return handleScheduleCommand(interaction);
  if (commandName === 'sticky') return handleStickyCommand(interaction);
  if (commandName === 'autorespond') return handleAutoRespondCommand(interaction);
  if (commandName === 'feed') return handleFeedCommand(interaction);
  if (commandName === 'temprole') return handleTempRoleCommand(interaction);
  if (commandName === 'backup') return handleBackupCommand(interaction);
  if (commandName === 'health') return handleHealthCommand(interaction);
  if (commandName === 'opensource') return handleOpenSourceCommand(interaction);
  if (commandName === 'maintenance') {
    return handleMaintenanceCommand(interaction, { onUpdated: () => refreshBotPresence() });
  }

  if (commandName === 'setup') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'server_setup')) {
      return interaction.reply({ content: '🔴 ระบบสร้างและรีบิลด์โครงสร้างถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const permissionReport = getSetupPermissionReport(guild);
    if (permissionReport.missing.length) {
      const missing = permissionReport.missing.map((permission) => `• ${permission.label}`).join('\n');
      return interaction.reply({
        content: `บอทยังขาดสิทธิ์สำหรับติดตั้งเซิร์ฟเวอร์:\n${missing}\n\nให้เจ้าของเซิร์ฟเวอร์เปิด `/bot-setup` แล้วกดลิงก์อัปเดตสิทธิ์`,
        ephemeral: true,
      });
    }
    await interaction.deferReply({ ephemeral: true });
    const result = await setupServer(guild);
    await updateServerStats(guild).catch(() => {});
    return interaction.editReply(
      `✅ ตั้งค่าเซิร์ฟเวอร์เรียบร้อยแล้ว!\n• สร้างหมวดหมู่ใหม่: **${result.createdCategories.length}**\n• สร้างห้องใหม่: **${result.createdChannels.length}**\n• หากห้องมีอยู่แล้ว ระบบจะข้ามเพื่อไม่ให้ซ้ำ`,
    );
  }

  if (commandName === 'plug') {
    await interaction.deferReply({ ephemeral: true });
    const moduleId = interaction.options.getString('module', true);
    const channelId = interaction.options.getString('channel_id', false);
    return enableModuleWithLoading(interaction, moduleId, channelId);
  }

  if (commandName === 'channel-bind') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') {
      const inv = getGuildChannelInventory(guild);
      const catLines = inv.categories.slice(0, 15).map(
        (c) => `${c.protected ? '🛡️' : '🤖'} **${c.name}** (\`${c.id}\`) — ${c.protected ? 'เจ้าของสร้าง/เดิม (ห้ามลบ)' : 'บอทสร้าง'}`,
      );
      const chLines = inv.channels.slice(0, 20).map(
        (c) => `${c.protected ? '🛡️' : '🤖'} ${c.isVoice ? '🔊' : '#'}${c.name} (\`${c.id}\`)${c.parentName ? ` • *${c.parentName}*` : ''}`,
      );
      const embed = new EmbedBuilder()
        .setTitle('📁 โครงสร้างห้อง & หมวดหมู่ (Channel Guard)')
        .setDescription(
          `• ทั้งหมด: **${inv.counts.total}** รายการ\n• 🤖 บอทสร้าง (ลบ/รีบิลด์ได้): **${inv.counts.botCreated}** รายการ\n• 🛡️ เจ้าของสร้าง/มีอยู่เดิม (**ห้ามลบเด็ดขาด**): **${inv.counts.protectedCount}** รายการ`,
        )
        .addFields(
          { name: '📂 หมวดหมู่ (Category IDs)', value: catLines.join('\n').slice(0, 1024) || '-' },
          { name: '💬 แชนแนลตัวอย่าง (Channel IDs)', value: chLines.join('\n').slice(0, 1024) || '-' },
        )
        .setColor(0x38bdf8)
        .setTimestamp();
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    const moduleId = interaction.options.getString('module', true);
    const targetId = interaction.options.getString('target_id', true).trim();
    const resolved =
      guild.channels.cache.get(targetId) || (await guild.channels.fetch(targetId).catch(() => null));
    const isCat = resolved?.type === ChannelType.GuildCategory;
    const res = await plugModule({
      guild,
      moduleId,
      channelIdInput: isCat ? '' : targetId,
      categoryIdInput: isCat ? targetId : '',
      actorTag: interaction.user.tag,
    });
    if (!res.ok) {
      return interaction.editReply({ content: `❌ ${res.error}` });
    }
    recordDashboardSystemEvent({
      eventType: 'module_config',
      moduleId: res.mod.id,
      title: `ผูกห้อง/หมวดหมู่ (${interaction.user.tag}): ${res.mod.name}`,
      detail: res.targetChannel
        ? `ผูกกับ #${res.targetChannel.name} (${res.targetChannel.id})`
        : res.targetCategory
          ? `ผูกกับหมวดหมู่ ${res.targetCategory.name} (${res.targetCategory.id})`
          : 'เปิดใช้งานระดับเซิร์ฟเวอร์',
      version: res.mod.version,
    });
    const embed = new EmbedBuilder()
      .setTitle(`🔗 ผูกห้อง/หมวดหมู่สำเร็จ: ${res.mod.emoji} ${res.mod.name}`)
      .setDescription(
        [
          `• **โมดูล:** \`${res.mod.id}\``,
          res.targetCategory ? `• **หมวดหมู่ที่ผูก:** 📂 **${res.targetCategory.name}** (\`${res.targetCategory.id}\`)` : null,
          res.targetChannel ? `• **แชนแนลที่ผูก:** ${res.targetChannel} (\`${res.targetChannel.id}\`)` : null,
          '• **สถานะป้องกัน:** 🛡️ ห้อง/หมวดหมู่ที่เจ้าของสร้างจะไม่ถูกลบเมื่อใช้ `/rebuild`',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .setColor(0x57f287)
      .setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  if (commandName === 'unplug') {
    await interaction.deferReply({ ephemeral: true });
    const moduleId = interaction.options.getString('module', true);
    return disableModuleSafely(interaction, moduleId);
  }

  if (commandName === 'yume') {
    const state = await loadState();
    const payload = buildAbilitySummaryPanel(guild, state);
    return interaction.reply({ ...payload, ephemeral: true });
  }

  if (commandName === 'modules') {
    const sub = interaction.options.getSubcommand();
    const state = await loadState();
    state.modules ??= {};

    if (sub === 'panel') {
      return interaction.reply({ ...buildTogglePanel(guild, state, 'core1'), ephemeral: true });
    }

    if (sub === 'info') {
      const moduleId = interaction.options.getString('module', true);
      const mod = getModule(moduleId);
      if (!mod) {
        return interaction.reply({ content: `❌ ไม่พบโมดูล \`${moduleId}\``, ephemeral: true });
      }
      const enabled = isModuleEnabled(state, mod.id);
      const chId = getModuleChannelId(state, mod.id);
      const cfg = getModuleConfig(state, mod.id);
      const cfgLines = Object.entries(mod.configSchema || {}).map(
        ([k, field]) => `• **${field.label || k}** (\`${k}\`): \`${cfg[k]}\``,
      );
      const embed = new EmbedBuilder()
        .setTitle(`${mod.emoji} ${mod.name} (\`${mod.id}\`)`)
        .setDescription(mod.description)
        .addFields(
          { name: 'สถานะ', value: enabled ? '🟢 เปิดใช้งาน' : '🔴 ปิดอยู่', inline: true },
          { name: 'เวอร์ชัน / กลุ่ม', value: `v${mod.version} • \`${mod.group}\``, inline: true },
          { name: 'แชนแนล', value: chId ? `<#${chId}>` : '`ระดับเซิร์ฟเวอร์`', inline: true },
          ...(cfgLines.length
            ? [{ name: '⚙️ การตั้งค่าปัจจุบัน', value: cfgLines.join('\n').slice(0, 1024) }]
            : []),
        )
        .setColor(enabled ? 0x57f287 : 0x95a5a6)
        .setTimestamp();
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (sub === 'sync') {
      const synced = syncDefaultModuleChannels(state, interaction.user.tag);
      await saveState(state);
      await appendAuditLog({
        type: 'sync',
        actor: interaction.user.tag,
        detail: `ซิงค์ห้องค่าเริ่มต้นอัตโนมัติ (${synced.length} โมดูล)`,
      }).catch(() => {});
      return interaction.reply({
        content: synced.length
          ? `🔗 ผูกห้องค่าเริ่มต้นอัตโนมัติให้ **${synced.length}** โมดูลเรียบร้อยแล้ว`
          : '✅ โมดูลที่มีห้องค่าเริ่มต้นถูกผูกไว้ครบแล้วค่ะ',
        ephemeral: true,
      });
    }

    if (sub === 'toggle') {
      const moduleId = interaction.options.getString('module', true);
      const mod = getModule(moduleId);
      if (!mod) {
        return interaction.reply({ content: `❌ ไม่พบโมดูล \`${moduleId}\``, ephemeral: true });
      }
      const next = !isModuleEnabled(state, mod.id);
      applyModuleToggle(state, mod.id, next, interaction.user.tag);
      await saveState(state);
      await appendAuditLog({
        type: 'toggle',
        moduleId: mod.id,
        actor: interaction.user.tag,
        detail: `${next ? 'เปิด' : 'ปิด'} ${mod.name}`,
      }).catch(() => {});
      return interaction.reply({
        content: `${next ? '🟢 เปิดใช้งาน' : '🔴 ปิดใช้งาน'} **${mod.emoji} ${mod.name}** (\`${mod.id}\`) เรียบร้อยแล้ว`,
        ephemeral: true,
      });
    }

    if (sub === 'all-on' || sub === 'all-off') {
      const targetEnabled = sub === 'all-on';
      const all = getAllModules();
      for (const mod of all) {
        applyModuleToggle(state, mod.id, targetEnabled, interaction.user.tag);
      }
      await saveState(state);
      await appendAuditLog({
        type: 'bulk',
        actor: interaction.user.tag,
        detail: `${targetEnabled ? 'เปิด' : 'ปิด'}ทั้งหมด (${all.length} ระบบ)`,
      }).catch(() => {});
      return interaction.reply({
        content: `${targetEnabled ? '🟢 เปิดใช้งาน' : '🔴 ปิดใช้งาน'} ทั้ง **${all.length}** ระบบเรียบร้อยแล้ว (ไม่ลบแชนแนลเดิม)`,
        ephemeral: true,
      });
    }
  }

  if (commandName === 'shield') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'status') {
      const state = await loadState();
      await interaction.reply(buildShieldStatusPanel(guild, state));
      const panelMessage = await interaction.fetchReply().catch(() => null);
      if (panelMessage) {
        state.panels = { ...(state.panels || {}), shieldStatus: {
          channelId: panelMessage.channelId,
          messageId: panelMessage.id,
        } };
        await saveState(state);
      }
      return;
    }
    if (sub === 'lockdown') {
      await interaction.deferReply({ ephemeral: true });
      const res = await activateServerLockdown(guild, interaction.user);
      await syncShieldStatusMessage(guild, await loadState());
      if (res.alreadyActive) {
        return interaction.editReply('⚠️ เซิร์ฟเวอร์อยู่ในโหมด LOCKDOWN อยู่แล้ว');
      }
      return interaction.editReply(
        `🚨 ล็อกเซิร์ฟเวอร์ฉุกเฉินเรียบร้อยแล้ว (ระงับข้อความ **${res.lockedCount}** ห้อง)`,
      );
    }
    if (sub === 'unlock') {
      await interaction.deferReply({ ephemeral: true });
      const res = await deactivateServerLockdown(guild, interaction.user);
      await syncShieldStatusMessage(guild, await loadState());
      if (res.alreadyInactive) {
        return interaction.editReply('ℹ️ เซิร์ฟเวอร์ไม่ได้อยู่ในโหมด LOCKDOWN');
      }
      return interaction.editReply(
        `🔓 ปลดล็อกเซิร์ฟเวอร์และคืนค่าสิทธิ์เดิมแล้ว (**${res.unlockedCount}** ห้อง)`,
      );
    }
    if (sub === 'toggle') {
      const moduleId = interaction.options.getString('module', true);
      const mod = getModule(moduleId);
      if (!mod || mod.category !== 'shield') {
        return interaction.reply({ content: '❌ ไม่พบโมดูล Raid Shield นี้', ephemeral: true });
      }
      const state = await loadState();
      const next = !isModuleEnabled(state, mod.id);
      applyModuleToggle(state, mod.id, next, interaction.user.tag);
      await saveState(state);
      await syncShieldStatusMessage(guild, state);
      await appendAuditLog({
        type: 'toggle',
        moduleId: mod.id,
        actor: interaction.user.tag,
        detail: `${next ? 'เปิด' : 'ปิด'} ${mod.name}`,
      }).catch(() => {});
      return interaction.reply({
        content: `${next ? '🟢 เปิดใช้งาน' : '🔴 ปิดใช้งาน'} **${mod.emoji} ${mod.name}** แล้ว`,
        ephemeral: true,
      });
    }
  }

  if (commandName === 'admin') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'admin_commands')) {
      return interaction.reply({ content: '🔴 ระบบแอดมินคอมมานด์ถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const sub = interaction.options.getSubcommand();
    if (sub === 'clear') {
      const amount = interaction.options.getInteger('amount', true);
      const deleted = await interaction.channel.bulkDelete(amount, true);
      await logAdminCommandAction(
        guild,
        state,
        'Admin Clear',
        `ลบข้อความใน ${interaction.channel} จำนวน **${deleted.size}** ข้อความ`,
        interaction.user.tag,
      );
      return interaction.reply({ content: `🧹 ลบข้อความแล้ว **${deleted.size}** ข้อความ`, ephemeral: true });
    }
    if (sub === 'slowmode') {
      const seconds = interaction.options.getInteger('seconds', true);
      await interaction.channel.setRateLimitPerUser(seconds);
      await logAdminCommandAction(
        guild,
        state,
        'Admin Slowmode',
        `ตั้ง Slowmode ใน ${interaction.channel} เป็น **${seconds} วินาที**`,
        interaction.user.tag,
      );
      return interaction.reply({
        content: `⏱️ ตั้งค่า Slowmode เป็น **${seconds === 0 ? 'ปิด' : `${seconds} วินาที`}** แล้ว`,
        ephemeral: true,
      });
    }
    const targetUser = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') || 'โดยทีมงาน Yume Network';
    const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) {
      return interaction.reply({ content: '❌ ไม่พบสมาชิกคนนี้ในเซิร์ฟเวอร์', ephemeral: true });
    }
    if (sub === 'timeout') {
      if (
        guild.ownerId !== member.id &&
        member.roles.highest.position <= targetMember.roles.highest.position
      ) {
        return interaction.reply({ content: '❌ คุณไม่สามารถ Timeout สมาชิกที่มียศสูงกว่าหรือเท่ากับคุณได้', ephemeral: true });
      }
      if (!targetMember.moderatable) {
        return interaction.reply({ content: '❌ บอทไม่มีสิทธิ์ Timeout สมาชิกคนนี้', ephemeral: true });
      }
      const minutes = interaction.options.getInteger('minutes', true);
      await targetMember.timeout(minutes * 60_000, reason);
      await logAdminCommandAction(
        guild,
        state,
        'Admin Timeout',
        `Timeout **${targetUser.tag}** (${minutes} นาที) — ${reason}`,
        interaction.user.tag,
      );
      return interaction.reply({
        content: `⏳ Timeout **${targetUser.tag}** เป็นเวลา **${minutes}** นาที (${reason})`,
        ephemeral: true,
      });
    }
    if (sub === 'kick') {
      if (
        guild.ownerId !== member.id &&
        member.roles.highest.position <= targetMember.roles.highest.position
      ) {
        return interaction.reply({ content: '❌ คุณไม่สามารถเตะสมาชิกที่มียศสูงกว่าหรือเท่ากับคุณได้', ephemeral: true });
      }
      if (!targetMember.kickable) {
        return interaction.reply({ content: '❌ บอทไม่มีสิทธิ์เตะสมาชิกคนนี้ (ยศบอทต่ำกว่า)', ephemeral: true });
      }
      await targetMember.kick(reason);
      await logAdminCommandAction(
        guild,
        state,
        'Admin Kick',
        `เตะ **${targetUser.tag}** — ${reason}`,
        interaction.user.tag,
      );
      return interaction.reply({ content: `👢 เตะ **${targetUser.tag}** ออกจากเซิร์ฟเวอร์แล้ว (${reason})`, ephemeral: true });
    }
    if (sub === 'ban') {
      if (
        guild.ownerId !== member.id &&
        member.roles.highest.position <= targetMember.roles.highest.position
      ) {
        return interaction.reply({ content: '❌ คุณไม่สามารถแบนสมาชิกที่มียศสูงกว่าหรือเท่ากับคุณได้', ephemeral: true });
      }
      if (!targetMember.bannable) {
        return interaction.reply({ content: '❌ บอทไม่มีสิทธิ์แบนสมาชิกคนนี้ (ยศบอทต่ำกว่า)', ephemeral: true });
      }
      await targetMember.ban({ reason });
      await logAdminCommandAction(
        guild,
        state,
        'Admin Ban',
        `แบน **${targetUser.tag}** — ${reason}`,
        interaction.user.tag,
      );
      return interaction.reply({ content: `🔨 แบน **${targetUser.tag}** ออกจากเซิร์ฟเวอร์แล้ว (${reason})`, ephemeral: true });
    }
  }

  if (commandName === 'poll') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'poll')) {
      return interaction.reply({ content: '🔴 ระบบโพลล์โหวตถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const question = interaction.options.getString('question', true);
    const choices = interaction.options
      .getString('choices', true)
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    if (choices.length < 2) {
      return interaction.reply({ content: '⚠️ กรุณาระบุตัวเลือกอย่างน้อย 2 ข้อ คั่นด้วย `|`', ephemeral: true });
    }

    const cfg = getModuleConfig(state, 'poll');
    const record = {
      guildId: guild.id,
      question,
      choices,
      votes: {},
      closed: false,
      authorId: interaction.user.id,
      authorTag: interaction.user.tag,
      createdAt: new Date().toISOString(),
    };

    const pollChId = getModuleChannelId(state, 'poll');
    const targetCh = (pollChId && guild.channels.cache.get(pollChId)) || interaction.channel;

    const payload = buildInteractivePollPayload(record, cfg.showPercentages);
    const msg = await targetCh.send(payload);
    await savePollRecord(msg.id, record);
    return interaction.reply({ content: `✅ สร้างโพลล์ Interactive ใน ${targetCh} เรียบร้อยแล้ว`, ephemeral: true });
  }

  if (commandName === 'suggest') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'suggestion')) {
      return interaction.reply({ content: '🔴 ระบบกล่องข้อเสนอแนะถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const idea = interaction.options.getString('idea', true);
    const chId = getModuleChannelId(state, 'suggestion');
    const targetCh = (chId && guild.channels.cache.get(chId)) || interaction.channel;

    const record = {
      guildId: guild.id,
      idea,
      status: 'pending',
      upvotes: [],
      downvotes: [],
      authorId: interaction.user.id,
      authorTag: interaction.user.tag,
      authorAvatar: interaction.user.displayAvatarURL({ size: 128 }),
      createdAt: new Date().toISOString(),
    };

    const msg = await targetCh.send(buildSuggestionPayload(record));
    await saveSuggestionRecord(msg.id, record);
    return interaction.reply({ content: `✅ ส่งข้อเสนอแนะไปยัง ${targetCh} แล้ว`, ephemeral: true });
  }

  if (commandName === 'announce') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'announce')) {
      return interaction.reply({ content: '🔴 ระบบประกาศข่าวสารถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const cfg = getModuleConfig(state, 'announce');
    const title = interaction.options.getString('title', true);
    const message = interaction.options.getString('message', true);
    const mentionEveryone = Boolean(interaction.options.getBoolean('mention_everyone')) && cfg.allowMentionEveryone;

    const chId = getModuleChannelId(state, 'announce', 'announce');
    const targetCh = (chId && guild.channels.cache.get(chId)) || interaction.channel;
    const guildIcon = guild.iconURL({ size: 256 }) || undefined;

    const embed = new EmbedBuilder()
      .setAuthor({ name: `ประกาศจาก ${guild.name}`, iconURL: guildIcon })
      .setTitle(`📢 ${title}`)
      .setDescription(message)
      .setColor(0xf1c40f)
      .setFooter({
        text: `BOARD:ANNOUNCE • ประกาศโดย ${interaction.user.tag}`,
        iconURL: guild.iconURL({ size: 128 }) || undefined,
      })
      .setTimestamp();

    const modBinding = state?.modules?.announce || {};
    await upsertSystemMessagesAcrossScope({
      guild,
      systemKey: 'panel:announce',
      channelId: modBinding.categoryScope ? null : targetCh?.id || null,
      categoryId: modBinding.categoryId || targetCh?.parentId || '',
      fallbackChannelId: targetCh?.id || null,
      applyToCategoryAll: Boolean(modBinding.categoryScope && modBinding.categoryId),
      buildPayload: () => ({
        content: mentionEveryone ? '@everyone' : undefined,
        embeds: [embed],
      }),
      markerFooterText: 'BOARD:ANNOUNCE',
    });
    return interaction.reply({ content: `✅ อัปเดตกระดานประกาศใน ${targetCh} เรียบร้อยแล้ว`, ephemeral: true });
  }

  if (commandName === 'giveaway') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'giveaway')) {
      return interaction.reply({ content: '🔴 ระบบแจกรางวัลถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const sub = interaction.options.getSubcommand();
    const cfg = getModuleConfig(state, 'giveaway');

    if (sub === 'start') {
      const prize = interaction.options.getString('prize', true);
      const minutes = interaction.options.getInteger('minutes') ?? cfg.defaultDurationMinutes;
      const winners = interaction.options.getInteger('winners') ?? cfg.defaultWinnerCount;

      const chId = getModuleChannelId(state, 'giveaway', 'activity_exchange');
      const targetCh = (chId && guild.channels.cache.get(chId)) || interaction.channel;

      const record = {
        guildId: guild.id,
        channelId: targetCh.id,
        prize,
        winnerCount: winners,
        hostId: interaction.user.id,
        hostTag: interaction.user.tag,
        participants: [],
        winners: [],
        ended: false,
        createdAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + minutes * 60_000).toISOString(),
      };

      const msg = await targetCh.send(buildGiveawayPayload(record));
      record.messageId = msg.id;
      await msg.edit(buildGiveawayPayload(record)).catch(() => {});
      await saveGiveawayRecord(msg.id, record);
      scheduleGiveawayFinish(interaction.client, record);

      return interaction.reply({
        content: `🎉 เริ่มกิจกรรมแจกรางวัล **${prize}** ใน ${targetCh} เรียบร้อยแล้ว (ID: \`${msg.id}\`)`,
        ephemeral: true,
      });
    }

    if (sub === 'end') {
      const messageId = interaction.options.getString('message_id', true).trim();
      const finished = await finalizeGiveaway(interaction.client, messageId, interaction.user.tag);
      if (!finished) {
        return interaction.reply({ content: '⚠️ ไม่พบกิจกรรมที่กำลังเปิดอยู่จาก ID นี้', ephemeral: true });
      }
      return interaction.reply({ content: `🏁 ปิดกิจกรรม **${finished.prize}** เรียบร้อยแล้ว`, ephemeral: true });
    }

    if (sub === 'reroll') {
      const messageId = interaction.options.getString('message_id', true).trim();
      const record = await getGiveawayRecord(messageId);
      if (!record) {
        return interaction.reply({ content: '⚠️ ไม่พบข้อมูลกิจกรรมนี้', ephemeral: true });
      }
      const nextWinners = pickRandomWinners(record.participants || [], record.winnerCount);
      if (!nextWinners.length) {
        return interaction.reply({ content: '⚠️ ไม่มีผู้เข้าร่วมสำหรับสุ่มใหม่', ephemeral: true });
      }
      record.winners = nextWinners;
      record.ended = true;
      await saveGiveawayRecord(messageId, record);

      const ch = guild.channels.cache.get(record.channelId) || interaction.channel;
      const origMsg = ch?.messages?.fetch ? await ch.messages.fetch(messageId).catch(() => null) : null;
      if (origMsg?.edit) {
        await origMsg.edit(buildGiveawayPayload(record)).catch(() => {});
      }
      return interaction.reply({
        content: `✅ สุ่มผู้โชคดีใหม่และอัปเดตการ์ดกิจกรรมเดิมเรียบร้อยแล้ว: ${nextWinners.map((id) => `<@${id}>`).join(', ')}`,
        ephemeral: true,
      });
    }
  }

  if (commandName === 'notify') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'webhook_notify')) {
      return interaction.reply({ content: '🔴 ระบบแจ้งเตือนผ่าน Webhook ถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const cfg = getModuleConfig(state, 'webhook_notify');
    const title = interaction.options.getString('title', true);
    const message = interaction.options.getString('message', true);
    const webhookUrl = ENV.notifyWebhookUrl || state.webhooks?.notifyUrl;

    const guildIcon = guild.iconURL({ size: 256 }) || undefined;
    const embed = new EmbedBuilder()
      .setAuthor({ name: `แจ้งเตือนงาน • ${guild.name}`, iconURL: guildIcon })
      .setTitle(`📌 ${title}`)
      .setDescription(`> ${message.split('\n').join('\n> ')}`)
      .setColor(0xfee75c)
      .setFooter({
        text: `แจ้งเตือนโดย ${interaction.user.tag}`,
        iconURL: interaction.user.displayAvatarURL({ size: 128 }),
      })
      .setTimestamp();

    if (webhookUrl) {
      const wh = new WebhookClient({ url: webhookUrl });
      await wh.send({ embeds: [embed] });
      return interaction.reply({ content: '✅ ส่งแจ้งเตือนผ่าน Webhook เรียบร้อยแล้ว', ephemeral: true });
    }

    if (cfg.fallbackToChannel) {
      const chId = getModuleChannelId(state, 'webhook_notify', 'webhook_notify');
      const targetCh = chId ? guild.channels.cache.get(chId) : null;
      const modBinding = state?.modules?.webhook_notify || {};
      if (targetCh?.isTextBased() || modBinding.categoryId) {
        await updateRollingBoardAcrossScope({
          guild,
          state,
          moduleId: 'webhook_notify',
          explicitChannel: targetCh,
          fallbackKey: 'webhook_notify',
          systemKey: 'board:webhook_notify',
          title: `📌 แจ้งเตือนงาน (${guild.name})`,
          color: 0xfee75c,
          entryText: `**${title}** — ${message.replace(/\n+/g, ' ').slice(0, 240)} (โดย ${interaction.user.tag})`,
          footerMarker: 'BOARD:WEBHOOK_NOTIFY',
          maxEntries: 8,
        });
        return interaction.reply({
          content: `✅ อัปเดตกระดานแจ้งเตือนใน ${targetCh || 'หมวดหมู่ที่ผูกไว้'} เรียบร้อยแล้ว`,
          ephemeral: true,
        });
      }
    }

    return interaction.reply({
      content: '⚠️ ยังไม่พบ Webhook URL กรุณารัน `/setup` ก่อน หรือตั้งค่า `NOTIFY_WEBHOOK_URL` ใน `.env`',
      ephemeral: true,
    });
  }

  if (commandName === 'save-roles') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'role_save')) {
      return interaction.reply({ content: '🔴 ระบบเซฟยศถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const roleIds = member.roles.cache
      .filter((r) => r.id !== guild.roles.everyone.id && !r.managed)
      .map((r) => r.id);
    await saveUserRoles(guild.id, member.id, roleIds, member.user.tag);
    return interaction.reply({ content: `💾 เซฟยศของคุณแล้ว (${roleIds.length} ยศ)`, ephemeral: true });
  }

  if (commandName === 'restore-roles') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'role_save')) {
      return interaction.reply({ content: '🔴 ระบบเซฟยศถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const verificationRequired = isModuleEnabled(state, 'verify');
    const verifiedRoleId = state.roles?.selfRoles?.member;
    if (verificationRequired && (!verifiedRoleId || !member.roles.cache.has(verifiedRoleId))) {
      return interaction.reply({
        content: '🔒 กรุณายืนยันตัวตนก่อนจึงจะกู้คืนยศได้',
        ephemeral: true,
      });
    }
    const saved = await getUserSavedRoles(guild.id, member.id);
    if (!saved || !saved.roleIds.length) {
      return interaction.reply({ content: '⚠️ ไม่พบยศที่เซฟไว้', ephemeral: true });
    }
    const botHighest = guild.members.me.roles.highest.position;
    const valid = saved.roleIds.filter((id) => {
      const r = guild.roles.cache.get(id);
      return r && !r.managed && r.position < botHighest;
    });
    await member.roles.add(valid);
    return interaction.reply({
      content: `♻️ กู้คืนยศแล้ว (${valid.length}/${saved.roleIds.length} ยศ)`,
      ephemeral: true,
    });
  }

  if (commandName === 'invites') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'invite_tracker')) {
      return interaction.reply({ content: '🔴 ระบบนับยอดเชิญถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const showLeaderboard = Boolean(interaction.options.getBoolean('leaderboard'));
    if (showLeaderboard) {
      const cfg = getModuleConfig(state, 'invite_tracker');
      const top = await getTopInviters(guild.id, cfg.leaderboardLimit);
      const lines = top.length
        ? top.map((e, i) => `**${i + 1}.** <@${e.userId}> — **${e.count}** คน`)
        : ['ยังไม่มีข้อมูลการเชิญในเซิร์ฟเวอร์นี้'];
      const embed = new EmbedBuilder()
        .setTitle('🏆 อันดับผู้เชิญสมาชิกสูงสุด')
        .setDescription(lines.join('\n'))
        .setColor(0x5865f2)
        .setTimestamp();
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }
    const target = interaction.options.getUser('user') || interaction.user;
    const count = await getInviteCount(guild.id, target.id);
    return interaction.reply({
      content: `📨 **${target.tag}** มียอดเชิญสมาชิกทั้งหมด **${count}** คน`,
      ephemeral: true,
    });
  }

  if (commandName === 'stats') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'server_stats')) {
      return interaction.reply({ content: '🔴 ระบบสถิติเซิร์ฟเวอร์ถูกปิดใช้งานอยู่', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const s = await updateServerStats(guild);
    if (!s) {
      return interaction.editReply('⚠️ กรุณารัน `/setup` ก่อนอัปเดตสถิติ');
    }
    return interaction.editReply(
      `📊 อัปเดตสถิติเรียบร้อย: All **${s.totalMembers}** | Members **${s.humanCount}** | Bots **${s.botCount}** | Channels **${s.channelCount}** | Roles **${s.roleCount}**`,
    );
  }

  if (commandName === 'rebuild') {
    const state = await loadState();
    if (!isModuleEnabled(state, 'server_setup')) {
      return interaction.reply({ content: '🔴 ระบบสร้างและรีบิลด์โครงสร้างถูกปิดใช้งานอยู่', ephemeral: true });
    }
    const inv = getGuildChannelInventory(guild);
    const embed = new EmbedBuilder()
      .setTitle('⚠️ ยืนยันการลบและสร้างแชนเนลใหม่เฉพาะส่วนของบอท')
      .setDescription(
        `คำสั่งนี้จะลบเฉพาะ **หมวดหมู่และแชนแนลที่บอทสร้างไว้ (${inv.counts.botCreated} รายการ)**\n` +
          `และ **🛡️ ป้องกันไม่ลบ** ห้อง/หมวดหมู่ที่เจ้าของสร้างเองหรือมีอยู่เดิม (**${inv.counts.protectedCount} รายการ**) เด็ดขาด\n\n` +
          '• **ข้อความในห้องที่บอทสร้างและกำลังจะถูกลบจะหายถาวร**\n' +
          '• ห้อง/หมวดหมู่ของเจ้าของเซิร์ฟเวอร์และยศสมาชิกทั้งหมดจะยังคงอยู่ครบ\n' +
          '• หลังเสร็จสิ้น บอทจะสร้างโครงสร้างมาตรฐานและส่งสรุปเข้า `mod-logs`',
      )
      .setColor(0xe74c3c)
      .setFooter({ text: 'กรุณาตรวจสอบให้แน่ใจก่อนกดยืนยัน' });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('rebuild:confirm').setLabel('ยืนยันลบและสร้างใหม่ทั้งหมด').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('rebuild:cancel').setLabel('ยกเลิก').setEmoji('✖️').setStyle(ButtonStyle.Secondary),
    );

    return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
  }

  if (commandName === 'scan') {
    return handleScanCommand(interaction);
  }
}
