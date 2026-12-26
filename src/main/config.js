'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { newId, readJson, writeJsonAtomic, cleanDeviceName, isGenericDeviceName, nativeDeviceName } = require('./util');

function defaultDeviceName() {
  const host = cleanDeviceName((os.hostname() || '').trim().replace(/\.local$/i, ''));
  if (host && !isGenericDeviceName(host)) return host;
  const platform = process.platform;
  if (platform === 'android') return 'Android 手机';
  if (platform === 'ios') return 'iPhone';
  if (platform === 'darwin') return 'Mac';
  if (platform === 'win32') return 'Windows 电脑';
  return '这台设备';
}

/**
 * 默认接收目录：系统桌面（不再落进 Downloads 子文件夹）。
 * Electron 会传入 app.getPath('desktop')，可正确处理 OneDrive / 中文桌面等重定向；
 * 无界面运行时按常见桌面位置探测。
 */
function defaultSaveDir(desktopDir) {
  if (desktopDir) return path.resolve(desktopDir);
  const home = os.homedir();
  const candidates = [];
  if (process.env.OneDrive) candidates.push(path.join(process.env.OneDrive, 'Desktop'));
  if (process.env.OneDriveConsumer) candidates.push(path.join(process.env.OneDriveConsumer, 'Desktop'));
  candidates.push(path.join(home, 'Desktop'), path.join(home, 'OneDrive', 'Desktop'), path.join(home, '桌面'));
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
    } catch {
      /* try next */
    }
  }
  return path.join(home, 'Desktop');
}

/** v1.1 及更早版本写进 settings.json 的旧默认目录，升级后自动迁移到桌面。 */
function legacySaveDir() {
  return path.join(os.homedir(), 'Downloads', 'Send King');
}

function detectKind() {
  if (process.env.SK_KIND) return process.env.SK_KIND;
  return 'laptop';
}

/** 主题预设：随系统 / 明亮 / 黑暗 / 清新（与渲染层 data-theme 取值一致）。 */
const THEMES = ['system', 'light', 'dark', 'fresh'];

/** Persistent settings + transfer history for one device. */
class Store {
  constructor(dataDir, opts = {}) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.historyPath = path.join(dataDir, 'history.json');

    const detectedName = cleanDeviceName(nativeDeviceName());
    const defaults = {
      deviceId: newId(),
      deviceName: opts.name || process.env.SK_NAME || detectedName || defaultDeviceName(),
      kind: opts.kind || detectKind(),
      saveDir: opts.saveDir || process.env.SK_SAVE_DIR || defaultSaveDir(opts.desktopDir),
      stealth: false,
      autoAcceptTrusted: false,
      confirmAbandon: true,
      theme: 'system',
      onboardingSeen: false,
      trusted: [],
    };

    const saved = readJson(this.settingsPath, null);
    const savedObj = saved && typeof saved === 'object' ? saved : null;
    let dirty = !savedObj; // 仅在首次启动或迁移旧设置时写盘，避免每次启动都同步写 settings.json
    this.settings = { ...defaults, ...(savedObj || {}) };
    // 旧版 Android 首次启动写入的“我的手机”/“我的设备”等占位名，升级后自动替换成系统真实设备名；
    // 用户手动改过的名字（不是占位名）保持不变。
    if (savedObj && !opts.name && !process.env.SK_NAME) {
      const savedName = cleanDeviceName(savedObj.deviceName);
      if (savedName && isGenericDeviceName(savedName) && defaults.deviceName && savedName.toLowerCase() !== defaults.deviceName.toLowerCase()) {
        this.settings.deviceName = defaults.deviceName;
        dirty = true;
      }
    }
    if (opts.name) this.settings.deviceName = opts.name;
    if (opts.kind) this.settings.kind = opts.kind;
    if (!opts.saveDir && !process.env.SK_SAVE_DIR && savedObj && typeof savedObj.saveDir === 'string') {
      try {
        if (path.resolve(savedObj.saveDir) === legacySaveDir()) {
          this.settings.saveDir = defaults.saveDir;
          dirty = true;
        }
      } catch {
        /* keep saved */
      }
    }
    if (!Array.isArray(this.settings.trusted)) {
      this.settings.trusted = [];
      dirty = true;
    }
    if (dirty) this._save();

    const history = readJson(this.historyPath, []);
    this.history = Array.isArray(history) ? history : [];
  }

  _save() {
    writeJsonAtomic(this.settingsPath, this.settings);
  }

  get() {
    return this.settings;
  }

  update(patch = {}) {
    const s = this.settings;
    if (typeof patch.deviceName === 'string') {
      const name = patch.deviceName.trim().slice(0, 32);
      if (name) s.deviceName = name;
    }
    if (typeof patch.saveDir === 'string' && patch.saveDir.trim()) {
      s.saveDir = path.resolve(patch.saveDir.trim());
    }
    if (typeof patch.stealth === 'boolean') s.stealth = patch.stealth;
    if (typeof patch.autoAcceptTrusted === 'boolean') s.autoAcceptTrusted = patch.autoAcceptTrusted;
    if (typeof patch.confirmAbandon === 'boolean') s.confirmAbandon = patch.confirmAbandon;
    if (typeof patch.theme === 'string' && THEMES.includes(patch.theme)) s.theme = patch.theme;
    if (typeof patch.onboardingSeen === 'boolean') s.onboardingSeen = patch.onboardingSeen;
    this._save();
    return s;
  }

  isTrusted(deviceId) {
    return this.settings.trusted.some((t) => t.id === deviceId);
  }

  addTrusted(deviceId, name) {
    if (!deviceId || this.isTrusted(deviceId)) return;
    this.settings.trusted.push({ id: deviceId, name: name || '设备', addedAt: Date.now() });
    this._save();
  }

  removeTrusted(deviceId) {
    this.settings.trusted = this.settings.trusted.filter((t) => t.id !== deviceId);
    this._save();
  }

  addHistory(record) {
    this.history.unshift({ id: newId(), ts: Date.now(), ...record });
    if (this.history.length > 200) this.history.length = 200;
    writeJsonAtomic(this.historyPath, this.history);
  }

  clearHistory() {
    this.history = [];
    writeJsonAtomic(this.historyPath, this.history);
  }
}

module.exports = { Store, THEMES, defaultSaveDir, legacySaveDir };