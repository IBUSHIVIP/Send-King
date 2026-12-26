'use strict';

const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const REPO = 'IBUSHIVIP/Send-King';
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

/**
 * Electron 的 net.fetch 走 Chromium 网络栈：使用操作系统证书库，并遵循系统代理。
 * 国内常见的加速器 / 抓包工具（Steam++、Watt Toolkit、Fiddler 等）会用本机根证书
 * 接管 GitHub 的 HTTPS，浏览器与系统信任它，但 Node 自带的 Mozilla 根证书不信任，
 * 直接用 node:https 会报 unable to verify the first certificate / UNABLE_TO_VERIFY_LEAF_SIGNATURE。
 * 移动端内嵌 Node 没有 Electron，require('electron') 只会得到路径字符串，此时返回 null。
 */
function defaultNetFetch() {
  try {
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.net && typeof electron.net.fetch === 'function') {
      return (url, init) => electron.net.fetch(url, init);
    }
  } catch {
    /* not running inside Electron */
  }
  return null;
}

/** Turn low-level TLS / network failures into an actionable Chinese hint. */
function describeNetError(err) {
  const raw = String((err && err.message) || err || '');
  if (/ERR_CERT|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|unable to verify|certificate/i.test(raw)) {
    return '证书校验失败，请关闭代理或加速器（如 Steam++、抓包工具）后重试';
  }
  return raw;
}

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
 * - mode "portable" : Windows 免安装单文件版。从 GitHub Releases 下载新的
 *                     portable exe，退出后由批处理脚本原地替换旧文件并重启，
 *                     无需安装 / 卸载。
 * - mode "nsis"     : Windows 安装版。下载新版 Setup 到 <安装目录>\data\updates，退出后由
 *                     无窗口 VBS 以 /S /D=<当前安装目录> 静默覆盖安装并重启，数据保留。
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
    portable = false,
    nsis = false,
    apk = false,
    updateDir = '',
    installDir = '',
    onQuit = null,
    repo = REPO,
    onChange = () => {},
    netFetch = defaultNetFetch(),
    spawnFn = null,
    wscriptPath = '',
    exePath = '',
    env = process.env,
  }) {
    this.netFetch = typeof netFetch === 'function' ? netFetch : null;
    this.currentVersion = String(currentVersion || '0.0.0');
    this.platform = platform;
    this.arch = arch;
    this.repo = repo;
    this.onChange = onChange;
    this.portable = !!portable;
    this.nsis = !!nsis && !this.portable;
    this.apk = !!apk && !this.portable && !this.nsis;
    this.customUpdateDir = updateDir || '';
    this.installDir = installDir || (this.nsis ? path.dirname(process.execPath) : '');
    this.exePath = exePath || (this.nsis ? process.execPath : '');
    this.env = env || process.env;
    this.spawnFn = typeof spawnFn === 'function' ? spawnFn : null;
    this.wscriptPath = wscriptPath || '';
    this.onQuit = onQuit;
    this._downloadedFile = '';
    this._downloading = false;
    this._lastPercent = -1;
    this._lastBytes = 0;
    this.releaseUrl = `https://github.com/${repo}/releases`;
    this._release = null;
    this.state = {
      status: 'idle', // idle | checking | not-available | available | downloading | downloaded | error
      mode: this.mode(),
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
  }

  mode() {
    return this.portable ? 'portable' : this.nsis ? 'nsis' : this.apk ? 'apk' : 'manual';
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

  /** Desktop path: Chromium network stack, trusts system-installed root CAs (Steam++, proxies, VPN). */
  async _netGetJson(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      let res;
      try {
        res = await this.netFetch(url, {
          headers: { 'user-agent': 'Send-King-Updater', accept: 'application/vnd.github+json' },
          signal: ctrl.signal,
          redirect: 'follow',
          cache: 'no-store',
        });
      } catch (e) {
        const msg = ctrl.signal.aborted ? '检查更新超时' : describeNetError(e);
        throw new Error(`无法连接 GitHub：${msg}`);
      }
      if (res.status === 404) {
        const e = new Error('尚未发布任何版本');
        e.code = 'NO_RELEASE';
        throw e;
      }
      if (res.status !== 200) throw new Error(`无法访问 GitHub Releases（HTTP ${res.status}）`);
      try {
        return await res.json();
      } catch {
        throw new Error('版本信息解析失败');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  _httpGetJson(url) {
    if (this.netFetch) return this._netGetJson(url);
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
      req.on('error', (e) => reject(new Error(`无法连接 GitHub：${describeNetError(e)}`)));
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
    try {
      const rel = await this._githubRelease();
      this._applyRelease(rel, this.mode());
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

  /** 删除更新目录里上一次下载遗留的安装包 / 脚本，只保留当前这次要用的文件。 */
  _cleanupOldDownloads(keepPath) {
    const dir = path.dirname(keepPath || '');
    if (!dir) return;
    try {
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (keepPath && path.resolve(p) === path.resolve(keepPath)) continue;
        if (!/\.(exe|vbs|apk)$/i.test(name)) continue;
        try {
          fs.rmSync(p, { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  /** Desktop download path via Chromium net.fetch (same trust/proxy behavior as update check). */
  async _netDownload(url, dest) {
    const ctrl = new AbortController();
    let idleTimer = null;
    let timedOut = false;
    const arm = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, 30000);
    };
    arm();
    let ws = null;
    try {
      let res;
      try {
        res = await this.netFetch(url, {
          headers: { 'user-agent': 'Send-King-Updater', accept: 'application/octet-stream' },
          signal: ctrl.signal,
          redirect: 'follow',
          cache: 'no-store',
        });
      } catch (e) {
        throw new Error(`无法连接 GitHub：${ctrl.signal.aborted ? '下载超时' : describeNetError(e)}`);
      }
      if (res.status !== 200) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        throw new Error(`下载失败（HTTP ${res.status}）`);
      }
      if (!res.body) throw new Error('下载失败：没有收到文件数据');
      const total = Number(res.headers.get('content-length')) || 0;
      ws = fs.createWriteStream(dest);
      const reader = res.body.getReader();
      let got = 0;
      let lastTick = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        got += chunk.length;
        if (!ws.write(chunk)) await once(ws, 'drain');
        const now = Date.now();
        if (now - lastTick >= 150) {
          lastTick = now;
          this._lastBytes = got;
          const percent = total ? Math.max(1, Math.min(99, Math.round((got / total) * 100))) : Math.min(99, this.state.percent || 1);
          this._lastPercent = percent;
          this._patch({ status: 'downloading', percent, size: total || this.state.size });
        }
      }
      const stream = ws;
      ws = null;
      await new Promise((resolve, reject) => {
        stream.on('error', reject);
        stream.end(resolve);
      });
      return got;
    } catch (e) {
      try {
        if (ws) ws.destroy();
      } catch {
        /* ignore */
      }
      if (e && /^(无法连接 GitHub|下载失败|下载超时)/.test(String(e.message || ''))) throw e;
      throw new Error(`无法连接 GitHub：${timedOut ? '下载超时' : describeNetError(e)}`);
    } finally {
      clearTimeout(idleTimer);
    }
  }

  /** Stream a GitHub release asset to disk (follows 302 to objects.githubusercontent.com). */
  _downloadAsset(url, dest, redirects = 0) {
    if (this.netFetch) return this._netDownload(url, dest);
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
      req.on('error', (err) => reject(new Error(`无法连接 GitHub：${describeNetError(err)}`)));
    });
  }

  async download() {
    if (this.state.status !== 'available') return this.getState();
    if (
      (this.state.mode === 'portable' && this.portable) ||
      (this.state.mode === 'nsis' && this.nsis) ||
      (this.state.mode === 'apk' && this.apk)
    ) {
      if (this._downloading) return this.getState();
      if (!this.state.downloadUrl) {
        this._patch({ status: 'error', error: '该版本没有可下载的安装包' });
        return this.getState();
      }
      this._downloading = true;
      this._patch({ status: 'downloading', percent: 0, error: '' });
      const dir = this._updateDir();
      // Android 使用固定文件名，原生安装桥从应用私有目录 updates/send-king-update.apk 读取
      const fallbackName = this.nsis ? 'Send-King-Setup.exe' : 'Send-King-update.exe';
      const name = this.apk ? 'send-king-update.apk' : String(this.state.assetName || fallbackName).replace(/[^\w.\-]+/g, '_');
      const dest = path.join(dir, name);
      try {
        try {
          fs.rmSync(dest, { force: true });
        } catch {
          /* ignore */
        }
        const bytes = await this._downloadAsset(this.state.downloadUrl, dest);
        this._downloadedFile = dest;
        if (!this.apk) this._cleanupOldDownloads(dest);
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

  /** Windows portable: swap the running exe with the downloaded one via a silent detached VBScript. */
  _applyPortableUpdate() {
    const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const next = this._downloadedFile;
    if (!target || !/\.exe$/i.test(target)) throw new Error('找不到当前可执行文件');
    if (!next || !fs.existsSync(next)) throw new Error('更新文件不存在，请重新下载');
    const scriptPath = path.join(this._updateDir(), 'apply-update.vbs');
    fs.writeFileSync(scriptPath, portableUpdateScript(), 'ascii');
    const { spawn } = require('node:child_process');
    const winDir = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
    const wscript = path.join(winDir, 'System32', 'wscript.exe');
    const host = fs.existsSync(wscript) ? wscript : 'wscript.exe';
    const child = spawn(host, ['//nologo', '//B', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: portableUpdateEnv(process.env, target, next),
    });
    // wscript 启动失败时不要把未捕获的 error 抛成崩溃
    child.on('error', () => {});
    child.unref();
    setTimeout(() => {
      try {
        if (typeof this.onQuit === 'function') this.onQuit();
      } catch {
        /* ignore */
      }
    }, 500);
  }

  /**
   * Windows 安装版：用无窗口 VBS 等待当前进程退出后，以 /S /D=<当前安装目录>
   * 静默运行新下载的 Setup（覆盖原安装目录、保留 data 目录），完成后重启新版本并删除安装包。
   */
  _applyNsisUpdate() {
    const setup = this._downloadedFile;
    const installDir = this.installDir;
    if (!installDir || !path.isAbsolute(installDir)) throw new Error('找不到当前安装目录');
    if (!setup || !/\.exe$/i.test(setup) || !fs.existsSync(setup)) throw new Error('更新安装包不存在，请重新下载');
    let appExe = this.exePath || path.join(installDir, 'Send King.exe');
    try {
      if (path.dirname(path.resolve(appExe)).toLowerCase() !== path.resolve(installDir).toLowerCase()) {
        appExe = path.join(installDir, 'Send King.exe');
      }
    } catch {
      appExe = path.join(installDir, 'Send King.exe');
    }
    const scriptPath = path.join(this._updateDir(), 'apply-update.vbs');
    fs.writeFileSync(scriptPath, nsisUpdateScript(), 'ascii');
    const spawn = this.spawnFn || require('node:child_process').spawn;
    const winDir = this.env.SystemRoot || this.env.WINDIR || 'C:\\Windows';
    const wscriptDefault = path.join(winDir, 'System32', 'wscript.exe');
    const host = this.wscriptPath || (fs.existsSync(wscriptDefault) ? wscriptDefault : 'wscript.exe');
    const child = spawn(host, ['//nologo', '//B', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: nsisUpdateEnv(this.env, {
        setup,
        installDir,
        appExe,
        pid: process.pid,
      }),
    });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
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
    if (this.state.mode === 'nsis' && this.nsis) {
      if (this.state.status !== 'downloaded' || !this._downloadedFile) return { ok: false };
      try {
        this._applyNsisUpdate();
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
    return { ok: false };
  }
}

/**
 * Windows portable in-app update swap script (VBScript, run by wscript.exe).
 *
 * 为什么不用 .cmd：cmd.exe 属于控制台子系统，detached 启动后每当批处理调用
 * ping / move 等外部命令时 Windows 都会新建一个控制台窗口，导致更新时满屏
 * 命令行闪烁。wscript.exe 是 GUI 子系统，脚本只使用 FileSystemObject /
 * WScript.Sleep 等进程内 COM 调用，全程零窗口。路径通过环境变量传入，脚本
 * 只包含 ASCII 字符，兼容中文用户名与空格路径。
 */
function portableUpdateScript() {
  return [
    'Option Explicit',
    'Dim sh, fso, env, target, newFile, staged, oldFile, tries, ok',
    'Set sh = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set env = sh.Environment("PROCESS")',
    'target = env("SK_TARGET")',
    'newFile = env("SK_NEW")',
    'If Len(target) = 0 Or Len(newFile) = 0 Then WScript.Quit 2',
    'If Not fso.FileExists(newFile) Then WScript.Quit 3',
    'staged = target & ".new"',
    'oldFile = target & ".old"',
    "' Copy to a staging file next to target first: validates write permission and crosses drives.",
    'On Error Resume Next',
    'If fso.FileExists(staged) Then fso.DeleteFile staged, True',
    'Err.Clear',
    'fso.CopyFile newFile, staged, True',
    'If Err.Number <> 0 Then',
    '  On Error GoTo 0',
    '  WScript.Quit 4',
    'End If',
    'On Error GoTo 0',
    "' Wait for the running exe to exit and release its file lock.",
    'tries = 0',
    'ok = False',
    'Do While tries < 250',
    '  Err.Clear',
    '  On Error Resume Next',
    '  If fso.FileExists(oldFile) Then fso.DeleteFile oldFile, True',
    '  Err.Clear',
    '  fso.MoveFile target, oldFile',
    '  ok = (Err.Number = 0)',
    '  On Error GoTo 0',
    '  If ok Then Exit Do',
    '  WScript.Sleep 120',
    '  tries = tries + 1',
    'Loop',
    'If Not ok Then',
    '  On Error Resume Next',
    '  fso.DeleteFile staged, True',
    '  On Error GoTo 0',
    '  WScript.Quit 5',
    'End If',
    'Err.Clear',
    'On Error Resume Next',
    'fso.MoveFile staged, target',
    'If Err.Number <> 0 Then',
    '  Err.Clear',
    '  fso.MoveFile oldFile, target',
    '  On Error GoTo 0',
    '  WScript.Quit 6',
    'End If',
    'On Error GoTo 0',
    'If env("SK_TEST_NO_START") <> "1" Then',
    '  On Error Resume Next',
    '  sh.Run """" & target & """", 1, False',
    '  On Error GoTo 0',
    '  WScript.Sleep 1800',
    'Else',
    '  WScript.Sleep 100',
    'End If',
    'On Error Resume Next',
    'fso.DeleteFile oldFile, True',
    'If env("SK_TEST_NO_START") = "1" Then fso.DeleteFile newFile, True',
    'On Error GoTo 0',
    'WScript.Quit 0',
    '',
  ].join('\r\n');
}

/**
 * Environment handed to the detached update host. Strip process-local values
 * that describe the OLD version / old process (notably SK_VERSION), otherwise
 * VBScript's sh.Run inherits them and the relaunched app can load a stale
 * version before main.js refreshes it.
 */
function portableUpdateEnv(baseEnv, target, next) {
  const env = { ...(baseEnv || process.env), SK_TARGET: target, SK_NEW: next };
  delete env.SK_VERSION;
  delete env.SK_ANDROID_NET_FILE;
  return env;
}

/**
 * Windows 安装版静默更新脚本（VBScript，由 wscript.exe 无窗口运行）。
 * 路径通过环境变量传入，脚本本身只含 ASCII 字符，兼容中文 / 空格路径。
 * 流程：等待旧 PID 退出 → 等待子进程释放句柄 → Setup.exe /S /D=<原安装目录> 静默覆盖
 * → 删除安装包 → 启动新版本。NSIS 要求 /D= 必须是最后一个参数且不能加引号。
 */
function nsisUpdateScript() {
  return [
    'Option Explicit',
    'Dim sh, fso, env, setup, installDir, appExe, pid, tries, alive, cmd',
    'Dim wmi, procs',
    'Set sh = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set env = sh.Environment("PROCESS")',
    'setup = env("SK_SETUP")',
    'installDir = env("SK_INSTALL_DIR")',
    'appExe = env("SK_APP_EXE")',
    'pid = env("SK_PID")',
    'If Len(setup) = 0 Or Len(installDir) = 0 Or Len(appExe) = 0 Then WScript.Quit 2',
    'If Not fso.FileExists(setup) Then WScript.Quit 3',
    "' Wait for the old Send King process to exit and release the exe / dll locks.",
    'tries = 0',
    'alive = True',
    'Do While tries < 180',
    '  If Len(pid) = 0 Then',
    '    alive = False',
    '  Else',
    '    Err.Clear',
    '    On Error Resume Next',
    '    Set wmi = GetObject("winmgmts:\\\\.\\root\\cimv2")',
    '    Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId = " & pid)',
    '    If Err.Number <> 0 Then',
    '      alive = False',
    '      Err.Clear',
    '    Else',
    '      alive = (procs.Count > 0)',
    '    End If',
    '    On Error GoTo 0',
    '  End If',
    '  If Not alive Then Exit Do',
    '  WScript.Sleep 250',
    '  tries = tries + 1',
    'Loop',
    'If alive Then WScript.Quit 4',
    "' Give Chromium child processes and file handles a moment to finish unwinding.",
    'WScript.Sleep 900',
    'cmd = """" & setup & """ /S /D=" & installDir',
    'On Error Resume Next',
    'sh.Run cmd, 0, True',
    'Err.Clear',
    'On Error GoTo 0',
    "' Delete the downloaded installer; next launch also sweeps data\\updates.",
    'On Error Resume Next',
    'fso.DeleteFile setup, True',
    'Err.Clear',
    'On Error GoTo 0',
    'If env("SK_TEST_NO_START") <> "1" Then',
    '  On Error Resume Next',
    '  sh.Run """" & appExe & """", 1, False',
    '  On Error GoTo 0',
    'End If',
    'On Error Resume Next',
    'fso.DeleteFile WScript.ScriptFullName, True',
    'On Error GoTo 0',
    'WScript.Quit 0',
    '',
  ].join('\r\n');
}

function nsisUpdateEnv(baseEnv, { setup, installDir, appExe, pid, testNoStart = false } = {}) {
  const env = {
    ...(baseEnv || process.env),
    SK_SETUP: setup || '',
    SK_INSTALL_DIR: installDir || '',
    SK_APP_EXE: appExe || '',
    SK_PID: String(pid || ''),
  };
  if (testNoStart) env.SK_TEST_NO_START = '1';
  delete env.SK_VERSION;
  delete env.SK_DATA_DIR;
  delete env.SK_UPDATE_DIR;
  delete env.SK_MULTI;
  delete env.SK_ANDROID_NET_FILE;
  return env;
}

module.exports = {
  UpdateManager,
  compareVersions,
  pickAsset,
  portableUpdateScript,
  portableUpdateEnv,
  nsisUpdateScript,
  nsisUpdateEnv,
  describeNetError,
  REPO,
  RELEASES_PAGE,
};