'use strict';

/**
 * UI 截图验收脚本（仅开发用）：
 *   node_modules\electron\dist\electron.exe scripts\capture.js
 *
 * 在同一个 Electron 进程里启动 4 台虚拟设备（A 本机 + B/C/D 圈内设备）与真实窗口，
 * 通过本地 HTTP API 驱动界面状态，用 capturePage() 把关键界面存到 docs/screenshots/。
 */

const { app, BrowserWindow, nativeTheme } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SendKingApp } = require('../src/main/app');

const OUT = path.join(__dirname, '..', 'docs', 'screenshots');
const TMP = path.join(os.tmpdir(), `sendking-capture-${Date.now()}`);
const PRELOAD = path.join(__dirname, '..', 'src', 'main', 'preload.js');

// 与可能正在运行的真实 Send King 实例隔离端口，并拉长确认窗口便于截图
process.env.SK_DISCOVERY_PORT = process.env.SK_DISCOVERY_PORT || '53401';
process.env.SK_DECISION_WINDOW_MS = '45000';
process.env.SK_INCOMING_WINDOW_MS = '45000';
// 截图使用固定的演示局域网信息，避免把真实 Wi-Fi 名称 / IP 带进文档截图
process.env.SK_NETWORK_DEMO = '1';

// 隐藏/被遮挡的窗口不会持续出帧，截图前必须让窗口真实可见并停止后台节流
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-gpu-vsync');

const util = require('node:util');
const LOG_FILE = path.join(os.tmpdir(), 'sendking-capture.log');
fs.writeFileSync(LOG_FILE, '');
const rawLog = console.log.bind(console);
const logLine = (s) => {
  try {
    fs.appendFileSync(LOG_FILE, `${s}\n`);
  } catch {
    /* ignore */
  }
};
console.log = (...a) => {
  logLine(a.map((x) => (typeof x === 'string' ? x : util.inspect(x))).join(' '));
  rawLog(...a);
};
console.error = (...a) => {
  logLine(`ERR ${a.map((x) => (x && x.stack) || String(x)).join(' ')}`);
};
process.on('uncaughtException', (err) => {
  logLine(`UNCAUGHT ${(err && err.stack) || err}`);
  app.exit(1);
});
process.on('unhandledRejection', (err) => {
  logLine(`UNHANDLED ${(err && err.stack) || err}`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 10000, interval = 80, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    let v = false;
    try {
      v = await fn();
    } catch {
      v = false;
    }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`等待超时: ${label}`);
    await sleep(interval);
  }
}

async function post(port, p, body) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new Error(`POST ${p} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}

function overlayColors() {
  return { color: 'rgba(0,0,0,0)', symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1d1d1f', height: 44 };
}

let winSeq = 0;
async function createWindow(port, width = 1180, height = 820) {
  const n = winSeq++;
  const win = new BrowserWindow({
    width,
    height,
    x: 24 + n * 26,
    y: 20 + n * 22,
    show: false,
    title: 'Send King',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#f2f2f7',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors(),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  await win.loadURL(`http://127.0.0.1:${port}/`);
  // 截图要求确定性的最终帧：把过渡/入场动画压缩为瞬间完成
  await win.webContents.insertCSS(
    '*, *::before, *::after { transition-duration: 0.001s !important; transition-delay: 0s !important; animation-duration: 0.001s !important; animation-delay: 0s !important; }'
  );
  win.showInactive();
  return win;
}

async function shot(win, name, preDelay = 0) {
  if (preDelay) await sleep(preDelay);
  const img = await win.webContents.capturePage();
  const buf = img.toPNG();
  fs.writeFileSync(path.join(OUT, name), buf);
  const size = img.getSize();
  console.log(`  saved ${name} (${size.width}x${size.height}, ${Math.round(buf.length / 1024)} KB)`);
}

async function clickIn(win, selector) {
  const ok = await win.webContents.executeJavaScript(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`
  );
  if (!ok) throw new Error(`click target not found: ${selector}`);
}

async function waitDom(win, fn, timeout = 8000, label = 'dom') {
  return waitFor(() => win.webContents.executeJavaScript(`(${fn.toString()})()`), timeout, 50, label);
}

function prepareFixtures() {
  const dir = path.join(TMP, 'fixtures');
  const photos = path.join(dir, '设计稿');
  fs.mkdirSync(photos, { recursive: true });
  const pdf = path.join(dir, '项目方案.pdf');
  fs.writeFileSync(pdf, Buffer.alloc(Math.round(2.4 * 1024 * 1024), 7));
  const xlsx = path.join(dir, '预算表.xlsx');
  fs.writeFileSync(xlsx, Buffer.alloc(356 * 1024, 3));
  const p1 = path.join(photos, '封面.jpg');
  fs.writeFileSync(p1, Buffer.alloc(1_800_000, 9));
  const p2 = path.join(photos, '细节.png');
  fs.writeFileSync(p2, Buffer.alloc(940_000, 5));
  const iso = path.join(dir, '设计素材备份.iso');
  const fd = fs.openSync(iso, 'w');
  fs.ftruncateSync(fd, 700 * 1024 * 1024); // 稀疏大文件，用于截到传输中/接收中的进度界面
  fs.closeSync(fd);
  return { dir, pdf, xlsx, photos, iso };
}

const apps = {};
const wins = {};

// 虚拟更新器：模拟启动自动检查发现 v1.6.0，驱动升级询问弹窗的各个状态截图
function createFakeUpdater(app) {
  const notes = [
    '## Send King v1.6.0',
    '',
    '一次围绕 Send-圈 信息效率的更新：圈左下角显示当前局域网信息，设备详情可点按查看，左右栏职责重新划分。',
    '',
    '### Send-圈 左下角局域网信息',
    '',
    '- 直接显示 Wi-Fi / 有线网络、IP 地址与网卡名称，不用再切到设置里查地址。',
    '',
    '### 设备信息与点按动画',
    '',
    '- 点按圈内任意设备气泡或右侧设备行，弹出设备详情：类型、实时状态、IP、端口与接收方式。',
    '- 气泡点按带按压回弹与涟漪反馈，键盘 Enter / Esc 同样可用。',
    '',
    '### 左右栏重新分工',
    '',
    '- 左侧只负责发送流程，删除重复的设备选择列表与状态胶囊。',
    '- 右侧改为「圈内设备」目录 + 最近传输，发送权状态只保留在圈顶部。',
    '',
    '### 圈内设备不再有中心',
    '',
    '- 所有设备（含本机）等权分布在圆内，不再固定本机居中。',
  ].join('\n');
  let st = {
    status: 'idle', mode: 'portable', currentVersion: '1.5.0', latestVersion: '', notes: '', releaseUrl: 'https://github.com/IBUSHIVIP/Send-King/releases', downloadUrl: '', assetName: '', size: 0, percent: 0, error: '', publishedAt: '', checkedAt: 0, platform: 'win32', arch: 'x64',
  };
  let timer = null;
  const fake = {
    getState: () => ({ ...st }),
    reset() {
      if (timer) clearInterval(timer);
      st = { ...st, status: 'idle', latestVersion: '', notes: '', assetName: '', size: 0, percent: 0, error: '', downloadUrl: '' };
      app.push();
    },
    async check() {
      st = { ...st, status: 'checking', error: '' };
      app.push();
      await sleep(120);
      st = {
        ...st, status: 'available', latestVersion: '1.6.0', notes, assetName: 'Send-King-1.6.0-win-x64.exe', size: 96900000, publishedAt: new Date().toISOString(), checkedAt: Date.now(), downloadUrl: 'https://github.com/IBUSHIVIP/Send-King/releases/tag/v1.6.0',
      };
      app.push();
      return { ...st };
    },
    async download() {
      if (st.status !== 'available') return st;
      let p = 0;
      st = { ...st, status: 'downloading', percent: p };
      app.push();
      await new Promise((resolve) => {
        timer = setInterval(() => {
          p = Math.min(100, p + 5);
          if (p >= 100) {
            clearInterval(timer);
            timer = null;
            st = { ...st, status: 'downloaded', percent: 100 };
            app.push();
            resolve();
          } else {
            st = { ...st, status: 'downloading', percent: p };
            app.push();
          }
        }, 90);
      });
      return st;
    },
    install() {
      return { restarting: true };
    },
  };
  return fake;
}

async function launch(key, name, kind, width, height) {
  const a = new SendKingApp({
    dataDir: path.join(TMP, `data-${key}`),
    saveDir: path.join(TMP, `recv-${key}`),
    name,
    kind,
  });
  await a.start();
  apps[key] = a;
  wins[key] = await createWindow(a.port, width, height);
  if (key !== 'A') {
    // 辅助设备：出现引导后跳过，避免遮挡后续截图
    await waitDom(wins[key], () => !!document.querySelector('#onboard-scrim:not([hidden])'), 12000, `${key} onboarding`);
    await clickIn(wins[key], '#onboard-scrim [data-action="onboard-skip"]');
    await waitDom(wins[key], () => !!document.querySelector('#onboard-scrim[hidden]'), 5000, `${key} onboarding closed`);
  }
  return a;
}

const st = (k) => apps[k].getState();
const holderIsA = () => st('A').token.holderId === st('A').self.id;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(TMP, { recursive: true });
  nativeTheme.themeSource = 'light';
  const fx = prepareFixtures();

  console.log('启动设备 A（单独一台）…');
  await launch('A', 'MateBook', 'laptop');
  await waitDom(wins.A, () => {
    const el = document.querySelector('#stage-status');
    const lan = document.querySelector('#lan-card .lan-title');
    return !!(el && el.textContent.trim() && lan && lan.textContent.trim());
  });
  // 首次启动的新手引导（默认第一步）
  await waitDom(wins.A, () => {
    const scrim = document.querySelector('#onboard-scrim');
    const title = document.querySelector('#onboard-title');
    return !!(scrim && !scrim.hidden && title && title.textContent);
  }, 12000, 'A onboarding visible');
  await shot(wins.A, '00-onboarding-light.png', 900);
  await clickIn(wins.A, '#onboard-scrim [data-action="onboard-skip"]');
  await waitDom(wins.A, () => !!document.querySelector('#onboard-scrim[hidden]'));
  await waitDom(wins.A, () => !!document.querySelector('#stage-empty .stage-empty-title'));
  await shot(wins.A, '01-empty-circle-light.png', 900);

  console.log('B / C / D 打开软件，自动入圈…');
  await launch('B', '小米 15', 'phone');
  await launch('C', '办公 PC', 'desktop');
  await launch('D', 'vivo X80', 'phone');
  await waitFor(() => st('A').peers.length === 3 && st('B').peers.length === 3 && st('C').peers.length === 3, 15000, 150, 'peer discovery');
  await waitDom(wins.A, () => document.querySelectorAll('#orbit .bubble-slot').length === 4);
  await shot(wins.A, '02-circle-4devices-light.png', 1400);

  console.log('点按圈内设备查看详情…');
  const cId = st('C').self.id;
  await clickIn(wins.A, `#orbit .bubble-slot[data-id="${cId}"]`);
  await waitDom(wins.A, () => {
    const pop = document.querySelector('#device-popover');
    const title = document.querySelector('#device-popover-title');
    return !!(pop && !pop.hidden && title && title.textContent === '办公 PC' && document.querySelector('.device-pop-grid dd'));
  }, 4000, 'device detail popover');
  await shot(wins.A, '03-device-detail-light.png', 500);
  await clickIn(wins.A, '#device-popover [data-action="close-device-info"]');
  await waitDom(wins.A, () => !!document.querySelector('#device-popover[hidden]'));

console.log('A 取得发送权并添加文件…');
  await post(apps.A.port, '/api/token/action', { action: 'acquire', paths: [fx.pdf, fx.xlsx, fx.iso, fx.photos] });
  await waitFor(() => holderIsA() && st('A').draft.files.length >= 4, 8000, 80, 'A preparing');
  await waitDom(wins.A, () => !!document.querySelector('#dock .draft-chip'));
  await shot(wins.A, '04-preparing-light.png', 800);

  console.log('放弃发送确认弹窗（可勾选是否每次询问）…');
  await clickIn(wins.A, '#dock [data-action="leave"]');
  await waitDom(wins.A, () => {
    const scrim = document.querySelector('#confirm-scrim');
    const title = document.querySelector('#confirm-title');
    const check = document.querySelector('#confirm-check-wrap');
    return !!(scrim && !scrim.hidden && title && title.textContent === '放弃发送？' && check && !check.hidden);
  }, 4000, 'abandon confirm dialog');
  await shot(wins.A, '23-abandon-confirm-light.png', 500);
  await clickIn(wins.A, '#confirm-cancel');
  await waitDom(wins.A, () => !!document.querySelector('#confirm-scrim[hidden]'));

  console.log('B 排队…');
  await post(apps.B.port, '/api/token/action', { action: 'acquire' });
  await waitFor(() => st('B').myToken.position === 1 && st('A').token.queue.length === 1, 6000, 80, 'B queued');
  await waitDom(wins.B, () => {
    const t = document.querySelector('#dock');
    return !!(t && t.textContent.includes('第 1 位'));
  });
  await shot(wins.B, '05-queued-light.png', 800);
  await post(apps.B.port, '/api/token/action', { action: 'leave' });
  await waitFor(() => st('A').token.queue.length === 0, 6000, 80, 'B left queue');
  await sleep(300);

  console.log('A 切换到「指定设备」…');
  await post(apps.A.port, '/api/draft/targets', { targets: [cId] });
  await waitDom(wins.A, () => !!document.querySelector('.mode-tabs[data-mode="pick"]') && !!document.querySelector('.bubble-slot.is-selectable.is-selected'));
  await shot(wins.A, '06-preparing-pick-light.png', 800);
  await post(apps.A.port, '/api/draft/targets', { targets: 'all' });
  await sleep(400);

  console.log('A 发布分享（一发多）…');
  await post(apps.A.port, '/api/send/publish', {});
  await waitFor(() => {
    const s = st('A').sending;
    return s && s.phase === 'waiting';
  }, 6000, 60, 'A waiting');
  await waitFor(() => st('B').incoming.length === 1 && st('C').incoming.length === 1 && st('D').incoming.length === 1, 6000, 60, 'incoming everywhere');
  await waitDom(wins.A, () => {
    const el = document.querySelector('#dock #send-wait-note');
    return !!(el && !el.hidden);
  });
  await shot(wins.A, '07-waiting-light.png', 900);
  await waitDom(wins.B, () => !!document.querySelector('#incoming-sheet .inc-file'));
  await shot(wins.B, '08-incoming-light.png', 700);

  console.log('B、C 接收，D 拒绝…');
  const incB = st('B').incoming[0];
  await post(apps.B.port, `/api/incoming/${incB.id}/accept`, { fileIds: incB.files.map((f) => f.fileId), trust: false });
  const incC = st('C').incoming[0];
  await post(apps.C.port, `/api/incoming/${incC.id}/accept`, { fileIds: incC.files.map((f) => f.fileId), trust: false });
  const incD = st('D').incoming[0];
  await post(apps.D.port, `/api/incoming/${incD.id}/reject`, {});

  await waitFor(() => {
    const s = st('A').sending;
    return s && s.phase === 'transferring';
  }, 8000, 20, 'A transferring');
  await waitDom(wins.A, () => {
    const el = document.querySelector('#send-meta');
    return !!(el && el.textContent.includes('/s'));
  }, 12000, 'A live speed');
  await shot(wins.A, '09-transferring-light.png');

  await waitDom(wins.B, () => {
    const el = document.querySelector('.recv-card .recv-pct');
    if (!el) return false;
    const n = parseInt(el.textContent, 10);
    return n >= 10 && n <= 90;
  }, 12000, 'B receiving mid progress');
  await shot(wins.B, '10-receiving-light.png');

  await waitFor(() => {
    const a = st('A');
    return !a.sending && a.history.some((h) => h.direction === 'sent' && h.status === 'done');
  }, 40000, 120, 'A send finished');
  console.log('  发送完成：', st('A').history[0] && st('A').history[0].detail);
  await sleep(3400); // 等发送完成的 toast 与气泡高亮自然消退，截图保持干净

  console.log('传输记录 / 设置…');
  await clickIn(wins.A, '.nav-item[data-view="history"]');
  await waitDom(wins.A, () => !!document.querySelector('#history-root .hist-row'));
  await shot(wins.A, '11-history-light.png', 700);
  // 二次确认弹窗（清空记录）
  await clickIn(wins.A, '#btn-clear-history');
  await waitDom(wins.A, () => {
    const scrim = document.querySelector('#confirm-scrim');
    return !!(scrim && !scrim.hidden && document.querySelector('#confirm-title').textContent);
  });
  await shot(wins.A, '18-confirm-dialog-light.png', 450);
  await clickIn(wins.A, '#confirm-cancel');
  await waitDom(wins.A, () => !!document.querySelector('#confirm-scrim[hidden]'));
  await clickIn(wins.A, '.nav-item[data-view="settings"]');
  await waitDom(wins.A, () => !!document.querySelector('#settings-root #set-name'));
  await shot(wins.A, '12-settings-light.png', 600);
  // v1.3.0：设置页外观分组 → 切换到「清新」主题截图，再切回「随系统」
  await clickIn(wins.A, '[data-action="set-theme"][data-theme="fresh"]');
  await waitDom(wins.A, () => document.documentElement.dataset.theme === 'fresh');
  await waitFor(() => st('A').settings.theme === 'fresh', 6000, 60, 'fresh theme persisted');
  await sleep(700);
  await shot(wins.A, '19-theme-fresh-light.png', 700);
  await clickIn(wins.A, '[data-action="set-theme"][data-theme="system"]');
  await waitDom(wins.A, () => document.documentElement.dataset.theme === 'system');
  await waitFor(() => st('A').settings.theme === 'system', 6000, 60, 'system theme restored');
  await sleep(500);
  await clickIn(wins.A, '.nav-item[data-view="circle"]');
  // 等发送完成的瞬时提示（toast / 气泡绿色高亮）自然消失，再截深色稳定态
  await sleep(3600);

  // ------------------------------------------------------- v1.4.0 升级询问弹窗
  console.log('升级询问弹窗（模拟启动自动检查发现 v1.4.0）…');
  const fakeUpdater = createFakeUpdater(apps.A);
  apps.A.setUpdater(fakeUpdater);
  await fakeUpdater.check();
  await waitDom(wins.A, () => {
    const scrim = document.querySelector('#update-scrim');
    const btn = document.querySelector('#update-primary');
    return !!(scrim && !scrim.hidden && btn && btn.textContent.includes('立即更新') && document.querySelector('#update-notes .upd-list'));
  }, 6000, 'update prompt visible');
  await shot(wins.A, '20-update-prompt-light.png', 700);
  await clickIn(wins.A, '#update-primary');
  await waitDom(wins.A, () => {
    const p = document.querySelector('#update-progress');
    const t = document.querySelector('#update-progress-text');
    if (!p || p.hidden || !t) return false;
    const n = parseInt(t.textContent, 10);
    return n >= 15 && n <= 85;
  }, 8000, 'update downloading');
  await shot(wins.A, '21-update-downloading-light.png');
  await waitDom(wins.A, () => document.querySelector('#update-primary').textContent.includes('重启并更新'), 10000, 'update downloaded');
  await clickIn(wins.A, '#update-later');
  await waitDom(wins.A, () => !!document.querySelector('#update-scrim[hidden]'));

  // ---------------------------------------------------------------- dark
  console.log('深色模式…');
  nativeTheme.themeSource = 'dark';
  for (const w of Object.values(wins)) {
    try {
      w.setBackgroundColor('#000000');
      w.setTitleBarOverlay(overlayColors());
    } catch {
      /* ignore */
    }
  }
  await sleep(900);
  await shot(wins.A, '13-circle-dark.png');

  // v1.4.0：深色主题下，设置页手动检查更新 → 同样弹出带更新说明的询问弹窗
  console.log('深色主题下手动检查更新弹窗…');
  fakeUpdater.reset();
  await sleep(300);
  await clickIn(wins.A, '.nav-item[data-view="settings"]');
  await waitDom(wins.A, () => !!document.querySelector('#settings-root [data-action="check-update"]'));
  await clickIn(wins.A, '[data-action="check-update"]');
  await waitDom(wins.A, () => {
    const scrim = document.querySelector('#update-scrim');
    const btn = document.querySelector('#update-primary');
    return !!(scrim && !scrim.hidden && btn && btn.textContent.includes('立即更新'));
  }, 6000, 'dark update prompt visible');
  await shot(wins.A, '22-update-prompt-dark.png', 600);
  await clickIn(wins.A, '#update-later');
  await waitDom(wins.A, () => !!document.querySelector('#update-scrim[hidden]'));
  await clickIn(wins.A, '.nav-item[data-view="circle"]');
  await sleep(500);

  await post(apps.A.port, '/api/token/action', { action: 'acquire', paths: [fx.pdf, fx.xlsx] });
  await waitFor(() => holderIsA() && st('A').draft.files.length === 2, 8000, 80, 'A preparing dark');
  await waitDom(wins.A, () => !!document.querySelector('#dock .draft-chip'));
  await shot(wins.A, '14-preparing-dark.png', 800);

  await post(apps.A.port, '/api/send/publish', {});
  await waitFor(() => st('B').incoming.length === 1, 6000, 60, 'B incoming dark');
  await waitDom(wins.B, () => !!document.querySelector('#incoming-sheet .inc-file'));
  await shot(wins.B, '15-incoming-dark.png', 800);
  for (const k of ['B', 'C', 'D']) {
    const inc = st(k).incoming[0];
    if (inc) await post(apps[k].port, `/api/incoming/${inc.id}/reject`, {});
  }
  await waitFor(() => !st('A').sending, 10000, 100, 'A rejected share finalized');
  await sleep(3600); // 等 toast 与红色高亮消退

  // -------------------------------------------------------------- narrow
  console.log('窄屏（< 900px）布局…');
  nativeTheme.themeSource = 'light';
  for (const w of Object.values(wins)) {
    try {
      w.setBackgroundColor('#f2f2f7');
      w.setTitleBarOverlay(overlayColors());
    } catch {
      /* ignore */
    }
  }
  wins.A.setSize(430, 860);
  await waitDom(wins.A, () => window.innerWidth <= 440 && !!document.querySelector('#top-nav') && document.querySelector('#nav-indicator').offsetWidth > 0);
  await shot(wins.A, '16-narrow-circle.png', 1100);

  wins.B.setSize(400, 860);
  await sleep(500);
  await post(apps.A.port, '/api/token/action', { action: 'acquire', paths: [fx.pdf, fx.photos] });
  await waitFor(() => holderIsA() && st('A').draft.files.length >= 3, 8000, 80, 'A preparing narrow');
  await sleep(300);
  await post(apps.A.port, '/api/send/publish', {});
  await waitFor(() => st('B').incoming.length === 1, 6000, 60, 'B incoming narrow');
  await waitDom(wins.B, () => window.innerWidth <= 420 && !!document.querySelector('#incoming-sheet .inc-file'));
  await shot(wins.B, '17-narrow-incoming.png', 1000);
  for (const k of ['B', 'C', 'D']) {
    const inc = st(k).incoming[0];
    if (inc) await post(apps[k].port, `/api/incoming/${inc.id}/reject`, {});
  }
  await waitFor(() => !st('A').sending, 10000, 100, 'A narrow share finalized');
  await sleep(3600);
  console.log('全部截图完成。');
}

app.on('window-all-closed', () => {
  /* 截图脚本自己控制退出时机 */
});

app
  .whenReady()
  .then(main)
  .then(async () => {
    for (const w of Object.values(wins)) {
      try {
        w.destroy();
      } catch {
        /* ignore */
      }
    }
    for (const a of Object.values(apps)) {
      try {
        await a.stop();
      } catch {
        /* ignore */
      }
    }
    await sleep(300);
    try {
      fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* ignore */
    }
    app.exit(0);
  })
  .catch(async (err) => {
    console.error('截图失败:', err);
    for (const w of Object.values(wins)) {
      try {
        w.destroy();
      } catch {
        /* ignore */
      }
    }
    for (const a of Object.values(apps)) {
      try {
        await a.stop();
      } catch {
        /* ignore */
      }
    }
    app.exit(1);
  });