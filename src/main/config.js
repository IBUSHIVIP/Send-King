'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { newId, readJson, writeJsonAtomic } = require('./util');

function defaultDeviceName() {
  const host = (os.hostname() || '').trim();
  return host || '我的设备';
}

function defaultSaveDir() {
  return path.join(os.homedir(), 'Downloads', 'Send King');
}

function detectKind() {
  if (process.env.SK_KIND) return process.env.SK_KIND;
  return 'laptop';
}

/** Persistent settings + transfer history for one device. */
class Store {
  constructor(dataDir, opts = {}) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.historyPath = path.join(dataDir, 'history.json');

    const defaults = {
      deviceId: newId(),
      deviceName: opts.name || process.env.SK_NAME || defaultDeviceName(),
      kind: opts.kind || detectKind(),
      saveDir: opts.saveDir || process.env.SK_SAVE_DIR || defaultSaveDir(),
      stealth: false,
      autoAcceptTrusted: false,
      trusted: [],
    };

    const saved = readJson(this.settingsPath, null);
    this.settings = { ...defaults, ...(saved && typeof saved === 'object' ? saved : {}) };
    if (opts.name) this.settings.deviceName = opts.name;
    if (opts.kind) this.settings.kind = opts.kind;
    if (!Array.isArray(this.settings.trusted)) this.settings.trusted = [];
    this._save();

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

module.exports = { Store, defaultSaveDir };