import { EmbedBuilder } from 'discord.js';
import { processReferralReward } from './modules/features/economy.js';
import { updateRollingBoardAcrossScope } from './modules/core/singleMessage.js';
import {
  formatTemplate,
  getModuleChannelId,
  getModuleConfig,
  isModuleEnabled,
} from './modules/registry.js';
import { getInviterOf, loadState, recordInviteJoin } from './storage.js';

// Map<guildId, Map<code, uses>>
const inviteCache = new Map();

export async function cacheGuildInvites(guild) {
  const invites = await guild.invites.fetch().catch(() => null);
  if (!invites) return;
  const map = new Map();
  for (const [code, inv] of invites) {
    map.set(code, inv.uses ?? 0);
  }
  inviteCache.set(guild.id, map);
}

export function trackInviteCreate(invite) {
  if (!invite.guild) return;
  const map = inviteCache.get(invite.guild.id) || new Map();
  map.set(invite.code, invite.uses ?? 0);
  inviteCache.set(invite.guild.id, map);
}

export function trackInviteDelete(invite) {
  if (!invite.guild) return;
  const map = inviteCache.get(invite.guild.id);
  map?.delete(invite.code);
}

export async function handleMemberJoin(member) {
  const { guild } = member;
  const state = await loadState();
  const inviteTrackerOn = isModuleEnabled(state, 'invite_tracker');

  let usedInvite = null;
  let inviter = null;
  let inviteCount = 0;

  if (inviteTrackerOn) {
    const cached = inviteCache.get(guild.id) || new Map();
    const currentInvites = await guild.invites.fetch().catch(() => null);

    if (currentInvites) {
      for (const [code, inv] of currentInvites) {
        const prevUses = cached.get(code) ?? 0;
        if ((inv.uses ?? 0) > prevUses) {
          usedInvite = inv;
          break;
        }
      }
      const nextCache = new Map();
      for (const [code, inv] of currentInvites) {
        nextCache.set(code, inv.uses ?? 0);
      }
      inviteCache.set(guild.id, nextCache);
    }

    inviter = usedInvite?.inviter || null;
    inviteCount = inviter
      ? await recordInviteJoin(guild.id, inviter.id, member.id)
      : 0;
    if (inviter && inviteCount > 0) {
      await processReferralReward(guild, inviter.id, inviteCount, state).catch(() => {});
    }
  }

  // Welcome channel (รองรับ Template Config + Plug & Play binding + อัปเดตข้อความเดียว)
  const welcomeChId = isModuleEnabled(state, 'welcome')
    ? getModuleChannelId(state, 'welcome', 'welcome')
    : null;
  const welcomeCh = welcomeChId ? guild.channels.cache.get(welcomeChId) : null;
  if (welcomeCh || state?.modules?.welcome?.categoryId) {
    const wCfg = getModuleConfig(state, 'welcome');
    const vars = {
      user: `${member}`,
      username: member.user.username,
      server: guild.name,
      memberCount: guild.memberCount,
    };
    const titleText = formatTemplate(wCfg.welcomeTitle, vars);
    const bodyText = formatTemplate(wCfg.welcomeMessage, vars);
    await updateRollingBoardAcrossScope({
      guild,
      state,
      moduleId: 'welcome',
      explicitChannel: welcomeCh,
      fallbackKey: 'welcome',
      systemKey: 'board:welcome',
      title: `👋 สมาชิกใหม่ล่าสุด (${guild.name})`,
      color: 0x57f287,
      entryText: `**${member.user.tag}** (<@${member.id}>) • ${titleText} — ${bodyText} • สมาชิก #**${guild.memberCount}**${inviter ? ` • เชิญโดย ${inviter}` : ''}`,
      content: wCfg.mentionUser ? `🎉 ยินดีต้อนรับ ${member} เข้าสู่เซิร์ฟเวอร์!` : undefined,
      footerMarker: 'BOARD:WELCOME',
      maxEntries: 8,
    }).catch(() => {});
  }

  // Invite log channel (อัปเดตข้อความเดียว)
  const inviteChId = inviteTrackerOn
    ? getModuleChannelId(state, 'invite_tracker', 'invite')
    : null;
  const inviteCh = inviteChId ? guild.channels.cache.get(inviteChId) : null;
  if (inviteCh || (inviteTrackerOn && state?.modules?.invite_tracker?.categoryId)) {
    const iCfg = getModuleConfig(state, 'invite_tracker');
    if (inviter || iCfg.logUnknownInvites) {
      await updateRollingBoardAcrossScope({
        guild,
        state,
        moduleId: 'invite_tracker',
        explicitChannel: inviteCh,
        fallbackKey: 'invite',
        systemKey: 'board:invite_tracker',
        title: `📨 บันทึกการเชิญสมาชิกใหม่ (${guild.name})`,
        color: 0x5865f2,
        entryText: inviter
          ? `<@${member.id}> เข้าร่วมผ่าน ${inviter} (โค้ด \`${usedInvite?.code || '-'}\` • รวม **${inviteCount}** คน)`
          : `<@${member.id}> เข้าร่วมเซิร์ฟเวอร์ *(ไม่ทราบโค้ดเชิญ)*`,
        footerMarker: 'BOARD:INVITES',
        maxEntries: 8,
      }).catch(() => {});
    }
  }
}

export async function handleMemberLeave(member) {
  const { guild } = member;
  const state = await loadState();
  if (!isModuleEnabled(state, 'goodbye')) return;
  const goodbyeChId = getModuleChannelId(state, 'goodbye', 'goodbye');
  const goodbyeCh = goodbyeChId ? guild.channels.cache.get(goodbyeChId) : null;
  if (!goodbyeCh && !state?.modules?.goodbye?.categoryId) return;

  const gCfg = getModuleConfig(state, 'goodbye');
  const inviterId = gCfg.showInviter ? await getInviterOf(guild.id, member.id) : null;
  const bodyText = formatTemplate(gCfg.goodbyeMessage, {
    user: `${member.user.tag}`,
    username: member.user.username,
    server: guild.name,
    memberCount: guild.memberCount,
  });
  const inviterText = gCfg.showInviter ? ` • เชิญโดย ${inviterId ? `<@${inviterId}>` : '`ไม่ระบุ`'}` : '';
  await updateRollingBoardAcrossScope({
    guild,
    state,
    moduleId: 'goodbye',
    explicitChannel: goodbyeCh,
    fallbackKey: 'goodbye',
    systemKey: 'board:goodbye',
    title: `👋 สมาชิกที่ออกจากเซิร์ฟเวอร์ (${guild.name})`,
    color: 0xed4245,
    entryText: `**${member.user.tag}** (\`${member.id}\`) • ${bodyText} (คงเหลือ **${guild.memberCount}** คน${inviterText})`,
    footerMarker: 'BOARD:GOODBYE',
    maxEntries: 8,
  }).catch(() => {});
}
