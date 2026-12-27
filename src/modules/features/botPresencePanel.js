import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} from 'discord.js';
import { appendAuditLog, loadState, saveState } from '../../storage.js';
import {
  applyModuleConfig,
  applyModuleToggle,
  getModuleConfig,
  isModuleEnabled,
} from '../registry.js';
import {
  DEFAULT_BOT_PRESENCE,
  buildLiveBotCardEmbed,
  computeFrameText,
} from './botPresence.js';

export function buildBotPresencePanel(guild, state) {
  const config = { ...DEFAULT_BOT_PRESENCE, ...getModuleConfig(state, 'bot_status') };
  const enabled = isModuleEnabled(state, 'bot_status');
  const icon = guild?.iconURL?.({ size: 128 }) || undefined;
  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • ตั้งค่าสถานะบอต', ...(icon ? { iconURL: icon } : {}) })
    .setTitle(enabled ? '🟣 สถานะบอตเปิดอยู่' : '⚪ สถานะบอตปิดอยู่')
    .setDescription(
      [
        `ตัวอย่าง: **${enabled ? computeFrameText(config, guild, 0) : 'ปิดใช้งานอยู่'}**`,
        `รูปแบบ: ${config.mode === 'static' ? 'ข้อความเดียว' : 'หมุนข้อความ'}`,
        `ประเภท: ${config.activityType}`,
        'แก้ข้อความ รูป และช่วงเวลาได้จากหน้า Web Dashboard',
      ].join('\n'),
    )
    .setColor(enabled ? 0x9b59b6 : 0x64748b)
    .setTimestamp();

  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('botstatus:start')
      .setLabel('เปิดสถานะ')
      .setStyle(ButtonStyle.Success)
      .setDisabled(enabled),
    new ButtonBuilder()
      .setCustomId('botstatus:stop')
      .setLabel('ปิดสถานะ')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!enabled),
  );

  const presets = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('botstatus:preset')
      .setPlaceholder('เลือกชุดสถานะ')
      .addOptions([
        { label: 'Streaming • หมุนข้อความ', value: 'streaming_rotate', description: 'ข้อความหมุนพร้อมลิงก์สตรีม' },
        { label: 'Watching • จำนวนสมาชิก', value: 'watching_members', description: 'แสดงชื่อเซิร์ฟเวอร์และจำนวนสมาชิก' },
        { label: 'Playing • Yume Network', value: 'playing_yume', description: 'แสดงสถานะ Yume แบบข้อความเดียว' },
      ]),
  );

  return { embeds: [embed, buildLiveBotCardEmbed(guild, config, 0, enabled)], components: [presets, controls] };
}

export async function handleBotPresenceControl(interaction, action, preset = null) {
  const state = await loadState();
  const managerRoleId = state.roles?.botStatusManager;
  const isAdmin = interaction.member?.permissions?.has(PermissionFlagsBits.Administrator);
  const hasManagerRole = managerRoleId && interaction.member?.roles?.cache?.has(managerRoleId);
  if (!isAdmin && !hasManagerRole) {
    return interaction.reply({ content: '❌ ต้องเป็น Administrator หรือได้รับยศ Bot Status Manager จึงควบคุมสถานะบอตได้', ephemeral: true });
  }

  const actor = interaction.user.tag;
  if (action === 'start' || action === 'stop') {
    applyModuleToggle(state, 'bot_status', action === 'start', actor);
  } else if (action === 'preset') {
    const presets = {
      streaming_rotate: {
        activityType: 'Streaming',
        mode: 'rotate',
        template: DEFAULT_BOT_PRESENCE.template,
        framesText: DEFAULT_BOT_PRESENCE.framesText,
      },
      watching_members: {
        activityType: 'Watching',
        mode: 'rotate',
        framesText: '{members} สมาชิกใน {guild}\n({time}) // ({date})',
      },
      playing_yume: {
        activityType: 'Playing',
        mode: 'static',
        template: 'Yume Network • {members} สมาชิก',
      },
    };
    const patch = presets[preset];
    if (!patch) return interaction.reply({ content: '❌ ไม่พบชุดสถานะที่เลือก', ephemeral: true });
    const result = applyModuleConfig(state, 'bot_status', patch, actor);
    if (result.errors.length) {
      return interaction.reply({ content: `❌ ตั้งค่าชุดสถานะไม่สำเร็จ: ${result.errors.join(', ')}`, ephemeral: true });
    }
    applyModuleToggle(state, 'bot_status', true, actor);
  } else {
    return interaction.reply({ content: '❌ ไม่รู้จักคำสั่งควบคุมสถานะนี้', ephemeral: true });
  }

  await saveState(state);
  await appendAuditLog({
    type: 'bot_status',
    moduleId: 'bot_status',
    actor,
    detail: action === 'preset' ? `เลือกชุดสถานะ ${preset}` : `${action === 'start' ? 'เปิด' : 'ปิด'}สถานะบอต`,
  }).catch(() => {});

  const freshState = await loadState();
  const payload = buildBotPresencePanel(interaction.guild, freshState);
  if (interaction.isStringSelectMenu()) {
    return interaction.update(payload);
  }
  return interaction.update(payload);
}
