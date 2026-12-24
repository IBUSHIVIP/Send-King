'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu } = require('electron');
const path = require('node:path');
const { SendKingApp } = require('./app');
const { UpdateManager } = require('./updater');

let win = null;
let sk = null;
let quitting = false;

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

app.setAppUserModelId('com.sendking.app');

function overlayColors() {
  return {
    color: 'rgba(0,0,0,0)',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1d1d1f',
    height: 44,
  };
}

async function createMainWindow(port) {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    title: 'Send King',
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
}

function createUpdater(sk) {
  let electronUpdater = null;
  if (app.isPackaged) {
    try {
      // 打包后的应用由 electron-builder 生成 app-update.yml（指向 GitHub Releases）
      const { autoUpdater } = require('electron-updater');
      electronUpdater = autoUpdater;
    } catch {
      electronUpdater = null;
    }
  }
  return new UpdateManager({
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronUpdater,
    onChange: () => sk.push(),
  });
}

async function boot() {
  const dataDir = process.env.SK_DATA_DIR || app.getPath('userData');
  process.env.SK_VERSION = app.getVersion();
  sk = new SendKingApp({ dataDir });
  const { port } = await sk.start();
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