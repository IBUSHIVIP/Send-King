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
const { AutostartManager } = require('./autostart');
const locations = require('./locations');

// 安装版（NSIS 安装到本地硬盘）与免安装便携版的区分：便携版由 electron-builder 的
// portable 目标运行，注入 PORTABLE_EXECUTABLE_FILE；安装版（以及开发模式）没有该变量。
const IS_INSTALLED_BUILD = app.isPackaged && process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE;
const HAS_CUSTOM_DATA_DIR = !!process.env.SK_DATA_DIR;

// 安装版的全部数据、缓存、日志、临时文件与更新安装包都放在 <安装目录>\data 下。
// 必须在 requestSingleInstanceLock 与 app ready 之前完成路径重定向：单实例锁、Chromium
// 的 sessionData / 缓存目录都以 userData / sessionData 为准。
let installedLayout = null;
let installedLegacy = null;
if (IS_INSTALLED_BUILD && !HAS_CUSTOM_DATA_DIR) {
  installedLegacy = locations.legacyLocations(process.env);
  installedLayout = locations.installedDataLayout(path.dirname(process.execPath));
  locations.ensureInstalledDirs(installedLayout);
  app.setPath('userData', installedLayout.dataDir);
  app.setPath('sessionData', installedLayout.sessionDir);
  app.setPath('logs', installedLayout.logsDir);
  app.setPath('crashDumps', installedLayout.crashDumpsDir);
  app.setPath('temp', installedLayout.tempDir);
  process.env.SK_DATA_DIR = installedLayout.dataDir;
  process.env.SK_UPDATE_DIR = installedLayout.updatesDir;
  process.env.TEMP = installedLayout.tempDir;
  process.env.TMP = installedLayout.tempDir;
}

// 界面与节点 API 只在本机回环通信；系统代理 / VPN 客户端不应拦截这些请求，
// 否则「开了梯子」时窗口打不开或设备间传文件失败。局域网点对点调用走 node:http 直连。
app.commandLine.appendSwitch('no-proxy-server');
// 注意：不要启用 --in-process-gpu。v1.3.0 曾用它把进程从 4 个减到 3 个，但在 Windows
// 真机桌面上会导致 Chromium 合成异常：页面 DOM 正常、离屏截图正常，实际窗口却整片白屏。
// 原生 GPU 进程是 Electron 多进程架构的正常组成，稳定性优先。

let win = null;
let sk = null;
let quitting = false;
let focusRequested = false;

// 设置 SK_BOOT_TIMING=1 时把各启动阶段耗时写入临时目录，便于排查启动慢的问题（默认不产生任何开销）。
const bootStartedAt = Date.now();
function bootMark(label) {
  if (!process.env.SK_BOOT_TIMING) return;
  try {
    fs.appendFileSync(path.join(app.getPath('temp'), 'sendking-boot.log'), `${Date.now() - bootStartedAt}ms ${label}\n`);
  } catch {
    /* ignore */
  }
}

// 把已有的主窗口带到最前并聚焦。重复启动软件时由 second-instance 事件调用。
function focusMainWindow() {
  if (!win || win.isDestroyed()) {
    // macOS 关闭窗口但应用仍在运行时重新创建窗口；主实例还在启动中则等 ready-to-show 后聚焦
    focusRequested = true;
    if (sk && app.isReady()) {
      createMainWindow(sk.port).catch(() => {});
    }
    return;
  }
  focusRequested = false;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  if (process.platform === 'win32') {
    // 绕过 Windows 前台锁定：短暂置顶把窗口升到最前，再恢复普通层级
    win.setAlwaysOnTop(true);
    win.setAlwaysOnTop(false);
  }
  win.show();
  win.focus();
  if (process.platform !== 'darwin') {
    try {
      win.moveTop();
    } catch {
      /* ignore */
    }
  }
  if (process.platform === 'darwin') {
    try {
      app.focus({ steal: true });
    } catch {
      /* ignore */
    }
  }
}

// Set the window icon explicitly (not only rely on the exe resource): after a
// portable in-place update Windows may keep showing the previous icon cached
// under the shared AppUserModelID until Explorer restarts.
const WINDOW_ICON = process.platform === 'win32'
  ? path.join(__dirname, 'icon.ico')
  : path.join(__dirname, '..', 'renderer', 'brand.png');

// Two independent instances on one machine are only allowed for tests/screenshots
// (they pass SK_DATA_DIR / SK_MULTI). Normal launches focus the existing window.
let isPrimaryInstance = true;
if (!HAS_CUSTOM_DATA_DIR && !process.env.SK_MULTI) {
  isPrimaryInstance = app.requestSingleInstanceLock();
  if (!isPrimaryInstance) {
    // 第二个实例绝不能继续执行 boot()：不启动本地服务、不创建窗口、不写设置，
    // 直接退出；主实例会收到 second-instance 并聚焦已有窗口。
    app.quit();
  } else {
    app.on('second-instance', () => focusMainWindow());
  }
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

  win.once('ready-to-show', () => {
    win.show();
    if (focusRequested) focusMainWindow();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  bootMark('window-created');
  await win.loadURL(`http://127.0.0.1:${port}/`);
  bootMark('window-loaded');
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
  // Windows 安装版走 NSIS 静默更新：下载 Setup 到 <安装目录>\data\updates，退出后由
  // VBS 启动安装包（/S /D=当前安装目录）覆盖安装并重启；保留的便携版仍沿用原地替换逻辑。
  const portable = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE;
  const nsis = IS_INSTALLED_BUILD && !portable;
  const updateDir = installedLayout
    ? installedLayout.updatesDir
    : nsis && process.env.SK_DATA_DIR
      ? path.join(process.env.SK_DATA_DIR, 'updates')
      : '';
  return new UpdateManager({
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    portable,
    nsis,
    updateDir,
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
  bootMark('boot-start');
  // 强制 Chromium 直连，忽略系统 / 环境变量代理。与本地服务启动并行，省去串行等待。
  const proxyReady = session.defaultSession
    .setProxy({ mode: 'direct' })
    .catch(() => {
      /* ignore */
    });
  if (installedLayout) {
    try {
      locations.finalizeInstalledLayout(installedLayout, installedLegacy);
    } catch {
      /* 迁移或清理失败不应阻止软件启动 */
    }
    bootMark('installed-data-ready');
  }
  const dataDir = process.env.SK_DATA_DIR || app.getPath('userData');
  process.env.SK_VERSION = app.getVersion();
  const autostart = IS_INSTALLED_BUILD && process.platform === 'win32'
    ? new AutostartManager({ exePath: process.execPath })
    : null;
  const storage = installedLayout
    ? {
        installed: true,
        installDir: installedLayout.installDir,
        dataDir: installedLayout.dataDir,
        updatesDir: installedLayout.updatesDir,
      }
    : null;
  sk = new SendKingApp({ dataDir, desktopDir: app.getPath('desktop'), autostart, storage });
  bootMark('app-created');
  const [{ port }] = await Promise.all([sk.start(), proxyReady]);
  bootMark('server-started');
  applyNativeTheme(sk.store.get().theme);
  const updater = sk.setUpdater(createUpdater(sk));
  registerIpc();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  await createMainWindow(port);
  bootMark('window-ready');

  // 打包版启动后自动检查一次更新：结果通过 SSE 推给渲染层，发现新版本会弹出带更新说明的
  // 升级询问弹窗；检查失败保持静默，不打断使用。
  if (app.isPackaged) {
    setTimeout(async () => {
      try {
        await updater.check();
      } catch {
        /* 静默失败，不打扰用户 */
      }
    }, 1500);
  }
}

if (isPrimaryInstance) {
  app.whenReady().then(boot).catch((err) => {
    dialog.showErrorBox('Send King 启动失败', String((err && err.stack) || err));
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && sk) {
      createMainWindow(sk.port).catch(() => {});
    } else {
      focusMainWindow();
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
}