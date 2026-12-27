# Yume Sanctuary (`discord-server-manager`) — Modular Plug & Play v2.3

บอตช่วยจัดการและอำนวยความสะดวกในคอมมูนิตี้ Discord พัฒนาด้วย **Node.js (ESM) + discord.js v14** ออกแบบด้วยสถาปัตยกรรม **Modular Plug & Play (v2.5 • Single All-in-One Bot)** รวมทั้งหมด **92 ระบบ** (`77 Core Functions` + `15 Raid Shield Systems`), **50 Slash Commands + 2 Context Menus**, **Config Schema รายโมดูล**, และ **Web Dashboard Real-time SSE**

---

## สถาปัตยกรรมระบบทั้งหมด (92 ระบบ)

### 1. Core Functions — 77 ระบบ (แบ่งตามหมวดย่อย)
- **ต้อนรับ & คอมมูนิตี้ (`community`) — 11 ระบบ:**
  `welcome` (Template ปรับแต่งได้), `goodbye`, `invite_tracker`, `verify`, `server_stats`, `gang_zone`, `nitro_zone`, `leveling_xp` (`/rank`, `/leaderboard`), `custom_profile` (`/profile`), `achievement_badges` (`/badges`), `birthday_system` (`/birthday`)
- **เศรษฐกิจ ร้านค้า & ไนโต (`economy`) — 8 ระบบ:**
  `economy_wallet` (`/economy`), `daily_streak` (`/daily`), `proof_exchange` (ส่งหลักฐานแลกยศ), `shop_store` (`/shop`), `order_queue` (`/order`), `vouch_review` (`/vouch`), `slip_invoice`, `referral_reward`
- **แก๊ง & หาตี้ (`gang`) — 4 ระบบ:**
  `gang_manager` (`/gang`), `gang_bank_points`, `gang_private_channels`, `lfg_party_finder` (`/party`)
- **ห้องเสียง เพลง & สื่อ (`voice`) — 5 ระบบ:**
  `temp_voice_lobby` (`/voice`), `voice_time_tracker`, `afk_mover`, `music_radio_player` (`/music`), `media_only_channel`
- **บันทึกกิจกรรม (`logging`) — 4 ระบบ:**
  `activity_log` (ออก/แบน/ปลดแบน/ยืนยันตัวตน), `message_log` (ลบและแก้ไขข้อความ), `voice_log`, `role_log` (ดึงผู้ดำเนินการจาก Audit Log)
- **ระบบยศ (`roles`) — 5 ระบบ:**
  `self_roles` (โหมดเดี่ยว/หลายยศ), `role_save` (พร้อม Auto-Save เมื่อออกเซิร์ฟเวอร์), `auto_role` (เลือกยศและข้ามบอท), `temp_role_expiry` (`/temprole`), `role_manager` (เจ้าของเซิร์ฟเวอร์สร้างยศและกำหนดสิทธิ์)
- **ช่วยเหลือ & ทีมงาน (`support`) — 9 ระบบ:**
  `ticket` (Claim รับเคส + Transcript), `private_room` (Claim, เปลี่ยนชื่อ, ล็อก/ปลดล็อก, จำกัดคน, รีเซ็ตเมื่อว่าง), `warn_system` (`/warn`), `context_report` (คลิกขวา Report), `ticket_categories`, `ticket_sla_rating`, `staff_application` (`/apply`), `staff_shift_tracker` (`/shift`), `mod_notes` (`/modnote`)
- **ประกาศ & กิจกรรม (`engagement`) — 11 ระบบ:**
  `announce` (`/announce`), `webhook_notify` (`/notify`), `poll` (ปุ่มกด Interactive + แถบเปอร์เซ็นต์), `suggestion` (ปุ่มโหวต + อนุมัติ/ปฏิเสธ), `giveaway` (`/giveaway`), `partner`, `banner_info`, `confession_box`, `qotd_system` (`/qotd`), `minigames_pack` (`/minigame`), `starboard` *(รวมใน Engagement/Community)*
- **ระบบอัตโนมัติ & ฟีด (`automation`) — 6 ระบบ:**
  `scheduled_messages` (`/schedule`), `sticky_messages` (`/sticky`), `auto_responder` (`/autorespond`), `auto_thread`, `social_feed_alerts` (`/feed`), `message_cleanup` (ตั้งเวลาลบคำตอบสั้น ๆ ของบอทในทุกแชนเนลผ่าน Dashboard)
- **จัดการโครงสร้าง & แอดมิน (`admin`) — 4 ระบบ:**
  `admin_commands` (`/admin`), `server_setup` (`/setup`, `/rebuild`), `channel_guard` (`/bot-setup`, `/unplug`, `/modules`), `server_scanner` (`/scan`)
- **โครงสร้างข้อมูล & Dashboard (`infra`) — 10 ระบบ:**
  `auto_backup_snapshot` (`/backup`), `dashboard_auth`, `dashboard_accounts`, `multi_guild_support`, `bot_health_monitor` (`/health`), `bot_status` (สถานะบอตและการ์ดสด), `embed_builder_ui`, `data_retention_ttl`, `opensource_share` (`/opensource`), `maintenance_status` (`/maintenance`)

### 2. Raid Shield — 15 ระบบความปลอดภัย
- **หลัก 7 ระบบ:** `spam_protection`, `anti_raid`, `admin_management`, `intercept_logging`, `shield_status`, `server_lockdown`, `ability_summary`
- **ขั้นสูง 8 ระบบ:** `anti_nuke` (ถอดสิทธิ์แอดมินเมื่อลบห้อง/แบนรัว), `anti_rogue_bot` (ตรวจจับบอทแปลกปลอมเข้ากิลด์), `webhook_guard` (จับ Webhook แปลกปลอม), `word_link_filter` (กรองคำหยาบ & ฟิชชิง), `captcha_verify` (ด่าน Captcha), `alt_detector` (ประเมินบัญชีสำรอง), `slowmode_auto` (Slowmode อัตโนมัติ), `raid_panic_lock` (ระงับ Invite/Reaction/Thread ฉุกเฉิน)

---

## การติดตั้งและใช้งาน
1. ติดตั้งแพ็กเกจ:
   ```bash
   npm install
   ```
2. คัดลอก `.env.example` เป็น `.env` แล้วกรอก `DISCORD_TOKEN`; ตั้ง `GUILD_ID` เป็นเซิร์ฟเวอร์หลักสำหรับเปิด Dashboard ตอนเริ่มบอต (บอตลงทะเบียนคำสั่งให้ทุกเซิร์ฟเวอร์ที่บอตอยู่)
   - ตั้งค่าพอร์ตเว็บแดชบอร์ดเพิ่มเติมได้ด้วย `DASHBOARD_PORT` (ค่าเริ่มต้น `3000`)
   - หากเปิดใช้ระบบยืนยันตัวตนหน้า Dashboard (`dashboard_auth`) สามารถกำหนดรหัสผ่านผ่าน `DASHBOARD_PASSCODE` หรือหน้า Config Modal ได้
3. เปิด **Privileged Gateway Intents** ใน Discord Developer Portal:
   - `Server Members Intent`
   - `Message Content Intent`
4. เชิญบอทเข้าเซิร์ฟเวอร์และอนุญาต Slash Commands จากนั้นเจ้าของเซิร์ฟเวอร์เรียก `/bot-setup` เพื่อดูรายการสิทธิ์ที่ขาดและกดลิงก์อัปเดตสิทธิ์ที่วิซาร์ดสร้างให้ (ระบบไม่ขอ Administrator แบบครอบจักรวาล)
5. เริ่มใช้งานบอทพร้อมเว็บแดชบอร์ด:
   ```bash
   npm start
   ```
   เมื่อรันในเทอร์มินัล กด `Ctrl+C` เพื่อหยุดบอท, `Ctrl+S` เพื่อเริ่มบอท, หรือ `Ctrl+R` เพื่อรีสตาร์ต กด `Ctrl+C` อีกครั้งตอนบอทหยุดแล้วเพื่อปิดตัวควบคุมได้ หรือพิมพ์ `control+c`, `control+s`, `control+r` แล้วกด Enter
6. ใน `/bot-setup` เจ้าของเซิร์ฟเวอร์เพิ่ม Admin ID ได้สูงสุด 5 คนต่อเซิร์ฟเวอร์ แล้วกดเริ่มติดตั้ง หรือรัน `/setup` เพื่อสร้างโครงสร้างและยศ จากนั้นใช้ `/plug` เลือกโมดูลตามต้องการ
7. เปิดเว็บแดชบอร์ดได้ที่: **`http://127.0.0.1:3000`**
8. ตรวจสอบไวยากรณ์และรันชุดทดสอบทั้งหมด:
   ```bash
   npm run check
   npm test
   ```

> **Graceful Shutdown:** รองรับ `SIGINT` / `SIGTERM` / `SIGHUP` โดยเคลียร์ timer, cache, ปิดเว็บแดชบอร์ด, ตั้งสถานะเป็นออฟไลน์ และตัดการเชื่อมต่ออย่างปลอดภัย

---

## รายการคำสั่งทั้งหมด (50 Slash Commands + 2 Context Menus)

### ควบคุมโมดูล & โครงสร้างเซิร์ฟเวอร์
- `/bot-setup` (วิซาร์ดสิทธิ์บอทและตั้ง Admin ID สูงสุด 5 คน), `/setup`, `/rebuild`, `/plug`, `/unplug`, `/yume`, `/modules <panel|toggle|info|sync|all-on|all-off>`, `/stats`
- `/role-create` (เจ้าของเซิร์ฟเวอร์สร้างยศ ตั้งสี และเลือกสิทธิ์)

### ความปลอดภัย & แอดมิน
- `/shield <status|lockdown|unlock|toggle>`, `/admin <clear|timeout|kick|ban|slowmode>`, `/warn <add|list|clear>`, `/modnote <add|list|delete>`, `/shift <start|end|stats>`
- **Context Menus (คลิกขวา):** `Report Message`, `Report User`

### คอมมูนิตี้ เศรษฐกิจ & แก๊ง
- `/economy <balance|pay|grant|top>`, `/daily`, `/shop <list|add|remove|buy>`, `/order <create|invoice>`, `/vouch`
- `/rank`, `/leaderboard`, `/profile <view|edit>`, `/badges`, `/birthday <set|list>`, `/invites`, `/save-roles`, `/restore-roles`
- `/gang <create|invite|kick|leave|info|deposit|leaderboard|room>`, `/party`

### กิจกรรม เสียง ระบบอัตโนมัติ & โครงสร้างพื้นฐาน
- `/poll`, `/suggest`, `/announce`, `/giveaway <start|end|reroll>`, `/notify`, `/qotd`, `/minigame`, `/apply`
- `/voice <top|create-lobby>`, `/music <play|radio|pause|volume|skip|queue|favorites|stop|leave|panel>`
  - ระบบเล่นเพลงใช้งานผ่าน `@discordjs/voice` + `ffmpeg-static` + `opusscript` + `@distube/ytdl-core` รองรับการวางลิงก์ YouTube และค้นหาด้วยปุ่มกรอกชื่อเพลงในห้อง `🎵・music` (รองรับ `/shorts`, `/live`, `youtu.be`), วิทยุ 24/7 พร้อมแผงปักหมุดข้อความเดียวที่แสดงปกเพลงและเวลาเพลง มีปุ่มก่อนหน้า/พัก/ถัดไป/หยุด/สุ่ม/วนซ้ำ/ปรับเสียง/ดูคิว/รายการโปรด และอัปเดตข้อความเดิมโดยไม่สร้างแผงซ้ำ
- `/schedule <add|list|remove>`, `/sticky <set|remove>`, `/autorespond <add|list|remove>`, `/feed <add|list|remove>`, `/temprole <assign|list>`

## ตัวอย่างและคู่มือนักพัฒนา

- **คู่มือถอดโมดูล 1 ระบบ & ต่อระบบเข้าบอทอื่น (เจาะลึกระบบเพลง + โครงสร้างทั้งโปรเจกต์):** ดูที่ [`docs/MODULE_EXTRACTION_GUIDE.md`](docs/MODULE_EXTRACTION_GUIDE.md)
- **ตัวอย่าง Discord OAuth2 สำหรับ Express:** แยกอยู่ที่ [`examples/discord-oauth`](examples/discord-oauth/README.md) มี session, OAuth `state`, โปรไฟล์ `/users/@me` และการ revoke token ตอน logout ใช้คำสั่ง `npm install` และ `npm start` ภายในโฟลเดอร์ตัวอย่าง ไม่ได้เปลี่ยน Dashboard ปัจจุบัน
- `/backup <create|list|restore|prune>`, `/health`
