'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');

function newId() {
  return crypto.randomUUID();
}

function shortId(id) {
  return String(id || '').replace(/-/g, '').slice(0, 6).toUpperCase();
}

/** Delay helper */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Make a single path segment safe on every platform. */
function safeSegment(seg, fallback = '_') {
  let s = String(seg == null ? '' : seg).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim();
  s = s.replace(/[. ]+$/g, ''); // Windows rejects trailing dots/spaces
  if (!s || s === '.' || s === '..') return fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = '_' + s;
  return s;
}

/**
 * Turn a relative path supplied by a remote peer into a safe relative path
 * rooted at the download folder. Escapes and drive letters are stripped.
 */
function safeRelPath(rel, fallback = '_') {
  const raw = String(rel || '').replace(/\\/g, '/');
  const parts = raw
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => p.replace(/^[a-zA-Z]:$/, ''))
    .map((p) => safeSegment(p))
    .filter(Boolean);
  if (!parts.length) return fallback;
  return parts.join(path.sep);
}

function safeFileName(name) {
  return safeSegment(String(name || '').replace(/[\\/]/g, '_'), '设备');
}

/**
 * Virtual / VPN / proxy adapters (Clash, Mihomo, sing-box, WireGuard, Tailscale,
 * ZeroTier, TUN/TAP, Hyper-V, WSL, Docker, VMnet, VBoxNet, OpenVPN, …).
 * They must not be used for LAN discovery: broadcasts sent through a TUN
 * adapter (or a fake-ip 198.18.0.0/15 subnet) never reach the real LAN.
 */
const VIRTUAL_IFACE_RE =
  /(utun|^tun\d*|tunnel|^tap\d*|^wg\d*|wireguard|clash|mihomo|sing-?box|nekoray|nekobox|v2ray|shadowsocks|hysteria|tailscale|zerotier|^zt[a-z0-9]{5,}|vethernet|hyper-?v|wsl|docker|^br-|^veth|virbr|vmnet|vboxnet|virtualbox|vmware|parallels|npcap|loopback|^lo\d*$|^ppp\d*|^ccmni\d*|^rmnet\d*|openvpn|anyconnect|globalprotect|fortinet|sangfor|easyconnect|wintun|radmin|hamachi|astrill|letsvpn|vpn|proxy|awdl|^llw|^bridge\d*|^ap\d*|^gif\d*|^stf\d*|^anpi\d*|^meta$)/i;

/** 设备名统一清洗：去掉控制字符、多余空白并限制 32 字符（与设置接口上限一致）。 */
function cleanDeviceName(raw) {
  let name = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length > 32) name = name.slice(0, 32).trim();
  return name;
}

/** 旧版本/系统默认的占位名：升级后应自动替换成真实设备名。 */
const GENERIC_DEVICE_NAMES = new Set([
  '我的手机',
  '我的设备',
  '未知设备',
  'localhost',
  'localhost.localdomain',
  '127.0.0.1',
  'android',
  'iphone',
  'ipad',
]);

function isGenericDeviceName(raw) {
  return GENERIC_DEVICE_NAMES.has(cleanDeviceName(raw).toLowerCase());
}

/**
 * 读取移动端原生层写入的 device-info.json（Android: Settings.Global.DEVICE_NAME /
 * Build.MANUFACTURER + Build.MODEL；iOS: UIDevice.name / hostName）。
 */
function nativeDeviceName() {
  const file = process.env.SK_DEVICE_INFO_FILE;
  if (!file) return '';
  const raw = readJson(file, null);
  if (!raw || typeof raw !== 'object') return '';
  return cleanDeviceName(raw.name);
}

/** Address ranges that belong to virtual adapters and are useless for LAN traffic. */
function isVirtualAddress(address) {
  const p = String(address || '').split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) return true;
  if (p[0] === 0 || p[0] >= 224) return true;
  if (p[0] === 127) return true;
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true; // Clash / Mihomo fake-ip TUN
  if (p[0] === 169 && p[1] === 254) return true; // link-local
  return false;
}

/**
 * Android 原生层在 files/android-network.json 写入的真实 Wi-Fi / 以太网 IPv4 信息。
 * nodejs-mobile 的 os.networkInterfaces() 在部分机型上可能返回空列表或缺少 netmask，
 * 这里读取原生结果作为权威来源（仅在 SK_ANDROID_NET_FILE 存在时生效，桌面端不受影响）。
 */
function androidNetworkHints() {
  const file = process.env.SK_ANDROID_NET_FILE;
  if (!file) return [];
  const raw = readJson(file, []);
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const address = String(it.address || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address) || isVirtualAddress(address)) continue;
    const netmask = /^\d{1,3}(\.\d{1,3}){3}$/.test(String(it.netmask || '')) ? String(it.netmask) : '255.255.255.0';
    const name = String(it.name || 'android0');
    const transport = String(it.transport || '').toLowerCase();
    out.push({
      name,
      address,
      netmask,
      broadcast: it.broadcast ? String(it.broadcast) : '',
      ssid: it.ssid ? String(it.ssid) : '',
      transport: transport === 'wifi' || transport === 'ethernet' ? transport : '',
      virtual: VIRTUAL_IFACE_RE.test(name),
    });
  }
  return out;
}

/**
 * Enumerate external IPv4 interfaces. Physical NICs come first; virtual / VPN
 * adapters are skipped whenever at least one physical LAN interface exists.
 */
function lanInterfaces() {
  const physical = [];
  const virtual = [];
  const hints = androidNetworkHints();
  const hintAddresses = new Set(hints.map((h) => h.address));
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifaces)) {
      for (const info of list || []) {
        if (info.family !== 'IPv4' && info.family !== 4) continue;
        if (info.internal) continue;
        if (isVirtualAddress(info.address)) continue;
        if (hintAddresses.has(info.address)) continue; // 原生信息更完整，优先使用 hints
        const item = {
          name,
          address: info.address,
          netmask: info.netmask || '255.255.255.0',
          transport: '',
          ssid: '',
          virtual: VIRTUAL_IFACE_RE.test(name),
        };
        (item.virtual ? virtual : physical).push(item);
      }
    }
  } catch {
    /* ignore */
  }
  for (const item of hints) {
    (item.virtual ? virtual : physical).push({
      name: item.name,
      address: item.address,
      netmask: item.netmask,
      broadcast: item.broadcast || '',
      transport: item.transport || '',
      ssid: item.ssid || '',
      virtual: item.virtual,
    });
  }
  return physical.length ? physical : virtual;
}

function ipNum(ip) {
  const p = String(ip || '').split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

/** Directed broadcast for one interface (prefer native-provided broadcast if valid). */
function interfaceBroadcast(info) {
  if (info && typeof info.broadcast === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(info.broadcast)) {
    return info.broadcast;
  }
  const ip = String((info && info.address) || '').split('.').map(Number);
  const mask = String((info && info.netmask) || '255.255.255.0').split('.').map(Number);
  if (ip.length !== 4 || mask.length !== 4) return '';
  if (ip.some((n) => !Number.isFinite(n)) || mask.some((n) => !Number.isFinite(n))) return '';
  return ip.map((v, i) => (v & mask[i]) | (~mask[i] & 255)).join('.');
}

/** Broadcast targets annotated with the local interface they belong to. */
function lanBroadcastTargets() {
  const out = [];
  const seen = new Set();
  for (const info of lanInterfaces()) {
    const address = interfaceBroadcast(info);
    if (!address || seen.has(address)) continue;
    seen.add(address);
    out.push({ address, iface: info.address });
  }
  return out;
}

/** Compute directed broadcast addresses for every usable IPv4 interface. */
function broadcastAddresses() {
  const set = new Set(['255.255.255.255']);
  for (const t of lanBroadcastTargets()) set.add(t.address);
  return [...set];
}

/**
 * Enumerate the usable host addresses of every external IPv4 subnet, annotated
 * with the local interface IP they should be sent from.
 * Used as a unicast fallback for discovery on networks / platforms where
 * UDP broadcast is filtered (Android Wi-Fi power save, iOS multicast policy).
 */
function lanSubnetTargets() {
  const out = [];
  const self = new Set();
  const ifaces = lanInterfaces();
  for (const info of ifaces) self.add(info.address);
  for (const info of ifaces) {
    const ipNumSelf = ipNum(info.address);
    const maskNum = ipNum(info.netmask || '255.255.255.0');
    if (ipNumSelf == null || maskNum == null) continue;
    const net = (ipNumSelf & maskNum) >>> 0;
    const size = (~maskNum >>> 0) + 1;
    if (!size || size > 1024 || size < 4) continue; // skip /21 and larger (too noisy)
    for (let h = 1; h < size - 1; h++) {
      const addr = (net + h) >>> 0;
      const s = `${(addr >>> 24) & 255}.${(addr >>> 16) & 255}.${(addr >>> 8) & 255}.${addr & 255}`;
      if (!self.has(s)) out.push({ ip: s, iface: info.address });
    }
  }
  return out;
}

function subnetHosts() {
  return lanSubnetTargets().map((t) => t.ip);
}

/** List local IPv4 addresses (for the settings panel and hello advertisements). */
function localAddresses() {
  return lanInterfaces().map(({ name, address }) => ({ name, address }));
}

function sameSubnet(a, b, mask) {
  const x = ipNum(a);
  const y = ipNum(b);
  const m = ipNum(mask);
  if (x == null || y == null || m == null) return false;
  return ((x & m) >>> 0) === ((y & m) >>> 0);
}

/**
 * Choose the address to use for a peer discovered via UDP.
 * A peer may be heard through a VPN virtual adapter (or its advertised LAN IP
 * may be the only way back), so prefer an advertised address that is on one of
 * our physical LAN subnets, then the UDP source address.
 */
function choosePeerAddress(advertised, rinfoAddress) {
  const list = (Array.isArray(advertised) ? advertised : [])
    .map((ip) => String(ip || '').trim())
    .filter((ip) => ip && !isVirtualAddress(ip));
  const ifaces = lanInterfaces();
  for (const ip of list) {
    if (ifaces.some((it) => sameSubnet(ip, it.address, it.netmask))) return ip;
  }
  const src = String(rinfoAddress || '').trim();
  if (src && !isVirtualAddress(src)) return src;
  if (list.length) return list[0];
  return src || '127.0.0.1';
}

/** True when a peer IP is on one of our physical LAN subnets. */
function isSameLan(address) {
  if (isVirtualAddress(address)) return false;
  return lanInterfaces().some((it) => sameSubnet(address, it.address, it.netmask));
}

/**
 * Expand user supplied paths (files and folders) into a flat file list.
 * Each entry keeps its original absolute path and the relative path used on
 * the receiving side.
 */
function expandPaths(inputs, { maxFiles = 5000, maxDepth = 24 } = {}) {
  const results = [];
  const seen = new Set();

  function addFile(absPath, relPath, stat) {
    if (results.length >= maxFiles) return;
    if (seen.has(absPath)) return;
    seen.add(absPath);
    results.push({
      path: absPath,
      relPath,
      name: path.basename(absPath),
      size: stat.size,
    });
  }

  function walk(dir, relPrefix, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = relPrefix ? relPrefix + '/' + ent.name : ent.name;
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs, rel, depth + 1);
      else if (st.isFile()) addFile(abs, rel, st);
    }
  }

  for (const input of inputs || []) {
    if (!input) continue;
    const abs = path.resolve(input);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      const base = path.basename(abs) || '文件夹';
      walk(abs, base, 0);
    } else if (st.isFile()) {
      addFile(abs, path.basename(abs), st);
    }
  }
  return results;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * Small JSON HTTP call to a peer with a hard timeout.
 * Uses node:http directly (never fetch / env proxies) so LAN calls stay direct
 * even when the system runs a VPN / proxy client.
 */
function callJson(url, { method = 'GET', body, timeout = 5000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname.replace(/^\[|\]$/g, ''),
        port: u.port || undefined,
        path: u.pathname + u.search,
        method,
        agent: false,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () => {
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = null;
          }
          const status = res.statusCode || 0;
          finish(resolve, { ok: status >= 200 && status < 300, status, data });
        });
        res.on('error', (err) => finish(reject, err));
      }
    );
    req.setTimeout(timeout, () => {
      req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', (err) => finish(reject, err));
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = {
  newId,
  shortId,
  sleep,
  safeSegment,
  safeRelPath,
  safeFileName,
  VIRTUAL_IFACE_RE,
  isVirtualAddress,
  cleanDeviceName,
  isGenericDeviceName,
  nativeDeviceName,
  androidNetworkHints,
  lanInterfaces,
  lanBroadcastTargets,
  lanSubnetTargets,
  broadcastAddresses,
  subnetHosts,
  localAddresses,
  choosePeerAddress,
  isSameLan,
  expandPaths,
  readJson,
  writeJsonAtomic,
  callJson,
};