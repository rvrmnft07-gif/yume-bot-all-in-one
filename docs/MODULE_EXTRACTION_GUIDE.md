# คู่มือเจาะลึกสถาปัตยกรรม: การถอดโมดูล 1 ระบบ และการนำระบบอื่นมาต่อเข้าบอทของคุณ

เอกสารฉบับนี้สำหรับผู้พัฒนาที่ต้องการ **หยิบระบบเฉพาะส่วน (เช่น ระบบเพลงทั้งระบบ) ออกจากโปรเจกต์ Yume Sanctuary** ไปใช้งานกับบอทของตัวเอง **หรือ** ต้องการ **สร้าง/นำระบบภายนอกมาเชื่อมต่อเข้ากับโครงสร้างของบอท Yume** อย่างละเอียดทุกขั้นตอน ครอบคลุมตั้งแต่ฐานข้อมูล, Slash Commands, Component Interactions, Gateway Events, Single-Message Tracking, Web Dashboard ไปจนถึงการจัดการ Token บอทหลัก (`masterToken.js`) แบบครบวงจรในตัวเดียว (`All-in-One`)

---

## สารบัญ

1. [ภาพรวมจุดเชื่อมต่อทั้งหมด 10 ชั้น (Architecture Map)](#1-ภาพรวมจุดเชื่อมต่อทั้งหมด-10-ชั้น)
2. [วิธีอ่านการพึ่งพาเพื่อถอดระบบใดก็ได้ออกมา 1 ระบบ](#2-วิธีอ่านการพึ่งพาเพื่อถอดระบบใดก็ได้ออกมา-1-ระบบ)
3. [กรณีศึกษาแบบละเอียด: ถอดระบบเพลง (`music_radio_player`) ทั้งระบบไปรันในบอทตัวเอง](#3-กรณีศึกษาแบบละเอียด-ถอดระบบเพลง-ทั้งระบบไปรันในบอทตัวเอง)
   - [3.1 รายการไฟล์ แพ็กเกจ Intents และสิทธิ์ที่ต้องนำออกมา](#31-รายการไฟล์-แพ็กเกจ-intents-และสิทธิ์ที่ต้องนำออกมา)
   - [3.2 จุดพึ่งพาที่ `musicPlayer.js` ผูกอยู่กับแกนกลาง และวิธีแยก (Decoupling)](#32-จุดพึ่งพาที่-musicplayerjs-ผูกอยู่กับแกนกลาง-และวิธีแยก)
   - [3.3 โค้ดตัวอย่างพร้อมใช้งาน: `musicAdapter.js` (ทดแทน SQLite/Registry ของ Yume)](#33-โค้ดตัวอย่างพร้อมใช้งาน-musicadapterjs)
   - [3.4 โค้ดตัวอย่างพร้อมใช้งาน: `standaloneMusicBot.js` (ไฟล์หลักบอทเพลงเดี่ยว)](#34-โค้ดตัวอย่างพร้อมใช้งาน-standalonemusicbotjs)
   - [3.5 วิธีถอดระบบเพลงออกจาก Yume (หรือโอนให้บอทลูกโดยไม่ลบโค้ด)](#35-วิธีถอดระบบเพลงออกจาก-yume-โดยไม่กระทบส่วนอื่น)
4. [วิธีนำ "ระบบอื่น" มาต่อเข้ากับบอท (ทำครบทั้ง 2 ทิศทาง)](#4-วิธีนำ-ระบบอื่น-มาต่อเข้ากับบอท)
   - [4.1 ทิศทาง A: ดึงระบบอื่นจาก Yume ไปต่อเข้าบอทของคุณเอง](#41-ทิศทาง-a-ดึงระบบอื่นจาก-yume-ไปต่อเข้าบอทของคุณเอง)
   - [4.2 ทิศทาง B: เขียนระบบใหม่ของคุณ แล้วนำมาต่อเข้าโครงสร้าง Yume](#42-ทิศทาง-b-เขียนระบบใหม่-แล้วนำมาต่อเข้าโครงสร้าง-yume)
5. [ระบบข้อความเดียวทุกช่อง/หมวดหมู่ (`singleMessage.js`) &amp; โครงสร้างบอทเดี่ยวครบวงจร (`masterToken.js`)](#5-ระบบข้อความเดียวทุกช่องหมวดหมู่--โครงสร้างบอทเดี่ยวครบวงจร)
6. [Checklist ตรวจสอบจุดพังบ่อย (Troubleshooting)](#6-checklist-ตรวจสอบจุดพังบ่อย)

---

## 1. ภาพรวมจุดเชื่อมต่อทั้งหมด 10 ชั้น

ทุกฟีเจอร์ในโปรเจกต์นี้ถูกออกแบบให้เชื่อมต่อผ่านโครงสร้างกลางเดียวกัน ดังนี้:

```mermaid
flowchart TD
  IDX["src/index.js (Boot, Gateway Events, Schedulers, Shutdown)"]
  CMD["src/commands.js (Slash Commands, Autocomplete, Registration)"]
  INT["src/interactions.js (Buttons, Select Menus, Modals)"]
  REG["src/modules/registry.js & core/index.js, extendedModules.js, shield/index.js"]
  PROF["src/botProfiles.js (MODULE_COMMANDS_TABLE, Intents, Single-Bot Profile)"]
  FEAT["src/modules/features/*.js & src/modules/shield/*.js (Feature Logic)"]
  SMSG["src/modules/core/singleMessage.js (1 ข้อความต่อช่อง/หมวดหมู่)"]
  STOR["src/storage.js & src/db/sqlite.js (SQLite WAL, json_stores, Tracking Tables)"]
  PLUG["src/modules/plugAndPlay.js & src/setupServer.js & src/config.js"]
  DASH["src/dashboard/server.js & masterToken.js & openSourceShare.js"]

  IDX --> CMD
  IDX --> INT
  IDX --> FEAT
  CMD --> FEAT
  CMD --> PROF
  INT --> FEAT
  INT --> PROF
  FEAT --> REG
  FEAT --> STOR
  FEAT --> SMSG
  PLUG --> SMSG
  PLUG --> REG
  DASH --> STOR
  DASH --> FEAT
```

### หน้าที่ของแต่ละไฟล์ (รู้ทันทีว่าต้องดู/แก้ตรงไหน)

| ชั้นที่ | ไฟล์หลัก | หน้าที่สำคัญ | ถ้าจะถอดหรือต่อระบบ ต้องทำอะไร |
| :---: | :--- | :--- | :--- |
| **1** | `src/modules/core/index.js`, `extendedModules.js`, `shield/index.js` | นิยาม `id`, `name`, `configSchema`, `defaultChannelKey`, `panelBuilder` | ถ้าดึงออก: คัดลอกค่า default จาก `configSchema` ไปตั้งค่าเอง<br>ถ้าต่อเข้า Yume: เพิ่ม Object โมดูลใหม่ที่นี่ |
| **2** | `src/modules/registry.js` | เก็บแผนที่โมดูลใน `moduleMap` และช่วยอ่านค่า `isModuleEnabled`, `getModuleConfig`, `getModuleChannelId` | ถ้าดึงออก: เขียนฟังก์ชัน 3 ตัวนี้จำลองใน Adapter<br>ถ้าต่อเข้า Yume: เรียกใช้ helper เดิมได้ทันที |
| **3** | `src/botProfiles.js` | จับคู่ `moduleId -> slashCommands` (`MODULE_COMMANDS_TABLE`), Context Menu, และ Gateway Intents | ถ้าดึงออก: ดูว่าโมดูลใช้ Slash / Context Menu ชื่ออะไรบ้าง และต้องการ Intents ตัวไหน<br>ถ้าต่อเข้า Yume: เพิ่มใน `MODULE_COMMANDS_TABLE` |
| **4** | `src/db/sqlite.js` + `src/storage.js` | จัดเก็บข้อมูลทั้งหมดลง SQLite (`guild_states`, `json_stores`, `channel_system_messages`, `music_*`) | ถ้าดึงออก: เปลี่ยนมาใช้ฐานข้อมูลของบอทปลายทาง (JSON/Mongo/SQLite)<br>ถ้าต่อเข้า Yume: เรียก `loadState`, `loadModuleData` หรือเพิ่มตารางใน `sqlite.js` |
| **5** | `src/commands.js` | นิยาม `SlashCommandBuilder`, `contextCommands`, Autocomplete และ Router | ถ้าดึงออก: ก๊อปเฉพาะ `SlashCommandBuilder` ของคำสั่งนั้นไปลงทะเบียนในบอทตัวเอง<br>ถ้าต่อเข้า Yume: เพิ่ม Builder และ `if (commandName === '...')` |
| **6** | `src/interactions.js` | ดักจับ Button / Select Menu / Modal และเช็กสิทธิ์เปิด/ปิดโมดูลก่อนทำงาน | ถ้าดึงออก: ดัก `interaction.customId` ตาม Prefix ของระบบนั้นๆ<br>ถ้าต่อเข้า Yume: เพิ่มตัวจับ Prefix ลงใน Router ของ Button / Select / Modal |
| **7** | `src/index.js` | ผูก Gateway Events (`ClientReady`, `MessageCreate`, `VoiceStateUpdate`, `MessageDelete`, ...), Scheduler และ Shutdown | ถ้าดึงออก: ต่อเฉพาะ Event ที่ฟีเจอร์นั้นใช้จริง<br>ถ้าต่อเข้า Yume: ครอบด้วย `if (isActiveProfileMod('your_id'))` เสมอ |
| **8** | `src/modules/core/singleMessage.js` | ศูนย์กลางจัดการอัปเดตข้อความเดียวในห้อง (`upsertSingleChannelMessage`, `upsertRollingBoardMessage`, `upsertSystemMessagesAcrossScope`) | ใช้เมื่อไม่ต้องการส่งข้อความสแปมซ้ำและต้องการรองรับการผูกทั้งหมวดหมู่ (`categoryId`) |
| **9** | `src/modules/plugAndPlay.js`, `src/setupServer.js`, `src/config.js` | สร้างช่อง/หมวดหมู่ตั้งต้น, `/plug`, `/unplug` และวางแผงควบคุมปุ่มกด | ถ้าต่อเข้า Yume: ผูก `defaultChannelKey` ใน `SERVER_STRUCTURE` (ถ้าต้องการห้องเฉพาะ) |
| **10** | `src/dashboard/server.js`, `masterToken.js`, `openSourceShare.js` | API หน้าเว็บ Dashboard, จัดการ/ลบ Token บอทหลักใน `.env`, และส่งโค้ด Open Source ทาง DM (`/opensource`) | ถ้าต่อเข้า Yume: ใส่รายชื่อไฟล์ใน `MODULE_SOURCE_MAP` (`openSourceShare.js`) เพื่อแจกต่อได้ |

---

## 2. วิธีอ่านการพึ่งพาเพื่อถอดระบบใดก็ได้ออกมา 1 ระบบ

ก่อนคัดลอกไฟล์ใน `src/modules/features/<feature>.js` ออกไปใส่บอทอื่น ให้ไล่เช็ก **7 ขั้นตอนมาตรฐานนี้เสมอ**:

1. **เปิดดู `MODULE_SOURCE_MAP` ใน `src/modules/features/openSourceShare.js`**
   - ดูว่าโมดูลนั้นใช้ไฟล์หลักตัวไหนบ้าง (เช่น `music_radio_player` ใช้ `modules/features/musicPlayer.js` และมีทางผ่าน event จาก `modules/features/voiceMedia.js`)
2. **เปิดดู 40 บรรทัดบนสุด (`import ...`) ของไฟล์ฟีเจอร์นั้น**
   - แยก import ออกเป็น 2 กลุ่ม:
     - **กลุ่ม npm ภายนอก** (เช่น `@discordjs/voice`, `@distube/ytdl-core`, `ffmpeg-static`, `opusscript`, `discord.js`) → ต้อง `npm install` ที่โปรเจกต์ใหม่
     - **กลุ่มภายในโปรเจกต์ Yume** (เช่น `../../storage.js`, `../registry.js`, `../../botProfiles.js`, `../core/singleMessage.js`) → ต้องเตรียม **Adapter File** ไปรองรับ
3. **เช็ก `src/botProfiles.js`**
   - ดู `MODULE_COMMANDS_TABLE` และ `MODULE_CONTEXT_COMMANDS_TABLE` เพื่อรู้ชื่อ Slash Commands / Context Menus ทั้งหมดของระบบนั้น
   - ดู `getRequiredIntentsForModules([moduleId])` เพื่อรู้ Gateway Intents ที่ขาดไม่ได้
4. **ค้นหาคำว่า `moduleId` ทั้งโปรเจกต์ใน `src/`**
   - เพื่อให้เห็นทุกไฟล์ที่พูดถึงระบบนี้ ทั้ง `commands.js`, `interactions.js`, `index.js`, `setupServer.js`, `plugAndPlay.js`, `dashboard/server.js`
5. **เช็กไฟล์ Assets ภายนอก (ถ้ามี)**
   - เช่น ระบบเพลงโหลดภาพแบนเนอร์จาก `src/dashboard/public/assets/yume-network-music-banner.jpg`
6. **เตรียม Storage Layer ปลายทาง**
   - ตรวจว่าฟีเจอร์เรียกใช้ `loadState()`, `loadAutomationData()`, `loadEconomyData()`, `loadCommunityData()`, `loadGangData()`, `loadModerationData()` หรือตาราง SQLite เฉพาะทางหรือไม่
7. **ต่อ Cleanup / Shutdown Hook**
   - ระบบที่มี `setInterval`, `setTimeout`, VoiceConnection, หรือ FFmpeg Spawn ต้องเรียกฟังก์ชัน cleanup ตอนปิดบอทเพื่อไม่ให้ Process ค้าง

---

## 3. กรณีศึกษาแบบละเอียด: ถอดระบบเพลง (`music_radio_player`) ทั้งระบบไปรันในบอทตัวเอง

### 3.1 รายการไฟล์ แพ็กเกจ Intents และสิทธิ์ที่ต้องนำออกมา

จากการตรวจสอบจุดอ้างอิงจริงทั้งโปรเจกต์ ระบบเพลงมีส่วนประกอบที่เกี่ยวข้องทั้งหมดดังนี้:

1. **ไฟล์ระบบเพลงหลักที่ต้องหยิบออกมา:**
   - `src/modules/features/musicPlayer.js` — ตัวเครื่องเล่นเพลง FFmpeg EQ, YouTube/Playlist resolver, 24/7 Radio, แผงปักหมุดข้อความเดียว, Queue board, Lyrics, Search modal, Dashboard RPC helper (`~2,300+` บรรทัด)
   - `src/dashboard/public/assets/yume-network-music-banner.jpg` — ภาพแบนเนอร์บน Embed แผงเพลง (อ้างอิงที่ `MUSIC_PANEL_BANNER_PATH` บนหัวไฟล์ `musicPlayer.js`)
   - *(ส่วนที่เป็นทางผ่านใน Yume เดิม — ไม่ต้องก๊อปทั้งไฟล์)* `src/modules/features/voiceMedia.js` ใช้เพียงส่งต่อ `handleMusicVoicePresenceUpdate` จาก `handleExtendedVoiceState` และ re-export `handleMusicCommand`, `handleMusicButton`, `handleMusicSelectMenu`, `handleMusicSearchModal` ในบอทเดี่ยวสามารถ import ตรงจาก `musicPlayer.js` ได้เลย
2. **แพ็กเกจ npm ใน `package.json` ที่ต้องติดตั้งในบอทปลายทาง:**
   ```bash
   npm install discord.js @discordjs/voice @distube/ytdl-core ffmpeg-static libsodium-wrappers opusscript dotenv
   ```
   > **หมายเหตุสำคัญ:**
   > - `@discordjs/voice` ต้องการ **อย่างน้อย 1 ตัวเข้ารหัสเสียง (`opusscript` หรือ `@discordjs/opus`)** และ **1 ตัวเข้ารหัส UDP Encryption (`libsodium-wrappers`)**
   > - `ffmpeg-static` ช่วยให้มีไฟล์ binary `ffmpeg` ในเครื่องอัตโนมัติ โดยใน `musicPlayer.js` บรรทัดต้นๆ จะเซ็ต `process.env.FFMPEG_PATH = ffmpegPath` ไว้ให้แล้ว
3. **Gateway Intents ที่ต้องเปิด (ทั้งในโค้ดและใน Discord Developer Portal):**
   - `GatewayIntentBits.Guilds` — อ่านข้อมูลกิลด์/ห้องเสียง/ข้อความ
   - `GatewayIntentBits.GuildVoiceStates` — **บังคับ** ถ้าไม่เปิด บอทจะเข้า Voice Channel ไม่ได้และ `Auto-Pause / Auto-Leave` จะไม่ทำงาน
   - `GatewayIntentBits.GuildMessages` + `GatewayIntentBits.MessageContent` (Privileged Intent) — **บังคับสำหรับโหมดพิมพ์ชื่อเพลง/วางลิงก์ในห้องเพลงโดยตรง** (`handleMusicChannelMessage`)
4. **สิทธิ์บอท (Bot Permissions) ในห้องเพลงและห้องเสียง:**
   - ห้องข้อความเพลง: `ViewChannel`, `SendMessages`, `EmbedLinks`, `AttachFiles` (แนบรูป Banner), `ManageMessages` (ปักหมุดและลบข้อความคำขอเพลงในห้องเพลง)
   - ห้องเสียง: `Connect`, `Speak`

---

### 3.2 จุดพึ่งพาที่ `musicPlayer.js` ผูกอยู่กับแกนกลาง และวิธีแยก (Decoupling)

ในไฟล์ `src/modules/features/musicPlayer.js` ส่วนหัวไฟล์ (บรรทัดที่ `29–44`) มี `import` ที่อ้างถึงไฟล์แกนกลางของ Yume ดังนี้:

```js
// ของเดิมใน src/modules/features/musicPlayer.js
import {
  ensureGuildBucket,
  findMusicPlaylist,
  getCustomRadioStations,
  getMusicPlaylists,
  getTopMusicStats,
  loadAutomationData,
  loadState,
  recordMusicPlay,
  removeCustomRadioStation,
  removeMusicPlaylist,
  saveAutomationData,
  saveCustomRadioStation,
  saveMusicPlaylist,
} from '../../storage.js';
import { getModuleChannelId, getModuleConfig, isModuleEnabled } from '../registry.js';
```

และบรรทัดที่ `50–52`:
```js
const MUSIC_PANEL_BANNER_PATH = fileURLToPath(
  new URL('../../dashboard/public/assets/yume-network-music-banner.jpg', import.meta.url),
);
```

#### ต้องแก้ตรงไหนบ้างใน `musicPlayer.js` เมื่อถอดออกไปรันเดี่ยว?

1. **แก้ 2 `import` ด้านบน** ให้ชี้มาที่ `./musicAdapter.js` แทน:
   - `../../storage.js` → แทนด้วยฟังก์ชัน read/write JSON (หรือ DB ของคุณเอง) ใน `./musicAdapter.js`
   - `../registry.js` → แทนด้วย helper อ่าน config ของห้องเพลงใน `./musicAdapter.js`
2. **แก้พาธรูป `MUSIC_PANEL_BANNER_PATH`**:
   - ให้ชี้ไปยังไฟล์รูปแบนเนอร์ที่คัดลอกมาวางในโปรเจกต์ใหม่ เช่น `new URL('./assets/yume-network-music-banner.jpg', import.meta.url)`
3. **ย้ายคำสั่ง `/music` (24 Subcommands) จาก `src/commands.js` (บรรทัด `465–584`)**:
   - คัดลอกก้อน `new SlashCommandBuilder().setName('music')...` ทั้งหมดออกมาลงทะเบียนในบอทใหม่
4. **ย้ายตัวจับ Interaction จาก `src/interactions.js`**:
   - String Select Menu: `if (interaction.customId.startsWith('music:')) return handleMusicSelectMenu(interaction);`
   - Button: `const [prefix, action] = interaction.customId.split(':'); if (prefix === 'music') return handleMusicControlButton(interaction, action);`
   - Modal Submit: `if (interaction.customId === 'music:search:submit') return handleMusicSearchModal(interaction);`
5. **ย้าย Event Hooks จาก `src/index.js`**:
   - `Events.ClientReady`: เรียก `syncPinnedMusicPanel(guild)`
   - `Events.MessageCreate`: เรียก `handleMusicChannelMessage(message)`
   - `Events.VoiceStateUpdate`: เรียก `handleMusicVoicePresenceUpdate(oldState, newState)`
   - `Events.MessageDelete`: เรียก `protectPinnedMusicPanelOnDelete(message)`
   - `SIGINT / SIGTERM`: เรียก `shutdownAllMusicPlayers()` ก่อนปิดบอท

---

### 3.3 โค้ดตัวอย่างพร้อมใช้งาน: `musicAdapter.js`

สร้างไฟล์ `musicAdapter.js` ไว้ข้างๆ `musicPlayer.js` เพื่อตัดการพึ่งพา SQLite และ Core Registry ของ Yume ทั้งหมด (ใช้ไฟล์ JSON เก็บข้อมูลแทน ใช้งานได้ทันทีโดยไม่ต้องแกะ logic ภายในเครื่องเล่นเพลง):

```js
// musicAdapter.js — Adapter สำหรับถอด musicPlayer.js ไปรันเดี่ยวในบอทอื่น
import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_FILE = path.resolve(process.cwd(), 'music-data.json');

let storeCache = null;
let writeQueue = Promise.resolve();

async function readStore() {
  if (storeCache) return structuredClone(storeCache);
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    storeCache = JSON.parse(raw);
  } catch {
    storeCache = {
      states: {},
      automation: {},
      playlists: {},
      stats: {},
      stations: {},
    };
  }
  return structuredClone(storeCache);
}

async function writeStore(next) {
  storeCache = structuredClone(next);
  writeQueue = writeQueue.catch(() => {}).then(() =>
    fs.writeFile(DATA_FILE, JSON.stringify(storeCache, null, 2), 'utf8'),
  );
  return writeQueue;
}

// 1. ทดแทน registry.js
const DEFAULT_MUSIC_CONFIG = {
  defaultVolume: 80,
  djOnlyMode: false,
  djRoleId: '',
  voteSkipPercent: 50,
  maxQueueSize: 100,
  autoPlayRelated: false,
  mode247: false,
  autoPauseEmpty: true,
  allowTextRequestsInMusicChannel: true,
};

export function isModuleEnabled() {
  return true;
}

export function getModuleConfig(state, moduleId) {
  return {
    ...DEFAULT_MUSIC_CONFIG,
    ...(state?.modules?.[moduleId]?.config || {}),
  };
}

export function getModuleChannelId(state, moduleId) {
  return (
    state?.modules?.[moduleId]?.channelId ||
    process.env.MUSIC_CHANNEL_ID ||
    null
  );
}

// 2. ทดแทน storage.js
export function ensureGuildBucket(root, guildId, factory) {
  if (!root[guildId]) root[guildId] = factory();
  return root[guildId];
}

export async function loadState(guildId = process.env.GUILD_ID || 'default') {
  const store = await readStore();
  return store.states[guildId] || {
    guildId,
    modules: {
      music_radio_player: {
        enabled: true,
        channelId: process.env.MUSIC_CHANNEL_ID || null,
        config: { ...DEFAULT_MUSIC_CONFIG },
      },
    },
  };
}

export async function saveMusicChannelBinding(guildId, channelId) {
  const store = await readStore();
  store.states[guildId] ??= { guildId, modules: {} };
  store.states[guildId].modules.music_radio_player = {
    enabled: true,
    channelId,
    config: { ...DEFAULT_MUSIC_CONFIG },
  };
  await writeStore(store);
}

export async function loadAutomationData() {
  const store = await readStore();
  return store.automation || {};
}

export async function saveAutomationData(data, guildId) {
  const store = await readStore();
  store.automation ??= {};
  if (guildId && data?.[guildId]) {
    store.automation[guildId] = data[guildId];
  } else {
    store.automation = data;
  }
  await writeStore(store);
}

export function saveMusicPlaylist(entry, guildId) {
  // สามารถต่อ Mongo/Postgres/SQLite ของบอทคุณเองตรงนี้ได้
  return entry;
}

export function findMusicPlaylist() {
  return null;
}

export function getMusicPlaylists() {
  return [];
}

export function removeMusicPlaylist() {
  return false;
}

export function recordMusicPlay() {}

export function getTopMusicStats() {
  return [];
}

export function saveCustomRadioStation(station) {
  return station;
}

export function getCustomRadioStations() {
  return [];
}

export function removeCustomRadioStation() {
  return false;
}
```

> **หากต้องการเก็บ Playlist / Play Stats / Custom Radio Stations จริงใน SQLite ด้วย:** สามารถคัดลอกฟังก์ชันตาราง `music_playlists`, `music_play_stats`, `music_radio_stations` จาก `src/db/sqlite.js` และ `src/storage.js` มาใส่ใน `musicAdapter.js` ได้เลย โดยใช้ `node:sqlite` (Node.js v22+/v24+) โดยตรง ไม่ต้องพึ่ง Native Addon ภายนอก

---

### 3.4 โค้ดตัวอย่างพร้อมใช้งาน: `standaloneMusicBot.js`

เมื่อเปลี่ยน `import` บนหัว `musicPlayer.js` ให้ชี้ไปที่ `./musicAdapter.js` และปรับพาธ `MUSIC_PANEL_BANNER_PATH` แล้ว ไฟล์ Entry หลักของบอทปลายทางจะหน้าตาดังนี้:

```js
// standaloneMusicBot.js — ตัวอย่างบอทเดี่ยวที่ดึงระบบเพลงทั้งชุดมาต่อ
import 'dotenv/config';
import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  SlashCommandBuilder,
} from 'discord.js';
import {
  handleMusicChannelMessage,
  handleMusicControlButton,
  handleMusicSearchModal,
  handleMusicSelectMenu,
  handleMusicSlashCommand,
  handleMusicVoicePresenceUpdate,
  protectPinnedMusicPanelOnDelete,
  shutdownAllMusicPlayers,
  syncPinnedMusicPanel,
} from './musicPlayer.js';

// ก๊อปปี้ SlashCommandBuilder('music') ฉบับเต็มจาก src/commands.js (บรรทัด 465–584)
const musicSlashCommand = new SlashCommandBuilder()
  .setName('music')
  .setDescription('เล่นเพลง/เพลย์ลิสต์/วิทยุ 24/7 และแผงควบคุมเพลง')
  .addSubcommand((sub) =>
    sub.setName('play').setDescription('เล่นเพลงหรือเพลย์ลิสต์')
      .addStringOption((o) => o.setName('query').setDescription('ชื่อเพลงหรือลิงก์').setRequired(true)),
  )
  .addSubcommand((sub) => sub.setName('search').setDescription('ค้นหาเพลง 5 อันดับแรก')
    .addStringOption((o) => o.setName('query').setDescription('คำค้นหา').setRequired(true)))
  .addSubcommand((sub) => sub.setName('radio').setDescription('เปิดวิทยุ 24/7')
    .addStringOption((o) => o.setName('station').setDescription('lofi / jpop / tpop / gaming').setRequired(true)))
  .addSubcommand((sub) => sub.setName('pause').setDescription('พัก/เล่นต่อ'))
  .addSubcommand((sub) => sub.setName('volume').setDescription('ปรับระดับเสียง 0-200%')
    .addIntegerOption((o) => o.setName('percent').setDescription('%').setRequired(true).setMinValue(0).setMaxValue(200)))
  .addSubcommand((sub) => sub.setName('seek').setDescription('กรอเพลง')
    .addStringOption((o) => o.setName('time').setDescription('เช่น 1:30').setRequired(true)))
  .addSubcommand((sub) => sub.setName('filter').setDescription('เปลี่ยน EQ Preset')
    .addStringOption((o) => o.setName('preset').setDescription('normal/bassboost/nightcore/8d/lofi/karaoke').setRequired(true)))
  .addSubcommand((sub) => sub.setName('loop').setDescription('ตั้งค่าเล่นซ้ำ')
    .addStringOption((o) => o.setName('mode').setDescription('off/track/queue')))
  .addSubcommand((sub) => sub.setName('shuffle').setDescription('สลับคิวเพลง'))
  .addSubcommand((sub) => sub.setName('skip').setDescription('ข้ามเพลง'))
  .addSubcommand((sub) => sub.setName('queue').setDescription('ดูคิวเพลง'))
  .addSubcommand((sub) => sub.setName('favorites').setDescription('ดูรายการโปรด'))
  .addSubcommand((sub) => sub.setName('lyrics').setDescription('แสดงเนื้อเพลง'))
  .addSubcommand((sub) => sub.setName('autoplay').setDescription('เปิด/ปิด AutoPlay'))
  .addSubcommand((sub) => sub.setName('247').setDescription('เปิด/ปิด โหมด 24/7'))
  .addSubcommand((sub) => sub.setName('stop').setDescription('หยุดและล้างคิว'))
  .addSubcommand((sub) => sub.setName('leave').setDescription('ออกจากห้องเสียง'))
  .addSubcommand((sub) => sub.setName('panel').setDescription('ปักหมุดแผงเพลงในห้องนี้'));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message],
});

client.once(Events.ClientReady, async (c) => {
  console.log(`🎵 Music Bot Ready: ${c.user.tag}`);
  for (const guild of c.guilds.cache.values()) {
    await guild.commands.set([musicSlashCommand.toJSON()]).catch(console.error);
    await syncPinnedMusicPanel(guild).catch(() => {});
  }
});

// พิมพ์ชื่อเพลง / วางลิงก์ในห้องเพลงโดยตรง
client.on(Events.MessageCreate, async (message) => {
  if (!message.guild || message.author?.bot) return;
  await handleMusicChannelMessage(message).catch(console.error);
});

// Auto-Pause เมื่อคนออกจากห้องเสียง / 24-7 reconnect
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  await handleMusicVoicePresenceUpdate(oldState, newState).catch(console.error);
});

// กู้คืนแผงควบคุมเพลงอัตโนมัติถ้าถูกลบ
client.on(Events.MessageDelete, async (message) => {
  await protectPinnedMusicPanelOnDelete(message).catch(() => {});
});

// รวม Slash Command + ปุ่ม + Select Menu + Search Modal ของ musicPlayer.js
client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isChatInputCommand() && interaction.commandName === 'music') {
    return handleMusicSlashCommand(interaction);
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('music:')) {
    return handleMusicSelectMenu(interaction);
  }
  if (interaction.isButton()) {
    const [prefix, action] = interaction.customId.split(':');
    if (prefix === 'music') return handleMusicControlButton(interaction, action);
  }
  if (interaction.isModalSubmit() && interaction.customId === 'music:search:submit') {
    return handleMusicSearchModal(interaction);
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    shutdownAllMusicPlayers();
    await client.destroy();
    process.exit(0);
  });
}

client.login(process.env.DISCORD_TOKEN);
```

---

### 3.5 วิธีถอดระบบเพลงออกจาก Yume (โดยไม่กระทบส่วนอื่น)

มี 2 แนวทางขึ้นกับเป้าหมายของคุณ:

1. **แนะนำที่สุด (ไม่ต้องลบโค้ด — ปิดสวิตช์ผ่านหน้า Dashboard หรือ ⚙️ Modal):**
   - กดปิดโมดูล `music_radio_player` บนหน้า Web Dashboard หรือใน Modal ตั้งค่าบอทหลัก (`⚙️ ตั้งค่าบอทหลัก`) → ระบบจะพักคำสั่ง `/music`, ห้องเสียง และปุ่มแผงเพลงทันทีโดยข้อมูลเพลย์ลิสต์และสถานีวิทยุใน SQLite ยังอยู่ครบ
2. **กรณีต้องการ "ลบโค้ดระบบเพลงออกจากโปรเจกต์ถาวร":**
   - `src/index.js`: เอา `import` และ `if (isActiveProfileMod('music_radio_player'))` + `handleExtendedVoiceState` ส่วน music ออก
   - `src/commands.js`: ลบก้อน `music` SlashCommandBuilder และ handler `/music` ออก
   - `src/interactions.js`: ลบ handler `music:` ใน Select Menu, Button และ Modal ออก
   - `src/setupServer.js` & `src/modules/plugAndPlay.js`: เอา `syncPinnedMusicPanel(guild)` ออก
   - `src/modules/core/extendedModules.js` & `src/botProfiles.js`: เอาโมดูล `music_radio_player` ออก
   - `src/modules/features/voiceMedia.js`: เอา re-export จาก `./musicPlayer.js` และ `handleMusicVoicePresenceUpdate` ออก
   - `src/dashboard/server.js`: เอา `/api/music/*` routes ออก
   - ลบ `src/modules/features/musicPlayer.js` และแพ็กเกจเสียงใน `package.json` (ถ้าไม่มีโมดูลเสียงอื่นใช้ `ffmpeg-static`) พร้อมอัปเดตคำสั่ง `"check"` ใน `package.json`

---

## 4. วิธีนำ "ระบบอื่น" มาต่อเข้ากับบอท

### 4.1 ทิศทาง A: ดึงระบบอื่นจาก Yume ไปต่อเข้าบอทของคุณเอง

ตารางด้านล่างสรุป **จุดที่ต้องหยิบ, ฐานข้อมูล, Events, Interactions และ Slash Commands** ของระบบหลักทุกกลุ่มใน Yume:

| กลุ่มระบบ | โมดูลตัวอย่าง | ไฟล์ที่ต้องคัดลอก | Store / ตารางที่ใช้ | Slash / Context Commands | Events / Timers ที่ต้องต่อในบอทใหม่ | Prefix ปุ่ม/Modal (`customId`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Music & Radio** | `music_radio_player` | `features/musicPlayer.js` | `state`, `automation`, `music_*` | `/music` | `ClientReady`, `MessageCreate`, `VoiceStateUpdate`, `MessageDelete`, `shutdownAllMusicPlayers` | `music:` |
| **Ticket & Staff** | `ticket`, `ticket_categories`, `ticket_sla_rating`, `warn_system`, `staff_application`, `staff_shift_tracker`, `mod_notes`, `context_report` | `core/panels.js`, `features/staffMod.js`, `interactions.js` (ส่วน ticket) | `state` (`tickets`), `moderation.json` | `/warn`, `/apply`, `/shift`, `/modnote`, `Report Message`, `Report User` | `startStaffSchedulers(client)` (SLA alert) + `stopStaffSchedulers` | `ticket:`, `ticketrate:`, `report:`, `apply:` |
| **Economy & Shop** | `economy_wallet`, `daily_streak`, `shop_store`, `order_queue`, `slip_invoice`, `vouch_review`, `proof_exchange`, `referral_reward` | `features/economy.js` | `state`, `economy.json` | `/economy`, `/daily`, `/shop`, `/order`, `/vouch` | เรียก `processReferralReward` ใน `GuildMemberAdd` (ถ้าใช้ระบบเชิญ) | `exchange:`, `order:` |
| **Community & XP** | `leveling_xp`, `custom_profile`, `achievement_badges`, `birthday_system`, `confession_box`, `qotd_system`, `minigames_pack`, `starboard` | `features/community.js` | `state`, `community.json`, `invites.json` | `/rank`, `/leaderboard`, `/profile`, `/badges`, `/birthday`, `/qotd`, `/minigame` | `MessageCreate` (`handleMessageXp`), `MessageReactionAdd` (`handleStarboardReaction`), `startCommunitySchedulers` | `confess:`, `game:`, `profile:` |
| **Polls / Suggest / Giveaway** | `poll`, `suggestion`, `giveaway` | `core/interactiveFeatures.js` | `state`, `modules-data.json` | `/poll`, `/suggest`, `/giveaway` | `startGiveawayScheduler(client)` เพื่อโหลดเวลานับถอยหลังค้างไว้หลังรีสตาร์ต | `poll:`, `suggest:`, `giveaway:` |
| **Gang & Party** | `gang_manager`, `gang_bank_points`, `gang_private_channels`, `lfg_party_finder` | `features/gang.js` | `state`, `gangs.json` | `/gang`, `/party` | — | `gang:`, `lfg:` |
| **Roles & Welcome** | `welcome`, `goodbye`, `invite_tracker`, `verify`, `self_roles`, `role_save`, `role_manager` | `inviteTracker.js`, `core/panels.js`, `features/roleManager.js` | `state`, `invites.json`, `saved-roles.json` | `/invites`, `/save-roles`, `/restore-roles`, `/role-create` | `ClientReady` (`cacheGuildInvites`), `InviteCreate`, `InviteDelete`, `GuildMemberAdd`, `GuildMemberRemove` | `selfrole:`, `verify:`, `rolesave:`, `roleperm:`, `rolecreate:` |
| **Automation & Sticky** | `scheduled_messages`, `sticky_messages`, `auto_responder`, `auto_thread`, `social_feed_alerts`, `temp_role_expiry` | `features/automation.js`, `core/singleMessage.js` | `state`, `automation.json`, `channel_system_messages` | `/schedule`, `/sticky`, `/autorespond`, `/feed`, `/temprole` | `MessageCreate` (`handleAutoThreadMessage`, `handleAutoResponder`, `handleStickyMessage`), `startAutomationSchedulers` | — |
| **Raid Shield Security** | `spam_protection`, `anti_raid`, `anti_nuke`, `word_link_filter`, `captcha_verify`, `alt_detector`, `shield_status`, `server_lockdown` | `shield/index.js`, `shield/raidShield.js`, `shield/advancedShield.js`, `shield/securityHardening.js` | `state`, `security_events`, `security_snapshots` | `/shield` | `MessageCreate`, `MessageUpdate`, `GuildMemberAdd/Remove`, `ChannelCreate/Delete`, `GuildRoleCreate/Delete/Update`, `WebhooksUpdate` | `shield:`, `summary:`, `alt:`, `verify:captcha_modal` |

---

### 4.2 ทิศทาง B: เขียนระบบใหม่ แล้วนำมาต่อเข้าโครงสร้าง Yume

หากคุณเขียนฟีเจอร์ใหม่ขึ้นมาเอง (เช่น ระบบ `ai_ticket_helper` หรือ `game_topup_api`) แล้วอยากให้นำมาต่อเข้า Yume เพื่อได้ครบทั้ง **หน้า Dashboard ปรับแต่งค่าได้อัตโนมัติ, `/plug`, `/unplug`, ระบบข้อความเดียว `singleMessage.js`, และระบบแจก Open Source `/opensource`** ให้แก้ไข/เพิ่มเพียง **7 จุดนี้**:

1. **สร้างไฟล์ฟีเจอร์ใหม่** เช่น `src/modules/features/myNewFeature.js`
   - รับ state ด้วย `loadState()`, อ่านค่าตั้งค่าด้วย `getModuleConfig(state, 'my_new_feature')`, อ่านห้องที่ผูกด้วย `getModuleChannelId(state, 'my_new_feature', 'default_key')`, เช็กเปิด/ปิดด้วย `isModuleEnabled(state, 'my_new_feature')`
   - ถ้าต้องส่งหรืออัปเดตข้อความ/บอร์ดในห้องหรือทั้งหมวดหมู่ **ห้ามยิง `.send()` ซ้ำตรงๆ** ให้ใช้:
     - `upsertSingleChannelMessage(...)` / `upsertSystemMessagesAcrossScope(...)` จาก `src/modules/core/singleMessage.js` (สำหรับแผงควบคุม/สถานะ 1 ข้อความ)
     - หรือ `updateRollingBoardAcrossScope(...)` (สำหรับกระดานสรุปรายการล่าสุดแบบ Rolling Board)
2. **ลงทะเบียน Metadata ของโมดูล** ใน `src/modules/core/extendedModules.js` (หรือ `index.js`)
   - ใส่ `id`, `name`, `emoji`, `category: 'core'`, `group`, `defaultEnabled`, `requiresChannel`, `defaultChannelKey`, `commands: ['/mycmd']`, `configSchema: { ... }`
   - เพียงเท่านี้โมดูลใหม่จะปรากฏบนหน้า Web Dashboard และฟอร์ม Config Modal อัตโนมัติ!
3. **ผูกคำสั่ง & โปรไฟล์บอท** ใน `src/botProfiles.js`
   - เพิ่มใน `MODULE_COMMANDS_TABLE`: `my_new_feature: ['mycmd'],`
   - หากเป็นคำสั่งร่วมกับโมดูลอื่น `getSharedCommandGroups()` จะตรวจจับและเชื่อมกลุ่มให้ใน Dashboard โดยอัตโนมัติ
   - ถ้าจำเป็นต้องได้ Gateway Intent พิเศษ ให้เพิ่มใน `getRequiredIntentsForModules()`
4. **เพิ่ม Slash Command** ใน `src/commands.js`
   - เพิ่ม `new SlashCommandBuilder().setName('mycmd')...` ใน array `slashCommands`
   - เพิ่ม route ใน `handleSlashCommandInGuild`: `if (commandName === 'mycmd') return handleMyFeatureCommand(interaction);`
5. **เพิ่มปุ่ม/Modal & ป้องกันระบบปิดใช้งาน** ใน `src/interactions.js`
   - เพิ่ม route ใน `handleInteractionInGuild` (Button / Select / Modal) พร้อมตรวจ `isModuleEnabled(state, 'my_new_feature')` ก่อนทำงาน
6. **ต่อ Events & Schedulers** ใน `src/index.js`
   - ครอบทุก event ด้วย `if (isActiveProfileMod('my_new_feature')) { ... }`
   - หากมี `setInterval` ให้ใส่ฟังก์ชัน `startMyScheduler(c)` / `stopMyScheduler()` ลงใน `syncActiveProfileSchedulers(c)` และ `gracefulShutdown` เพื่อให้เริ่มและหยุดตามวงจรชีวิตของบอทหลักอย่างปลอดภัย
7. **เพิ่มใน Open Source Map & Syntax Check**
   - เพิ่ม `'my_new_feature': ['modules/features/myNewFeature.js']` ลงใน `MODULE_SOURCE_MAP` ใน `src/modules/features/openSourceShare.js`
   - เพิ่ม `node --check src/modules/features/myNewFeature.js` ลงใน `"check"` ของ `package.json` และเขียนเทสต์เพิ่มใน `tests/features.test.js`

---

## 5. ระบบข้อความเดียวทุกช่อง/หมวดหมู่ (`singleMessage.js`) &amp; โครงสร้างบอทเดี่ยวครบวงจร (`masterToken.js`)

หลังจากอัปเกรดสถาปัตยกรรมล่าสุด มี 2 กลไกกลางที่ระบบใหม่หรือระบบที่แยกออกมาควรรู้ไว้:

1. **ตัวจัดการข้อความเดียว (`src/modules/core/singleMessage.js` + ตาราง SQLite `channel_system_messages`):**
   - เก็บ Key ระดับ **`(guild_id, channel_id, system_key)`** พร้อม `category_id`, `message_id`, `bot_id`, `metadata_json`
   - **Panels / Status Boards (`upsertSingleChannelMessage`, `upsertSystemMessagesAcrossScope`):** ค้นหาข้อความเดิมจาก SQLite (หรือ fallback marker footer แล้วลบตัวซ้ำเก่า) แล้ว `edit()` ข้อความเดิมตลอด รองรับการผูกทั้ง **ห้องเดียว (`channelId`)** และ **ทั้งหมวดหมู่ (`categoryId` + `applyToCategoryAll: true`)**
   - **Rolling Boards (`upsertRollingBoardMessage`, `updateRollingBoardAcrossScope`):** ใช้กับ Logs / Health / Welcome / Invite / Goodbye / Level-Up / Warn / SLA Alert / Referral / Social Feeds โดยเก็บรายการล่าสุด (`maxEntries`) ไว้ใน `metadata_json` แล้วอัปเดตทับ 1 ข้อความเดิมต่อช่องและหมวดหมู่
2. **สถาปัตยกรรมบอทหลักตัวเดียวครบวงจร (`All-in-One` + `src/modules/features/masterToken.js`):**
   - **ควบคุมทั้งหมดภายในบอทเดียว (92 โมดูล • 50 Slash Commands + 2 Context Menus):** บอทหลัก (`full` profile) ถือสิทธิ์ทุกโมดูล, ทุก Slash Command และทุกตารางฐานข้อมูล SQLite (`data/yume.db`) โดยตรง ไม่ต้องซิงค์ข้ามหลายโปรเซสและไม่มีปัญหาคำสั่งชนกันหรือหลุดสิทธิ์
   - **จัดการ Token บอทหลักบน Dashboard:** เจ้าของเซิร์ฟเวอร์ (Owner) สามารถเปิด Modal `⚙️ ตั้งค่าบอทหลัก` เพื่อเปิด/ปิดโมดูลรายตัว และแก้ไข/ลบ `DISCORD_TOKEN` ใน `.env` หรือสั่งรีสตาร์ตผ่าน `/api/master/self` และ `/api/master/self/restart` ได้ตลอดเวลา (แม้เข้าสู่โหมด Dashboard-only ก่อนใส่ Token)

---

## 6. Checklist ตรวจสอบจุดพังบ่อย

- ❌ **วางลิงก์หรือพิมพ์ชื่อเพลงในห้องเพลงแล้วบอทเงียบ:** ลืมเปิด **Message Content Intent** ใน Discord Developer Portal หรือลืมใส่ `GatewayIntentBits.MessageContent`
- ❌ **บอทเข้าห้องเสียงไม่ได้หรือขึ้น Error `Cannot find module 'opusscript' / encryption`:** ลืมติดตั้ง `@discordjs/voice`, `opusscript`, `libsodium-wrappers`, `ffmpeg-static` หรือลืมเปิด `GatewayIntentBits.GuildVoiceStates`
- ❌ **กดปุ่มบนแผงเพลงหรือแผงอื่นๆ แล้วขึ้น "Interaction Failed":** ลืมต่อ `Events.InteractionCreate` สำหรับ Prefix (`music:`, `ticket:`, `selfrole:`, ฯลฯ) หรือลืมจับทั้ง `isButton()`, `isStringSelectMenu()`, และ `isModalSubmit()`
- ❌ **บอทส่งแผงหรือข้อความเตือนซ้ำหลายรอบในห้อง:** ไม่ได้เก็บ ID ข้อความลง SQLite (`channel_system_messages`) หรือเรียก `channel.send(...)` ตรงๆ แทนที่จะใช้ `upsertSingleChannelMessage` / `upsertRollingBoardMessage`
- ❌ **แก้โค้ดเพิ่มคำสั่งแล้วยังไม่ขึ้นใน Discord:** ลืมเพิ่ม `MODULE_COMMANDS_TABLE` ใน `src/botProfiles.js` หรือเพิ่ม `SlashCommandBuilder` ใน `src/commands.js` แล้วรีสตาร์ตบอทเพื่อให้ลงทะเบียนคำสั่งใหม่
- ✅ **คำสั่งตรวจสอบความถูกต้องหลังแก้ไขไฟล์ในโปรเจกต์ทุกครั้ง:**
  ```bash
  npm run check
  npm test
  ```
