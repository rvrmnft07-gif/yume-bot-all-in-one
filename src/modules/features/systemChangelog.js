import {
  appendSystemUpdate,
  getRecentSystemUpdates,
  loadRegistrySnapshot,
  saveRegistrySnapshot,
} from '../../storage.js';
import { getAllModules } from '../registry.js';

export const APP_VERSION = 'v2.5';

function buildCurrentSnapshotMap() {
  const map = {};
  for (const mod of getAllModules()) {
    map[mod.id] = {
      id: mod.id,
      name: mod.name,
      version: mod.version || '2.2.0',
      category: mod.category,
      group: mod.group,
    };
  }
  return map;
}

export function syncSystemRegistryChangelog() {
  const current = buildCurrentSnapshotMap();
  const prevWrap = loadRegistrySnapshot();
  const changes = [];

  if (!prevWrap?.snapshot) {
    saveRegistrySnapshot(current);
    appendSystemUpdate({
      eventType: 'system',
      title: `ซิงค์รายการระบบทั้งหมด (${Object.keys(current).length} โมดูล)`,
      detail: 'บันทึกโครงสร้างโมดูลตั้งต้นลงฐานข้อมูล SQLite แล้ว',
      version: APP_VERSION,
    });
    return { changes, updates: getRecentSystemUpdates(30) };
  }

  const prev = prevWrap.snapshot;
  for (const [id, mod] of Object.entries(current)) {
    const oldMod = prev[id];
    if (!oldMod) {
      const item = {
        eventType: 'added',
        moduleId: id,
        title: `เพิ่มระบบใหม่: ${mod.name}`,
        detail: `โมดูล ${id} (${mod.category}/${mod.group})`,
        version: mod.version,
      };
      appendSystemUpdate(item);
      changes.push(item);
    } else if (oldMod.version !== mod.version || oldMod.name !== mod.name || oldMod.category !== mod.category) {
      const item = {
        eventType: 'updated',
        moduleId: id,
        title: `อัปเดตระบบ: ${mod.name}`,
        detail: oldMod.version !== mod.version
          ? `เวอร์ชัน ${oldMod.version} → ${mod.version}`
          : `ปรับปรุงข้อมูลโมดูล ${id}`,
        version: mod.version,
      };
      appendSystemUpdate(item);
      changes.push(item);
    }
  }

  for (const [id, oldMod] of Object.entries(prev)) {
    if (!current[id]) {
      const item = {
        eventType: 'removed',
        moduleId: id,
        title: `นำระบบออก: ${oldMod.name || id}`,
        detail: `ถอดโมดูล ${id} ออกจากรายการระบบ`,
        version: oldMod.version || '',
      };
      appendSystemUpdate(item);
      changes.push(item);
    }
  }

  if (changes.length > 0) {
    saveRegistrySnapshot(current);
  }
  return { changes, updates: getRecentSystemUpdates(30) };
}

export function recordDashboardSystemEvent({ eventType = 'updated', moduleId = '', title, detail = '', version = APP_VERSION }) {
  return appendSystemUpdate({
    eventType,
    moduleId,
    title,
    detail,
    version,
  });
}
