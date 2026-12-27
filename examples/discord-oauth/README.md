# Discord OAuth2 with Express

ตัวอย่างนี้เป็น Express server แยกจาก Dashboard ปัจจุบัน ใช้ `discord.js` REST client กับ scope `identify` เพื่ออ่าน ID, username และ avatar โดยเก็บ access token ไว้ใน session ฝั่งเซิร์ฟเวอร์

## เริ่มใช้งานในเครื่อง

1. ติดตั้ง Node.js 18 ขึ้นไป
2. เข้าโฟลเดอร์ `examples/discord-oauth`
3. ติดตั้งแพ็กเกจด้วย `npm install`
4. คัดลอก `.env.example` เป็น `.env`
5. ใส่ Client ID, Client Secret, Callback URL และ SESSION_SECRET
6. รัน `npm start` แล้วเปิด `http://localhost:3001`

สร้าง secret แบบสุ่มได้ด้วย PowerShell:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## Routes

- `GET /auth/discord` สร้างค่า `state` แบบสุ่ม เก็บไว้ใน session และพาไปหน้าอนุมัติ Discord
- `GET /auth/discord/callback` ตรวจ `state`, แลก authorization code, เรียก `/users/@me`, สร้าง session ใหม่ แล้วเก็บโปรไฟล์กับ access token ไว้ฝั่งเซิร์ฟเวอร์
- `GET /me` คืนข้อมูลโปรไฟล์ที่ล็อกอินแล้ว โดยไม่ส่ง token กลับไปที่เบราว์เซอร์
- `POST /logout` revoke access token ที่ Discord, ทำลาย session และลบ cookie

## ตั้งค่า Discord Developer Portal

1. เปิด [Discord Developer Portal](https://discord.com/developers/applications) แล้วสร้าง Application หรือเลือกแอปเดิม
2. เปิดหน้า **OAuth2** แล้วคัดลอก **Client ID** กับ **Client Secret** ลงใน `.env` ของตัวอย่าง อย่าใส่ Secret ในหน้าเว็บหรือ commit ขึ้น Git
3. ที่ส่วน **Redirects** เพิ่ม callback URL ให้ตรงทุกตัวอักษร:
   - ในเครื่อง: `http://localhost:3001/auth/discord/callback`
   - เมื่อนำขึ้นเว็บจริง: `https://โดเมนของคุณ/auth/discord/callback`
4. ใช้ scope `identify` สำหรับอ่านโปรไฟล์พื้นฐาน ไม่ต้องเปิด Bot intent สำหรับ flow นี้
5. เปิดหน้าเว็บแล้วกด **Login with Discord** จากนั้นตรวจว่า `/me` แสดง ID, username และ avatar

## ก่อนเปิดใช้จริง

- ตั้ง `NODE_ENV=production` เมื่อให้บริการผ่าน HTTPS และกำหนด `TRUST_PROXY_HOPS` ให้ตรงกับจำนวน proxy ที่เชื่อถือได้
- `express-session` ใช้ MemoryStore โดยปริยาย ซึ่งเหมาะกับตัวอย่างในเครื่องเท่านั้น; งานจริงให้เปลี่ยนเป็น session store ที่เก็บถาวร เช่น Redis และจำกัดสิทธิ์เข้าถึง store
- เก็บ `.env` และ session secret ไว้ใน secret manager ของผู้ให้บริการ ห้ามส่ง Discord Client Secret หรือ access token ไปฝั่ง browser
- จำกัด request rate ของเส้นทาง login/callback และใช้ HTTPS ทุกครั้งในระบบจริง
