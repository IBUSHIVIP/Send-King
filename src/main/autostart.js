'use strict';

/**
 * Windows 开机自启动（HKCU\Software\Microsoft\Windows\CurrentVersion\Run）。
 * 与 NSIS 安装向导使用同一个注册表值名 SendKing，安装向导与软件内开关互相同步。
 * 通过系统自带 reg.exe 操作，不引入任何第三方依赖，也不弹出命令行窗口。
 */

const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'SendKing';

function buildQueryArgs() {
  return ['query', RUN_KEY, '/v', VALUE_NAME];
}

function buildEnableArgs(exePath) {
  return ['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', `"${exePath}"`, '/f'];
}

function buildDisableArgs() {
  return ['delete', RUN_KEY, '/v', VALUE_NAME, '/f'];
}

function parseRunValue(stdout) {
  const text = String(stdout || '');
  const re = new RegExp(`^\\s*${VALUE_NAME}\\s+REG_SZ\\s+(.+?)\\s*$`, 'im');
  const m = text.match(re);
  if (!m) return '';
  return m[1].replace(/^"(.*)"$/, '$1');
}

function normalizePath(p) {
  return path.resolve(String(p || '').trim()).toLowerCase();
}

class AutostartManager {
  constructor(options = {}) {
    const env = options.env || process.env;
    this.platform = options.platform || process.platform;
    this.exePath = options.exePath || process.execPath;
    this.execFile = options.execFile || execFileSync;
    this.regExe = options.regExe || (env.SystemRoot ? path.join(env.SystemRoot, 'System32', 'reg.exe') : 'reg.exe');
  }

  get available() {
    return this.platform === 'win32' && !!this.exePath;
  }

  _run(args) {
    return this.execFile(this.regExe, args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  }

  getRegisteredPath() {
    if (!this.available) return '';
    try {
      return parseRunValue(this._run(buildQueryArgs()));
    } catch {
      return '';
    }
  }

  isEnabled() {
    return !!this.getRegisteredPath();
  }

  setEnabled(enabled) {
    if (!this.available) return { ok: false, enabled: false, error: '当前环境不支持开机自启动' };
    try {
      if (enabled) {
        this._run(buildEnableArgs(this.exePath));
        if (!this.isEnabled()) return { ok: false, enabled: false, error: '写入开机自启动项失败' };
        return { ok: true, enabled: true };
      }
      try {
        this._run(buildDisableArgs());
      } catch {
        if (this.isEnabled()) return { ok: false, enabled: true, error: '移除开机自启动项失败' };
      }
      return { ok: true, enabled: this.isEnabled() };
    } catch (err) {
      const message = err && err.code === 'ETIMEDOUT' ? '操作系统响应超时' : '写入系统启动项失败';
      return { ok: false, enabled: this.isEnabled(), error: message };
    }
  }
}

module.exports = {
  RUN_KEY,
  VALUE_NAME,
  buildQueryArgs,
  buildEnableArgs,
  buildDisableArgs,
  parseRunValue,
  normalizePath,
  AutostartManager,
};