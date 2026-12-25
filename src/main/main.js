'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu, session, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// 必须在 require('./app') 之前写入版本号：version.js 在模块首次加载时就会读取它。
// 否则自动更新重启后，子进程会继承上一版残留的 SK_VERSION 环境变量，界面显示旧版本号。
process.env.SK_VERSION = app.getVersion();

const { SendKingApp } = require('./app');
const { UpdateManager } = require('./updater');

// 界面与节点 API 只在本机回环通信；系统代理 / VPN 客户端不应拦截这些请求，
// 否则「开了梯子」时窗口打不开或设备间传文件失败。局域网点对点调用走 node:http 直连。
app.commandLine.appendSwitch('no-proxy-server');
// 轻量化：GPU 线程并入主进程，省掉一个独立 GPU 进程（任务管理器中 4 → 3 个进程）；
// 本应用只有少量 CSS 动画，不需要独立 GPU 进程的开销。
app.commandLine.appendSwitch('in-process-gpu');

let win = null;
let sk = null;
let quitting = false;

// Set the window icon explicitly (not only rely on the exe resource): after a
// portable in-place update Windows may keep showing the previous icon cached
// under the shared AppUserModelID until Explorer restarts.
const WINDOW_ICON = process.platform === 'win32'
  ? path.join(__dirname, 'icon.ico')
  : path.join(__dirname, '..', 'renderer', 'brand.png');

// Two independent instances on one machine are only allowed for tests/screenshots
// (they pass SK_DATA_DIR / SK_MULTI). Normal launches focus the existing window.
if (!process.env.SK_DATA_DIR && !process.env.SK_MULTI) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

if (process.env.SK_THEME === 'dark' || process.env.SK_THEME === 'light') {
  nativeTheme.themeSource = process.env.SK_THEME;
}

// Windows caches the taskbar button icon by AppUserModelID. Our portable build
// replaces the exe in place with the same AppID, so Explorer would keep showing
// the previous version's icon even though the new exe/window icon is correct.
// Deriving the AppID suffix from the bundled icon means: icon unchanged -> same
// AppID (taskbar pin/grouping stays stable); icon changed -> fresh AppID and a
// fresh taskbar icon without clearing the system icon cache.
function windowsAppUserModelId() {
  try {
    const revision = crypto.createHash('sha1').update(fs.readFileSync(WINDOW_ICON)).digest('hex').slice(0, 8);
    return 'com.sendking.app.' + revision;
  } catch {
    return 'com.sendking.app';
  }
}

if (process.platform === 'win32') {
  app.setAppUserModelId(windowsAppUserModelId());
}

function overlayColors() {
  return {
    color: 'rgba(0,0,0,0)',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1d1d1f',
    height: 44,
  };
}

const THEME_VALUES = new Set(['system', 'light', 'dark', 'fresh']);

/** Keep Electron's native chrome (Windows 标题栏按钮、窗口底色) in sync with the in-app theme. */
function applyNativeTheme(theme) {
  // 截图脚本用 SK_THEME 固定明暗，不让应用内设置覆盖
  if (process.env.SK_THEME === 'dark' || process.env.SK_THEME === 'light') return;
  const next = THEME_VALUES.has(theme) ? theme : 'system';
  nativeTheme.themeSource = next === 'dark' ? 'dark' : next === 'system' ? 'system' : 'light';
  if (win && !win.isDestroyed()) {
    try {
      win.setTitleBarOverlay(overlayColors());
    } catch {
      /* ignore */
    }
    try {
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#000000' : next === 'fresh' ? '#f0f7f4' : '#f2f2f7');
    } catch {
      /* ignore */
    }
  }
}

async function createMainWindow(port) {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    title: 'Send King',
    icon: WINDOW_ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#f2f2f7',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadURL(`http://127.0.0.1:${port}/`);
  win.on('closed', () => {
    win = null;
  });
  nativeTheme.on('updated', () => {
    if (!win) return;
    try {
      win.setTitleBarOverlay(overlayColors());
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#000000' : '#f2f2f7');
    } catch {
      /* ignore */
    }
  });
}

function registerIpc() {
  ipcMain.handle('dialog:pick-files', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择要发送的文件',
      buttonLabel: '发送',
      properties: ['openFile', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('dialog:pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择要发送的文件夹',
      buttonLabel: '发送',
      properties: ['openDirectory', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('dialog:pick-save-dir', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择接收文件的保存位置',
      buttonLabel: '选择',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? '' : r.filePaths[0] || '';
  });

  ipcMain.handle('shell:open-path', async (_e, p) => {
    if (typeof p !== 'string' || !p) return 'invalid';
    return shell.openPath(p);
  });

  ipcMain.handle('shell:show-in-folder', async (_e, p) => {
    if (typeof p !== 'string' || !p) return false;
    shell.showItemInFolder(p);
    return true;
  });

  ipcMain.handle('shell:open-external', async (_e, url) => {
    if (typeof url !== 'string') return false;
    // 仅允许打开本项目的 GitHub 页面，避免被任意 URL 利用
    if (!/^https:\/\/github\.com\/IBUSHIVIP\/Send-King(\/|$)/i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
  }));
  ipcMain.on('app:set-theme', (_e, theme) => applyNativeTheme(String(theme || 'system')));
}

function createUpdater(sk) {
  // Windows 免安装版由 electron-builder 的 portable 目标运行：程序被解压到临时目录执行，
  // 真实文件路径在 PORTABLE_EXECUTABLE_FILE 里。它没有 NSIS 安装通道，走自带的
  // 「下载新 exe → 退出 → 原地替换 → 重启」流程。
  const portable = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE;
  return new UpdateManager({
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    portable,
    // 更新检查与下载走 Chromium 网络栈，才能信任系统证书库里的加速器 / 代理根证书
    netFetch: (url, init) => net.fetch(url, init),
    onQuit: () => {
      try {
        if (sk) sk.stop();
      } catch {
        /* ignore */
      }
      setTimeout(() => app.exit(0), 120);
    },
    onChange: () => sk.push(),
  });
}

async function boot() {
  try {
    // 强制 Chromium 直连，忽略系统 / 环境变量代理
    await session.defaultSession.setProxy({ mode: 'direct' });
  } catch {
    /* ignore */
  }
  const dataDir = process.env.SK_DATA_DIR || app.getPath('userData');
  process.env.SK_VERSION = app.getVersion();
  sk = new SendKingApp({ dataDir, desktopDir: app.getPath('desktop') });
  const { port } = await sk.start();
  applyNativeTheme(sk.store.get().theme);
  const updater = sk.setUpdater(createUpdater(sk));
  registerIpc();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  await createMainWindow(port);

  // 打包版启动后静默检查一次更新；发现新版本时提示到「设置」里更新
  if (app.isPackaged) {
    setTimeout(async () => {
      try {
        const before = updater.getState().status;
        const st = await updater.check();
        if (before !== 'available' && st && st.status === 'available' && st.latestVersion) {
          sk.notify('info', `发现新版本 ${st.latestVersion}，可在「设置」中更新`);
        }
      } catch {
        /* 静默失败，不打扰用户 */
      }
    }, 4000);
  }
}

app.whenReady().then(boot).catch((err) => {
  dialog.showErrorBox('Send King 启动失败', String((err && err.stack) || err));
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && sk) {
    createMainWindow(sk.port).catch(() => {});
  }
});

app.on('window-all-closed', async () => {
  if (process.platform === 'darwin') return;
  if (quitting) return;
  quitting = true;
  try {
    if (sk) await sk.stop();
  } catch {
    /* ignore */
  }
  app.quit();
});