import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import {
  getAllModules,
  getModuleChannelInfo,
  getModulesByCategory,
  isModuleEnabled,
} from './registry.js';

const CORE_PAGE_SIZE = 15;

export function getControlPanelPages() {
  const core = getModulesByCategory('core');
  const corePageCount = Math.max(1, Math.ceil(core.length / CORE_PAGE_SIZE));
  const pages = [];
  for (let i = 0; i < corePageCount; i += 1) {
    const start = i * CORE_PAGE_SIZE;
    const end = Math.min(start + CORE_PAGE_SIZE, core.length);
    pages.push({
      id: `core${i + 1}`,
      label: `Core ${start + 1}–${end}`,
      emoji: '🧩',
      title: `🧩 Core Functions (${start + 1}–${end} / ${core.length})`,
      modules: core.slice(start, end),
      color: i % 2 === 0 ? 0x5865f2 : 0x3498db,
    });
  }
  const shield = getModulesByCategory('shield');
  pages.push({
    id: 'shield',
    label: `Raid Shield (${shield.length})`,
    emoji: '🛡️',
    title: `🛡️ Raid Shield (1–${shield.length} / ${shield.length})`,
    modules: shield,
    color: 0xe67e22,
  });
  return pages;
}

export const PANEL_PAGES = ['core1', 'core2', 'core3', 'core4', 'core5', 'shield'];

function getPageData(page) {
  const pages = getControlPanelPages();
  return pages.find((p) => p.id === page) || pages[0];
}

function shortLabel(mod) {
  const cleaned = mod.name.replace(/^ระบบ/, '').trim();
  return cleaned.length > 16 ? `${cleaned.slice(0, 15)}…` : cleaned;
}

export function buildTogglePanel(guild, state, page = 'core1') {
  const pages = getControlPanelPages();
  const pageData = getPageData(page);
  const pageIdx = pages.findIndex((p) => p.id === pageData.id);
  const prevPage = pages[(pageIdx - 1 + pages.length) % pages.length].id;
  const nextPage = pages[(pageIdx + 1) % pages.length].id;
  const safePage = pageData.id;
  const { title, modules, color } = pageData;

  const all = getAllModules();
  const totalEnabled = all.filter((m) => isModuleEnabled(state, m.id)).length;
  const pageEnabled = modules.filter((m) => isModuleEnabled(state, m.id)).length;
  const guildIcon = guild?.iconURL?.({ size: 256 }) || undefined;

  const lines = modules.map((mod) => {
    const enabled = isModuleEnabled(state, mod.id);
    const chInfo = getModuleChannelInfo(state, mod.id);
    const status = enabled ? '🟢 เปิด' : '🔴 ปิด';
    const hasCustomCfg =
      state?.modules?.[mod.id]?.config && Object.keys(state.modules[mod.id].config).length > 0;
    const cfgMark = hasCustomCfg ? ' ⚙️' : '';
    const chText = chInfo.channelId
      ? ` • <#${chInfo.channelId}>${chInfo.source === 'default' ? ' *(ค่าเริ่มต้น)*' : ''}`
      : '';
    return `${status} ${mod.emoji} **${mod.name}** (\`${mod.id}\`)${cfgMark}${chText}`;
  });

  const embed = new EmbedBuilder()
    .setAuthor({ name: `Yume Network • แผงเปิด-ปิดทุกระบบ (${all.length} ระบบ)`, iconURL: guildIcon })
    .setTitle(title)
    .setDescription(
      `กดปุ่มด้านล่างเพื่อ **เปิด/ปิด** แต่ละระบบแยกอิสระได้ทันที (ไม่ลบแชนแนลเดิม)\n` +
        `• หน้านี้เปิดอยู่: **${pageEnabled}/${modules.length}** ระบบ (หน้า ${pageIdx + 1}/${pages.length})\n` +
        `• ทั้งหมดเปิดอยู่: **${totalEnabled}/${all.length}** ระบบ\n\n` +
        lines.join('\n').slice(0, 3800),
    )
    .setColor(color)
    .setFooter({ text: `PANEL:TOGGLE:${safePage}`, iconURL: guildIcon })
    .setTimestamp();

  const rows = [];
  for (let i = 0; i < modules.length; i += 5) {
    const chunk = modules.slice(i, i + 5);
    rows.push(
      new ActionRowBuilder().addComponents(
        chunk.map((mod) => {
          const enabled = isModuleEnabled(state, mod.id);
          return new ButtonBuilder()
            .setCustomId(`mod:toggle:${safePage}:${mod.id}`)
            .setLabel(shortLabel(mod))
            .setEmoji(enabled ? '🟢' : '🔴')
            .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
        }),
      ),
    );
  }

  // แถวนำทางหน้า (รองรับทุกจำนวนหน้าไม่จำกัด ภายใน 1 แถว 5 ปุ่ม)
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`mod:page:${prevPage}`)
        .setLabel('ก่อนหน้า')
        .setEmoji('◀️')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`mod:noop:${safePage}`)
        .setLabel(`หน้า ${pageIdx + 1}/${pages.length}`)
        .setStyle(ButtonStyle.Primary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`mod:page:${nextPage}`)
        .setLabel('ถัดไป')
        .setEmoji('▶️')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('mod:page:shield')
        .setLabel('Raid Shield')
        .setEmoji('🛡️')
        .setStyle(safePage === 'shield' ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(safePage === 'shield'),
      new ButtonBuilder()
        .setCustomId(`mod:refresh:${safePage}`)
        .setLabel('รีเฟรช')
        .setEmoji('🔄')
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  // แถวเปิด/ปิดทั้งหน้า, ทั้งหมด และซิงค์ห้อง
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`mod:page_on:${safePage}`)
        .setLabel('เปิดทั้งหน้า')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`mod:page_off:${safePage}`)
        .setLabel('ปิดทั้งหน้า')
        .setEmoji('⛔')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`mod:all_on:${safePage}`)
        .setLabel(`เปิดทั้ง ${all.length}`)
        .setEmoji('🟢')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`mod:all_off:${safePage}`)
        .setLabel(`ปิดทั้ง ${all.length}`)
        .setEmoji('🔴')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`mod:sync:${safePage}`)
        .setLabel('ซิงค์ห้อง')
        .setEmoji('🔗')
        .setStyle(ButtonStyle.Primary),
    ),
  );

  return { embeds: [embed], components: rows };
}

export function getModuleIdsForPage(page) {
  return getPageData(page).modules.map((m) => m.id);
}
