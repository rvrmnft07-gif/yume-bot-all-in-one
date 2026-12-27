import 'dotenv/config';
import { getBotProfile } from './botProfiles.js';

const activeProfile = getBotProfile(process.env.BOT_PROFILE);

export const ENV = {
  token: process.env.DISCORD_TOKEN || '',
  guildId: process.env.GUILD_ID || '',
  staffRoleId: process.env.STAFF_ROLE_ID || '',
  gangRoleId: process.env.GANG_ROLE_ID || '',
  notifyWebhookUrl: process.env.NOTIFY_WEBHOOK_URL || '',
  statsUpdateIntervalMs: Number(process.env.STATS_UPDATE_INTERVAL_MS || 600_000),
  botProfile: activeProfile.id,
  peerBotIds: String(process.env.PEER_BOT_IDS || ''),
  dashboardPort: Number(process.env.DASHBOARD_PORT || activeProfile.defaultPort || 3000),
  discordClientId: process.env.DISCORD_CLIENT_ID || '',
  discordClientSecret: process.env.DISCORD_CLIENT_SECRET || '',
  discordRedirectUri: process.env.DISCORD_REDIRECT_URI || '',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || '',
  dashboardOwnerEmail: process.env.DASHBOARD_OWNER_EMAIL || '',
  dashboardOwnerDiscordId: process.env.DASHBOARD_OWNER_DISCORD_ID || '',
};

export const ROLE_DEFS = {
  staff: {
    name: 'Staff',
    color: 0xe74c3c,
    hoist: true,
  },
  gang: {
    name: 'Gang',
    color: 0x9b59b6,
    hoist: true,
  },
  botStatusManager: {
    name: 'Bot Status Manager',
    color: 0x5865f2,
    hoist: false,
  },
  // ยศสำหรับปุ่ม Self-Roles ในห้อง กดรับยศ
  selfRoles: [
    { key: 'member', label: 'สมาชิกทั่วไป', roleName: 'Member', color: 0x3498db, emoji: '👤' },
    { key: 'gamer', label: 'สายเกม', roleName: 'Gamer', color: 0x2ecc71, emoji: '🎮' },
    { key: 'music', label: 'สายฟังเพลง', roleName: 'Music Lover', color: 0xf1c40f, emoji: '🎵' },
    { key: 'news', label: 'รับข่าวสาร', roleName: 'Announcements', color: 0xe67e22, emoji: '📢' },
  ],
};

// โครงสร้าง 13 หมวดหมู่และช่องทั้งหมด (ตกแต่งสไตล์เซิร์ฟเวอร์ยอดนิยมด้วยอีโมจิ)
export const SERVER_STRUCTURE = [
  {
    key: 'server_stats',
    name: '📊・SERVER STATS',
    type: 'category',
    permissions: 'stats',
    channels: [
      { key: 'stat_all', name: '👥・All Members: 0', type: 'voice' },
      { key: 'stat_members', name: '🧑・Members: 0', type: 'voice' },
      { key: 'stat_bots', name: '🤖・Bots: 0', type: 'voice' },
      { key: 'stat_channels', name: '📁・Channels: 0', type: 'voice' },
      { key: 'stat_roles', name: '🎭・Roles: 0', type: 'voice' },
    ],
  },
  {
    key: 'server',
    name: '🏠・SERVER',
    type: 'category',
    permissions: 'readonly',
    channels: [
      { key: 'welcome', name: '╭👋・welcome', type: 'text' },
      { key: 'invite', name: '├📨・invite', type: 'text' },
      { key: 'goodbye', name: '╰👋・goodbye', type: 'text' },
    ],
  },
  {
    key: 'important_thing',
    name: '📌・IMPORTANT THING',
    type: 'category',
    permissions: 'admin_only_post',
    channels: [
      { key: 'announce', name: '╭📢・announce', type: 'text' },
      { key: 'partner', name: '├🤝・partner', type: 'text' },
      { key: 'banner', name: '├🖼️・banner', type: 'text' },
      { key: 'link_promote', name: '├🔗・link-promote', type: 'text' },
      { key: 'extra_roles', name: '╰✨・รับยศเพิ่มเติม', type: 'text' },
    ],
  },
  {
    key: 'roles',
    name: '🎭・ROLES',
    type: 'category',
    permissions: 'readonly',
    channels: [
      { key: 'self_roles', name: '╰🎟️・กดรับยศ', type: 'text' },
    ],
  },
  {
    key: 'exchange_activities',
    name: '🎁・EXCHANGE ACTIVITIES',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'activity_exchange', name: '╭🎉・กิจกรรมแลกยศ', type: 'text' },
      { key: 'submit_proof', name: '├📸・ส่งหลักฐาน', type: 'text' },
      { key: 'role_save', name: '╰💾・เซฟยศ', type: 'text', readonly: true },
    ],
  },
  {
    key: 'ticket',
    name: '🎫・SUPPORT TICKET',
    type: 'category',
    permissions: 'readonly',
    channels: [
      { key: 'open_ticket', name: '╰📩・เปิด-ticket', type: 'text' },
    ],
  },
  {
    key: 'gang_zone',
    name: '🔥・GANG ZONE',
    type: 'category',
    permissions: 'gang_only',
    channels: [
      { key: 'gang_announce', name: '╭📣・announce', type: 'text' },
      { key: 'role_gang', name: '├👑・rolegang', type: 'text' },
      { key: 'dark_gang', name: '╰🖤・darkgang', type: 'text' },
    ],
  },
  {
    key: 'general_chat',
    name: '💬・GENERAL CHAT',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'chat_general', name: '╭💬・chat-general', type: 'text' },
      { key: 'staff_chat', name: '├🛡️・แชททีมงาน', type: 'text', staffOnly: true },
      { key: 'webhook_notify', name: '╰🔔・webhook-แจ้งเตือนงาน', type: 'text', readonly: true },
    ],
  },
  {
    key: 'vc_zone',
    name: '🔊・VC ZONE',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'vc_music', name: '🎵・music', type: 'text' },
      ...Array.from({ length: 8 }, (_, i) => ({
        key: `vc_${i + 1}`,
        name: `🔊・VC ${i + 1}`,
        type: 'voice',
      })),
    ],
  },
  {
    key: 'global_community',
    name: '🌍・GLOBAL COMMUNITY',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'global_music', name: '🎶・music', type: 'text' },
      ...Array.from({ length: 8 }, (_, i) => ({
        key: `global_vc_${i + 1}`,
        name: `🌐・Global ${i + 1}`,
        type: 'voice',
      })),
    ],
  },
  {
    key: 'room_zone',
    name: '🔒・ROOM ZONE',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'room_control', name: '⚙️・จัดการห้องส่วนตัว', type: 'text', readonly: true },
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `room_3_${i + 1}`,
        name: `🎙️・Room 3 - ${i + 1}`,
        type: 'voice',
      })),
    ],
  },
  {
    key: 'nitro_zone',
    name: '💎・ZONE แถมไนโต',
    type: 'category',
    permissions: 'public',
    channels: [
      { key: 'logo_nitro', name: '╭💎・logo-ไนโต', type: 'text' },
      { key: 'logo_payment', name: '├💸・logo-แจ้งเตือนเงิน', type: 'text' },
      { key: 'logo_delivery', name: '╰📦・logo-ส่งงาน', type: 'text' },
    ],
  },
  {
    key: 'staff',
    name: '🛡️・STAFF',
    type: 'category',
    permissions: 'staff_only',
    channels: [
      { key: 'mod_logs', name: '╭📝・mod-logs', type: 'text' },
      { key: 'bot_status_panel', name: '├🟣・bot-status', type: 'text' },
      { key: 'ticket_logs', name: '╰🗂️・ticket-logs', type: 'text' },
    ],
  },
];
