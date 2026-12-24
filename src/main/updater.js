'use strict';

const https = require('node:https');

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
 * - mode "auto"   : Electron packaged builds, driven by electron-updater
 *                   (downloads + silent install, no uninstall needed).
 * - mode "manual" : mobile app or any build where the auto channel is not
 *                   available (unsigned macOS build, dev run, …). It checks
 *                   the GitHub Releases API and hands the asset URL to the UI.
 */
class UpdateManager {
  constructor({ currentVersion, platform = process.platform, arch = process.arch, electronUpdater = null, repo = REPO, onChange = () => {} }) {
    this.currentVersion = String(currentVersion || '0.0.0');
    this.platform = platform;
    this.arch = arch;
    this.repo = repo;
    this.onChange = onChange;
    this.auto = electronUpdater || null;
    this.releaseUrl = `https://github.com/${repo}/releases`;
    this._release = null;
    this.state = {
      status: 'idle', // idle | checking | not-available | available | downloading | downloaded | error
      mode: this.auto ? 'auto' : 'manual',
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
      this._applyRelease(rel, 'manual');
    } catch (err) {
      if (err && err.code === 'NO_RELEASE') {
        this._patch({ status: 'not-available', error: '', checkedAt: Date.now() });
      } else {
        this._patch({ status: 'error', error: String((err && err.message) || err).slice(0, 160), checkedAt: Date.now() });
      }
    }
    return this.getState();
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
    return this.getState();
  }

  install() {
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