// สำเนาหน้าต่างควบคุม Bot Gateway Presence (แยกเก็บออกจากระบบหลัก)
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';

export function buildArchivedBotPresenceWindow(guild, cfg, helpers) {
  const guildIcon = guild?.iconURL?.({ size: 256 }) || undefined;
  const preview = cfg.enabled ? helpers.computeFrameText(cfg, guild, 0) : 'ปิดใช้งานอยู่';
  const statePreview = cfg.enabled && cfg.stateText ? helpers.renderStatusText(cfg.stateText, guild) : '';

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'Yume Network • Bot Gateway Presence (Archived)', iconURL: cfg.smallImageUrl || guildIcon })
    .setTitle(cfg.enabled ? '🟢 สถานะตัวบอทกำลังทำงาน' : '⚪ สถานะตัวบอทปิดอยู่')
    .setDescription(`> **${preview}**${statePreview ? `\n> ${statePreview}` : ''}`)
    .setColor(cfg.enabled ? 0x22c55e : 0x6366f1)
    .setTimestamp();

  if (cfg.smallImageUrl || guildIcon) embed.setThumbnail(cfg.smallImageUrl || guildIcon);
  if (cfg.largeImageUrl) embed.setImage(cfg.largeImageUrl);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('botstatus:start').setLabel('เปิดบอท').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('botstatus:stop').setLabel('ปิดบอท').setStyle(ButtonStyle.Danger),
  );

  const menu = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('botstatus:preset')
      .setPlaceholder('เลือกโหมดสถานะบอท')
      .addOptions([
        { label: 'Streaming (เม็ดม่วง)', value: 'streaming_rotate' },
        { label: 'Watching', value: 'watching_members' },
        { label: 'Playing', value: 'playing_yume' },
      ]),
  );

  return { embeds: [embed], components: [menu, row] };
}
