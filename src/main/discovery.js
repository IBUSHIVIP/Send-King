'use strict';

const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { lanBroadcastTargets, lanSubnetTargets, localAddresses, choosePeerAddress } = require('./util');

const DEFAULT_PORT = 53320;
const HEARTBEAT_MS = 1500;
const PEER_TIMEOUT_MS = 6000;
const SWEEP_EVERY = 3; // every Nth heartbeat also sweeps the local subnet via unicast

/**
 * Zero-config circle membership over UDP broadcast.
 *
 * Every running Send King instance announces itself every 1.5 s. Any device
 * that hears a new id adds it to the circle; a device that stays silent for
 * 6 s (or says goodbye) leaves the circle. Nothing is configured by hand:
 * opening the app is joining the circle.
 */
class Discovery extends EventEmitter {
  constructor({ id, name, kind, httpPort, stealth = false, port }) {
    super();
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.httpPort = httpPort;
    this.stealth = !!stealth;
    this.port = Number(port || process.env.SK_DISCOVERY_PORT || DEFAULT_PORT);
    this.peers = new Map();
    this.socket = null;
    this._senders = new Map();
    this._heartbeat = null;
    this._pruneTimer = null;
    this._hb = 0;
    this._sweepIps = null;
    this._sweepIpsAt = 0;
    // Unicast sweep: keeps phones (whose OS filters UDP broadcast) discoverable.
    this.sweep = process.env.SK_NO_SWEEP !== '1';
    this._stopped = false;
    this.stats = { sent: 0, recv: 0, lastRecvAt: 0, lastFrom: '', lastType: '' };
  }

  getStats() {
    return { port: this.port, sweep: this.sweep, ...this.stats };
  }

  _subnetTargets() {
    const now = Date.now();
    if (!this._sweepIps || now - this._sweepIpsAt > 30000) {
      try {
        this._sweepIps = lanSubnetTargets();
      } catch {
        this._sweepIps = [];
      }
      this._sweepIpsAt = now;
    }
    return this._sweepIps;
  }

  /**
   * 每个物理网卡地址使用一个绑定在该网卡 IP 上的发送套接字。
   * 这样即使电脑 / 手机同时存在 VPN、TUN、蜂窝网卡，广播和子网单播也会从
   * 真实 Wi-Fi / 以太网网卡发出，而不是被系统默认路由带进虚拟网卡。
   */
  _ensureSender(iface) {
    if (!iface) return null;
    let ent = this._senders.get(iface);
    if (ent) return ent;
    try {
      const s = dgram.createSocket('udp4');
      ent = { socket: s, ready: false, queue: [], failed: false };
      this._senders.set(iface, ent);
      s.on('error', () => {
        ent.failed = true;
        ent.ready = false;
        try {
          s.close();
        } catch {
          /* ignore */
        }
        if (this._senders.get(iface) === ent) this._senders.delete(iface);
      });
      s.bind(0, iface, () => {
        if (ent.failed) return;
        try {
          s.setBroadcast(true);
        } catch {
          /* ignore */
        }
        ent.ready = true;
        const q = ent.queue.splice(0);
        for (const item of q) {
          try {
            s.send(item.buf, 0, item.buf.length, item.port, item.addr, () => {});
          } catch {
            /* ignore */
          }
        }
      });
    } catch {
      return null;
    }
    return ent;
  }

  _sendPacket(buf, addr, port, iface) {
    const p = port || this.port;
    if (iface) {
      const ent = this._ensureSender(iface);
      if (ent) {
        if (ent.ready) {
          try {
            ent.socket.send(buf, 0, buf.length, p, addr, () => {});
            return;
          } catch {
            /* fall back to main socket */
          }
        } else if (!ent.failed && ent.queue.length < 1024) {
          // 网卡套接字尚未绑定完成时先入队，绑定成功后立即补发
          ent.queue.push({ buf, port: p, addr });
        }
      }
    }
    try {
      this.socket.send(buf, 0, buf.length, p, addr, () => {});
    } catch {
      /* ignore */
    }
  }

  /**
   * Send to every broadcast address (per physical interface + limited
   * broadcast), every already known peer (unicast, so a device that cannot
   * receive broadcast still gets token / activity messages) and — when
   * sweeping — every host of the local subnet(s).
   */
  _sendAll(obj, { sweep = false, force = false } = {}) {
    if (!this.socket || this._stopped) return;
    if (this.stealth && !force) return;
    const buf = Buffer.from(JSON.stringify(obj));
    const seen = new Set();
    const send = (addr, iface = '') => {
      if (!addr) return;
      const key = `${iface}|${addr}`;
      if (seen.has(key)) return;
      seen.add(key);
      this.stats.sent += 1;
      this._sendPacket(buf, addr, this.port, iface);
    };
    let targets = [];
    try {
      targets = lanBroadcastTargets();
    } catch {
      /* ignore */
    }
    for (const t of targets) send(t.address, t.iface);
    send('255.255.255.255', '');
    for (const p of this.peers.values()) if (p && p.ip) send(p.ip, '');
    if (sweep && this.sweep) {
      for (const t of this._subnetTargets()) send(t.ip, t.iface);
    }
  }

  start() {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = socket;
      let settled = false;

      socket.on('error', (err) => {
        this.emit('error', err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      socket.on('message', (buf, rinfo) => this._onMessage(buf, rinfo));

      socket.bind(this.port, '0.0.0.0', () => {
        try {
          socket.setBroadcast(true);
        } catch {
          /* some networks refuse; unicast still works */
        }
        settled = true;
        this._hb = 0;
        if (!this.stealth) this.announce(true);
        this._heartbeat = setInterval(() => {
          this._hb += 1;
          if (!this.stealth) this.announce(this._hb % SWEEP_EVERY === 0);
        }, HEARTBEAT_MS);
        this._pruneTimer = setInterval(() => this._prune(), 1000);
        if (this._heartbeat.unref) this._heartbeat.unref();
        if (this._pruneTimer.unref) this._pruneTimer.unref();
        resolve();
      });
    });
  }

  _sendRaw(obj) {
    this._sendAll(obj);
  }

  announce(sweep = false) {
    this._sendAll(
      {
        t: 'hello',
        v: 1,
        id: this.id,
        name: this.name,
        kind: this.kind,
        port: this.httpPort,
        // 物理网卡地址：即使对方经由 VPN 虚拟网卡听到广播，也能回到真实局域网地址
        ips: localAddresses().map((a) => a.address).slice(0, 8),
        ts: Date.now(),
      },
      { sweep }
    );
  }

  broadcast(obj) {
    this._sendAll(obj);
  }

  sayBye() {
    this._sendAll({ t: 'bye', id: this.id, ts: Date.now() }, { force: true });
  }

  _onMessage(buf, rinfo) {
    if (this._stopped || this.stealth) return;
    let msg;
    try {
      msg = JSON.parse(buf.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id === this.id) return; // own broadcast
    this.stats.recv += 1;
    this.stats.lastRecvAt = Date.now();
    this.stats.lastFrom = rinfo && rinfo.address ? rinfo.address : '';
    this.stats.lastType = msg.t || '';

    if (msg.t === 'hello') {
      if (!msg.id || !msg.port) return;
      const existing = this.peers.get(msg.id);
      const now = Date.now();
      const peer = {
        id: msg.id,
        name: String(msg.name || '未知设备').slice(0, 40),
        kind: msg.kind || 'laptop',
        port: Number(msg.port),
        ip: choosePeerAddress(msg.ips, rinfo.address),
        lastSeen: now,
        joinedAt: existing ? existing.joinedAt : now,
      };
      this.peers.set(msg.id, peer);
      if (!existing) this.emit('join', peer);
      else if (existing.name !== peer.name || existing.port !== peer.port || existing.ip !== peer.ip) {
        this.emit('update', peer);
      }
      this.emit('peers');
    } else if (msg.t === 'bye') {
      if (this.peers.delete(msg.id)) {
        this.emit('leave', msg.id);
        this.emit('peers');
      }
    } else if (msg.t === 'tstate') {
      this.emit('tstate', msg);
    } else if (msg.t === 'activity') {
      this.emit('activity', msg);
    }
  }

  _prune() {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) {
        this.peers.delete(id);
        changed = true;
        this.emit('leave', id);
      }
    }
    if (changed) this.emit('peers');
  }

  getPeers() {
    return [...this.peers.values()];
  }

  getPeer(id) {
    return this.peers.get(id) || null;
  }

  setName(name) {
    this.name = name;
    this.announce();
  }

  setStealth(stealth) {
    const on = !!stealth;
    if (on === this.stealth) return;
    this.stealth = on;
    if (on) {
      this.sayBye();
      const ids = [...this.peers.keys()];
      this.peers.clear();
      for (const id of ids) this.emit('leave', id);
      this.emit('peers');
    } else {
      this.announce();
    }
  }

  stop() {
    if (this._stopped) return;
    this.sayBye();
    this._stopped = true;
    clearInterval(this._heartbeat);
    clearInterval(this._pruneTimer);
    try {
      this.socket && this.socket.close();
    } catch {
      /* ignore */
    }
    this.socket = null;
    for (const ent of this._senders.values()) {
      try {
        ent.socket.close();
      } catch {
        /* ignore */
      }
    }
    this._senders.clear();
  }
}

module.exports = { Discovery, DISCOVERY_PORT: DEFAULT_PORT, HEARTBEAT_MS, PEER_TIMEOUT_MS };