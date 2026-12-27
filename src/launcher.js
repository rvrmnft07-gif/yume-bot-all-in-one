import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { getBotProfile } from './botProfiles.js';

const botEntry = fileURLToPath(new URL('./index.js', import.meta.url));
const isMain = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url),
);

let botProcess = null;
let isLoadingStart = false;
let restarting = false;
let exiting = false;
let commandBuffer = '';
let pipeBuffer = '';
let restartTimer = null;
let botStartedAt = 0;

/**
 * Format an ASCII/Unicode progress bar for terminal output.
 */
export function formatLoadingBar(percent, width = 20) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const filled = Math.round((clamped / 100) * width);
  const bar = '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
  return `[${bar}] ${String(clamped).padStart(3, ' ')}%`;
}

/**
 * Parse interactive terminal input into normalized launcher actions.
 */
export function parseLauncherCommand(rawLine) {
  const clean = String(rawLine || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  if (!clean) return null;

  if (clean === 'on' || clean === 'start' || clean === 'control+s' || clean === 'ctrl+s') {
    return 'start';
  }
  if (clean === 'off' || clean === 'stop') {
    return 'stop';
  }
  if (clean === 'restart' || clean === 're' || clean === 'control+r' || clean === 'ctrl+r') {
    return 'restart';
  }
  if (clean === 'status' || clean === 'st') {
    return 'status';
  }
  if (clean === 'help' || clean === '?') {
    return 'help';
  }
  if (clean === 'exit' || clean === 'quit' || clean === 'control+c' || clean === 'ctrl+c') {
    return 'exit';
  }
  return 'unknown';
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run staged startup preflight checks with progress callbacks before booting Discord client.
 */
export async function runStartupLoadingSequence({
  onProgress = null,
  stepDelayMs = 260,
  checkToken = true,
  env = process.env,
  cwd = process.cwd(),
  entryPath = botEntry,
} = {}) {
  const dataDir = env.YUME_DATA_DIR
    ? path.resolve(env.YUME_DATA_DIR)
    : path.resolve(cwd, 'data');

  const steps = [
    {
      percent: 15,
      label: 'ตรวจสอบไฟล์ตั้งค่า .env และ DISCORD_TOKEN',
      verify: () => {
        if (checkToken && !String(env.DISCORD_TOKEN || '').trim()) {
          return 'ไม่พบ DISCORD_TOKEN ในไฟล์ .env กรุณาใส่โทเคนก่อนสั่งเปิดบอท';
        }
        return null;
      },
    },
    {
      percent: 40,
      label: 'เตรียมโฟลเดอร์ข้อมูลและฐานข้อมูล SQLite (yume.db)',
      verify: () => {
        fs.mkdirSync(dataDir, { recursive: true });
        return null;
      },
    },
    {
      percent: 65,
      label: 'ตรวจสอบไฟล์หลักและโมดูล Yume Network',
      verify: () => {
        if (!fs.existsSync(entryPath)) {
          return `ไม่พบไฟล์บอทหลัก: ${entryPath}`;
        }
        return null;
      },
    },
    {
      percent: 90,
      label: `เตรียม Web Dashboard (Port ${env.DASHBOARD_PORT || getBotProfile(env.BOT_PROFILE).defaultPort}) และระบบป้องกัน`,
      verify: () => null,
    },
    {
      percent: 100,
      label: 'โหลดเสร็จสมบูรณ์ — กำลังเริ่มรันบอท!',
      verify: () => null,
    },
  ];

  for (const step of steps) {
    const errText = step.verify();
    if (errText) {
      return { ok: false, error: errText, failedAtPercent: step.percent };
    }
    if (typeof onProgress === 'function') {
      onProgress({
        percent: step.percent,
        label: step.label,
        bar: formatLoadingBar(step.percent),
      });
    }
    if (stepDelayMs > 0) {
      await wait(stepDelayMs);
    }
  }

  return { ok: true, completedPercent: 100, dataDir };
}

function showPrompt() {
  if (exiting || isLoadingStart) return;
  if (process.stdout.isTTY) {
    process.stdout.write('\nyume> ');
  }
}

function renderProgressLine({ percent, label, bar }) {
  const line = `⏳ ${bar} • ${label}`;
  if (process.stdout.isTTY) {
    process.stdout.write(`\r\x1b[2K${line}`);
    if (percent >= 100) process.stdout.write('\n');
  } else {
    console.log(line);
  }
}

function spawnBotProcess() {
  if (botProcess) {
    console.log('🟢 บอทกำลังทำงานอยู่แล้ว');
    showPrompt();
    return;
  }

  const forwardedArgs = process.argv.slice(2).filter((arg) => arg !== '--auto');
  console.log('🚀 กำลังเริ่มโปรเซส Yume Network...');
  const child = spawn(process.execPath, [...process.execArgv, botEntry, ...forwardedArgs], {
    cwd: process.cwd(),
    env: { ...process.env, YUME_SUPERVISED: '1' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: false,
  });
  botProcess = child;
  botStartedAt = Date.now();

  child.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'master_env_sync') {
      process.env.DISCORD_TOKEN = String(msg.discordToken || '');
    } else if (msg.type === 'request_restart' && child === botProcess) {
      stopBot(true);
    }
  });

  child.once('error', (error) => {
    if (botProcess === child) {
      botProcess = null;
      botStartedAt = 0;
    }
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    console.error(`❌ เปิดบอทไม่สำเร็จ: ${error.message}`);
    if (restarting) {
      restarting = false;
      console.log('🔄 เริ่มบอทใหม่หลังโปรเซสเดิมเปิดไม่สำเร็จ...');
      void startBot();
    } else {
      showPrompt();
    }
  });

  child.once('exit', (code, signal) => {
    if (botProcess === child) {
      botProcess = null;
      botStartedAt = 0;
    }
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    if (restarting) {
      restarting = false;
      console.log('🔄 กำลังโหลดเพื่อเปิดบอทใหม่...');
      void startBot();
      return;
    }
    console.log(`⏹️ บอทหยุดทำงาน (code ${code ?? '—'}${signal ? `, ${signal}` : ''})`);
    if (exiting) process.exit(0);
    console.log('พิมพ์ "on" แล้วกด Enter (หรือ Ctrl+S) เพื่อเริ่มบอทอีกครั้ง • พิมพ์ "exit" เพื่อปิด');
    showPrompt();
  });
}

async function startBot() {
  if (botProcess) {
    console.log('🟢 บอทกำลังทำงานอยู่แล้ว');
    showPrompt();
    return;
  }
  if (isLoadingStart) {
    console.log('⏳ กำลังโหลดเริ่มบอทอยู่ กรุณารอสักครู่...');
    return;
  }

  isLoadingStart = true;
  if (process.stdout.isTTY) process.stdout.write('\n');
  const requireTokenAtBoot = Boolean(process.env.BOT_PROFILE && process.env.BOT_PROFILE !== 'full');
  const result = await runStartupLoadingSequence({
    onProgress: renderProgressLine,
    stepDelayMs: 280,
    checkToken: requireTokenAtBoot,
  });
  isLoadingStart = false;

  if (!result.ok) {
    console.error(`\n❌ ${result.error}`);
    showPrompt();
    return;
  }
  spawnBotProcess();
}

function stopBot(restartAfterStop = false, exitAfterStop = false) {
  if (exitAfterStop) exiting = true;

  if (restartAfterStop && (restarting || isLoadingStart)) {
    console.log('🔄 กำลังรีสตาร์ตหรือโหลดอยู่ รอสักครู่');
    return;
  }
  if (!botProcess) {
    if (restartAfterStop) {
      void startBot();
    } else if (exiting) {
      console.log('👋 ปิดตัวควบคุมบอทแล้ว');
      process.exit(0);
    } else {
      console.log('⚪ บอทยังไม่ได้เปิดอยู่ • พิมพ์ "on" แล้วกด Enter เพื่อเริ่มรันบอท');
      showPrompt();
    }
    return;
  }

  restarting = restartAfterStop;
  console.log(restartAfterStop
    ? '🔄 กำลังปิดบอทอย่างปลอดภัยเพื่อเริ่มใหม่...'
    : '⏹️ กำลังหยุดบอทอย่างปลอดภัย...');

  const child = botProcess;
  try {
    child.send({ type: 'shutdown' }, (error) => {
      if (error && child === botProcess) {
        console.warn(`⚠️ ส่งคำสั่งปิดบอทไม่สำเร็จ (${error.code || error.message}); กำลังปิดโปรเซส`);
        child.kill();
      }
    });
  } catch {
    child.kill();
  }

  restartTimer = setTimeout(() => {
    if (child !== botProcess || child.exitCode !== null) return;
    console.warn('⚠️ บอทปิดช้าเกินไป กำลังบังคับปิดโปรเซสเดิม');
    child.kill();
  }, 10_000);
  restartTimer.unref?.();
}

function printStatus() {
  if (isLoadingStart) {
    console.log('⏳ สถานะ: กำลังโหลดระบบเพื่อเตรียมเปิดบอท...');
  } else if (botProcess) {
    const secs = Math.max(0, Math.floor((Date.now() - botStartedAt) / 1000));
    console.log(`🟢 สถานะบอทหลัก: RUNNING (PID ${botProcess.pid} • ทำงานมาแล้ว ${secs} วินาที)`);
  } else {
    console.log('⚪ สถานะบอทหลัก: STANDBY (รอคำสั่ง "on" เพื่อเริ่มรันบอท)');
  }
  showPrompt();
}

function printHelp() {
  console.log('\n📋 คำสั่งควบคุมในเทอร์มินอล Yume Network (Single All-in-One Bot):');
  console.log('  on / start   : แสดงแถบ Loading แล้วเริ่มรันบอทหลัก (.env)');
  console.log('  off / stop   : หยุดบอทหลักอย่างปลอดภัย');
  console.log('  restart / re : ปิดบอทหลักแล้วโหลดเปิดใหม่');
  console.log('  status / st  : ตรวจสอบสถานะการทำงานปัจจุบัน');
  console.log('  exit / quit  : ปิดบอทและปิดหน้าต่างควบคุม (หรือ Ctrl+C)');
  console.log('  คีย์ลัด       : Ctrl+S เริ่ม • Ctrl+R รีสตาร์ต • Ctrl+C หยุด/ออก\n');
  showPrompt();
}

function performControl(action) {
  if (action === 'start') {
    void startBot();
    return;
  }
  if (action === 'restart') {
    console.log('🔁 ได้รับคำสั่งรีสตาร์ต');
    stopBot(true, false);
    return;
  }
  if (action === 'stop') {
    stopBot(false, false);
    return;
  }
  if (action === 'status') {
    printStatus();
    return;
  }
  if (action === 'help') {
    printHelp();
    return;
  }
  if (action === 'exit') {
    stopBot(false, true);
    return;
  }
}

function handleLineInput(line) {
  const action = parseLauncherCommand(line);
  if (!action) {
    showPrompt();
    return;
  }
  if (action === 'unknown') {
    console.log(`❓ ไม่รู้จักคำสั่ง "${String(line).trim()}" — พิมพ์ "on" เพื่อเริ่มรันบอท หรือ "help" เพื่อดูคำสั่งทั้งหมด`);
    showPrompt();
    return;
  }
  performControl(action);
}

function resetTerminalMode() {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') return;
  try {
    process.stdin.setRawMode(false);
  } catch {
    // Ignore terminal cleanup errors during process exit.
  }
}

if (isMain) {
  process.once('exit', resetTerminalMode);
  process.on('SIGTERM', () => {
    stopBot(false, true);
  });

  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', (key) => {
        for (const byte of key) {
          if (byte === 3) {
            process.stdout.write('\n');
            performControl(botProcess ? 'stop' : 'exit');
            commandBuffer = '';
            return;
          }
          if (byte === 18) {
            process.stdout.write('\n');
            performControl('restart');
            commandBuffer = '';
            return;
          }
          if (byte === 19) {
            process.stdout.write('\n');
            performControl('start');
            commandBuffer = '';
            return;
          }
          if (byte === 13 || byte === 10) {
            process.stdout.write('\n');
            const typed = commandBuffer;
            commandBuffer = '';
            handleLineInput(typed);
          } else if (byte === 8 || byte === 127) {
            if (commandBuffer.length > 0) {
              commandBuffer = commandBuffer.slice(0, -1);
              process.stdout.write('\b \b');
            }
          } else if (byte >= 32 && byte <= 126 && commandBuffer.length < 40) {
            const ch = String.fromCharCode(byte);
            commandBuffer += ch;
            process.stdout.write(ch);
          }
        }
      });
    } catch (error) {
      console.warn(`[LAUNCHER_KEYBOARD] ${error.message}`);
    }
  } else {
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    process.stdin.on('data', (chunk) => {
      pipeBuffer += String(chunk || '');
      const parts = pipeBuffer.split(/\r?\n/);
      pipeBuffer = parts.pop() || '';
      for (const line of parts) {
        if (line.trim()) handleLineInput(line);
      }
    });
    process.stdin.on('end', () => {
      if (pipeBuffer.trim()) {
        const last = pipeBuffer;
        pipeBuffer = '';
        handleLineInput(last);
      }
    });
  }

  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║       ❄️  Yume Network Bot Terminal Launcher v2.5          ║');
  console.log('╠════════════════════════════════════════════════════════════╣');
  console.log('║  พิมพ์ "on" แล้วกด Enter เพื่อโหลดและเริ่มรันบอท           ║');
  console.log('║  คำสั่งอื่น: off • restart • status • help • exit          ║');
  console.log('╚════════════════════════════════════════════════════════════╝');

  const autoStart = process.argv.includes('--auto') || process.env.YUME_AUTO_START === '1';
 startBot().then(() => {
    if (autoStart) {
      console.log('🔹 เปิดใช้งานโหมด Auto Start: บอทจะเริ่มทำงานทันทีหลังโหลดเสร็จ');
    }
  });
}
