'use strict';

const http = require('node:http');
const { Store } = require('./config');
const { Discovery } = require('./discovery');
const { TokenManager } = require('./token');
const { TransferManager } = require('./transfer');
const { callJson, localAddresses, sleep, lanInterfaces, lanBroadcastTargets, lanSubnetTargets, androidNetworkHints } = require('./util');
const { createRequestHandler } = require('./http');

const VERSION = require('./version');
const { UpdateManager } = require('./updater');
const { getNetworkSnapshot } = require('./network-info');

/**
 * One Send King device: HTTP server + discovery + token + transfer.
 * Runs inside Electron's main process, or headless via standalone.js / tests.
 */
class SendKingApp {
  constructor(opts = {}) {
    this.store = new Store(opts.dataDir, {
      name: opts.name,
      kind: opts.kind,
      saveDir: opts.saveDir,
      desktopDir: opts.desktopDir,
    });
    this.preferredPort = opts.port ? Number(opts.port) : Number(process.env.SK_PORT) || 0;
    this.httpServer = null;
    this.port = 0;
    this.discovery = null;
    this.sseClients = new Set();
    this.activity = new Map(); // fromId -> activity broadcast (never self)
    this.notice = null;
    this._noticeSeq = 0;
    this._pushTimer = null;
    this._lastPushAt = 0;
    this._tickTimer = null;
    this._startedAt = Date.now();
    this._stopped = false;
    // 开机自启动控制器与安装版存储信息由桌面主进程注入；移动端 / 测试环境为 null。
    this.autostart = opts.autostart || null;
    this.autoStartAvailable = !!(this.autostart && this.autostart.available);
    let autoStartInitial = false;
    if (this.autoStartAvailable) {
      try {
        autoStartInitial = !!this.autostart.isEnabled();
      } catch {
        autoStartInitial = false;
      }
    }
    this._autoStartEnabled = autoStartInitial;
    this.storage = opts.storage || null;
    // 默认使用 GitHub Releases 检查更新；桌面端 main.js 会注入基于 Chromium net.fetch 的更新器
    this.updater =
      opts.updater ||
      new UpdateManager({
        currentVersion: VERSION,
        platform: process.platform,
        arch: process.arch,
        onChange: () => this.push(),
      });

    const selfInfo = () => {
      const s = this.store.get();
      return { id: s.deviceId, name: s.deviceName, kind: s.kind };
    };
    const peerMap = () => (this.discovery ? this.discovery.peers : new Map());

    this.token = new TokenManager({
      self: selfInfo,
      peers: peerMap,
      broadcast: (obj) => this.discovery && this.discovery.broadcast(obj),
      callJson: (url, o) => callJson(url, o),
      notify: (kind, text) => this.notify(kind, text),
    });

    this.transfer = new TransferManager({
      self: selfInfo,
      peers: peerMap,
      store: this.store,
      token: this.token,
      broadcast: (obj) => this.discovery && this.discovery.broadcast(obj),
      callJson: (url, o) => callJson(url, o),
      notify: (kind, text) => this.notify(kind, text),
      push: () => this.push(),
    });

    this._wireToken();
  }

  _wireToken() {
    this.token.on('change', () => this.push());
    this.token.on('granted', () => {
      this.transfer.onTokenGranted();
      this.push();
    });
    this.token.on('lost', () => {
      this.transfer.onTokenLost();
      this.push();
    });
    this.token.on('promoted', ({ id }) => {
      if (id === this.store.get().deviceId) {
        this.notify('turn', '轮到你发送了');
      }
      this.push();
    });
  }

  async start() {
    const handler = createRequestHandler(this);
    this.httpServer = http.createServer((req, res) => {
      Promise.resolve(handler(req, res)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String((err && err.message) || err) }));
        } else {
          try {
            res.end();
          } catch {
            /* ignore */
          }
        }
      });
    });
    await new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(this.preferredPort, '0.0.0.0', () => {
        this.port = this.httpServer.address().port;
        resolve();
      });
    });
    this.httpServer.requestTimeout = 0; // large uploads over LAN may take a while
    this.httpServer.headersTimeout = 60000;

    const s = this.store.get();
    this.discovery = new Discovery({
      id: s.deviceId,
      name: s.deviceName,
      kind: s.kind,
      httpPort: this.port,
      stealth: s.stealth,
    });
    this._wireDiscovery();
    await this.discovery.start();

    this.token.start();
    this._tickTimer = setInterval(() => this._tick(), 1000);
    if (this._tickTimer.unref) this._tickTimer.unref();
    this.push();
    return { port: this.port };
  }

  _wireDiscovery() {
    const d = this.discovery;
    d.on('error', () => {});
    d.on('peers', () => this.push());
    d.on('update', () => this.push());
    d.on('leave', (id) => {
      this.activity.delete(id);
      try {
        this.token.removePeer(id);
      } catch {
        /* ignore */
      }
      this.push();
    });
    d.on('tstate', (msg) => {
      if (msg && msg.token) {
        try {
          this.token.applyRemoteState(msg.token);
        } catch {
          /* ignore */
        }
      }
    });
    d.on('activity', (msg) => {
      if (!msg || !msg.fromId || msg.fromId === this.store.get().deviceId) return;
      this.activity.set(msg.fromId, msg);
      this.push();
    });
  }

  _tick() {
    if (this._stopped) return;
    const now = Date.now();
    for (const [id, a] of this.activity) {
      if (now - (a.ts || 0) > 4500) this.activity.delete(id);
    }
    try {
      this.transfer.tick();
    } catch {
      /* ignore */
    }
    for (const res of this.sseClients) {
      if (now - (res._lastPing || 0) > 15000) {
        res._lastPing = now;
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      }
    }
    const active =
      this.token.view.holderId ||
      this.transfer.sending ||
      this.transfer.incoming.size ||
      this.transfer.receiving.size ||
      this.activity.size;
    if (active) this.push();
  }

  notify(kind, text) {
    this.notice = { id: ++this._noticeSeq, kind, text, ts: Date.now() };
    this.push();
  }

  push() {
    if (this._stopped) return;
    const now = Date.now();
    const wait = Math.max(0, 70 - (now - this._lastPushAt));
    if (this._pushTimer) return;
    this._pushTimer = setTimeout(() => {
      this._pushTimer = null;
      this._lastPushAt = Date.now();
      this._broadcastState();
    }, wait);
  }

  _broadcastState() {
    if (this._stopped || this.sseClients.size === 0) return;
    let payload;
    try {
      payload = `data: ${JSON.stringify(this.getState())}\n\n`;
    } catch (err) {
      return;
    }
    for (const res of this.sseClients) {
      try {
        res.write(payload);
      } catch {
        /* ignore */
      }
    }
  }

  getState() {
    const s = this.store.get();
    const peers = this.discovery
      ? this.discovery
          .getPeers()
          .slice()
          .sort((a, b) => a.joinedAt - b.joinedAt || a.name.localeCompare(b.name))
          .map((p) => ({ id: p.id, name: p.name, kind: p.kind, ip: p.ip, port: p.port }))
      : [];
    const activities = {};
    for (const [id, a] of this.activity) activities[id] = a;
    const lastActivity = this.transfer.getLastActivity();
    if (this.transfer.sending && lastActivity) activities[s.deviceId] = lastActivity;

    return {
      now: Date.now(),
      startedAt: this._startedAt,
      version: VERSION,
      network: getNetworkSnapshot(),
      storage: this.storage,
      self: {
        id: s.deviceId,
        name: s.deviceName,
        kind: s.kind,
        platform: process.platform,
        port: this.port,
        stealth: !!s.stealth,
        addresses: localAddresses().map((a) => a.address),
      },
      peers,
      leaderId: this.token.leaderId,
      token: this.token.snapshot(),
      myToken: {
        wanted: this.token.wanted,
        isHolder: this.token.isHolder,
        position: this.token.myPosition,
      },
      draft: this.transfer.getDraft(),
      sending: this.transfer.getSending(),
      incoming: this.transfer.getIncomingList(),
      receiving: this.transfer.getReceivingList(),
      activities,
      history: this.store.history.slice(0, 100),
      settings: {
        deviceName: s.deviceName,
        saveDir: s.saveDir,
        stealth: !!s.stealth,
        autoAcceptTrusted: !!s.autoAcceptTrusted,
        confirmAbandon: s.confirmAbandon !== false,
        theme: s.theme || 'system',
        onboardingSeen: !!s.onboardingSeen,
        autoStart: !!this._autoStartEnabled,
        autoStartAvailable: !!this.autoStartAvailable,
        trusted: s.trusted.map((t) => ({ id: t.id, name: t.name })),
      },
      notice: this.notice,
      update: this.updater ? this.updater.getState() : null,
    };
  }

  /** Network diagnostics snapshot used by /api/diag (copy from phone browser to debug). */
  getDiagnostics() {
    const s = this.store.get();
    let ifaces = [];
    let broadcasts = [];
    let subnetCount = 0;
    let hints = [];
    try {
      ifaces = lanInterfaces();
      broadcasts = lanBroadcastTargets();
      subnetCount = lanSubnetTargets().length;
      hints = androidNetworkHints();
    } catch {
      /* ignore */
    }
    return {
      now: Date.now(),
      version: VERSION,
      platform: process.platform,
      kind: s.kind,
      node: process.version,
      pid: process.pid,
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      stealth: !!s.stealth,
      httpPort: this.port,
      network: getNetworkSnapshot(),
      discovery: this.discovery ? this.discovery.getStats() : null,
      peers: this.discovery ? this.discovery.getPeers().length : 0,
      interfaces: ifaces.map((i) => ({ name: i.name, address: i.address, netmask: i.netmask, virtual: !!i.virtual })),
      nativeHints: hints.map((i) => ({ name: i.name, address: i.address, netmask: i.netmask, broadcast: i.broadcast || '' })),
      broadcastTargets: broadcasts,
      subnetTargetCount: subnetCount,
    };
  }

  setUpdater(updater) {
    this.updater = updater || null;
    return this.updater;
  }

  updateSettings(patch = {}) {
    const next = { ...(patch || {}) };
    if (Object.prototype.hasOwnProperty.call(next, 'autoStart')) {
      const want = !!next.autoStart;
      delete next.autoStart;
      if (!this.autostart || !this.autostart.available) {
        return { ok: false, error: '当前环境不支持开机自启动' };
      }
      let result;
      try {
        result = this.autostart.setEnabled(want);
      } catch (err) {
        result = { ok: false, error: String((err && err.message) || err) };
      }
      if (!result || !result.ok) {
        return { ok: false, error: (result && result.error) || '设置开机自启动失败' };
      }
      this._autoStartEnabled = result.enabled !== undefined ? !!result.enabled : want;
    }
    const before = { ...this.store.get() };
    const after = this.store.update(next);
    if (after.deviceName !== before.deviceName && this.discovery) {
      this.discovery.setName(after.deviceName);
    }
    if (after.stealth !== before.stealth && this.discovery) {
      this.discovery.setStealth(after.stealth);
    }
    this.push();
    return { ok: true };
  }

  async stop() {
    if (this._stopped) return;
    this._stopped = true;
    clearInterval(this._tickTimer);
    if (this._pushTimer) clearTimeout(this._pushTimer);
    try {
      this.token.stop();
    } catch {
      /* ignore */
    }
    try {
      this.transfer.stop();
    } catch {
      /* ignore */
    }
    try {
      this.discovery && this.discovery.stop();
    } catch {
      /* ignore */
    }
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear();
    if (this.httpServer) {
      await new Promise((resolve) => {
        try {
          this.httpServer.closeAllConnections && this.httpServer.closeAllConnections();
        } catch {
          /* ignore */
        }
        this.httpServer.close(() => resolve());
      });
    }
  }
}

module.exports = { SendKingApp, VERSION };