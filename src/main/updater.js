'use strict';

const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = 'IBUSHIVIP/Send-King';
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

function parseVersion(v) {
  const parts = String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.');
  return [Number(parts[0]) || 0, Number(parts[1]) || 0, Number(parts[2]) || 0];
}

function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

function normalizeNotes(notes) {
  if (!notes) return '';
  if (Array.isArray(notes)) {
    notes = notes.map((n) => (typeof n === 'string' ? n : (n && n.note) || '')).join('\n');
  }
  return String(notes).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1200);
}

/** Pick the release asset that matches this platform / arch. */
function pickAsset(assets = [], platform, arch = 'x64') {
  const list = (assets || []).filter((a) => a && a.name && a.browser_download_url);
  const find = (re, prefer) => {
    const hits = list.filter((a) => re.test(a.name));
    if (!hits.length) return null;
    if (prefer) {
      const p = hits.find((a) => prefer.test(a.name));
      if (p) return p;
    }
    return hits[0];
  };
  const isArm = /arm64|aarch64/i.test(arch || '');
  if (platform === 'win32') return find(/\.exe$/i, /Setup/i) || find(/\.msi$/i);
  if (platform === 'darwin') {
    return (
      find(/\.dmg$/i, isArm ? /arm64/i : /(x64|x86_64|intel)/i) ||
      find(/\.zip$/i, isArm ? /arm64/i : /(x64|x86_64|intel)/i)
    );
  }
  if (platform === 'linux') return find(/\.AppImage$/i);
  if (platform === 'android') return find(/\.apk$/i);
  if (platform === 'ios') return find(/\.ipa$/i);
  return null;
}

/**
 * In-app update manager.
 *
 * - mode "auto"     : Electron packaged builds, driven by electron-updater
 *                     (downloads + silent install, no uninstall needed).
 * - mode "portable" : Windows 免安装单文件版。从 GitHub Releases 下载新的
 *                     portable exe，退出后由批处理脚本原地替换旧文件并重启，
 *                     无需安装 / 卸载。
 * - mode "apk"      : Android 应用内更新。下载新版 APK 到应用私有目录，
 *                     再由界面调用系统安装程序覆盖安装，全程不跳浏览器。
 * - mode "manual"   : iOS 或任何无法应用内安装的构建。只检查 GitHub Releases
 *                     API 并把下载页交给界面。
 */
class UpdateManager {
  constructor({
    currentVersion,
    platform = process.platform,
    arch = process.arch,
    electronUpdater = null,
    portable = false,
    apk = false,
    updateDir = '',
    onQuit = null,
    repo = REPO,
    onChange = () => {},
  }) {
    this.currentVersion = String(currentVersion || '0.0.0');
    this.platform = platform;
    this.arch = arch;
    this.repo = repo;
    this.onChange = onChange;
    this.auto = electronUpdater || null;
    this.portable = !!portable && !this.auto;
    this.apk = !!apk && !this.auto && !this.portable;
    this.customUpdateDir = updateDir || '';
    this.onQuit = onQuit;
    this._downloadedFile = '';
    this._downloading = false;
    this._lastPercent = -1;
    this._lastBytes = 0;
    this.releaseUrl = `https://github.com/${repo}/releases`;
    this._release = null;
    this.state = {
      status: 'idle', // idle | checking | not-available | available | downloading | downloaded | error
      mode: this.auto ? 'auto' : this.portable ? 'portable' : this.apk ? 'apk' : 'manual',
      currentVersion: this.currentVersion,
      latestVersion: '',
      notes: '',
      releaseUrl: this.releaseUrl,
      downloadUrl: '',
      assetName: '',
      size: 0,
      percent: 0,
      error: '',
      publishedAt: '',
      checkedAt: 0,
      platform,
      arch,
    };
    if (this.auto) this._bindAuto();
  }

  getState() {
    return { ...this.state };
  }

  _patch(patch) {
    this.state = { ...this.state, ...patch };
    try {
      this.onChange(this.getState());
    } catch {
      /* ignore */
    }
  }

  _bindAuto() {
    const a = this.auto;
    try {
      a.autoDownload = false;
      a.autoInstallOnAppQuit = true;
      a.allowPrerelease = false;
    } catch {
      /* ignore */
    }
    a.on('update-available', (info) => {
      const files = Array.isArray(info && info.files) ? info.files : [];
      const size = files.reduce((n, f) => n + (Number(f.size) || 0), 0);
      this._patch({
        status: 'available',
        mode: 'auto',
        latestVersion: String((info && info.version) || ''),
        notes: normalizeNotes(info && info.releaseNotes),
        publishedAt: (info && info.releaseDate) || '',
        size,
        percent: 0,
        error: '',
        checkedAt: Date.now(),
      });
    });
    a.on('update-not-available', (info) => {
      this._patch({
        status: 'not-available',
        latestVersion: String((info && info.version) || this.currentVersion),
        percent: 0,
        error: '',
        checkedAt: Date.now(),
      });
    });
    a.on('download-progress', (p) => {
      const percent = Math.max(0, Math.min(100, Math.round(Number(p && p.percent) || 0)));
      this._patch({ status: 'downloading', percent });
    });
    a.on('update-downloaded', (info) => {
      this._patch({
        status: 'downloaded',
        percent: 100,
        latestVersion: String((info && info.version) || this.state.latestVersion),
      });
    });
    a.on('error', (err) => {
      this._onAutoError(err);
    });
  }

  async _onAutoError(err) {
    const msg = String((err && err.message) || err || '更新通道异常').replace(/\s+/g, ' ').slice(0, 200);
    const prev = this.state.status;
    if (prev === 'checking' || prev === 'idle') {
      // 自动更新通道不可用（常见于未签名的 macOS 构建）→ 退回 GitHub Releases 检查
      try {
        const rel = await this._githubRelease();
        this._applyRelease(rel, 'manual');
        return;
      } catch (e2) {
        if (e2 && e2.code === 'NO_RELEASE') {
          this._patch({ status: 'not-available', mode: 'manual', error: '', checkedAt: Date.now() });
          return;
        }
      }
    }
    this._patch({ status: 'error', mode: 'manual', error: msg, checkedAt: Date.now() });
  }

  _httpGetJson(url) {
    return new Promise((resolve, reject) => {
      const req = https.get(
        url,
        {
          headers: {
            'user-agent': 'Send-King-Updater',
            accept: 'application/vnd.github+json',
          },
          timeout: 12000,
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            this._httpGetJson(res.headers.location).then(resolve, reject);
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (res.statusCode === 404) {
              const e = new Error('尚未发布任何版本');
              e.code = 'NO_RELEASE';
              reject(e);
              return;
            }
            if (res.statusCode !== 200) {
              reject(new Error(`无法访问 GitHub Releases（HTTP ${res.statusCode}）`));
              return;
            }
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
              reject(new Error('版本信息解析失败'));
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('检查更新超时')));
      req.on('error', (e) => reject(new Error(`无法连接 GitHub：${e.message || e}`)));
    });
  }

  async _githubRelease() {
    const data = await this._httpGetJson(`https://api.github.com/repos/${this.repo}/releases/latest`);
    if (!data || data.draft) {
      const e = new Error('尚未发布任何版本');
      e.code = 'NO_RELEASE';
      throw e;
    }
    const latestVersion = String(data.tag_name || data.name || '').replace(/^v/i, '');
    const asset = pickAsset(data.assets || [], this.platform, this.arch);
    return {
      latestVersion,
      notes: normalizeNotes(data.body),
      releaseUrl: data.html_url || this.releaseUrl,
      downloadUrl: asset ? asset.browser_download_url : '',
      assetName: asset ? asset.name : '',
      size: asset ? Number(asset.size) || 0 : 0,
      publishedAt: data.published_at || '',
    };
  }

  _applyRelease(rel, mode) {
    this._release = {
      latestVersion: rel.latestVersion,
      notes: rel.notes,
      releaseUrl: rel.releaseUrl,
      downloadUrl: rel.downloadUrl,
      assetName: rel.assetName,
      size: rel.size,
    };
    if (compareVersions(rel.latestVersion, this.currentVersion) > 0) {
      this._patch({
        status: 'available',
        mode,
        ...this._release,
        publishedAt: rel.publishedAt || '',
        percent: 0,
        error: '',
        checkedAt: Date.now(),
      });
    } else {
      this._patch({
        status: 'not-available',
        mode,
        latestVersion: rel.latestVersion,
        releaseUrl: rel.releaseUrl,
        error: '',
        checkedAt: Date.now(),
      });
    }
  }

  async check() {
    if (this.state.status === 'checking' || this.state.status === 'downloading') return this.getState();
    this._patch({ status: 'checking', error: '', percent: 0 });
    if (this.auto) {
      try {
        await this.auto.checkForUpdates();
        return this.getState();
      } catch {
        /* fall through to the GitHub Releases check (error event may also fire) */
      }
      try {
        const rel = await this._githubRelease();
        this._applyRelease(rel, 'manual');
      } catch (e2) {
        if (e2 && e2.code === 'NO_RELEASE') {
          this._patch({ status: 'not-available', mode: 'manual', error: '', checkedAt: Date.now() });
        } else {
          this._patch({ status: 'error', mode: 'manual', error: String((e2 && e2.message) || e2).slice(0, 160), checkedAt: Date.now() });
        }
      }
      return this.getState();
    }
    try {
      const rel = await this._githubRelease();
      this._applyRelease(rel, this.portable ? 'portable' : this.apk ? 'apk' : 'manual');
    } catch (err) {
      if (err && err.code === 'NO_RELEASE') {
        this._patch({ status: 'not-available', error: '', checkedAt: Date.now() });
      } else {
        this._patch({ status: 'error', error: String((err && err.message) || err).slice(0, 160), checkedAt: Date.now() });
      }
    }
    return this.getState();
  }

  _updateDir() {
    const dir = this.customUpdateDir || path.join(os.tmpdir(), 'send-king-update');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* ignore */
    }
    return dir;
  }

  /** Stream a GitHub release asset to disk (follows 302 to objects.githubusercontent.com). */
  _downloadAsset(url, dest, redirects = 0) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        const mod = /^http:\/\//i.test(url) ? require('node:http') : https;
        req = mod.get(
          url,
          { headers: { 'user-agent': 'Send-King-Updater', accept: 'application/octet-stream' }, timeout: 30000 },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              res.resume();
              if (redirects > 6) {
                reject(new Error('下载跳转过多'));
                return;
              }
              this._downloadAsset(new URL(res.headers.location, url).toString(), dest, redirects + 1).then(resolve, reject);
              return;
            }
            if (res.statusCode !== 200) {
              res.resume();
              reject(new Error(`下载失败（HTTP ${res.statusCode}）`));
              return;
            }
            const total = Number(res.headers['content-length']) || 0;
            let got = 0;
            let lastTick = 0;
            const ws = fs.createWriteStream(dest);
            ws.on('error', reject);
            res.on('error', reject);
            res.on('data', (chunk) => {
              got += chunk.length;
              const now = Date.now();
              if (now - lastTick >= 150) {
                lastTick = now;
                this._lastBytes = got;
                const percent = total ? Math.max(1, Math.min(99, Math.round((got / total) * 100))) : Math.min(99, this.state.percent || 1);
                this._lastPercent = percent;
                this._patch({ status: 'downloading', percent, size: total || this.state.size });
              }
            });
            res.pipe(ws);
            ws.on('finish', () => resolve(got));
          }
        );
      } catch (err) {
        reject(err);
        return;
      }
      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', (err) => reject(new Error(`无法连接 GitHub：${err.message || err}`)));
    });
  }

  async download() {
    if (this.state.status !== 'available') return this.getState();
    if (this.state.mode === 'auto' && this.auto) {
      this._patch({ status: 'downloading', percent: 0, error: '' });
      try {
        await this.auto.downloadUpdate();
      } catch (err) {
        this._patch({
          status: 'error',
          mode: 'manual',
          error: `自动下载失败：${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 160)}`,
        });
      }
      return this.getState();
    }
    if ((this.state.mode === 'portable' && this.portable) || (this.state.mode === 'apk' && this.apk)) {
      if (this._downloading) return this.getState();
      if (!this.state.downloadUrl) {
        this._patch({ status: 'error', error: '该版本没有可下载的安装包' });
        return this.getState();
      }
      this._downloading = true;
      this._patch({ status: 'downloading', percent: 0, error: '' });
      const dir = this._updateDir();
      // Android 使用固定文件名，原生安装桥从应用私有目录 updates/send-king-update.apk 读取
      const name = this.apk ? 'send-king-update.apk' : String(this.state.assetName || 'Send-King-update.exe').replace(/[^\w.\-]+/g, '_');
      const dest = path.join(dir, name);
      try {
        try {
          fs.rmSync(dest, { force: true });
        } catch {
          /* ignore */
        }
        const bytes = await this._downloadAsset(this.state.downloadUrl, dest);
        this._downloadedFile = dest;
        this._patch({ status: 'downloaded', percent: 100, size: bytes || this.state.size, error: '' });
      } catch (err) {
        try {
          fs.rmSync(dest, { force: true });
        } catch {
          /* ignore */
        }
        this._patch({
          status: 'error',
          error: `下载更新失败：${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 160)}`,
        });
      } finally {
        this._downloading = false;
      }
      return this.getState();
    }
    return this.getState();
  }

  /** Windows portable: swap the running exe with the downloaded one via a detached cmd script. */
  _applyPortableUpdate() {
    const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const next = this._downloadedFile;
    if (!target || !/\.exe$/i.test(target)) throw new Error('找不到当前可执行文件');
    if (!next || !fs.existsSync(next)) throw new Error('更新文件不存在，请重新下载');
    const scriptPath = path.join(this._updateDir(), 'apply-update.cmd');
    // 脚本本身只包含 ASCII 字符，路径通过环境变量传入，避免中文用户名 / 空格路径的编码问题
    const script = [
      '@echo off',
      'setlocal',
      'set "TARGET=%SK_TARGET%"',
      'set "NEW=%SK_NEW%"',
      'if not exist "%NEW%" exit /b 1',
      'set /a tries=0',
      ':wait',
      'set /a tries+=1',
      'move /Y "%TARGET%" "%TARGET%.old" >nul 2>nul',
      'if errorlevel 1 (',
      '  if %tries% GEQ 80 exit /b 1',
      '  ping 127.0.0.1 -n 1 -w 400 >nul',
      '  goto wait',
      ')',
      'move /Y "%NEW%" "%TARGET%" >nul 2>nul',
      'if errorlevel 1 (',
      '  move /Y "%TARGET%.old" "%TARGET%" >nul 2>nul',
      '  exit /b 1',
      ')',
      'start "" "%TARGET%"',
      'ping 127.0.0.1 -n 2 >nul',
      'del /F /Q "%TARGET%.old" >nul 2>nul',
      'exit /b 0',
      '',
    ].join('\r\n');
    fs.writeFileSync(scriptPath, script, 'ascii');
    const { spawn } = require('node:child_process');
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, SK_TARGET: target, SK_NEW: next },
    });
    child.unref();
    setTimeout(() => {
      try {
        if (typeof this.onQuit === 'function') this.onQuit();
      } catch {
        /* ignore */
      }
    }, 500);
  }

  install() {
    if (this.state.mode === 'portable' && this.portable) {
      if (this.state.status !== 'downloaded' || !this._downloadedFile) return { ok: false };
      try {
        this._applyPortableUpdate();
      } catch (err) {
        this._patch({ status: 'error', error: String((err && err.message) || err).slice(0, 160) });
        return { ok: false };
      }
      return { ok: true };
    }
    if (this.state.mode === 'apk' && this.apk) {
      // 安装由界面调用 Android 原生桥（FileProvider + 系统安装程序）完成
      return { ok: false, needsNative: true };
    }
    if (this.state.status !== 'downloaded' || !this.auto) return { ok: false };
    setImmediate(() => {
      try {
        this.auto.quitAndInstall(false, true);
      } catch {
        /* ignore */
      }
    });
    return { ok: true };
  }
}

module.exports = { UpdateManager, compareVersions, pickAsset, REPO, RELEASES_PAGE };