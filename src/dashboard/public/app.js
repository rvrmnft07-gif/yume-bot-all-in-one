let currentStatus = null;
let activeFilter = 'all';
let activeGroup = 'all';
let activeStatusFilter = 'all';
let eventSource = null;
let fallbackTimer = null;
let activeConfigModuleId = null;
let dashboardTourIndex = 0;
let highlightedTourTarget = null;
let dashboardTourAutoStarted = false;
let dashboardTourVoiceEnabled = true;
let dashboardTourAutoAdvance = false;
let tourAutoAdvanceTimer = null;
let tourRepositionTimer = null;
let tourAudio = null;
let tourAudioFailed = false;
let tourAudioToken = 0;
let tourAudioRafId = 0;
let tourAudioStopTimer = null;
let tourAudioActiveEnd = null;

const DASHBOARD_TOUR_AUDIO_SRC = '/assets/yume-tour-guide.mp3';
const DASHBOARD_TOUR_STEPS = [
  {
    title: 'สวัสดี ยินดีต้อนรับสู่ Dashboard! 🎄',
    description: 'Yume จะพาเดินดูจุดสำคัญทีละส่วน กดถัดไปเพื่อเริ่มได้เลย คู่มือนี้เปิดใหม่ได้จากปุ่ม “สอนใช้ Dashboard” ด้านบน',
    selector: null,
    audioStart: 0.02,
    audioEnd: 8.95,
  },
  {
    title: 'ดูภาพรวมเซิร์ฟเวอร์ ❄️',
    description: 'แถวนี้แสดงจำนวนสมาชิก ห้อง ยศ และสถานะของระบบ ใช้เช็กภาพรวมก่อนปรับแต่งบอต',
    selector: '#stat-all',
    audioStart: 9.05,
    audioEnd: 17.10,
  },
  {
    title: 'เชื่อมต่อแผงของระบบ 🔌',
    description: 'เลือกโมดูลและห้อง แล้วกดเชื่อมต่อเพื่อวางแผงควบคุมใน Discord ระบบที่ไม่ต้องใช้แผงจะทำงานจากการเปิดโมดูล',
    selector: '#plug-module',
    audioStart: 17.16,
    audioEnd: 25.82,
  },
  {
    title: 'ค้นหาและตั้งค่าโมดูล 🧩',
    description: 'พิมพ์ชื่อระบบหรือ ID เพื่อค้นหา กดสวิตช์เพื่อเปิดหรือปิด และกดตั้งค่าเพื่อปรับข้อความหรือพฤติกรรมของโมดูล',
    selector: '#search-input',
    audioStart: 25.88,
    audioEnd: 35.50,
  },
  {
    title: 'สำรองข้อมูลก่อนเปลี่ยนแปลง 💾',
    description: 'สร้าง Snapshot ก่อนปรับโครงสร้างหรือการตั้งค่าครั้งใหญ่ เลือก Snapshot ที่ต้องการแล้วกู้คืนได้จากส่วนนี้',
    selector: '#btn-backup-create',
    audioStart: 35.58,
    audioEnd: 43.62,
  },
  {
    title: 'ตรวจสอบประวัติ แล้วพร้อมใช้งาน ✨',
    description: 'รายการนี้แสดงการเปลี่ยนแปลงโมดูลและการตั้งค่าล่าสุด หากอยากเริ่มคู่มือใหม่ กดปุ่มสอนใช้ด้านบนได้ทุกเมื่อ',
    selector: '#audit-list',
    audioStart: 43.70,
    audioEnd: null,
  },
];

// แคช key สำหรับ DOM diffing เพื่อไม่ให้แดชบอร์ดกระพริบ!
let lastPlugModsKey = '';
let lastChannelsKey = '';
let lastGroupsKey = '';
let lastGuildsKey = '';
let lastBackupsKey = '';
let lastModulesStructKey = '';
let lastCommandsKey = '';
let lastAuditKey = '';
let lastUsersKey = '';
let lastUpdatesKey = '';
let lastInventoryKey = '';
let lastMusicKey = '';
let lastSecurityKey = '';
let lastMainBotKey = '';
let cachedUsersSummary = null;
let lastFetchedPendingCount = null;
let oauthProvidersState = { discord: { enabled: false }, google: { enabled: false } };
let latestServerScan = { categories: [], channels: [], roles: [], counts: {} };
let latestMainBot = null;
let clearMasterTokenRequested = false;
let activeDashboardView = 'overview';
let activeMasterModalTab = 'modules';
let viewerCanOwnerUnlockState = false;
const scannerUiState = {
  tab: 'channels',
  filter: 'all',
  search: '',
  ownerMode: false,
  selected: new Map(),
};

const $ = (id) => document.getElementById(id);

function showToast(message, type = 'info') {
  const wrap = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setImgSrcSafe(imgEl, nextSrc) {
  if (!imgEl) return;
  const clean = String(nextSrc || '').trim();
  if (!clean) {
    if (!imgEl.hidden) imgEl.hidden = true;
    if (imgEl.dataset.currentSrc) {
      imgEl.dataset.currentSrc = '';
      imgEl.removeAttribute('src');
    }
    return;
  }
  if (imgEl.dataset.currentSrc !== clean) {
    imgEl.dataset.currentSrc = clean;
    imgEl.src = clean;
  }
  if (imgEl.hidden) imgEl.hidden = false;
}

function formatUptime(ms) {
  if (!ms || ms <= 0) return '-';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}ชม. ${m}น.`;
  if (m > 0) return `${m}น. ${s}วิ.`;
  return `${s}วิ.`;
}

async function apiRequest(path, options = {}) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    $('auth-overlay').hidden = false;
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(path, body = {}) {
  return apiRequest(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ==========================================
// Zero-Flicker Dropdowns, Modules, Config Modal & Commands
// ==========================================
function renderMusicController(data) {
  const m = data.music;
  if (!m) return;

  const voiceSelect = $('music-voice-select');
  if (voiceSelect) {
    const voiceChannels = (data.channelInventory?.channels || []).filter((c) => c.isVoice);
    const prevVc = voiceSelect.value || m.voiceChannelId || '';
    const vOpts = [
      '<option value="">-- เลือกห้องเสียง (หรือใช้ห้องที่มีคนอยู่) --</option>',
      ...voiceChannels.map(
        (vc) => `<option value="${escapeHtml(vc.id)}" ${prevVc === vc.id ? 'selected' : ''}>🔊 ${escapeHtml(vc.name)}</option>`,
      ),
    ].join('');
    if (voiceSelect.dataset.vKey !== voiceChannels.map((c) => c.id + c.name).join('|')) {
      voiceSelect.dataset.vKey = voiceChannels.map((c) => c.id + c.name).join('|');
      voiceSelect.innerHTML = vOpts;
    }
    if (m.voiceChannelId && !voiceSelect.value) voiceSelect.value = m.voiceChannelId;
  }

  const radioSelect = $('music-radio-select');
  if (radioSelect) {
    const stations = m.stations || [];
    const stKey = stations.map((s) => `${s.stationKey}:${s.title}`).join('|');
    if (radioSelect.dataset.stKey !== stKey) {
      radioSelect.dataset.stKey = stKey;
      const prevSt = radioSelect.value;
      radioSelect.innerHTML = stations
        .map((s) => `<option value="${escapeHtml(s.stationKey)}">${escapeHtml(s.title)}${s.custom ? ' [Custom]' : ''}</option>`)
        .join('');
      if (prevSt) radioSelect.value = prevSt;
    }
  }

  const key = JSON.stringify(m);
  if (key === lastMusicKey) return;
  lastMusicKey = key;

  const pill = $('music-status-pill');
  if (pill) {
    if (m.nowPlaying) {
      pill.textContent = m.paused ? '⏸️ พักเพลงอยู่' : '🎵 กำลังเล่น';
      pill.className = `pill ${m.paused ? 'pill-off' : 'pill-on'}`;
    } else {
      pill.textContent = '⏹️ Idle';
      pill.className = 'pill pill-off';
    }
  }

  if ($('music-filter-select')) $('music-filter-select').value = m.filterPreset || 'normal';
  if ($('music-volume-input') && document.activeElement !== $('music-volume-input')) {
    $('music-volume-input').value = m.volume ?? 80;
  }
  if ($('music-volume-val')) $('music-volume-val').textContent = String(m.volume ?? 80);

  if ($('btn-music-loop')) {
    const lLabels = { off: '🔁 Loop: Off', track: '🔂 Loop: Track', queue: '🔁 Loop: Queue' };
    $('btn-music-loop').textContent = lLabels[m.loopMode] || '🔁 Loop: Off';
  }
  if ($('btn-music-shuffle')) $('btn-music-shuffle').textContent = m.shuffle ? '🔀 Shuffle: ON' : '🔀 Shuffle';
  if ($('btn-music-autoplay')) $('btn-music-autoplay').textContent = m.autoPlay ? '✨ AutoPlay: ON' : '✨ AutoPlay';
  if ($('btn-music-247')) $('btn-music-247').textContent = m.mode247 ? '🌐 24/7: ON' : '🌐 24/7';
  if ($('btn-music-loudnorm')) $('btn-music-loudnorm').textContent = m.loudnorm ? '🎚️ Loudnorm: ON' : '🎚️ Loudnorm';

  const npBox = $('music-now-playing');
  if (npBox) {
    if (m.nowPlaying) {
      const np = m.nowPlaying;
      const thumb = /^https?:\/\//i.test(np.thumbnailUrl || '')
        ? `<img src="${escapeHtml(np.thumbnailUrl)}" alt="" />`
        : '';
      const voiceLabel = m.voiceChannelName ? `🔊 #${escapeHtml(m.voiceChannelName)}` : '🔊 ยังไม่เข้าห้องเสียง';
      npBox.innerHTML = `${thumb}<div><div><strong>${escapeHtml(np.title)}</strong></div><div class="muted">${escapeHtml(np.artist || '-')} • ขอโดย ${escapeHtml(np.requestedBy || '-')} • ${voiceLabel}</div>${m.lastNotice ? `<div class="muted">${escapeHtml(m.lastNotice)}</div>` : ''}</div>`;
    } else {
      npBox.innerHTML = `<span class="muted">ยังไม่มีเพลงที่กำลังเล่นอยู่${m.lastNotice ? ` — ${escapeHtml(m.lastNotice)}` : ''}</span>`;
    }
  }

  const qBox = $('music-queue-list');
  if (qBox) {
    const q = m.queue || [];
    qBox.innerHTML = q.length
      ? q
          .slice(0, 20)
          .map(
            (t, idx) => `
          <div class="music-queue-item">
            <span><strong>${idx + 1}.</strong> ${escapeHtml(t.title)} <span class="muted">(${escapeHtml(t.requestedBy || '-')})</span></span>
            <button type="button" class="btn-mini" data-music-remove="${idx + 1}">ลบ</button>
          </div>`,
          )
          .join('')
      : '<span class="muted">คิวเพลงว่าง</span>';

    qBox.querySelectorAll('button[data-music-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiPost('/api/music/action', {
            action: 'remove',
            value: Number(btn.getAttribute('data-music-remove')),
          });
          renderAll(res.status);
          showToast(res.message || 'ลบออกจากคิวแล้ว', 'success');
        } catch (err) {
          showToast(`❌ ${err.message}`, 'error');
        }
      });
    });
  }

  const statsEl = $('music-top-stats');
  if (statsEl) {
    const top = (m.topStats || []).slice(0, 3);
    statsEl.textContent = top.length
      ? `🏆 เพลงฮิต: ${top.map((s, i) => `${i + 1}. ${s.title} (${s.playCount}x)`).join(' • ')}`
      : '';
  }
}

function renderSecurityMonitor(data) {
  const sec = data.security || { events: [], snapshot: null };
  const pillsEl = $('sec-summary-pills');
  const listEl = $('security-events-list');
  if (!pillsEl || !listEl) return;

  const lag = data.health?.eventLoopLagMs ?? 0;
  const dbMode = data.health?.dbWriteMode || 'sqlite-wal';
  const key = JSON.stringify({ sec, lag, dbMode });
  if (key === lastSecurityKey) return;
  lastSecurityKey = key;

  const snapText = sec.snapshot
    ? `📸 Snapshot: ${sec.snapshot.snapshot?.roles?.length || 0} ยศ (${new Date(sec.snapshot.capturedAt).toLocaleTimeString('th-TH')})`
    : '⚠️ ยังไม่ได้สร้าง Permission Snapshot';
  pillsEl.innerHTML = `
    <span class="pill pill-on">⚡ DB: ${escapeHtml(dbMode)}</span>
    <span class="pill">⏱️ Event Loop Lag: ${escapeHtml(lag)} ms</span>
    <span class="pill">${escapeHtml(snapText)}</span>
  `;

  const events = sec.events || [];
  if (!events.length) {
    listEl.innerHTML = '<p class="muted">ยังไม่มีเหตุการณ์ด้านความปลอดภัยที่ถูกบันทึก</p>';
    return;
  }

  listEl.innerHTML = events
    .map((ev) => {
      const timeStr = ev.createdAt ? new Date(ev.createdAt).toLocaleString('th-TH') : '-';
      return `
        <div class="audit-item sev-${escapeHtml(ev.severity || 'warn')}">
          <div class="audit-main">
            <span class="pill">${escapeHtml(ev.eventType)}</span>
            <strong>${escapeHtml(ev.detail || '-')}</strong>
          </div>
          <div class="audit-meta">
            <span>${escapeHtml(ev.actionTaken || '-')}</span>
            <span>•</span>
            <span>${escapeHtml(ev.actorTag || ev.ipAddress || 'System')}</span>
            <span>•</span>
            <span>${escapeHtml(timeStr)}</span>
          </div>
        </div>`;
    })
    .join('');
}

function renderPlugDropdowns(data) {
  const modsKey = (data.modules || []).map((m) => `${m.id}:${m.name}`).join('|');
  const modSelect = $('plug-module');
  if (modSelect && modsKey !== lastPlugModsKey) {
    lastPlugModsKey = modsKey;
    const prevMod = modSelect.value;
    modSelect.innerHTML = data.modules
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}">${escapeHtml(m.emoji)} [${m.category === 'shield' ? 'SHIELD' : 'CORE'}] ${escapeHtml(m.name)} (${escapeHtml(m.id)})</option>`,
      )
      .join('');
    if (prevMod && data.modules.some((m) => m.id === prevMod)) modSelect.value = prevMod;
  }

  const categories = data.categories || [];
  const invChannels = data.channelInventory?.channels || data.channels || [];
  const channelsKey = [
    ...categories.map((c) => `cat:${c.id}:${c.name}:${c.protected ? 1 : 0}`),
    ...invChannels.map((c) => `ch:${c.id}:${c.name}:${c.parentName || ''}:${c.protected ? 1 : 0}`),
  ].join('|');
  const chSelect = $('plug-channel-select');
  const embedSelect = $('embed-channel');
  if (channelsKey !== lastChannelsKey) {
    lastChannelsKey = channelsKey;
    const catOptions = categories.map(
      (cat) => `<option value="${escapeHtml(cat.id)}">📂 ${escapeHtml(cat.name)} [${cat.protected ? '🛡️ เจ้าของ/เดิม' : '🤖 บอท'}] (${cat.id})</option>`,
    );
    const invChannelOptions = invChannels.map((ch) => {
      const icon = ch.isVoice ? '🔊' : '#';
      const parentPrefix = ch.parentName ? `${ch.parentName} / ` : '';
      const ownerTag = ch.protected ? '🛡️ เจ้าของ/เดิม' : '🤖 บอท';
      return `<option value="${escapeHtml(ch.id)}">${escapeHtml(parentPrefix)}${icon}${escapeHtml(ch.name)} [${ownerTag}] (${ch.id})</option>`;
    });
    const textChOptions = (data.channels || []).map((ch) => {
      const label = ch.parentName ? `${ch.parentName} / #${ch.name}` : `#${ch.name}`;
      return `<option value="${escapeHtml(ch.id)}">${escapeHtml(label)} (${ch.id})</option>`;
    });

    if (chSelect) {
      const prevCh = chSelect.value;
      const parts = ['<option value="">-- ใช้ห้องค่าเริ่มต้น / เลือกห้องหรือหมวดหมู่ --</option>'];
      if (catOptions.length) parts.push(`<optgroup label="📂 หมวดหมู่ (Category ID)">${catOptions.join('')}</optgroup>`);
      if (invChannelOptions.length) parts.push(`<optgroup label="💬 ห้องข้อความ / เสียง (Channel ID)">${invChannelOptions.join('')}</optgroup>`);
      chSelect.innerHTML = parts.join('');
      if (prevCh) chSelect.value = prevCh;
    }
    if (embedSelect) {
      const prevEm = embedSelect.value;
      embedSelect.innerHTML = ['<option value="">-- เลือกห้องส่ง Embed --</option>', ...textChOptions].join('');
      if (prevEm) embedSelect.value = prevEm;
    }
    const qsBsChannel = $('qs-bs-channel');
    if (qsBsChannel) {
      const prevBs = qsBsChannel.value;
      qsBsChannel.innerHTML = ['<option value="">-- ไม่ส่งการ์ดสถานะสด --</option>', ...textChOptions].join('');
      if (prevBs) qsBsChannel.value = prevBs;
    }
  }

  const groupsKey = (data.groups || []).map((g) => `${g.id}:${g.label}`).join('|');
  const grpSelect = $('group-filter');
  if (grpSelect && groupsKey !== lastGroupsKey) {
    lastGroupsKey = groupsKey;
    const prevGrp = grpSelect.value || 'all';
    grpSelect.innerHTML = [
      '<option value="all">หมวดย่อยทั้งหมด</option>',
      ...(data.groups || []).map(
        (g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.emoji)} ${escapeHtml(g.label)}</option>`,
      ),
    ].join('');
    grpSelect.value = prevGrp;
  }

  // Guild Switcher
  const switcher = $('guild-switcher');
  const guilds = data.guilds || [];
  const guildsKey = guilds.map((g) => `${g.id}:${g.name}`).join('|');
  if (switcher) {
    const showSwitcher = data.health?.multiGuildEnabled && guilds.length > 1;
    switcher.hidden = !showSwitcher;
    if (guildsKey !== lastGuildsKey) {
      lastGuildsKey = guildsKey;
      switcher.innerHTML = guilds
        .map((g) => `<option value="${escapeHtml(g.id)}">🌐 ${escapeHtml(g.name)}</option>`)
        .join('');
    }
    if (data.guild?.id && switcher.value !== data.guild.id) {
      switcher.value = data.guild.id;
    }
  }

  // Backups dropdown
  const bSelect = $('backup-select');
  const backups = data.backups || [];
  const bKey = backups.map((b) => b.filename).join('|');
  if (bSelect && bKey !== lastBackupsKey) {
    lastBackupsKey = bKey;
    const prevB = bSelect.value;
    bSelect.innerHTML = [
      '<option value="">-- เลือกไฟล์ Snapshot --</option>',
      ...backups.map((b) => `<option value="${escapeHtml(b.filename)}">${escapeHtml(b.filename)} (${Math.ceil((b.sizeBytes || 0) / 1024)} KB)</option>`),
    ].join('');
    if (prevB) bSelect.value = prevB;
  }
}

function isSingleChannelField(key) {
  return key === 'liveChannelId' || key === 'announceChannelId' || key === 'lobbyChannelId' || key === 'afkChannelId' || /ChannelId$/i.test(key);
}

function isMultiChannelField(key) {
  return key === 'channelIds';
}

function buildChannelOptionsHtml(selectedId, emptyLabel = '-- เลือกห้อง --') {
  const channels = currentStatus?.channels || [];
  const options = [`<option value="">${escapeHtml(emptyLabel)}</option>`];
  let matched = !selectedId;
  for (const ch of channels) {
    const label = ch.parentName ? `${ch.parentName} / #${ch.name}` : `#${ch.name}`;
    const isSel = selectedId && String(selectedId) === String(ch.id);
    if (isSel) matched = true;
    options.push(`<option value="${escapeHtml(ch.id)}" ${isSel ? 'selected' : ''}>${escapeHtml(label)}</option>`);
  }
  if (selectedId && !matched) {
    options.push(`<option value="${escapeHtml(selectedId)}" selected>#${escapeHtml(selectedId)} (ID ที่ตั้งไว้)</option>`);
  }
  return options.join('');
}

function formatChannelLabel(channelId) {
  const ch = (currentStatus?.channels || []).find((c) => String(c.id) === String(channelId));
  return ch ? `#${ch.name}` : String(channelId);
}

function renderMultiChannelChips(container, inputEl) {
  const ids = String(inputEl.value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  container.innerHTML = ids
    .map(
      (id) => `<span class="cfg-chip">${escapeHtml(formatChannelLabel(id))} <button type="button" data-remove-ch="${escapeHtml(id)}" aria-label="ลบห้อง">×</button></span>`,
    )
    .join('');
  container.querySelectorAll('button[data-remove-ch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-remove-ch');
      inputEl.value = ids.filter((id) => id !== target).join(', ');
      renderMultiChannelChips(container, inputEl);
    });
  });
}

function isCategoryTarget(id) {
  const clean = String(id || '').trim();
  if (!clean) return false;
  return (currentStatus?.categories || []).some((cat) => String(cat.id) === clean);
}

function buildPlugTargetOptionsHtml(selectedId, emptyLabel = '-- เลือกห้องหรือหมวดหมู่ --') {
  const categories = currentStatus?.categories || [];
  const channels = currentStatus?.channelInventory?.channels || currentStatus?.channels || [];
  const parts = [`<option value="">${escapeHtml(emptyLabel)}</option>`];
  let matched = !selectedId;

  if (categories.length) {
    const catHtml = categories
      .map((cat) => {
        const isSel = selectedId && String(selectedId) === String(cat.id);
        if (isSel) matched = true;
        return `<option value="${escapeHtml(cat.id)}" ${isSel ? 'selected' : ''}>📂 ${escapeHtml(cat.name)} [${cat.protected ? '🛡️ เจ้าของ' : '🤖 บอท'}]</option>`;
      })
      .join('');
    parts.push(`<optgroup label="📂 หมวดหมู่ (Category ID)">${catHtml}</optgroup>`);
  }
  if (channels.length) {
    const chHtml = channels
      .map((ch) => {
        const isSel = selectedId && String(selectedId) === String(ch.id);
        if (isSel) matched = true;
        const icon = ch.isVoice ? '🔊' : '#';
        const label = ch.parentName ? `${ch.parentName} / ${icon}${ch.name}` : `${icon}${ch.name}`;
        return `<option value="${escapeHtml(ch.id)}" ${isSel ? 'selected' : ''}>${escapeHtml(label)} [${ch.protected ? '🛡️ เจ้าของ' : '🤖 บอท'}]</option>`;
      })
      .join('');
    parts.push(`<optgroup label="💬 แชนแนลในเซิร์ฟเวอร์ (Channel ID)">${chHtml}</optgroup>`);
  }
  if (selectedId && !matched) {
    parts.push(`<option value="${escapeHtml(selectedId)}" selected>${escapeHtml(selectedId)} (ID ที่ผูกไว้)</option>`);
  }
  return parts.join('');
}

function openConfigModal(moduleId) {
  const mod = (currentStatus?.modules || []).find((m) => m.id === moduleId);
  if (!mod) return;
  const schemaEntries = Object.entries(mod.configSchema || {});
  if (!schemaEntries.length && !mod.requiresChannel && !mod.acceptsCategory) {
    showToast(`โมดูล ${mod.name} ไม่มีการตั้งค่าเพิ่มเติม`, 'info');
    return;
  }

  activeConfigModuleId = mod.id;
  $('config-modal-title').textContent = `${mod.emoji} ตั้งค่า: ${mod.name}`;
  $('config-modal-subtitle').textContent = `${mod.id} • เวอร์ชัน ${mod.version}`;

  const saveBtn = $('config-modal-save');
  const resetBtn = $('config-modal-reset');
  if (saveBtn) saveBtn.hidden = schemaEntries.length === 0;
  if (resetBtn) resetBtn.hidden = schemaEntries.length === 0;

  const form = $('config-modal-form');
  const currentTargetId = mod.channelId || mod.categoryId || '';
  const bindSummaryParts = [];
  if (mod.categoryName || mod.categoryId) {
    bindSummaryParts.push(`📂 หมวดหมู่: ${mod.categoryName || mod.categoryId}${mod.categoryProtected === true ? ' (🛡️ เจ้าของ • ห้ามลบ)' : ''}`);
  }
  if (mod.channelName || mod.channelId) {
    bindSummaryParts.push(`💬 ห้อง: #${mod.channelName || mod.channelId}${mod.channelProtected === true ? ' (🛡️ เจ้าของ • ห้ามลบ)' : ''}`);
  }

  const channelBindHtml =
    mod.requiresChannel || mod.acceptsCategory
      ? `
      <div class="cfg-row cfg-channel-bind">
        <div class="cfg-label">📌 ห้อง / หมวดหมู่ที่เชื่อมต่อ (Plug &amp; Play • รองรับ ID ที่เจ้าของสร้างเอง)</div>
        <div class="embed-row">
          <select id="cfg-plug-channel-select" class="input">${buildPlugTargetOptionsHtml(currentTargetId, '-- ใช้ค่าเริ่มต้น / เลือกห้องหรือหมวดหมู่ --')}</select>
          <input id="cfg-plug-target-id" class="input" type="text" value="${escapeHtml(currentTargetId)}" placeholder="หรือวาง Channel/Category ID" style="max-width: 195px;" />
        </div>
        <div class="embed-row" style="margin-top: 6px;">
          <button id="cfg-plug-btn" class="btn btn-primary" type="button">⚡ ผูกห้อง / หมวดหมู่นี้</button>
          <button id="cfg-unplug-btn" class="btn btn-danger-outline" type="button">🔌 ถอดการเชื่อมต่อ</button>
        </div>
        <span class="muted">${bindSummaryParts.length ? escapeHtml(bindSummaryParts.join(' • ')) : 'เว้นว่างและกดผูกเพื่อใช้ห้องค่าเริ่มต้นของระบบ'}</span>
      </div>`
      : '';

  const fieldsHtml = schemaEntries
    .map(([key, field]) => {
      const val = mod.config?.[key] ?? field.default;
      if (field.type === 'boolean') {
        return `
          <label class="cfg-row cfg-toggle">
            <div>
              <div class="cfg-label">${escapeHtml(field.label || key)}</div>
              <div class="cfg-key">${escapeHtml(key)}</div>
            </div>
            <label class="switch">
              <input type="checkbox" name="${escapeHtml(key)}" ${val ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </label>`;
      }
      if (field.type === 'select') {
        const opts = (field.options || [])
          .map((o) => {
            const ov = typeof o === 'string' ? o : o.value;
            const ol = typeof o === 'string' ? o : o.label;
            return `<option value="${escapeHtml(ov)}" ${val === ov ? 'selected' : ''}>${escapeHtml(ol)}</option>`;
          })
          .join('');
        return `
          <div class="cfg-row">
            <label class="cfg-label" for="cfg-${escapeHtml(key)}">${escapeHtml(field.label || key)}</label>
            <select id="cfg-${escapeHtml(key)}" class="input" name="${escapeHtml(key)}">${opts}</select>
          </div>`;
      }
      if (field.type === 'number') {
        return `
          <div class="cfg-row">
            <label class="cfg-label" for="cfg-${escapeHtml(key)}">
              ${escapeHtml(field.label || key)}
              <span class="muted">(${field.min ?? 0} – ${field.max ?? '∞'})</span>
            </label>
            <input id="cfg-${escapeHtml(key)}" class="input" type="number" name="${escapeHtml(key)}" value="${escapeHtml(val)}" min="${field.min ?? ''}" max="${field.max ?? ''}" />
          </div>`;
      }
      if (field.type === 'textarea') {
        const hint = key === 'framesText' ? '<span class="cfg-key">หนึ่งข้อความต่อบรรทัด</span>' : '';
        return `
          <div class="cfg-row">
            <label class="cfg-label" for="cfg-${escapeHtml(key)}">${escapeHtml(field.label || key)}</label>
            <textarea id="cfg-${escapeHtml(key)}" class="input cfg-textarea" name="${escapeHtml(key)}" maxlength="${field.maxLength || 1500}">${escapeHtml(val)}</textarea>
            ${hint}
          </div>`;
      }
      if (isSingleChannelField(key)) {
        return `
          <div class="cfg-row">
            <label class="cfg-label" for="cfg-${escapeHtml(key)}">${escapeHtml(field.label || key)}</label>
            <div class="embed-row">
              <select class="input" data-channel-select="${escapeHtml(key)}">${buildChannelOptionsHtml(val, '-- เลือกห้องจากเซิร์ฟเวอร์ --')}</select>
              <input id="cfg-${escapeHtml(key)}" class="input" type="text" name="${escapeHtml(key)}" value="${escapeHtml(val)}" placeholder="หรือวาง Channel ID" maxlength="${field.maxLength ?? 500}" style="max-width: 190px;" />
            </div>
          </div>`;
      }
      if (isMultiChannelField(key)) {
        return `
          <div class="cfg-row">
            <label class="cfg-label" for="cfg-${escapeHtml(key)}">${escapeHtml(field.label || key)}</label>
            <div class="cfg-chips" data-multi-chips="${escapeHtml(key)}"></div>
            <div class="embed-row">
              <select class="input" data-multi-select="${escapeHtml(key)}">${buildChannelOptionsHtml('', '-- เลือกห้องเพื่อเพิ่ม --')}</select>
              <button class="btn btn-secondary" type="button" data-multi-add="${escapeHtml(key)}">+ เพิ่มห้อง</button>
            </div>
            <input id="cfg-${escapeHtml(key)}" class="input" type="text" name="${escapeHtml(key)}" value="${escapeHtml(val)}" placeholder="Channel ID คั่นด้วยจุลภาค" maxlength="${field.maxLength ?? 500}" />
          </div>`;
      }
      return `
        <div class="cfg-row">
          <label class="cfg-label" for="cfg-${escapeHtml(key)}">${escapeHtml(field.label || key)}</label>
          <input id="cfg-${escapeHtml(key)}" class="input" type="text" name="${escapeHtml(key)}" value="${escapeHtml(val)}" maxlength="${field.maxLength ?? 500}" />
        </div>`;
    })
    .join('');

  form.innerHTML = `${channelBindHtml}${fieldsHtml}`;

  if (mod.requiresChannel || mod.acceptsCategory) {
    const selEl = $('cfg-plug-channel-select');
    const idEl = $('cfg-plug-target-id');
    selEl?.addEventListener('change', () => {
      if (idEl) idEl.value = selEl.value || '';
    });
    idEl?.addEventListener('input', () => {
      if (selEl) selEl.value = idEl.value.trim();
    });
    $('cfg-plug-btn')?.addEventListener('click', async () => {
      const targetId = (idEl?.value || selEl?.value || '').trim();
      const payload = isCategoryTarget(targetId)
        ? { moduleId: mod.id, categoryId: targetId }
        : { moduleId: mod.id, channelId: targetId };
      try {
        const res = await apiPost('/api/plug', payload);
        renderAll(res.status);
        openConfigModal(mod.id);
        showToast(`⚡ ผูกปลายทางให้ ${mod.name} เรียบร้อยแล้ว`, 'success');
      } catch (err) {
        showToast(`❌ ${err.message}`, 'error');
      }
    });
    $('cfg-unplug-btn')?.addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/unplug', { moduleId: mod.id });
        renderAll(res.status);
        openConfigModal(mod.id);
        showToast(`🔌 ถอดการเชื่อมต่อ ${mod.name} แล้ว`, 'success');
      } catch (err) {
        showToast(`❌ ${err.message}`, 'error');
      }
    });
  }

  form.querySelectorAll('select[data-channel-select]').forEach((sel) => {
    const key = sel.getAttribute('data-channel-select');
    const textInput = form.elements.namedItem(key);
    if (!textInput) return;
    sel.addEventListener('change', () => {
      textInput.value = sel.value;
    });
    textInput.addEventListener('input', () => {
      sel.value = textInput.value.trim();
    });
  });

  form.querySelectorAll('div[data-multi-chips]').forEach((chipsEl) => {
    const key = chipsEl.getAttribute('data-multi-chips');
    const textInput = form.elements.namedItem(key);
    const picker = form.querySelector(`select[data-multi-select="${CSS.escape(key)}"]`);
    const addBtn = form.querySelector(`button[data-multi-add="${CSS.escape(key)}"]`);
    if (!textInput) return;
    renderMultiChannelChips(chipsEl, textInput);
    textInput.addEventListener('input', () => renderMultiChannelChips(chipsEl, textInput));
    addBtn?.addEventListener('click', () => {
      const chId = picker?.value;
      if (!chId) return;
      const existing = String(textInput.value || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existing.includes(chId)) {
        existing.push(chId);
        textInput.value = existing.join(', ');
        renderMultiChannelChips(chipsEl, textInput);
      }
    });
  });

  $('config-modal').hidden = false;
}

function closeConfigModal() {
  activeConfigModuleId = null;
  $('config-modal').hidden = true;
}

function renderModulesGrid(data) {
  const grid = $('modules-grid');
  if (!grid) return;

  const query = ($('search-input').value || '').trim().toLowerCase();
  const filtered = (data.modules || []).filter((m) => {
    if (activeFilter !== 'all' && m.category !== activeFilter) return false;
    if (activeGroup !== 'all' && m.group !== activeGroup) return false;
    if (activeStatusFilter === 'enabled' && !m.enabled) return false;
    if (activeStatusFilter === 'disabled' && m.enabled) return false;
    if (activeStatusFilter === 'configurable' && Object.keys(m.configSchema || {}).length === 0) return false;
    if (!query) return true;
    return (
      m.name.toLowerCase().includes(query) ||
      m.id.toLowerCase().includes(query) ||
      (m.description || '').toLowerCase().includes(query) ||
      (m.commands || []).some((c) => c.toLowerCase().includes(query))
    );
  });

  const structKey = filtered
    .map((m) => `${m.id}:${m.version}:${m.name}:${m.description}:${(m.commands || []).join(',')}`)
    .join('|');
  if (structKey !== lastModulesStructKey) {
    lastModulesStructKey = structKey;
    if (!filtered.length) {
      grid.innerHTML = '<p class="muted">ไม่พบระบบที่ตรงกับตัวกรองหรือคำค้นหา</p>';
      return;
    }

    grid.innerHTML = filtered
      .map((m) => {
        const hasConfig = Object.keys(m.configSchema || {}).length > 0;
        const cmdsHtml = (m.commands || [])
          .map((c) => `<span class="pill pill-cmd">${escapeHtml(c)}</span>`)
          .join('');
        return `
        <div class="mod-card ${m.category === 'shield' ? 'is-shield' : ''}" data-card-id="${escapeHtml(m.id)}">
          <div>
            <div class="mod-top">
              <div>
                <div class="mod-title">${escapeHtml(m.emoji)} ${escapeHtml(m.name)}</div>
                <div class="mod-id">${escapeHtml(m.id)} • v${escapeHtml(m.version || '2.2.0')}</div>
              </div>
              <label class="switch" title="เปิด/ปิด ${escapeHtml(m.name)}">
                <input type="checkbox" data-toggle-id="${escapeHtml(m.id)}" />
                <span class="slider"></span>
              </label>
            </div>
            <p class="mod-desc" style="margin-top:8px">${escapeHtml(m.description)}</p>
          </div>
          <div class="mod-footer">
            <div class="mod-pills">
              <span class="pill" data-status-pill></span>
              <span class="pill">${m.category === 'shield' ? '🛡️ Shield' : '🧩 Core'}</span>
              <span class="pill" data-channel-pill></span>
              ${m.panelLocked ? '<span class="pill">🔒 ล็อกแผงถาวร</span>' : ''}
              ${cmdsHtml}
            </div>
            ${
              hasConfig || m.requiresChannel || m.acceptsCategory
                ? `<button type="button" class="btn-mini" data-config-id="${escapeHtml(m.id)}">${hasConfig ? '⚙️ ตั้งค่า' : '🔌 ผูกห้อง'}</button>`
                : ''
            }
          </div>
        </div>`;
      })
      .join('');

    grid.querySelectorAll('input[data-toggle-id]').forEach((input) => {
      input.addEventListener('change', async () => {
        const id = input.getAttribute('data-toggle-id');
        input.disabled = true;
        try {
          const res = await apiPost(`/api/modules/${id}/toggle`, { enabled: input.checked });
          renderAll(res.status);
          showToast(`${res.enabled ? '🟢 เปิด' : '🔴 ปิด'}ระบบ ${id} แล้ว`, 'success');
        } catch (err) {
          input.checked = !input.checked;
          showToast(`❌ ${err.message}`, 'error');
        } finally {
          input.disabled = false;
        }
      });
    });

    grid.querySelectorAll('button[data-config-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openConfigModal(btn.getAttribute('data-config-id'));
      });
    });
  }

  for (const m of filtered) {
    const card = grid.querySelector(`[data-card-id="${CSS.escape(m.id)}"]`);
    if (!card) continue;
    card.classList.toggle('is-enabled', Boolean(m.enabled));

    const cb = card.querySelector('input[data-toggle-id]');
    if (cb && !cb.disabled && cb.checked !== Boolean(m.enabled)) {
      cb.checked = Boolean(m.enabled);
    }

    const sPill = card.querySelector('[data-status-pill]');
    if (sPill) {
      const targetText = m.enabled ? '🟢 เปิดใช้งาน' : '🔴 ปิดอยู่';
      const targetClass = `pill ${m.enabled ? 'pill-on' : 'pill-off'}`;
      if (sPill.textContent !== targetText) sPill.textContent = targetText;
      if (sPill.className !== targetClass) sPill.className = targetClass;
    }

    const cPill = card.querySelector('[data-channel-pill]');
    if (cPill) {
      let chText = '🌐 ระดับเซิร์ฟเวอร์';
      if (m.channelId) {
        const chName = m.channelName ? `#${m.channelName}` : m.channelId;
        const protectTag = m.channelProtected === true ? ' • 🛡️ เจ้าของ' : m.channelProtected === false ? ' • 🤖 บอท' : '';
        chText = `${m.channelSource === 'bound' ? '📌' : '🔗'} ${chName}${protectTag}`;
      } else if (m.categoryId) {
        const catName = m.categoryName ? m.categoryName : m.categoryId;
        const protectTag = m.categoryProtected === true ? ' • 🛡️ เจ้าของ' : m.categoryProtected === false ? ' • 🤖 บอท' : '';
        chText = `📂 ${catName}${protectTag}`;
      } else if (m.requiresChannel) {
        chText = '⚠️ ยังไม่ผูกห้อง';
      }
      if (cPill.textContent !== chText) cPill.textContent = chText;
    }

    const cfgBtn = card.querySelector('[data-config-id]');
    if (cfgBtn) {
      const hasConfig = Object.keys(m.configSchema || {}).length > 0;
      const cfgLabel = hasConfig
        ? (m.hasCustomConfig ? '⚙️ ตั้งค่า • ปรับแล้ว' : '⚙️ ตั้งค่า')
        : '🔌 ผูกห้อง';
      if (cfgBtn.textContent !== cfgLabel) cfgBtn.textContent = cfgLabel;
      cfgBtn.classList.toggle('is-custom', Boolean(m.hasCustomConfig));
    }
  }
}

function renderCommandsGrid(data) {
  const cmds = data.commands || [];
  const countEl = $('count-commands');
  if (countEl && countEl.textContent !== String(cmds.length)) countEl.textContent = String(cmds.length);
  const grid = $('commands-grid');
  if (!grid) return;

  const key = JSON.stringify(cmds);
  if (key === lastCommandsKey) return;
  lastCommandsKey = key;

  grid.innerHTML = cmds
    .map((c) => {
      const subs = (c.subcommands || []).length
        ? c.subcommands.map((s) => `<span class="pill">${escapeHtml(s)}</span>`).join(' ')
        : '<span class="pill">คำสั่งเดี่ยว</span>';
      return `
        <div class="mod-card">
          <div>
            <div class="mod-title">/${escapeHtml(c.name)}</div>
            <p class="mod-desc" style="margin-top:6px">${escapeHtml(c.description)}</p>
          </div>
          <div class="mod-footer">
            <div class="mod-pills">${subs}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAuditLogs(data) {
  const logs = data.auditLogs || [];
  const el = $('audit-list');
  if (!el) return;

  const key = JSON.stringify(logs);
  if (key === lastAuditKey) return;
  lastAuditKey = key;

  if (!logs.length) {
    el.innerHTML = '<p class="muted">ยังไม่มีประวัติการจัดการโมดูล</p>';
    return;
  }

  el.innerHTML = logs
    .map((entry) => {
      const timeStr = entry.ts ? new Date(entry.ts).toLocaleString('th-TH') : '-';
      return `
        <div class="audit-item">
          <div class="audit-main">
            <span class="pill">${escapeHtml(entry.type || 'event')}</span>
            <strong>${escapeHtml(entry.detail || entry.moduleId || '-')}</strong>
          </div>
          <div class="audit-meta">
            <span>${escapeHtml(entry.actor || 'System')}</span>
            <span>•</span>
            <span>${escapeHtml(timeStr)}</span>
          </div>
        </div>`;
    })
    .join('');
}

function renderSystemUpdates(data) {
  const updates = data.systemUpdates || [];
  const el = $('system-updates-list');
  if (!el) return;

  const key = JSON.stringify(updates);
  if (key === lastUpdatesKey) return;
  lastUpdatesKey = key;

  if (!updates.length) {
    el.innerHTML = '<p class="muted">ยังไม่มีบันทึกการเพิ่ม/ถอด/ปรับปรุงระบบ</p>';
    return;
  }

  const labels = {
    added: '🆕 เพิ่มระบบ',
    updated: '🔄 อัปเดต',
    removed: '🗑️ ถอดระบบ',
    maintenance: '🔧 ปรับปรุง',
    auth: '🔐 สิทธิ์เข้าเว็บ',
    module_toggle: '🔀 เปิด-ปิดระบบ',
    module_config: '⚙️ ตั้งค่าระบบ',
    system: '💠 ระบบหลัก',
  };

  el.innerHTML = updates
    .map((entry) => {
      const timeStr = entry.createdAt ? new Date(entry.createdAt).toLocaleString('th-TH') : '-';
      const badgeText = labels[entry.eventType] || entry.eventType || 'update';
      const verHtml = entry.version ? `<span class="pill">${escapeHtml(entry.version)}</span>` : '';
      return `
        <div class="audit-item event-${escapeHtml(entry.eventType || 'system')}">
          <div class="audit-main">
            <span class="pill">${escapeHtml(badgeText)}</span>
            ${verHtml}
            <strong>${escapeHtml(entry.title || '-')}</strong>
          </div>
          <div class="audit-meta">
            <span>${escapeHtml(entry.detail || '-')}</span>
            <span>•</span>
            <span>${escapeHtml(timeStr)}</span>
          </div>
        </div>`;
    })
    .join('');
}

function scannerSelectionKey(kind, id) {
  return `${kind}:${id}`;
}

function getScannerPool(scan) {
  const list = scannerUiState.tab === 'categories'
    ? (scan.categories || [])
    : scannerUiState.tab === 'roles'
      ? (scan.roles || [])
      : (scan.channels || []);
  const q = scannerUiState.search.trim().toLowerCase();
  return list.filter((item) => {
    if (scannerUiState.filter === 'bot' && item.protected) return false;
    if (scannerUiState.filter === 'unused' && !(item.empty && !(item.boundTo || []).length)) return false;
    if (q) {
      const hitName = String(item.name || '').toLowerCase().includes(q);
      const hitId = String(item.id || '').includes(q);
      if (!hitName && !hitId) return false;
    }
    return true;
  });
}

function canTickScannerItem(item) {
  const allowOwner = Boolean(viewerCanOwnerUnlockState && scannerUiState.ownerMode);
  return allowOwner ? Boolean(item.canOwnerDelete) : Boolean(item.canBotDelete);
}

function updateScannerSelectionCounters() {
  const count = scannerUiState.selected.size;
  if ($('scan-selected-count')) $('scan-selected-count').textContent = String(count);
  if ($('scan-selected-btn-count')) $('scan-selected-btn-count').textContent = String(count);
  if ($('btn-scan-delete-selected')) $('btn-scan-delete-selected').disabled = count === 0;
}

function renderScannerListOnly() {
  const listEl = $('channel-inventory-list');
  if (!listEl) return;

  const ownerToggle = $('scan-owner-mode-toggle');
  if (ownerToggle) {
    ownerToggle.disabled = !viewerCanOwnerUnlockState;
    if (!viewerCanOwnerUnlockState) {
      scannerUiState.ownerMode = false;
      ownerToggle.checked = false;
    } else {
      ownerToggle.checked = scannerUiState.ownerMode;
    }
  }

  document.querySelectorAll('button[data-scan-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-scan-tab') === scannerUiState.tab);
  });

  const rows = getScannerPool(latestServerScan);
  if (!rows.length) {
    listEl.innerHTML = '<p class="muted">ไม่พบรายการตามตัวกรองนี้ (หรือบอทยังไม่ได้เชื่อมต่อเซิร์ฟเวอร์)</p>';
    updateScannerSelectionCounters();
    return;
  }

  listEl.innerHTML = rows
    .slice(0, 120)
    .map((item) => {
      const key = scannerSelectionKey(item.kind, item.id);
      const checked = scannerUiState.selected.has(key);
      const selectable = canTickScannerItem(item);
      const icon = item.kind === 'category' ? '📂' : item.kind === 'role' ? '🎭' : item.isVoice ? '🔊' : '#';
      const colorDot = item.kind === 'role' && item.colorHex
        ? `<span class="scanner-color-dot" style="background:${escapeHtml(item.colorHex)}"></span>`
        : '';
      const detailBits = [];
      if (item.kind === 'category') detailBits.push(`${item.childCount ?? 0} ห้องลูก`);
      if (item.kind === 'role') detailBits.push(`${item.memberCount ?? 0} สมาชิก`);
      if (item.parentName) detailBits.push(escapeHtml(item.parentName));

      const statusBadge = (item.kind === 'role' && !item.botCanManage)
        ? `<span class="pill badge-system-lock" title="${escapeHtml(item.lockReason || '')}">⛔ ${item.isEveryone ? 'System' : 'Higher/Managed'}</span>`
        : item.protected
          ? `<span class="pill badge-owner-protected" title="${escapeHtml(item.lockReason || '')}">🛡️ เจ้าของสร้าง</span>`
          : '<span class="pill badge-bot-owned">🤖 บอทสร้าง</span>';

      const boundBadge = (item.boundTo || []).length
        ? `<span class="pill badge-warn-bound" title="กำลังถูกผูกใช้งาน">⚠️ ${escapeHtml(item.boundTo[0])}</span>`
        : '';

      const actionBtn = item.kind !== 'role'
        ? `<button type="button" class="btn-mini" data-pick-target="${escapeHtml(item.id)}">📌 ผูก ID</button>`
        : '';

      return `
        <div class="inventory-row ${checked ? 'is-selected' : ''} ${!selectable ? 'is-locked' : ''}">
          <div class="inventory-row-left">
            <input
              type="checkbox"
              class="scanner-checkbox"
              data-scan-check="${escapeHtml(key)}"
              ${checked ? 'checked' : ''}
              ${!selectable ? 'disabled' : ''}
              title="${escapeHtml(selectable ? 'ติ๊กเลือกเพื่อลบ' : (item.lockReason || 'ถูกล็อกป้องกันไว้'))}"
            />
            <div>
              <strong>${colorDot}${icon} ${escapeHtml(item.name)}</strong>
              <span class="muted"><code>${escapeHtml(item.id)}</code>${detailBits.length ? ` • ${detailBits.join(' • ')}` : ''}</span>
            </div>
          </div>
          <div class="user-row-actions">
            ${boundBadge}
            ${statusBadge}
            ${actionBtn}
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('input[data-scan-check]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.getAttribute('data-scan-check');
      const [kind, id] = key.split(':');
      const found = getScannerPool(latestServerScan).find((r) => r.kind === kind && r.id === id);
      if (cb.checked && found && canTickScannerItem(found)) {
        scannerUiState.selected.set(key, found);
      } else {
        scannerUiState.selected.delete(key);
      }
      cb.closest('.inventory-row')?.classList.toggle('is-selected', cb.checked);
      updateScannerSelectionCounters();
    });
  });

  listEl.querySelectorAll('button[data-pick-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-pick-target');
      if ($('plug-channel-uid')) $('plug-channel-uid').value = targetId || '';
      if ($('plug-channel-select')) $('plug-channel-select').value = targetId || '';
      $('plug-module')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast(`📌 ใส่ ID ${targetId} ใน Plug & Play แล้ว เลือกโมดูลแล้วกดเชื่อมต่อได้เลย`, 'info');
    });
  });

  updateScannerSelectionCounters();
}

function renderChannelInventory(data) {
  const summaryEl = $('channel-inventory-summary');
  const listEl = $('channel-inventory-list');
  if (!summaryEl || !listEl) return;

  if (typeof data.viewerCanOwnerUnlock === 'boolean' && (data.currentUser || !data.health?.authEnabled)) {
    viewerCanOwnerUnlockState = data.viewerCanOwnerUnlock;
  }

  const scan = data.serverScan || {
    categories: data.channelInventory?.categories || [],
    channels: data.channelInventory?.channels || [],
    roles: [],
    counts: {
      categoriesTotal: data.channelInventory?.categories?.length || 0,
      categoriesBot: 0,
      categoriesProtected: 0,
      channelsTotal: data.channelInventory?.channels?.length || 0,
      channelsBot: 0,
      channelsProtected: 0,
      rolesTotal: 0,
      rolesBot: 0,
      rolesProtected: 0,
      rolesManagedOrSystem: 0,
    },
  };

  const key = JSON.stringify({ scan, viewerCanOwnerUnlockState });
  if (key === lastInventoryKey) return;
  lastInventoryKey = key;
  latestServerScan = scan;

  // ล้างรายการที่ถูกลบออกไปแล้วออกจาก Map ที่ติ๊กค้างอยู่
  const liveKeys = new Set([
    ...(scan.categories || []).map((c) => scannerSelectionKey('category', c.id)),
    ...(scan.channels || []).map((c) => scannerSelectionKey('channel', c.id)),
    ...(scan.roles || []).map((r) => scannerSelectionKey('role', r.id)),
  ]);
  for (const k of [...scannerUiState.selected.keys()]) {
    if (!liveKeys.has(k)) scannerUiState.selected.delete(k);
  }

  const counts = scan.counts || {};
  if ($('scan-count-channels')) $('scan-count-channels').textContent = String(counts.channelsTotal || 0);
  if ($('scan-count-categories')) $('scan-count-categories').textContent = String(counts.categoriesTotal || 0);
  if ($('scan-count-roles')) $('scan-count-roles').textContent = String(counts.rolesTotal || 0);

  summaryEl.innerHTML = `
    <span class="pill">📂 หมวด ${counts.categoriesTotal || 0}</span>
    <span class="pill">💬 ห้อง ${counts.channelsTotal || 0}</span>
    <span class="pill">🎭 ยศ ${counts.rolesTotal || 0}</span>
    <span class="pill badge-bot-owned">🤖 บอทสร้าง ${(counts.categoriesBot || 0) + (counts.channelsBot || 0) + (counts.rolesBot || 0)}</span>
    <span class="pill badge-owner-protected">🛡️ เจ้าของสร้าง ${(counts.categoriesProtected || 0) + (counts.channelsProtected || 0) + (counts.rolesProtected || 0)}</span>
  `;

  renderScannerListOnly();
}

function normalizeClientBotToken(raw) {
  let clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^DISCORD_TOKEN\s*=/i.test(clean)) {
    clean = clean.replace(/^DISCORD_TOKEN\s*=/i, '').trim();
  }
  if (
    (clean.startsWith('"') && clean.endsWith('"')) ||
    (clean.startsWith("'") && clean.endsWith("'")) ||
    (clean.startsWith('`') && clean.endsWith('`'))
  ) {
    clean = clean.slice(1, -1).trim();
  }
  if (/^(Bot|Bearer)\s+/i.test(clean)) {
    clean = clean.replace(/^(Bot|Bearer)\s+/i, '').trim();
  }
  return clean.replace(/\s+/g, '');
}

function inspectClientBotToken(rawToken) {
  const normalized = normalizeClientBotToken(rawToken);
  if (!normalized) return { empty: true, valid: false, normalized: '', botId: '' };
  if (
    normalized.includes('ใส่โทเคน') ||
    normalized.startsWith('YOUR_') ||
    normalized.startsWith('REPLACE_') ||
    (normalized.startsWith('<') && normalized.endsWith('>'))
  ) {
    return { empty: false, valid: false, normalized, botId: '', reason: 'ข้อความที่วางเป็นข้อความตัวอย่าง ยังไม่ใช่ Bot Token จริง' };
  }
  const parts = normalized.split('.');
  if (normalized.length < 20 || parts.length !== 3 || parts.some((p) => p.length < 3)) {
    return {
      empty: false,
      valid: false,
      normalized,
      botId: '',
      reason: 'Bot Token ต้องมี 3 ส่วนคั่นด้วยจุด (.) เช่น MTIz... .xxxx.yyyy (ไม่ใช่ Client Secret)',
    };
  }
  try {
    const b64 = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = atob(pad).trim();
    if (!/^\d{17,22}$/.test(decoded)) {
      return {
        empty: false,
        valid: false,
        normalized,
        botId: '',
        reason: 'ส่วนแรกของ Token ถอดรหัสเป็น Bot ID ไม่สำเร็จ กรุณากด Reset Token แล้วคัดลอกใหม่',
      };
    }
    return { empty: false, valid: true, normalized, botId: decoded, reason: '' };
  } catch {
    return {
      empty: false,
      valid: false,
      normalized,
      botId: '',
      reason: 'รูปแบบ Base64 ของ Token ไม่ถูกต้อง กรุณาคัดลอก Token เต็มจาก Discord Developer Portal',
    };
  }
}

function renderMainBotCard(data) {
  const panel = $('master-fleet-panel');
  const summaryEl = $('master-offload-summary');
  const masterSelfCard = $('master-self-card');
  if (!panel || !masterSelfCard) return;

  if (typeof data.viewerCanOwnerUnlock === 'boolean' && (data.currentUser || !data.health?.authEnabled)) {
    viewerCanOwnerUnlockState = data.viewerCanOwnerUnlock;
  }

  const mInfo = data.mainBot || {};
  const counts = data.counts || {};
  const canManage = viewerCanOwnerUnlockState;
  const key = JSON.stringify({ mInfo, canManage, counts });
  if (key === lastMainBotKey) return;
  lastMainBotKey = key;
  latestMainBot = mInfo;

  panel.hidden = false;
  if ($('btn-master-self-cfg')) $('btn-master-self-cfg').disabled = !canManage;

  const totalMods = counts.total ?? 92;
  const enabledMods = (counts.coreEnabled ?? 0) + (counts.shieldEnabled ?? 0);
  if (summaryEl) {
    summaryEl.textContent = `👑 All-in-One • เปิดใช้งาน ${enabledMods}/${totalMods} โมดูล`;
  }

  masterSelfCard.hidden = false;
  masterSelfCard.classList.toggle('is-missing-token', !mInfo.hasToken);
  const mStatusPill = !mInfo.hasToken
    ? '<span class="pill badge-warn-bound">🔑 ยังไม่มี Token บอทหลัก</span>'
    : mInfo.ready
      ? '<span class="pill pill-on">🟢 ONLINE</span>'
      : '<span class="pill pill-off">⚪ OFFLINE / กำลังเชื่อม</span>';
  const mTokenPill = mInfo.hasToken
    ? `<span class="pill badge-bot-owned">🔐 มี Token บอทหลัก${mInfo.botId ? ` (${escapeHtml(mInfo.botId.slice(-6))})` : ''}</span>`
    : '<span class="pill pill-off">⚙️ ยังไม่มี Token ใน .env</span>';
  const mTagText = mInfo.botTag
    ? escapeHtml(mInfo.botTag)
    : mInfo.hasToken
      ? 'กำลังรอเชื่อมต่อ Discord...'
      : 'โหมด Dashboard-only (ยังไม่ได้ใส่ Token บอทหลัก)';

  masterSelfCard.innerHTML = `
    <div class="master-self-info">
      <div class="worker-meta-row" style="align-items:center;">
        <strong>👑 บอทหลัก (Main Bot • All-in-One)</strong>
        ${mStatusPill}
        ${mTokenPill}
        <span class="pill">🧩 ควบคุม ${totalMods} โมดูลครบวงจร</span>
      </div>
      <div class="muted" style="font-size:0.77rem;">${mTagText}${mInfo.pid ? ` • PID ${mInfo.pid}` : ''}</div>
    </div>
    <div class="controls-group">
      <button type="button" id="btn-master-self-gear" class="btn btn-secondary btn-mini" ${!canManage ? 'disabled' : ''} title="เปิด/ปิดโมดูล &amp; ตั้งค่าบอทหลัก">⚙️ ตั้งค่า &amp; โมดูล</button>
      <button type="button" id="btn-master-self-token" class="btn btn-secondary btn-mini" ${!canManage ? 'disabled' : ''}>🔑 Token &amp; ลบ Token</button>
      <button type="button" id="btn-master-self-restart" class="btn btn-secondary btn-mini" ${!canManage ? 'disabled' : ''}>🔄 รีสตาร์ต</button>
    </div>
  `;
  $('btn-master-self-gear')?.addEventListener('click', () => openMasterTokenModal('modules'));
  $('btn-master-self-token')?.addEventListener('click', () => openMasterTokenModal('token'));
  $('btn-master-self-restart')?.addEventListener('click', async () => {
    if (!confirm('ยืนยันรีสตาร์ตบอทหลัก (Main Bot) ตอนนี้?')) return;
    try {
      await apiPost('/api/master/self/restart', {});
      showToast('🔄 กำลังรีสตาร์ตบอทหลัก กรุณารอสักครู่...', 'info');
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    }
  });
}

function renderAccountsPanel(data, summary) {
  const user = data.currentUser || null;
  const headerPill = $('header-user-pill');
  if (headerPill) {
    if (user) {
      const roleIcon = user.role === 'owner' ? '👑' : '🛡️';
      const imgTag = user.avatarUrl ? `<img src="${escapeHtml(user.avatarUrl)}" alt="" />` : '';
      headerPill.innerHTML = `${imgTag}<span>${roleIcon} ${escapeHtml(user.displayName || user.username)}</span>`;
      headerPill.hidden = false;
    } else {
      headerPill.hidden = true;
    }
  }

  const pendingBadge = $('users-pending-badge');
  const pendingCount = summary?.pendingCount ?? data.usersPendingCount ?? 0;
  if (pendingBadge) {
    pendingBadge.hidden = pendingCount <= 0;
    pendingBadge.textContent = `รออนุมัติ ${pendingCount}`;
  }

  const myBox = $('my-account-box');
  if (myBox) {
    if (user) {
      myBox.innerHTML = `
        <div>
          <strong>${user.role === 'owner' ? '👑' : '🛡️'} ${escapeHtml(user.displayName || user.username)}</strong>
          <span class="muted">(${escapeHtml(user.username)} • ${escapeHtml(user.role)})</span>
          <div class="muted" style="margin-top:2px;">
            ${user.discordId ? `🎮 Discord: ${escapeHtml(user.discordTag || user.discordId)}` : 'Discord: ยังไม่เชื่อม'}
            •
            ${user.googleLinked ? `🔵 Google: ${escapeHtml(user.email || 'เชื่อมแล้ว')}` : 'Google: ยังไม่เชื่อม'}
          </div>
        </div>
        <div class="user-row-actions">
          <a class="btn-mini" href="/auth/discord?mode=link">${user.discordId ? '🔄 เปลี่ยน Discord' : '🎮 ผูก Discord'}</a>
          <a class="btn-mini" href="/auth/google?mode=link">${user.googleLinked ? '🔄 เปลี่ยน Google' : '🔵 ผูก Google'}</a>
        </div>
      `;
    } else {
      myBox.innerHTML = `
        <span class="muted">โหมดไม่ล็อกสิทธิ์ (เปิด <code>dashboard_auth</code> เพื่อบังคับล็อกอินเฉพาะ Owner/Admin)</span>
      `;
    }
  }

  const listEl = $('users-list');
  if (!listEl) return;
  const users = summary?.users || [];
  const key = JSON.stringify(users);
  if (key === lastUsersKey) return;
  lastUsersKey = key;

  if (!users.length) {
    listEl.innerHTML = '<p class="muted">ยังไม่มีบัญชีสมาชิกในฐานข้อมูล SQLite</p>';
    return;
  }

  listEl.innerHTML = users
    .map((u) => {
      const statusPill =
        u.status === 'approved'
          ? '<span class="pill pill-on">✅ อนุมัติแล้ว</span>'
          : u.status === 'pending'
            ? '<span class="pill pill-off">⏳ รออนุมัติ</span>'
            : '<span class="pill pill-off">🚫 เพิกถอนสิทธิ์</span>';
      const meta = [
        `@${u.username}`,
        u.email || null,
        u.discordId ? `Discord:${u.discordTag || u.discordId}` : null,
        u.googleLinked ? 'Google✓' : null,
      ]
        .filter(Boolean)
        .join(' • ');

      return `
        <div class="user-row">
          <div>
            <div><strong>${escapeHtml(u.displayName || u.username)}</strong> <span class="pill">${escapeHtml(u.role)}</span> ${statusPill}</div>
            <div class="muted">${escapeHtml(meta)}</div>
          </div>
          <div class="user-row-actions">
            ${u.status !== 'approved' ? `<button type="button" class="btn-mini" data-user-action="approve" data-user-id="${escapeHtml(u.id)}">✅ อนุมัติแอดมิน</button>` : ''}
            ${u.status === 'approved' && u.id !== 'owner-passcode' ? `<button type="button" class="btn-mini" data-user-action="revoke" data-user-id="${escapeHtml(u.id)}">🚫 เพิกถอน</button>` : ''}
            ${u.id !== 'owner-passcode' ? `<button type="button" class="btn-mini" data-user-action="delete" data-user-id="${escapeHtml(u.id)}">🗑️ ลบ</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('button[data-user-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-user-id');
      const action = btn.getAttribute('data-user-action');
      try {
        let res;
        if (action === 'delete') {
          if (!confirm('ยืนยันลบบัญชีผู้ใช้นี้?')) return;
          const r = await fetch(`/api/auth/users/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
          res = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(res.error || `HTTP ${r.status}`);
        } else {
          res = await apiPost(`/api/auth/users/${encodeURIComponent(targetId)}/${action}`, { role: 'admin' });
        }
        cachedUsersSummary = { users: res.users || [], pendingCount: res.pendingCount || 0 };
        lastUsersKey = '';
        if (currentStatus) renderAccountsPanel(currentStatus, cachedUsersSummary);
        showToast(action === 'approve' ? '✅ อนุมัติสิทธิ์แอดมินแล้ว' : action === 'revoke' ? '🚫 เพิกถอนสิทธิ์แล้ว' : '🗑️ ลบบัญชีแล้ว', 'success');
      } catch (err) {
        showToast(`❌ ${err.message}`, 'error');
      }
    });
  });
}

async function refreshUsersSummary() {
  try {
    const r = await fetch('/api/auth/users', { cache: 'no-store' });
    if (!r.ok) return;
    const json = await r.json();
    cachedUsersSummary = { users: json.users || [], pendingCount: json.pendingCount || 0 };
    if (currentStatus) renderAccountsPanel(currentStatus, cachedUsersSummary);
  } catch {
    // ignore background fetch errors
  }
}

function renderAll(data) {
  currentStatus = data;

  const ver = data.appVersion || 'v2.5';
  if ($('app-version-badge')) $('app-version-badge').textContent = `${ver} • WINTER`;
  if ($('bot-profile-badge') && data.botProfile) {
    $('bot-profile-badge').textContent = `${data.botProfile.emoji} ${data.botProfile.shortName}`;
    $('bot-profile-badge').title = `${data.botProfile.name} (${data.counts?.total || 0}/${data.botProfile.allTotalModules || data.counts?.total || 0} โมดูล • Port ${data.botProfile.defaultPort})`;
  }
  if ($('footer-version')) $('footer-version').textContent = `Yume Sanctuary • Modular Plug and Play ${ver} • พัฒนาโดยทีม Yume Network`;

  const badge = $('bot-status-badge');
  const masterHasToken = data.mainBot ? Boolean(data.mainBot.hasToken) : true;
  badge.textContent = data.bot.ready ? '● ONLINE' : masterHasToken ? '● OFFLINE' : '● NO TOKEN';
  badge.className = `badge ${data.bot.ready ? 'badge-online' : 'badge-offline'}`;

  if (data.bot.avatarUrl) {
    setImgSrcSafe($('bot-avatar'), data.bot.avatarUrl);
    $('bot-avatar-fallback').hidden = true;
  }
  $('bot-tag').textContent = masterHasToken ? data.bot.tag : '⏳ รอใส่ Token บอทหลัก';
  $('guild-name').textContent = data.guild?.name || 'ยังไม่พบเซิร์ฟเวอร์';
  if ($('sidebar-guild-label')) $('sidebar-guild-label').textContent = data.guild?.name || 'Yume Sanctuary';
  $('bot-ping').textContent = data.bot.ping != null ? `${data.bot.ping} ms` : '-';
  $('bot-uptime').textContent = formatUptime(data.bot.uptimeMs);
  $('bot-ram').textContent = data.health?.memoryRssMb != null ? `${data.health.memoryRssMb} MB` : '-';
  if ($('bot-lag')) $('bot-lag').textContent = data.health?.eventLoopLagMs != null ? `${data.health.eventLoopLagMs} ms` : '-';
  $('btn-logout').hidden = !data.health?.authEnabled && !data.currentUser;

  if ($('stat-active-bots')) {
    $('stat-active-bots').textContent = data.bot.ready ? 'ONLINE' : masterHasToken ? 'OFFLINE' : 'NO TOKEN';
  }

  $('lockdown-banner').hidden = !data.lockdown.active;
  $('btn-lockdown').disabled = data.lockdown.active;
  $('btn-unlock').disabled = !data.lockdown.active;
  if (data.lockdown.active && data.lockdown.activatedBy) {
    $('lockdown-meta').textContent = `เปิดโดย ${data.lockdown.activatedBy}`;
  }

  renderMaintenanceStatus(data.maintenance);

  $('stat-all').textContent = data.stats.totalMembers;
  $('stat-humans').textContent = data.stats.humanCount;
  $('stat-bots').textContent = data.stats.botCount;
  $('stat-channels').textContent = data.stats.channelCount;
  $('stat-roles').textContent = data.stats.roleCount;
  $('stat-core').textContent = `${data.counts.coreEnabled} / ${data.counts.core}`;
  $('stat-shield').textContent = `${data.counts.shieldEnabled} / ${data.counts.shield}`;
  $('count-all').textContent = data.counts.total;
  $('count-core').textContent = data.counts.core;
  $('count-shield').textContent = data.counts.shield;

  $('last-updated').textContent = new Date(data.timestamp).toLocaleTimeString('th-TH');

  renderPlugDropdowns(data);
  renderQuickSettings(data);
  renderMainBotCard(data);
  renderOverviewBento(data);
  if ($('master-token-modal') && !$('master-token-modal').hidden && activeMasterModalTab === 'modules') {
    renderMasterModulesChecklist();
  }
  renderChannelInventory(data);
  renderMusicController(data);
  renderSecurityMonitor(data);
  renderModulesGrid(data);
  renderCommandsGrid(data);
  renderSystemUpdates(data);
  renderAuditLogs(data);
  renderAccountsPanel(data, cachedUsersSummary);
  if (lastFetchedPendingCount === null || lastFetchedPendingCount !== data.usersPendingCount) {
    lastFetchedPendingCount = data.usersPendingCount;
    refreshUsersSummary();
  }
}

// ==========================================
// Actions & Forms
// ==========================================
function setProgress(percent, text) {
  $('plug-progress-wrap').hidden = false;
  $('plug-progress-bar').style.width = `${percent}%`;
  $('plug-progress-percent').textContent = `${percent}%`;
  $('plug-progress-text').textContent = text;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

$('plug-channel-select').addEventListener('change', (e) => {
  $('plug-channel-uid').value = e.target.value || '';
});

$('guild-switcher').addEventListener('change', async (e) => {
  try {
    const res = await apiPost('/api/guild/select', { guildId: e.target.value });
    renderAll(res.status);
    showToast('🌐 สลับเซิร์ฟเวอร์เป้าหมายเรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-plug').addEventListener('click', async () => {
  const moduleId = $('plug-module').value;
  const targetId = $('plug-channel-uid').value.trim();
  const payload = isCategoryTarget(targetId)
    ? { moduleId, categoryId: targetId }
    : { moduleId, channelId: targetId };
  const btn = $('btn-plug');
  btn.disabled = true;
  try {
    setProgress(25, 'กำลังตรวจสอบโมดูลและ Channel/Category ID...');
    await wait(200);
    setProgress(65, 'กำลังเชื่อมโยงโมดูล...');
    const res = await apiPost('/api/plug', payload);
    setProgress(100, `เชื่อมต่อ ${moduleId} สำเร็จ!`);
    renderAll(res.status);
    showToast(`✅ เชื่อมต่อ ${moduleId} สำเร็จแล้ว`, 'success');
  } catch (err) {
    setProgress(0, `เกิดข้อผิดพลาด: ${err.message}`);
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('btn-unplug').addEventListener('click', async () => {
  const moduleId = $('plug-module').value;
  const btn = $('btn-unplug');
  btn.disabled = true;
  try {
    setProgress(45, 'กำลังลบเฉพาะข้อความ/ปุ่มของบอท (ไม่ลบแชนแนลเดิม)...');
    const res = await apiPost('/api/unplug', { moduleId });
    setProgress(100, `ปิด ${moduleId} สำเร็จ (ลบข้อความบอท ${res.removedMessages} รายการ)`);
    renderAll(res.status);
    showToast(`⚪ ถอดการเชื่อมต่อ ${moduleId} เรียบร้อย`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('btn-lockdown').addEventListener('click', async () => {
  if (!confirm('ยืนยันล็อกเซิร์ฟเวอร์ฉุกเฉิน?')) return;
  try {
    const res = await apiPost('/api/shield/lockdown');
    renderAll(res.status);
    showToast(`🚨 ล็อกเซิร์ฟเวอร์แล้ว (${res.lockedCount} ห้อง)`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

async function handleUnlock() {
  try {
    const res = await apiPost('/api/shield/unlock');
    renderAll(res.status);
    showToast(`🔓 ปลดล็อกเซิร์ฟเวอร์แล้ว (${res.unlockedCount} ห้อง)`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
}
$('btn-unlock').addEventListener('click', handleUnlock);
$('btn-unlock-banner').addEventListener('click', handleUnlock);

$('btn-update-stats').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/stats/refresh');
    renderAll(res.status);
    showToast('📊 อัปเดตสถิติ Discord เรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-sync-channels').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/modules/sync-channels');
    renderAll(res.status);
    showToast(
      res.syncedCount
        ? `🔗 ซิงค์ห้องเริ่มต้นให้ ${res.syncedCount} โมดูลเรียบร้อยแล้ว`
        : '✅ โมดูลทั้งหมดผูกห้องไว้เรียบร้อยแล้ว',
      'success',
    );
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-all-on').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/modules/bulk', { scope: 'all', enabled: true });
    renderAll(res.status);
    showToast(`🟢 เปิดใช้งานครบทั้ง ${res.affected} ระบบแล้ว`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-all-off').addEventListener('click', async () => {
  if (!confirm('ยืนยันปิดทุกระบบ? (แชนแนลเดิมจะไม่ถูกลบ)')) return;
  try {
    const res = await apiPost('/api/modules/bulk', { scope: 'all', enabled: false });
    renderAll(res.status);
    showToast(`🔴 ปิดทั้ง ${res.affected} ระบบแล้ว`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

// Embed Builder & Backup Listeners
$('embed-builder-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const channelId = $('embed-channel').value;
    const title = $('embed-title').value;
    const description = $('embed-desc').value;
    const color = $('embed-color').value;
    const footer = $('embed-footer').value;
    await apiPost('/api/embed/send', { channelId, title, description, color, footer });
    showToast('📤 ส่ง Embed ไปยัง Discord เรียบร้อยแล้ว', 'success');
    $('embed-title').value = '';
    $('embed-desc').value = '';
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-backup-create').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/backups/create');
    renderAll(res.status);
    showToast(`💾 สำรอง Snapshot ${res.filename} สำเร็จ`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-backup-prune').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/backups/prune');
    renderAll(res.status);
    showToast(`🧹 ล้างข้อมูลเก่าเรียบร้อยแล้ว`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-backup-restore').addEventListener('click', async () => {
  const filename = $('backup-select').value;
  if (!filename) return showToast('กรุณาเลือกไฟล์ Snapshot ก่อน', 'error');
  if (!confirm(`ยืนยันกู้คืนข้อมูลจาก ${filename}?`)) return;
  try {
    const res = await apiPost('/api/backups/restore', { filename });
    renderAll(res.status);
    showToast(`♻️ กู้คืนข้อมูลจาก ${filename} สำเร็จ`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

// Filters
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    activeFilter = tab.getAttribute('data-filter');
    if (currentStatus) renderModulesGrid(currentStatus);
  });
});

$('group-filter').addEventListener('change', (e) => {
  activeGroup = e.target.value || 'all';
  if (currentStatus) renderModulesGrid(currentStatus);
});

$('status-filter').addEventListener('change', (e) => {
  activeStatusFilter = e.target.value || 'all';
  if (currentStatus) renderModulesGrid(currentStatus);
});

$('search-input').addEventListener('input', () => {
  if (currentStatus) renderModulesGrid(currentStatus);
});

// Config Modal Events
$('config-modal-close').addEventListener('click', closeConfigModal);
$('config-modal-cancel').addEventListener('click', closeConfigModal);
$('config-modal').addEventListener('click', (e) => {
  if (e.target === $('config-modal')) closeConfigModal();
});

$('config-modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeConfigModuleId) return;
  const mod = (currentStatus?.modules || []).find((m) => m.id === activeConfigModuleId);
  if (!mod) return;

  const formEl = e.target;
  const patch = {};
  for (const [key, field] of Object.entries(mod.configSchema || {})) {
    const input = formEl.elements.namedItem(key);
    if (!input) continue;
    if (field.type === 'boolean') patch[key] = Boolean(input.checked);
    else if (field.type === 'number') patch[key] = Number(input.value);
    else patch[key] = input.value;
  }

  try {
    const res = await apiPost(`/api/modules/${mod.id}/config`, { config: patch });
    renderAll(res.status);
    closeConfigModal();
    showToast(`💾 บันทึกการตั้งค่า ${mod.name} เรียบร้อยแล้ว`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('config-modal-reset').addEventListener('click', async () => {
  if (!activeConfigModuleId) return;
  try {
    const res = await apiPost(`/api/modules/${activeConfigModuleId}/config`, { reset: true });
    renderAll(res.status);
    closeConfigModal();
    showToast('↺ คืนค่าเริ่มต้นเรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

function setAuthNotice(text, isWarn = false) {
  const banner = $('auth-notice-banner');
  if (!banner) return;
  if (!text) {
    banner.hidden = true;
    banner.textContent = '';
    banner.classList.remove('is-warn');
    return;
  }
  banner.textContent = text;
  banner.hidden = false;
  banner.classList.toggle('is-warn', Boolean(isWarn));
}

function consumeUrlAuthNotice() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('authNotice');
  if (!code) return null;
  const provider = params.get('provider') || '';
  const messages = {
    pending_discord: { text: 'บัญชี Discord ของคุณยังไม่มีสิทธิ์ Owner/Admin — ระบบบันทึกคำขอไว้แล้ว กรุณารอเจ้าของเซิร์ฟเวอร์อนุมัติ', warn: true },
    pending_google: { text: 'บัญชี Google นี้ถูกบันทึกเป็นสมาชิกใหม่แล้ว แต่ยังเข้าหน้า Dashboard ไม่ได้จนกว่าเจ้าของจะอนุมัติ', warn: true },
    oauth_not_configured: { text: `${provider || 'OAuth'} ยังไม่ได้ตั้งค่า Client ID / Client Secret ใน .env — กรุณาใช้ Passcode หรือสมัครบัญชี Local`, warn: true },
    oauth_invalid_state: { text: 'เซสชัน OAuth หมดอายุหรือไม่ตรงกัน กรุณาลองเข้าสู่ระบบอีกครั้ง', warn: true },
    oauth_cancelled: { text: 'ยกเลิกการเข้าสู่ระบบด้วย OAuth แล้ว', warn: true },
    oauth_failed: { text: 'การยืนยันตัวตนกับผู้ให้บริการ OAuth ไม่สำเร็จ', warn: true },
    discord_linked: { text: '🎮 เชื่อมต่อบัญชี Discord เข้ากับบัญชี Dashboard เรียบร้อยแล้ว', warn: false },
    google_linked: { text: '🔵 เชื่อมต่อบัญชี Google เข้ากับบัญชี Dashboard เรียบร้อยแล้ว', warn: false },
    login_required_to_link: { text: 'กรุณาเข้าสู่ระบบ Dashboard ก่อนเชื่อมต่อบัญชีเสริม', warn: true },
  };
  const info = messages[code] || { text: `สถานะการยืนยันตัวตน: ${code}`, warn: true };
  setAuthNotice(info.text, info.warn);
  showToast(info.text, info.warn ? 'info' : 'success');
  window.history.replaceState({}, document.title, window.location.pathname);
  return info;
}

document.querySelectorAll('.auth-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.getAttribute('data-auth-tab');
    document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.auth-tab-panel').forEach((panel) => {
      panel.hidden = panel.getAttribute('data-auth-panel') !== target;
    });
  });
});

// Auth Form Events
$('auth-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiPost('/api/auth/login', { passcode: $('auth-passcode-input').value });
    $('auth-overlay').hidden = true;
    $('auth-passcode-input').value = '';
    setAuthNotice('');
    await fetchStatus();
    await refreshUsersSummary();
    if ($('auto-refresh-toggle').checked) startLiveSync();
    showToast('🔑 เข้าสู่ระบบ Dashboard เรียบร้อยแล้ว', 'success');
  } catch (err) {
    setAuthNotice(err.message, true);
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('auth-user-login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiPost('/api/auth/login', {
      username: $('auth-login-username').value.trim(),
      password: $('auth-login-password').value,
    });
    $('auth-overlay').hidden = true;
    $('auth-login-password').value = '';
    setAuthNotice('');
    await fetchStatus();
    await refreshUsersSummary();
    if ($('auto-refresh-toggle').checked) startLiveSync();
    showToast('👤 เข้าสู่ระบบเรียบร้อยแล้ว', 'success');
  } catch (err) {
    setAuthNotice(err.message, true);
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('auth-register-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiPost('/api/auth/register', {
      username: $('auth-reg-username').value.trim(),
      displayName: $('auth-reg-display').value.trim(),
      email: $('auth-reg-email').value.trim(),
      password: $('auth-reg-password').value,
      bootstrapPasscode: $('auth-reg-passcode').value.trim(),
    });
    if (res.approved) {
      $('auth-overlay').hidden = true;
      setAuthNotice('');
      await fetchStatus();
      await refreshUsersSummary();
      if ($('auto-refresh-toggle').checked) startLiveSync();
      showToast('✅ สมัครและเข้าสู่ระบบด้วยสิทธิ์ Owner เรียบร้อยแล้ว', 'success');
    } else {
      setAuthNotice(res.message || 'ส่งคำขอแล้ว กรุณารอเจ้าของเซิร์ฟเวอร์อนุมัติ', true);
      showToast(res.message || 'ส่งคำขอสมัครสมาชิกแล้ว', 'info');
    }
    $('auth-register-form').reset();
  } catch (err) {
    setAuthNotice(err.message, true);
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-logout').addEventListener('click', async () => {
  await apiPost('/api/auth/logout').catch(() => {});
  cachedUsersSummary = null;
  lastUsersKey = '';
  stopLiveSync();
  $('auth-overlay').hidden = false;
  if ($('header-user-pill')) $('header-user-pill').hidden = true;
});

// ==========================================
// Real-time SSE Connection (Zero Flicker)
// ==========================================
async function fetchStatus() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (res.status === 401) {
      $('auth-overlay').hidden = false;
      stopLiveSync();
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    renderAll(await res.json());
    if (!dashboardTourAutoStarted) {
      dashboardTourAutoStarted = true;
      setTimeout(() => startDashboardTour(false), 700);
    }
  } catch (err) {
    showToast(`โหลดสถานะไม่สำเร็จ: ${err.message}`, 'error');
  }
}

function startLiveSync() {
  stopLiveSync();
  if (typeof EventSource === 'function') {
    eventSource = new EventSource('/api/events');
    eventSource.onopen = () => {
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      if ($('sse-badge')) {
        $('sse-badge').textContent = '⚡ LIVE';
        $('sse-badge').className = 'badge badge-online';
      }
    };
    eventSource.onmessage = (e) => {
      try {
        renderAll(JSON.parse(e.data));
      } catch {
        // ignore bad event
      }
    };
    eventSource.onerror = () => {
      if ($('sse-badge')) {
        $('sse-badge').textContent = '⚡ RECONNECT';
        $('sse-badge').className = 'badge badge-offline';
      }
      if (!fallbackTimer) fallbackTimer = setInterval(fetchStatus, 1_000);
    };
  } else {
    fallbackTimer = setInterval(fetchStatus, 1_000);
  }
}

function stopLiveSync() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  if (fallbackTimer) {
    clearInterval(fallbackTimer);
    fallbackTimer = null;
  }
}

function markDashboardTourSeen() {
  try {
    localStorage.setItem('yume-dashboard-tour-v1', 'seen');
  } catch {
    // Tour remains usable when browser storage is disabled.
  }
}

function clearTourAutoAdvanceTimer() {
  if (tourAutoAdvanceTimer) {
    clearTimeout(tourAutoAdvanceTimer);
    tourAutoAdvanceTimer = null;
  }
}

function handleTourStepAudioFinished(token) {
  if (token !== tourAudioToken || !dashboardTourAutoAdvance) return;
  const tour = $('dashboard-tour');
  if (!tour || tour.hidden) return;
  if (dashboardTourIndex >= DASHBOARD_TOUR_STEPS.length - 1) return;

  clearTourAutoAdvanceTimer();
  tourAutoAdvanceTimer = setTimeout(() => {
    tourAutoAdvanceTimer = null;
    if (!dashboardTourAutoAdvance || tour.hidden) return;
    if (dashboardTourIndex < DASHBOARD_TOUR_STEPS.length - 1) {
      dashboardTourIndex += 1;
      renderDashboardTourStep();
    }
  }, 650);
}

function clearTourAudioWatchers() {
  if (tourAudioRafId) {
    cancelAnimationFrame(tourAudioRafId);
    tourAudioRafId = 0;
  }
  if (tourAudioStopTimer) {
    clearTimeout(tourAudioStopTimer);
    tourAudioStopTimer = null;
  }
  tourAudioActiveEnd = null;
}

function enforceTourAudioSegmentBoundary() {
  if (!tourAudio || tourAudio.paused || tourAudioActiveEnd === null) {
    clearTourAudioWatchers();
    return;
  }
  if (tourAudio.currentTime >= tourAudioActiveEnd) {
    const finishedToken = tourAudioToken;
    tourAudio.pause();
    clearTourAudioWatchers();
    handleTourStepAudioFinished(finishedToken);
  }
}

function ensureTourAudio() {
  if (tourAudio) return tourAudio;
  tourAudio = new Audio(DASHBOARD_TOUR_AUDIO_SRC);
  tourAudio.preload = 'auto';
  tourAudio.addEventListener('timeupdate', enforceTourAudioSegmentBoundary);
  tourAudio.addEventListener('ended', () => {
    const finishedToken = tourAudioToken;
    clearTourAudioWatchers();
    handleTourStepAudioFinished(finishedToken);
  });
  tourAudio.addEventListener('error', () => {
    tourAudioFailed = true;
    clearTourAudioWatchers();
  });
  return tourAudio;
}

function stopTourVoicePlayback() {
  tourAudioToken += 1;
  clearTourAudioWatchers();
  clearTourAutoAdvanceTimer();
  if (tourAudio) tourAudio.pause();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function updateTourAutoButton() {
  const button = $('tour-auto');
  if (!button) return;
  button.textContent = dashboardTourAutoAdvance ? '⏸️ เลื่อนอัตโนมัติ: เปิด' : '⏩ เลื่อนอัตโนมัติ: ปิด';
  button.setAttribute('aria-pressed', String(dashboardTourAutoAdvance));
  button.classList.toggle('is-active', dashboardTourAutoAdvance);
}

function positionDashboardTourCard(targetEl = highlightedTourTarget) {
  const tour = $('dashboard-tour');
  if (!tour || tour.hidden) return;
  if (window.innerWidth <= 640) {
    tour.style.left = '';
    tour.style.top = '';
    return;
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 16;
  const gap = 16;
  const cardRect = tour.getBoundingClientRect();
  const cardW = cardRect.width || 440;
  const cardH = cardRect.height || 240;
  const clampLeft = (val) => Math.max(margin, Math.min(vw - cardW - margin, val));
  const clampTop = (val) => Math.max(margin, Math.min(vh - cardH - margin, val));

  if (!targetEl) {
    tour.style.left = `${Math.round(clampLeft((vw - cardW) / 2))}px`;
    tour.style.top = `${Math.round(clampTop((vh - cardH) * 0.56))}px`;
    return;
  }

  const rect = targetEl.getBoundingClientRect();
  const candidates = [
    { left: clampLeft(rect.left), top: rect.bottom + gap, fits: rect.bottom + gap + cardH <= vh - margin },
    { left: clampLeft(rect.left), top: rect.top - cardH - gap, fits: rect.top - gap - cardH >= margin },
    { left: rect.right + gap, top: clampTop(rect.top), fits: rect.right + gap + cardW <= vw - margin },
    { left: rect.left - cardW - gap, top: clampTop(rect.top), fits: rect.left - gap - cardW >= margin },
  ];

  const chosen = candidates.find((c) => c.fits) || {
    left: clampLeft(rect.left),
    top: rect.top > vh / 2 ? margin : clampTop(vh - cardH - margin),
  };

  tour.style.left = `${Math.round(chosen.left)}px`;
  tour.style.top = `${Math.round(chosen.top)}px`;
}

function closeDashboardTour(markSeen = true) {
  const tour = $('dashboard-tour');
  if (tour) tour.hidden = true;
  stopTourVoicePlayback();
  dashboardTourAutoAdvance = false;
  updateTourAutoButton();
  if (tourRepositionTimer) {
    clearTimeout(tourRepositionTimer);
    tourRepositionTimer = null;
  }
  if (highlightedTourTarget) highlightedTourTarget.classList.remove('tour-target');
  highlightedTourTarget = null;
  if (markSeen) markDashboardTourSeen();
}

function speakWithBrowserTts(step, token) {
  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') {
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(`${step.title}. ${step.description}`);
  utterance.lang = 'th-TH';
  utterance.rate = 0.96;
  utterance.onend = () => handleTourStepAudioFinished(token);
  window.speechSynthesis.speak(utterance);
}

function waitForTourAudioEvent(audio, eventName, token) {
  return new Promise((resolve) => {
    const cleanup = () => {
      audio.removeEventListener(eventName, onReady);
      audio.removeEventListener('error', onError);
    };
    const onReady = () => {
      cleanup();
      resolve(token === tourAudioToken && !tourAudioFailed);
    };
    const onError = () => {
      cleanup();
      resolve(false);
    };
    audio.addEventListener(eventName, onReady, { once: true });
    audio.addEventListener('error', onError, { once: true });
  });
}

function startTourAudioEndWatcher(endSec, token) {
  clearTourAudioWatchers();
  if (typeof endSec !== 'number' || !tourAudio) return;
  tourAudioActiveEnd = endSec;
  const remainingMs = Math.max(15, Math.ceil((endSec - tourAudio.currentTime) * 1000) + 15);
  tourAudioStopTimer = setTimeout(() => {
    if (token === tourAudioToken) enforceTourAudioSegmentBoundary();
  }, remainingMs);

  const watchFrame = () => {
    if (token !== tourAudioToken || !tourAudio || tourAudio.paused || tourAudioActiveEnd === null) {
      tourAudioRafId = 0;
      return;
    }
    if (tourAudio.currentTime >= tourAudioActiveEnd) {
      tourAudio.pause();
      clearTourAudioWatchers();
      handleTourStepAudioFinished(token);
      return;
    }
    tourAudioRafId = requestAnimationFrame(watchFrame);
  };
  tourAudioRafId = requestAnimationFrame(watchFrame);
}

async function speakDashboardTourStep() {
  if (!dashboardTourVoiceEnabled) return;
  const step = DASHBOARD_TOUR_STEPS[dashboardTourIndex];
  if (!step) return;

  stopTourVoicePlayback();
  const token = tourAudioToken;

  if (tourAudioFailed || typeof step.audioStart !== 'number') {
    speakWithBrowserTts(step, token);
    return;
  }

  const audio = ensureTourAudio();
  if (audio.readyState < 1) {
    const ready = await waitForTourAudioEvent(audio, 'loadedmetadata', token);
    if (!ready) {
      if (token === tourAudioToken && tourAudioFailed) speakWithBrowserTts(step, token);
      return;
    }
  }

  // Wait for seek completion before starting the end watcher so jumping backward never trips the stop check early.
  if (Math.abs(audio.currentTime - step.audioStart) > 0.05) {
    audio.currentTime = step.audioStart;
    if (audio.seeking) {
      const sought = await waitForTourAudioEvent(audio, 'seeked', token);
      if (!sought) {
        if (token === tourAudioToken && tourAudioFailed) speakWithBrowserTts(step, token);
        return;
      }
    }
  }

  if (token !== tourAudioToken || !dashboardTourVoiceEnabled) return;
  try {
    await audio.play();
  } catch (err) {
    if (token !== tourAudioToken) return;
    if (err?.name === 'NotAllowedError') {
      const tour = $('dashboard-tour');
      if (tour && !tour.hidden) {
        tour.addEventListener('pointerdown', () => {
          if (!tour.hidden && tourAudio?.paused) void speakDashboardTourStep();
        }, { once: true });
      }
      return;
    }
    tourAudioFailed = true;
    speakWithBrowserTts(step, token);
    return;
  }

  if (token !== tourAudioToken || !dashboardTourVoiceEnabled) {
    audio.pause();
    return;
  }
  startTourAudioEndWatcher(step.audioEnd, token);
}

function renderDashboardTourStep() {
  const step = DASHBOARD_TOUR_STEPS[dashboardTourIndex];
  if (!step) return closeDashboardTour();
  if (highlightedTourTarget) highlightedTourTarget.classList.remove('tour-target');
  highlightedTourTarget = step.selector ? document.querySelector(step.selector) : null;
  if (highlightedTourTarget) {
    const ownerSection = highlightedTourTarget.closest('[data-views]');
    const allowedViews = (ownerSection?.getAttribute('data-views') || '').split(/\s+/).filter(Boolean);
    if (allowedViews.length && !allowedViews.includes(activeDashboardView)) {
      setDashboardView(allowedViews[0]);
    }
    highlightedTourTarget.classList.add('tour-target');
    highlightedTourTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  $('tour-title').textContent = step.title;
  $('tour-description').textContent = step.description;
  $('tour-step-count').textContent = `ขั้นตอน ${dashboardTourIndex + 1} / ${DASHBOARD_TOUR_STEPS.length}`;
  $('tour-back').disabled = dashboardTourIndex === 0;
  $('tour-next').textContent = dashboardTourIndex === DASHBOARD_TOUR_STEPS.length - 1 ? 'เสร็จแล้ว ✓' : 'ถัดไป →';
  $('tour-progress').innerHTML = DASHBOARD_TOUR_STEPS.map((_, index) =>
    `<span class="tour-dot ${index === dashboardTourIndex ? 'is-active' : ''}" aria-hidden="true"></span>`,
  ).join('');

  requestAnimationFrame(() => positionDashboardTourCard(highlightedTourTarget));
  if (tourRepositionTimer) clearTimeout(tourRepositionTimer);
  tourRepositionTimer = setTimeout(() => {
    tourRepositionTimer = null;
    positionDashboardTourCard(highlightedTourTarget);
  }, 340);

  void speakDashboardTourStep();
}

function startDashboardTour(force = false) {
  if (!force) {
    try {
      if (localStorage.getItem('yume-dashboard-tour-v1') === 'seen') return;
    } catch {
      // Continue with the first-run tour when browser storage is unavailable.
    }
  }
  dashboardTourIndex = 0;
  dashboardTourVoiceEnabled = true;
  updateTourAutoButton();
  $('dashboard-tour').hidden = false;
  renderDashboardTourStep();
}

$('btn-dashboard-tour').addEventListener('click', () => startDashboardTour(true));
$('tour-auto').addEventListener('click', () => {
  dashboardTourAutoAdvance = !dashboardTourAutoAdvance;
  updateTourAutoButton();
  if (!dashboardTourAutoAdvance) {
    clearTourAutoAdvanceTimer();
    return;
  }
  if (tourAudio && tourAudio.paused) {
    const endSec = DASHBOARD_TOUR_STEPS[dashboardTourIndex]?.audioEnd;
    const finishedStep = typeof endSec === 'number'
      ? tourAudio.currentTime >= endSec - 0.15
      : tourAudio.ended;
    if (finishedStep && dashboardTourIndex < DASHBOARD_TOUR_STEPS.length - 1) {
      handleTourStepAudioFinished(tourAudioToken);
    }
  }
});
window.addEventListener('resize', () => positionDashboardTourCard(highlightedTourTarget));
window.addEventListener('scroll', () => positionDashboardTourCard(highlightedTourTarget), { passive: true });
$('tour-close').addEventListener('click', () => closeDashboardTour());
$('tour-skip').addEventListener('click', () => closeDashboardTour());
$('tour-back').addEventListener('click', () => {
  dashboardTourIndex = Math.max(0, dashboardTourIndex - 1);
  renderDashboardTourStep();
});
$('tour-next').addEventListener('click', () => {
  if (dashboardTourIndex >= DASHBOARD_TOUR_STEPS.length - 1) return closeDashboardTour();
  dashboardTourIndex += 1;
  renderDashboardTourStep();
});

$('btn-refresh').addEventListener('click', () => {
  fetchStatus();
});

$('auto-refresh-toggle').addEventListener('change', (e) => {
  if (e.target.checked) startLiveSync();
  else stopLiveSync();
});

function renderMaintenanceStatus(maintenance) {
  const banner = $('maintenance-banner');
  if (!banner) return;
  const info = maintenance || { mode: 'normal', title: '', message: '', version: '', blockCommands: false };
  const active = info.mode && info.mode !== 'normal';
  banner.hidden = !active;
  banner.className = `maintenance-banner${active ? ` mode-${info.mode}` : ''}`;

  if (active) {
    const titles = {
      maintenance: '🔧 บอทกำลังปิดปรับปรุงระบบ',
      updating: '🔄 กำลังอัปเดต / เพิ่มระบบใหม่',
      updated: '✨ อัปเดตระบบเรียบร้อยแล้ว',
    };
    const versionPart = info.version ? ` (${info.version})` : '';
    const head = info.title ? `${titles[info.mode] || '🔧 สถานะระบบ'}${versionPart} — ${info.title}` : `${titles[info.mode] || '🔧 สถานะระบบ'}${versionPart}`;
    $('maintenance-banner-title').textContent = head;
    $('maintenance-banner-meta').textContent = info.message || (info.mode === 'maintenance' && info.blockCommands ? 'คำสั่งสมาชิกถูกระงับชั่วคราวระหว่างปิดปรับปรุง' : 'อัปเดตสถานะล่าสุดแล้ว');
  }

  const form = $('maintenance-form');
  if (form && !form.contains(document.activeElement)) {
    $('maintenance-mode').value = info.mode || 'normal';
    $('maintenance-version').value = info.version || '';
    $('maintenance-title').value = info.title || '';
    $('maintenance-message').value = info.message || '';
    $('maintenance-block').checked = Boolean(info.blockCommands);
  }
}

function renderQuickSettings(data) {
  const mods = data.modules || [];
  const findMod = (id) => mods.find((m) => m.id === id);

  const osMod = findMod('opensource_share');
  const osForm = $('qs-opensource-form');
  if (osMod && osForm && !osForm.contains(document.activeElement)) {
    $('qs-os-enabled').checked = Boolean(osMod.enabled);
    $('qs-os-credit').value = osMod.config?.developerCredit || 'Yume Network';
    $('qs-os-cats').value = osMod.config?.allowCategories || 'all';
    $('qs-os-note').value = osMod.config?.noteText || '';
    const deliveries = data.openSourceDeliveries || [];
    const sentCount = deliveries.filter((d) => d.status === 'sent').length;
    $('qs-os-history').textContent = deliveries.length
      ? `ส่งทาง DM สำเร็จ ${sentCount}/${deliveries.length} รายการล่าสุด`
      : 'ยังไม่มีประวัติการส่งทาง DM';
  }

  const bsMod = findMod('bot_status');
  const bsForm = $('qs-botstatus-form');
  if (bsMod && bsForm && !bsForm.contains(document.activeElement)) {
    $('qs-bs-enabled').checked = Boolean(bsMod.enabled);
    $('qs-bs-channel').value = bsMod.config?.liveChannelId || '';
    $('qs-bs-state').value = bsMod.config?.stateText || '';
  }

  const authMod = findMod('dashboard_auth');
  const authForm = $('qs-auth-form');
  if (authMod && authForm && !authForm.contains(document.activeElement)) {
    $('qs-auth-enabled').checked = Boolean(authMod.enabled);
    if (authMod.config?.passcode) {
      $('qs-auth-passcode').value = authMod.config.passcode;
    }
  }

  const cleanupMod = findMod('message_cleanup');
  const cleanupForm = $('qs-cleanup-form');
  if (cleanupMod && cleanupForm && !cleanupForm.contains(document.activeElement)) {
    $('qs-cleanup-enabled').checked = Boolean(cleanupMod.enabled);
    $('qs-cleanup-delay').value = cleanupMod.config?.delayMinutes ?? 5;
  }
}

async function saveQuickModuleUpdate(moduleId, { enabled, configPatch = null, successText }) {
  const mod = (currentStatus?.modules || []).find((m) => m.id === moduleId);
  if (!mod) return;
  let latestStatus = currentStatus;
  if (typeof enabled === 'boolean' && Boolean(mod.enabled) !== enabled) {
    const toggleRes = await apiPost(`/api/modules/${moduleId}/toggle`, { enabled });
    latestStatus = toggleRes.status;
  }
  if (configPatch && Object.keys(configPatch).length > 0) {
    const cfgRes = await apiPost(`/api/modules/${moduleId}/config`, { config: configPatch });
    latestStatus = cfgRes.status;
  }
  renderAll(latestStatus);
  showToast(successText || `💾 บันทึกการตั้งค่า ${mod.name} แล้ว`, 'success');
}

$('qs-opensource-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await saveQuickModuleUpdate('opensource_share', {
      enabled: $('qs-os-enabled').checked,
      configPatch: {
        developerCredit: $('qs-os-credit').value.trim() || 'Yume Network',
        allowCategories: $('qs-os-cats').value,
        noteText: $('qs-os-note').value,
      },
      successText: '📦 บันทึกการตั้งค่า Open Source (DM) แล้ว',
    });
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('qs-botstatus-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await saveQuickModuleUpdate('bot_status', {
      enabled: $('qs-bs-enabled').checked,
      configPatch: {
        liveChannelId: $('qs-bs-channel').value,
        stateText: $('qs-bs-state').value,
      },
      successText: '🟣 บันทึกการตั้งค่าสถานะบอตแล้ว',
    });
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

document.querySelectorAll('button[data-bs-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const key = btn.getAttribute('data-bs-preset');
    const presets = {
      streaming: {
        activityType: 'Streaming',
        mode: 'rotate',
        stateText: '👥 {members} สมาชิก • {guild}',
      },
      watching: {
        activityType: 'Watching',
        mode: 'rotate',
        framesText: '{members} สมาชิกใน {guild}\n({time}) // ({date})',
      },
      playing: {
        activityType: 'Playing',
        mode: 'static',
        template: 'Yume Network • {members} สมาชิก',
      },
    };
    const patch = presets[key];
    if (!patch) return;
    try {
      await saveQuickModuleUpdate('bot_status', {
        enabled: true,
        configPatch: patch,
        successText: '🟣 เปลี่ยนชุดสถานะบอตเรียบร้อยแล้ว',
      });
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    }
  });
});

$('qs-auth-toggle-vis')?.addEventListener('click', () => {
  const input = $('qs-auth-passcode');
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('qs-auth-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const passcode = $('qs-auth-passcode').value.trim();
  if (passcode && passcode.length < 5) {
    showToast('❌ รหัสผ่าน Dashboard ต้องมีอย่างน้อย 5 ตัวอักษร', 'error');
    return;
  }
  try {
    await saveQuickModuleUpdate('dashboard_auth', {
      enabled: $('qs-auth-enabled').checked,
      configPatch: passcode ? { passcode } : null,
      successText: '🔑 บันทึกการตั้งค่ารหัส Dashboard แล้ว',
    });
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('qs-cleanup-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await saveQuickModuleUpdate('message_cleanup', {
      enabled: $('qs-cleanup-enabled').checked,
      configPatch: {
        enabled: $('qs-cleanup-enabled').checked,
        delayMinutes: Number($('qs-cleanup-delay').value) || 5,
      },
      successText: '🧹 บันทึกการตั้งค่าลบข้อความอัตโนมัติแล้ว',
    });
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

document.querySelectorAll('button[data-open-cfg]').forEach((btn) => {
  btn.addEventListener('click', () => {
    openConfigModal(btn.getAttribute('data-open-cfg'));
  });
});

$('maintenance-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiPost('/api/maintenance', {
      mode: $('maintenance-mode').value,
      version: $('maintenance-version').value,
      title: $('maintenance-title').value,
      message: $('maintenance-message').value,
      blockCommands: $('maintenance-block').checked,
      announce: $('maintenance-announce').checked,
    });
    renderAll(res.status);
    showToast('🔧 อัปเดตสถานะปิดปรับปรุง/อัปเดตระบบเรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-maintenance-clear').addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/maintenance', { mode: 'normal', title: '', message: '', blockCommands: false });
    renderAll(res.status);
    showToast('🟢 ปรับสถานะกลับเป็นปกติเรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

// Live Music & Security Controls
async function triggerMusicAction(action, extraPayload = {}) {
  try {
    const res = await apiPost('/api/music/action', {
      action,
      voiceChannelId: $('music-voice-select')?.value || '',
      ...extraPayload,
    });
    renderAll(res.status);
    if (res.message) showToast(res.message, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
}

$('btn-music-play')?.addEventListener('click', () => {
  const query = $('music-query-input')?.value?.trim();
  if (!query) return showToast('กรุณากรอกชื่อเพลงหรือลิงก์', 'error');
  triggerMusicAction('play', { query }).then(() => {
    if ($('music-query-input')) $('music-query-input').value = '';
  });
});

$('btn-music-radio')?.addEventListener('click', () => {
  triggerMusicAction('radio', { station: $('music-radio-select')?.value || 'lofi' });
});

document.querySelectorAll('button[data-music-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    triggerMusicAction(btn.getAttribute('data-music-action'));
  });
});

$('music-filter-select')?.addEventListener('change', (e) => {
  triggerMusicAction('filter', { value: e.target.value });
});

$('music-volume-input')?.addEventListener('input', (e) => {
  if ($('music-volume-val')) $('music-volume-val').textContent = e.target.value;
});
$('music-volume-input')?.addEventListener('change', (e) => {
  triggerMusicAction('volume', { value: Number(e.target.value) });
});

$('btn-music-seek')?.addEventListener('click', () => {
  const time = $('music-seek-input')?.value?.trim();
  if (!time) return showToast('กรุณากรอกเวลาที่ต้องการกรอ เช่น 1:30', 'error');
  triggerMusicAction('seek', { value: time });
});

$('music-station-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiPost('/api/music/stations', {
      stationKey: $('music-st-key').value.trim(),
      title: $('music-st-title').value.trim(),
      url: $('music-st-url').value.trim(),
    });
    $('music-station-form').reset();
    await fetchStatus();
    showToast('📻 เพิ่มสถานีวิทยุใหม่ลง SQLite เรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-sec-snapshot')?.addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/security/snapshot');
    renderAll(res.status);
    showToast('📸 บันทึก Permission Snapshot สำหรับ Auto-Rollback แล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

// Server Scanner & Batch Delete UI Events
document.querySelectorAll('button[data-scan-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    scannerUiState.tab = btn.getAttribute('data-scan-tab') || 'channels';
    renderScannerListOnly();
  });
});

$('scan-search-input')?.addEventListener('input', (e) => {
  scannerUiState.search = e.target.value || '';
  renderScannerListOnly();
});

$('scan-filter-select')?.addEventListener('change', (e) => {
  scannerUiState.filter = e.target.value || 'all';
  renderScannerListOnly();
});

$('scan-owner-mode-toggle')?.addEventListener('change', (e) => {
  if (!viewerCanOwnerUnlockState) {
    e.target.checked = false;
    return showToast('🔒 เฉพาะเจ้าของเซิร์ฟเวอร์ตัวจริง (Owner) เท่านั้นที่ปลดล็อกลบของเดิมได้', 'error');
  }
  scannerUiState.ownerMode = Boolean(e.target.checked);
  if (!scannerUiState.ownerMode) {
    for (const [k, item] of scannerUiState.selected.entries()) {
      if (item.protected) scannerUiState.selected.delete(k);
    }
  }
  renderScannerListOnly();
});

$('btn-scan-select-bot')?.addEventListener('click', () => {
  const rows = getScannerPool(latestServerScan);
  let added = 0;
  for (const item of rows) {
    if (canTickScannerItem(item)) {
      scannerUiState.selected.set(scannerSelectionKey(item.kind, item.id), item);
      added += 1;
    }
  }
  renderScannerListOnly();
  showToast(`☑️ ติ๊กเลือกรายการที่ลบได้ในหน้านี้แล้ว (${added} รายการ)`, 'info');
});

$('btn-scan-clear')?.addEventListener('click', () => {
  scannerUiState.selected.clear();
  renderScannerListOnly();
});

$('btn-scan-refresh')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/api/server/scan', { cache: 'no-store' });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'สแกนไม่สำเร็จ');
    viewerCanOwnerUnlockState = Boolean(json.canOwnerUnlock);
    lastInventoryKey = '';
    renderChannelInventory({ serverScan: json.scan, viewerCanOwnerUnlock: viewerCanOwnerUnlockState });
    showToast('🔎 สแกนโครงสร้างเซิร์ฟเวอร์ล่าสุดแล้ว', 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  }
});

$('btn-scan-delete-selected')?.addEventListener('click', () => {
  const items = [...scannerUiState.selected.values()];
  if (!items.length) return showToast('⚠️ กรุณาติ๊กเลือกอย่างน้อย 1 รายการก่อน', 'error');

  const hasCategory = items.some((i) => i.kind === 'category');
  if ($('scan-delete-children-wrap')) $('scan-delete-children-wrap').hidden = !hasCategory;
  if ($('scan-delete-children-check')) $('scan-delete-children-check').checked = false;
  if ($('scan-delete-subtitle')) {
    $('scan-delete-subtitle').textContent = `กำลังจะลบ ${items.length} รายการ ${scannerUiState.ownerMode ? '(โหมดเจ้าของเซิร์ฟปลดล็อก Policy A)' : '(เฉพาะที่บอทสร้าง)'}`;
  }
  if ($('scan-delete-preview-list')) {
    $('scan-delete-preview-list').innerHTML = items
      .map((item) => {
        const icon = item.kind === 'category' ? '📂' : item.kind === 'role' ? '🎭' : '#';
        const badge = item.protected ? '<span class="pill badge-owner-protected">🛡️ ของเดิม</span>' : '<span class="pill badge-bot-owned">🤖 บอทสร้าง</span>';
        const warn = (item.boundTo || []).length ? `<span class="pill badge-warn-bound">⚠️ ผูก ${escapeHtml(item.boundTo[0])}</span>` : '';
        return `
          <div class="scanner-preview-item">
            <div><strong>${icon} ${escapeHtml(item.name)}</strong> <span class="muted"><code>${escapeHtml(item.id)}</code></span></div>
            <div class="user-row-actions">${warn}${badge}</div>
          </div>`;
      })
      .join('');
  }
  $('scan-delete-modal').hidden = false;
});

function setDashboardView(viewId = 'overview') {
  const validViews = ['overview', 'bots', 'audio', 'security', 'modules', 'commands', 'logs', 'settings'];
  const nextView = validViews.includes(viewId) ? viewId : 'overview';
  activeDashboardView = nextView;
  const container = $('main-container');
  if (container) container.setAttribute('data-active-view', nextView);

  const labelMap = {
    overview: 'Dashboard Overview',
    bots: 'Setup & Bot Control',
    audio: 'Audio & Voice',
    security: 'Security Shield',
    modules: 'Modules Store (92)',
    commands: 'Commands Console',
    logs: 'Logs & Analytics',
    settings: 'Settings & Backup',
  };
  if ($('nav-breadcrumb')) $('nav-breadcrumb').textContent = labelMap[nextView] || 'Dashboard';

  document.querySelectorAll('.nav-item[data-nav-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-nav-view') === nextView);
  });

  document.querySelectorAll('[data-views]').forEach((section) => {
    const views = (section.getAttribute('data-views') || '').split(/\s+/).filter(Boolean);
    section.classList.toggle('section-view-hidden', !views.includes(nextView));
  });

  $('app-sidebar')?.classList.remove('is-open');
}

function renderOverviewBento(data) {
  const m = data.music || {};
  const waveEl = $('ov-music-wave');
  if (waveEl) waveEl.classList.toggle('is-playing', Boolean(m.nowPlaying && !m.paused));

  const wp = $('ov-music-worker-pill');
  if (wp) {
    if (m.nowPlaying && !m.paused) {
      wp.textContent = '🎵 Playing';
      wp.className = 'pill pill-on';
    } else {
      wp.textContent = '⏹️ Idle';
      wp.className = 'pill pill-off';
    }
  }
  if ($('ov-music-eq-pill')) $('ov-music-eq-pill').textContent = `EQ: ${m.filterPreset || 'normal'}`;

  const ovTrack = $('ov-music-track');
  if (ovTrack) {
    if (m.nowPlaying) {
      const np = m.nowPlaying;
      const thumb = /^https?:\/\//i.test(np.thumbnailUrl || '')
        ? `<img src="${escapeHtml(np.thumbnailUrl)}" alt="" />`
        : '';
      const vc = m.voiceChannelName ? `🔊 #${escapeHtml(m.voiceChannelName)}` : '';
      ovTrack.innerHTML = `${thumb}<div style="min-width:0;"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"><strong>${escapeHtml(np.title)}</strong></div><div class="muted" style="font-size:0.75rem;">${escapeHtml(np.artist || '-')} ${vc}</div></div>`;
    } else {
      ovTrack.innerHTML = `<span class="muted">${escapeHtml(m.lastNotice || 'ยังไม่มีเพลงที่กำลังเล่น — พิมพ์ชื่อเพลงแล้วกด ▶️ ได้เลย')}</span>`;
    }
  }

  if ($('ov-shield-active')) $('ov-shield-active').textContent = `${data.counts?.shieldEnabled ?? 0} / ${data.counts?.shield ?? 15}`;
  if ($('ov-loop-lag')) $('ov-loop-lag').textContent = data.health?.eventLoopLagMs != null ? `${data.health.eventLoopLagMs} ms` : '- ms';
  if ($('ov-snapshot-status')) {
    const snapCount = (data.backups || []).length;
    $('ov-snapshot-status').textContent = snapCount ? `${snapCount} Snapshot` : 'พร้อมสำรอง';
  }

  const allModsMap = new Map((data.modules || []).map((mod) => [mod.id, mod]));
  const enabledMap = data.moduleEnabledMap || {};
  const spamToggle = $('ov-toggle-spam');
  if (spamToggle) {
    const spamOn = typeof enabledMap.spam_protection === 'boolean'
      ? enabledMap.spam_protection
      : Boolean(allModsMap.get('spam_protection')?.enabled);
    spamToggle.checked = spamOn;
  }
  const lockToggle = $('ov-toggle-lockdown');
  if (lockToggle) lockToggle.checked = Boolean(data.lockdown?.active);

  const quickGrid = $('ov-quick-modules');
  if (quickGrid) {
    const picks = [
      { id: 'opensource_share', label: '📦 Open Source' },
      { id: 'welcome', label: '👋 Auto Welcome' },
      { id: 'activity_log', label: '📝 Audit Log' },
      { id: 'bot_status', label: '🟣 Bot Presence' },
      { id: 'role_save', label: '🎭 Role Save' },
      { id: 'dashboard_auth', label: '🔑 Auth Lock' },
    ];
    quickGrid.innerHTML = picks
      .map((p) => {
        const isOn = typeof enabledMap[p.id] === 'boolean'
          ? enabledMap[p.id]
          : Boolean(allModsMap.get(p.id)?.enabled);
        return `
          <label class="ov-quick-chip">
            <span>${escapeHtml(p.label)}</span>
            <input type="checkbox" class="ov-switch-cb" data-ov-quick-mod="${escapeHtml(p.id)}" ${isOn ? 'checked' : ''} />
          </label>`;
      })
      .join('');
    quickGrid.querySelectorAll('input[data-ov-quick-mod]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const id = cb.getAttribute('data-ov-quick-mod');
        cb.disabled = true;
        try {
          const res = await apiPost(`/api/modules/${id}/toggle`, { enabled: cb.checked });
          renderAll(res.status);
          showToast(`${cb.checked ? '🟢 เปิด' : '🔴 ปิด'}ระบบ ${id} แล้ว`, 'success');
        } catch (err) {
          cb.checked = !cb.checked;
          showToast(`❌ ${err.message}`, 'error');
        } finally {
          cb.disabled = false;
        }
      });
    });
  }

  const chipsWrap = $('ov-slash-chips');
  if (chipsWrap) {
    const cmds = (data.commands || []).slice(0, 12);
    chipsWrap.innerHTML = cmds.length
      ? cmds.map((c) => `<span class="ov-cmd-pill">/${escapeHtml(c.name)}</span>`).join('')
      : '<span class="muted">รอซิงค์คำสั่ง</span>';
  }
}

function setMasterModalTab(tab = 'modules') {
  activeMasterModalTab = tab === 'token' ? 'token' : 'modules';
  document.querySelectorAll('button[data-master-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-master-tab') === activeMasterModalTab);
  });
  if ($('master-tab-panel-modules')) $('master-tab-panel-modules').hidden = activeMasterModalTab !== 'modules';
  if ($('master-tab-panel-token')) $('master-tab-panel-token').hidden = activeMasterModalTab !== 'token';
  if ($('master-token-footer-actions')) $('master-token-footer-actions').hidden = activeMasterModalTab !== 'token';
}

function renderMasterModulesChecklist() {
  const wrap = $('master-modules-checklist');
  if (!wrap) return;
  const mods = currentStatus?.modules || [];
  const search = ($('master-mod-search')?.value || '').trim().toLowerCase();
  const enabledCount = mods.filter((m) => m.enabled).length;
  if ($('master-mod-enabled-count')) $('master-mod-enabled-count').textContent = `${enabledCount}/${mods.length}`;

  const filtered = mods.filter((m) => {
    if (!search) return true;
    const cmdText = (m.commands || []).join(' ').toLowerCase();
    return (
      m.id.toLowerCase().includes(search) ||
      m.name.toLowerCase().includes(search) ||
      (m.group || '').toLowerCase().includes(search) ||
      cmdText.includes(search)
    );
  });

  if (!filtered.length) {
    wrap.innerHTML = '<p class="muted">ไม่พบโมดูลตามคำค้นนี้</p>';
    return;
  }

  wrap.innerHTML = filtered
    .map((m) => {
      const hasCfg = Object.keys(m.configSchema || {}).length > 0;
      return `
        <div class="worker-mod-item ${m.enabled ? 'is-checked' : ''}">
          <div class="worker-mod-top">
            <div style="min-width:0; flex:1 1 auto;">
              <strong>${escapeHtml(m.emoji || '🧩')} ${escapeHtml(m.name)}</strong>
              <div class="muted" style="font-size:0.73rem;"><code>${escapeHtml(m.id)}</code></div>
            </div>
            <div class="worker-mod-actions-mini">
              <button type="button" class="mod-state-btn ${m.enabled ? 'is-on' : ''}" data-master-mod-toggle="${escapeHtml(m.id)}" data-cur-enabled="${m.enabled ? '1' : '0'}">${m.enabled ? '🟢 เปิดอยู่' : '🔴 ปิดอยู่'}</button>
              ${hasCfg ? `<button type="button" class="btn-mini btn-gear-mini" data-master-mod-cfg="${escapeHtml(m.id)}" title="ตั้งค่าละเอียด">⚙️</button>` : ''}
            </div>
          </div>
        </div>`;
    })
    .join('');

  wrap.querySelectorAll('button[data-master-mod-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-master-mod-toggle');
      const next = btn.getAttribute('data-cur-enabled') !== '1';
      btn.disabled = true;
      try {
        const res = await apiPost(`/api/modules/${encodeURIComponent(id)}/toggle`, { enabled: next });
        if (res.status) renderAll(res.status);
        renderMasterModulesChecklist();
        showToast(`${next ? '🟢 เปิด' : '🔴 ปิด'}ระบบ ${id} แล้ว`, 'success');
      } catch (err) {
        showToast(`❌ ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });

  wrap.querySelectorAll('button[data-master-mod-cfg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-master-mod-cfg');
      closeMasterTokenModal();
      openConfigModal(id);
    });
  });
}

function setMasterModalAlert(message = '', tone = 'error') {
  const box = $('master-cfg-alert');
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    box.className = 'modal-inline-alert';
    return;
  }
  box.hidden = false;
  box.textContent = message;
  box.className = `modal-inline-alert${tone === 'warn' ? ' is-warn' : tone === 'ok' ? ' is-ok' : ''}`;
}

function refreshMasterTokenHint() {
  const hint = $('master-cfg-token-hint');
  if (!hint) return;
  const master = latestMainBot || {};
  if (clearMasterTokenRequested) {
    hint.textContent = '⚠️ เตรียมลบ Token บอทหลักออกจาก .env และตัดการเชื่อมต่อ Discord เมื่อกดยืนยัน';
    if ($('master-cfg-save')) $('master-cfg-save').textContent = '🗑️ ยืนยันลบ Token บอทหลัก';
    return;
  }
  if ($('master-cfg-save')) $('master-cfg-save').textContent = '💾 บันทึก';
  const typed = $('master-cfg-token')?.value || '';
  const check = inspectClientBotToken(typed);
  if (!check.empty) {
    hint.textContent = check.valid
      ? `✅ ตรวจพบรูปแบบ Token บอทหลักถูกต้อง (Bot ID: ${check.botId})`
      : `⚠️ ${check.reason}`;
    return;
  }
  hint.textContent = master.hasToken
    ? '🔐 มี Token บอทหลักตั้งค่าไว้แล้ว — วาง Token ใหม่เพื่อเปลี่ยน หรือกด "🗑️ ลบ Token บอทหลัก"'
    : 'ยังไม่มี Token บอทหลัก — วาง Discord Bot Token จาก Developer Portal แล้วกด "บันทึก & รีสตาร์ตบอทหลัก"';
}

function closeMasterTokenModal() {
  if ($('master-token-modal')) $('master-token-modal').hidden = true;
  if ($('master-cfg-token')) {
    $('master-cfg-token').value = '';
    $('master-cfg-token').type = 'password';
  }
  if ($('btn-master-toggle-token')) $('btn-master-toggle-token').textContent = '👁️';
  setMasterModalAlert('');
  clearMasterTokenRequested = false;
}

function openMasterTokenModal(defaultTab = 'modules') {
  const master = latestMainBot || {};
  clearMasterTokenRequested = false;
  setMasterModalAlert('');
  if ($('master-cfg-subtitle')) {
    $('master-cfg-subtitle').textContent = master.botId
      ? `บอทหลัก • Bot ID: ${master.botId}${master.botTag ? ` (${master.botTag})` : ''}`
      : 'บอทหลัก • ยังไม่ได้ใส่ DISCORD_TOKEN ใน .env';
  }
  if ($('master-cfg-token')) {
    $('master-cfg-token').value = '';
    $('master-cfg-token').type = 'password';
  }
  if ($('master-mod-search')) $('master-mod-search').value = '';
  if ($('btn-master-toggle-token')) $('btn-master-toggle-token').textContent = '👁️';
  if ($('btn-master-clear-token')) $('btn-master-clear-token').hidden = !master.hasToken;
  refreshMasterTokenHint();
  renderMasterModulesChecklist();
  setMasterModalTab(defaultTab === 'token' ? 'token' : 'modules');
  if ($('master-token-modal')) $('master-token-modal').hidden = false;
}

async function submitMasterTokenConfig({ restartMaster = false } = {}) {
  const typed = $('master-cfg-token')?.value || '';
  const check = inspectClientBotToken(typed);
  if (!clearMasterTokenRequested) {
    if (check.empty) {
      setMasterModalAlert('⚠️ กรุณาวาง Discord Bot Token ใหม่ หรือกด "🗑️ ลบ Token บอทหลัก"', 'warn');
      $('master-cfg-token')?.focus();
      return;
    }
    if (!check.valid) {
      setMasterModalAlert(`❌ ${check.reason}`);
      showToast(`❌ ${check.reason}`, 'error');
      $('master-cfg-token')?.focus();
      return;
    }
  } else if (!confirm('ยืนยันลบ Token บอทหลัก? (บอทหลักจะออฟไลน์จาก Discord ชั่วคราว แต่หน้าเว็บ Dashboard ยังเปิดใช้งานต่อได้)')) {
    return;
  }

  const btnSave = $('master-cfg-save');
  const btnRestart = $('master-cfg-save-restart');
  if (btnSave) btnSave.disabled = true;
  if (btnRestart) btnRestart.disabled = true;
  setMasterModalAlert('');

  try {
    const res = await apiPost('/api/master/self', {
      token: clearMasterTokenRequested ? '' : check.normalized,
      clearToken: clearMasterTokenRequested,
      restartMaster: Boolean(restartMaster && !clearMasterTokenRequested),
    });
    if (res.status) renderAll(res.status);
    closeMasterTokenModal();
    if (res.cleared) {
      showToast('🗑️ ลบ Token บอทหลักเรียบร้อยแล้ว (Dashboard ยังเปิดใช้งานต่อได้)', 'info');
    } else if (res.restarting) {
      showToast('🔄 บันทึก Token บอทหลักแล้ว กำลังรีสตาร์ตเพื่อเชื่อมต่อ Discord...', 'success');
    } else {
      showToast('💾 บันทึก Token บอทหลักลง .env แล้ว (กดรีสตาร์ตเพื่อใช้ Token ใหม่)', 'success');
    }
  } catch (err) {
    setMasterModalAlert(`❌ ${err.message}`);
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    if (btnSave) btnSave.disabled = false;
    if (btnRestart) btnRestart.disabled = false;
  }
}

$('btn-master-self-cfg')?.addEventListener('click', () => openMasterTokenModal('modules'));
$('master-cfg-close')?.addEventListener('click', closeMasterTokenModal);
$('master-cfg-cancel')?.addEventListener('click', closeMasterTokenModal);
$('master-mod-search')?.addEventListener('input', renderMasterModulesChecklist);
document.querySelectorAll('button[data-master-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setMasterModalTab(btn.getAttribute('data-master-tab'));
  });
});

document.querySelectorAll('button[data-nav-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setDashboardView(btn.getAttribute('data-nav-view'));
  });
});
document.querySelectorAll('[data-jump-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setDashboardView(btn.getAttribute('data-jump-view'));
  });
});
$('btn-sidebar-toggle')?.addEventListener('click', () => {
  $('app-sidebar')?.classList.toggle('is-open');
});
$('btn-sidebar-close')?.addEventListener('click', () => {
  $('app-sidebar')?.classList.remove('is-open');
});

$('btn-ov-music-play')?.addEventListener('click', async () => {
  const q = $('ov-music-query')?.value?.trim();
  if (!q) return showToast('⚠️ กรุณาพิมพ์ชื่อเพลงหรือลิงก์ก่อน', 'error');
  const voiceChannelId = $('music-voice-select')?.value || '';
  const btn = $('btn-ov-music-play');
  if (btn) btn.disabled = true;
  try {
    const res = await apiPost('/api/music/action', { action: 'play', query: q, voiceChannelId });
    if ($('ov-music-query')) $('ov-music-query').value = '';
    if (res.status) renderAll(res.status);
    showToast(`🎵 ${res.message || 'ส่งเล่นเพลงแล้ว'}`, 'success');
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.querySelectorAll('button[data-ov-music]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const action = btn.getAttribute('data-ov-music');
    btn.disabled = true;
    try {
      const res = await apiPost('/api/music/action', {
        action,
        voiceChannelId: $('music-voice-select')?.value || '',
      });
      if (res.status) renderAll(res.status);
      showToast(`🎵 ${res.message || 'อัปเดตเครื่องเล่นเพลงแล้ว'}`, 'success');
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  });
});

$('ov-toggle-spam')?.addEventListener('change', async (e) => {
  const target = e.target;
  target.disabled = true;
  try {
    const res = await apiPost('/api/modules/spam_protection/toggle', { enabled: target.checked });
    if (res.status) renderAll(res.status);
    showToast(`${target.checked ? '🟢 เปิด' : '🔴 ปิด'}ป้องกันสแปมแล้ว`, 'success');
  } catch (err) {
    target.checked = !target.checked;
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    target.disabled = false;
  }
});

$('ov-toggle-lockdown')?.addEventListener('change', async (e) => {
  const target = e.target;
  const endpoint = target.checked ? '/api/shield/lockdown' : '/api/shield/unlock';
  target.disabled = true;
  try {
    const res = await apiPost(endpoint, {});
    if (res.status) renderAll(res.status);
    showToast(target.checked ? '🚨 เปิด Emergency Lockdown แล้ว' : '🔓 ปลดล็อกเซิร์ฟเวอร์แล้ว', 'success');
  } catch (err) {
    target.checked = !target.checked;
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    target.disabled = false;
  }
});

setDashboardView('overview');
$('btn-master-toggle-token')?.addEventListener('click', () => {
  const inp = $('master-cfg-token');
  const btn = $('btn-master-toggle-token');
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  if (btn) btn.textContent = show ? '🙈' : '👁️';
});
$('btn-master-clear-token')?.addEventListener('click', () => {
  clearMasterTokenRequested = true;
  if ($('master-cfg-token')) $('master-cfg-token').value = '';
  setMasterModalAlert('⚠️ กด "🗑️ ยืนยันลบ Token บอทหลัก" ด้านล่างเพื่อล้าง Token ออกจาก .env', 'warn');
  refreshMasterTokenHint();
});
$('master-cfg-token')?.addEventListener('input', () => {
  if ($('master-cfg-token')?.value) {
    clearMasterTokenRequested = false;
  }
  setMasterModalAlert('');
  refreshMasterTokenHint();
});
$('master-cfg-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  await submitMasterTokenConfig({ restartMaster: false });
});
$('master-cfg-save-restart')?.addEventListener('click', async () => {
  await submitMasterTokenConfig({ restartMaster: true });
});

function closeScanDeleteModal() {
  if ($('scan-delete-modal')) $('scan-delete-modal').hidden = true;
}
$('scan-delete-close')?.addEventListener('click', closeScanDeleteModal);
$('scan-delete-cancel')?.addEventListener('click', closeScanDeleteModal);

$('scan-delete-confirm')?.addEventListener('click', async () => {
  const items = [...scannerUiState.selected.values()].map((i) => ({ kind: i.kind, id: i.id }));
  if (!items.length) return closeScanDeleteModal();
  const deleteCategoryChildren = Boolean($('scan-delete-children-check')?.checked);
  const confirmBtn = $('scan-delete-confirm');
  if (confirmBtn) confirmBtn.disabled = true;
  try {
    const res = await apiPost('/api/server/scan/delete', {
      items,
      allowOwnerOverride: Boolean(viewerCanOwnerUnlockState && scannerUiState.ownerMode),
      deleteCategoryChildren,
    });
    closeScanDeleteModal();
    scannerUiState.selected.clear();
    lastInventoryKey = '';
    if (res.status) renderAll(res.status);
    const r = res.result || { deleted: [], skipped: [], failed: [] };
    showToast(
      `🧹 ลบสำเร็จ ${r.deleted.length} รายการ (ข้าม ${r.skipped.length}, ผิดพลาด ${r.failed.length})`,
      r.failed.length ? 'info' : 'success',
    );
  } catch (err) {
    showToast(`❌ ${err.message}`, 'error');
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
});

async function initDashboardAuthAndStart() {
  consumeUrlAuthNotice();
  try {
    const authRes = await fetch('/api/auth/status', { cache: 'no-store' });
    if (authRes.ok) {
      const auth = await authRes.json();
      oauthProvidersState = auth.providers || oauthProvidersState;
      $('btn-oauth-discord')?.classList.toggle('is-unconfigured', !oauthProvidersState.discord?.enabled);
      $('btn-oauth-google')?.classList.toggle('is-unconfigured', !oauthProvidersState.google?.enabled);
      if (!oauthProvidersState.discord?.enabled && $('btn-oauth-discord')) {
        $('btn-oauth-discord').title = 'ตั้งค่า DISCORD_CLIENT_ID / SECRET ใน .env เพื่อเปิดใช้งาน';
      }
      if (!oauthProvidersState.google?.enabled && $('btn-oauth-google')) {
        $('btn-oauth-google').title = 'ตั้งค่า GOOGLE_CLIENT_ID / SECRET ใน .env เพื่อเปิดใช้งาน';
      }
      if (auth.authEnabled && !auth.authenticated) {
        $('auth-overlay').hidden = false;
        stopLiveSync();
        return;
      }
    }
  } catch {
    // fallback to fetchStatus
  }

  $('auth-overlay').hidden = true;
  await fetchStatus();
  await refreshUsersSummary();
  if ($('auth-overlay').hidden && $('auto-refresh-toggle').checked) {
    startLiveSync();
  }
}

initDashboardAuthAndStart();
