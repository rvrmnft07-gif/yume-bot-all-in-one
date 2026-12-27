# Archive: Bot Gateway Presence (`bot_status`)

ฟังก์ชันจากโฟลเดอร์นี้ถูกรวมและเชื่อมกับระบบหลักแล้ว โค้ดที่ใช้งานจริงอยู่ใน `src/modules/features/botPresence.js` และ `src/modules/features/botPresencePanel.js` โฟลเดอร์นี้เก็บไฟล์ต้นฉบับไว้เป็นสำเนาเท่านั้น

- `botPresence.js` — ตัวจัดการสถานะตัวบอทผ่าน `discord.js` (`client.user.setPresence`), โปรไฟล์ตาม Bot ID และการตรึงการ์ดสถานะในห้อง Discord
- `botPresencePanel.js` — หน้าต่าง Embed และปุ่มกดสำหรับควบคุม Bot Gateway Presence
