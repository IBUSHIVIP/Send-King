'use strict';

/**
 * 安装版（Windows NSIS 安装包）的数据布局与旧版便携版清理。
 *
 * 所有需要持久化的内容都放在 <安装目录>\data 下：
 *   data\settings.json / history.json  —— 设备设置与传输记录
 *   data\session                       —— Chromium 缓存 / Local Storage / IndexedDB 等
 *   data\logs / data\crashDumps        —— 日志与崩溃转储
 *   data\temp                          —— 应用运行期产生的临时文件
 *   data\updates                       —— 应用内更新下载的安装包
 * 首次启动时会把旧便携版留在 %APPDATA%\Send King 里的 settings.json / history.json 迁移过来，
 * 并清理旧便携版缓存（%LOCALAPPDATA%\SendKing、%TEMP%\send-king-update 等）。
 */

const fs = require('node:fs');
const path = require('node:path');

function installedDataLayout(installDir) {
  const root = path.resolve(installDir);
  const dataDir = path.join(root, 'data');
  return {
    installDir: root,
    dataDir,
    sessionDir: path.join(dataDir, 'session'),
    logsDir: path.join(dataDir, 'logs'),
    crashDumpsDir: path.join(dataDir, 'crashDumps'),
    tempDir: path.join(dataDir, 'temp'),
    updatesDir: path.join(dataDir, 'updates'),
  };
}

function layoutDirs(layout) {
  return [layout.dataDir, layout.sessionDir, layout.logsDir, layout.crashDumpsDir, layout.tempDir, layout.updatesDir];
}

function ensureInstalledDirs(layout) {
  for (const dir of layoutDirs(layout)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function legacyLocations(env = process.env, platform = process.platform) {
  if (platform !== 'win32') {
    return { appDataDirs: [], oldUpdateDirs: [], oldPortableCaches: [], oldUpdaterCacheDirs: [] };
  }
  const appData = env.APPDATA || '';
  const localAppData = env.LOCALAPPDATA || '';
  const updateDirs = new Set();
  for (const base of [env.TEMP, env.TMP]) {
    if (base) updateDirs.add(path.join(base, 'send-king-update'));
  }
  return {
    appDataDirs: appData ? [path.join(appData, 'Send King'), path.join(appData, 'send-king')] : [],
    oldUpdateDirs: [...updateDirs],
    oldPortableCaches: localAppData ? [path.join(localAppData, 'SendKing')] : [],
    oldUpdaterCacheDirs: localAppData ? [path.join(localAppData, 'send-king-updater')] : [],
  };
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function migrateLegacyData(layout, legacy) {
  ensureInstalledDirs(layout);
  const targetSettings = path.join(layout.dataDir, 'settings.json');
  if (fs.existsSync(targetSettings)) return { migrated: false, from: '' };
  for (const dir of legacy.appDataDirs || []) {
    if (!dir) continue;
    const srcSettings = path.join(dir, 'settings.json');
    const srcHistory = path.join(dir, 'history.json');
    if (!fs.existsSync(srcSettings) && !fs.existsSync(srcHistory)) continue;
    if (fs.existsSync(srcSettings)) fs.copyFileSync(srcSettings, targetSettings);
    if (fs.existsSync(srcHistory)) fs.copyFileSync(srcHistory, path.join(layout.dataDir, 'history.json'));
    return { migrated: true, from: dir };
  }
  return { migrated: false, from: '' };
}

function removeDirIfSafe(dir, layout) {
  if (!dir) return false;
  try {
    if (!fs.existsSync(dir)) return false;
    if (isInside(dir, layout.installDir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function cleanupUpdateDir(updatesDir) {
  let removed = 0;
  try {
    if (!fs.existsSync(updatesDir)) return 0;
    for (const name of fs.readdirSync(updatesDir)) {
      const p = path.join(updatesDir, name);
      try {
        if (fs.statSync(p).isDirectory()) fs.rmSync(p, { recursive: true, force: true });
        else fs.rmSync(p, { force: true });
        removed++;
      } catch {
        /* 仍被占用的文件留给下次启动清理 */
      }
    }
  } catch {
    /* ignore */
  }
  return removed;
}

function cleanupTempDir(tempDir) {
  return cleanupUpdateDir(tempDir);
}

function cleanupLegacyLocations(layout, legacy) {
  const removed = [];
  for (const dir of legacy.appDataDirs || []) {
    if (removeDirIfSafe(dir, layout)) removed.push(dir);
  }
  for (const dir of legacy.oldPortableCaches || []) {
    if (removeDirIfSafe(dir, layout)) removed.push(dir);
  }
  for (const dir of legacy.oldUpdaterCacheDirs || []) {
    if (removeDirIfSafe(dir, layout)) removed.push(dir);
  }
  for (const dir of legacy.oldUpdateDirs || []) {
    if (removeDirIfSafe(dir, layout)) removed.push(dir);
  }
  return removed;
}

/** 主进程首次启动时调用：建目录 → 迁移设置/历史 → 清理旧缓存与上次更新安装包。 */
function finalizeInstalledLayout(layout, legacy = legacyLocations()) {
  ensureInstalledDirs(layout);
  const migration = migrateLegacyData(layout, legacy);
  cleanupUpdateDir(layout.updatesDir);
  cleanupTempDir(layout.tempDir);
  const removed = cleanupLegacyLocations(layout, legacy);
  return { migration, removed };
}

module.exports = {
  installedDataLayout,
  ensureInstalledDirs,
  legacyLocations,
  migrateLegacyData,
  cleanupUpdateDir,
  cleanupTempDir,
  cleanupLegacyLocations,
  finalizeInstalledLayout,
};