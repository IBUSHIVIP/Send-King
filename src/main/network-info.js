'use strict';

/**
 * 当前局域网连接信息（Send-圈左下角展示）。
 *
 * 取 lanInterfaces() 的物理网卡（已过滤 VPN / 代理 / 虚拟网卡），返回主网卡的类型
 * （Wi-Fi / 有线）、接口名、IPv4、子网掩码 / 前缀以及 Windows 下尽力读取到的 Wi-Fi SSID。
 * 结果短暂缓存，避免每次状态推送都去 spawn netsh；连网变化最多延迟几秒反映。
 */

const { execFileSync } = require('node:child_process');
const { lanInterfaces } = require('./util');

const CACHE_TTL_MS = 8000;
const SSID_TTL_MS = 15000;

const DEMO = {
  available: true,
  type: 'wifi',
  typeLabel: 'Wi-Fi',
  ssid: 'Send-King Lab',
  title: 'Wi-Fi · Send-King Lab',
  interfaceName: 'WLAN',
  ip: '192.168.3.24',
  netmask: '255.255.255.0',
  prefix: 24,
  interfaces: [
    { name: 'WLAN', address: '192.168.3.24', netmask: '255.255.255.0', prefix: 24, type: 'wifi', label: 'Wi-Fi' },
  ],
};

function typeLabelOf(type) {
  if (type === 'wifi') return 'Wi-Fi';
  if (type === 'ethernet') return '有线网络';
  if (type === 'lan') return '局域网';
  return '未连接';
}

/** "255.255.255.0" -> 24；非法掩码回退 24。 */
function prefixFromNetmask(mask) {
  const parts = String(mask || '')
    .split('.')
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 24;
  let bits = 0;
  let seenZero = false;
  for (const part of parts) {
    for (let b = 7; b >= 0; b--) {
      if ((part >> b) & 1) {
        if (seenZero) return bits;
        bits++;
      } else {
        seenZero = true;
      }
    }
  }
  return bits;
}

/**
 * 根据网卡名或原生层提供的 transport 推断连接类型。
 * 兼容中英文 Windows 接口名（WLAN / Wi-Fi / 以太网 / Ethernet）、Android（wlan0 / eth0）。
 */
function classifyType(name, transport) {
  const t = String(transport || '').toLowerCase();
  if (t === 'wifi' || t === 'wi-fi' || t === 'wlan') return 'wifi';
  if (t === 'ethernet' || t === 'wired') return 'ethernet';
  const n = String(name || '').toLowerCase();
  if (/(wi-?fi|wlan|wireless|^wl|无线)/.test(n)) return 'wifi';
  if (/(ethernet|^eth|^en\d|^eno|^enp|^lan\b|^lan\d|以太网|本地连接|有线)/.test(n)) return 'ethernet';
  return 'lan';
}

/** 从 `netsh wlan show interfaces` 输出里提取当前连接的 SSID（跳过 BSSID 行）。 */
function parseNetshSsid(text) {
  const m = /^\s*SSID\s*:\s*(.+?)\s*$/m.exec(String(text || ''));
  if (!m) return '';
  const ssid = m[1].trim();
  if (!ssid || ssid.startsWith('<')) return '';
  return ssid;
}

let ssidCache = { at: 0, value: '' };

function readWindowsWifiSsid(now = Date.now()) {
  if (process.platform !== 'win32') return '';
  if (now - ssidCache.at < SSID_TTL_MS) return ssidCache.value;
  let ssid = '';
  try {
    const buf = execFileSync('netsh', ['wlan', 'show', 'interfaces'], {
      timeout: 1500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    ssid = parseNetshSsid(buf.toString('utf8'));
    if (!ssid) {
      try {
        // 中文 Windows 的管道输出可能是 GBK，SSID 里含中文时需要按 GBK 再解一次
        ssid = parseNetshSsid(new TextDecoder('gbk').decode(buf));
      } catch {
        /* ignore */
      }
    }
  } catch {
    ssid = '';
  }
  ssidCache = { at: now, value: ssid };
  return ssid;
}

let cache = { at: 0, value: null };

function makeDemo() {
  return { ...DEMO, interfaces: DEMO.interfaces.map((x) => ({ ...x })) };
}

/** 读取当前局域网快照；SK_NETWORK_DEMO=1 时返回固定演示数据（截图 / 文档用）。 */
function getNetworkSnapshot(opts = {}) {
  if (process.env.SK_NETWORK_DEMO === '1') return makeDemo();
  const now = Date.now();
  const ttl = Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) >= 0 ? Number(opts.ttlMs) : CACHE_TTL_MS;
  if (!opts.force && cache.value && now - cache.at < ttl) return cache.value;

  let raw = [];
  try {
    raw = lanInterfaces().map((i) => ({
      name: String(i.name || ''),
      address: String(i.address || ''),
      netmask: String(i.netmask || '255.255.255.0'),
      transport: i.transport || '',
      ssid: i.ssid || '',
    }));
  } catch {
    raw = [];
  }
  const list = raw.map((i) => {
    const type = classifyType(i.name, i.transport);
    return {
      name: i.name,
      address: i.address,
      netmask: i.netmask,
      prefix: prefixFromNetmask(i.netmask),
      type,
      label: typeLabelOf(type),
    };
  });

  let snapshot;
  if (!list.length) {
    snapshot = {
      available: false,
      type: 'none',
      typeLabel: '未连接',
      ssid: '',
      title: '未连接局域网',
      interfaceName: '',
      ip: '',
      netmask: '',
      prefix: 0,
      interfaces: [],
    };
  } else {
    const primary = list[0];
    const hintSsid = raw.find((x) => x.ssid)?.ssid || '';
    const hasWifi = list.some((x) => x.type === 'wifi');
    const osSsid = hasWifi && !hintSsid ? readWindowsWifiSsid(now) : '';
    const ssid = hintSsid || osSsid;
    const typeLabel = typeLabelOf(primary.type);
    const title = primary.type === 'wifi' && ssid ? `${typeLabel} · ${ssid}` : typeLabel;
    snapshot = {
      available: true,
      type: primary.type,
      typeLabel,
      ssid,
      title,
      interfaceName: primary.name,
      ip: primary.address,
      netmask: primary.netmask,
      prefix: primary.prefix,
      interfaces: list,
    };
  }
  cache = { at: now, value: snapshot };
  return snapshot;
}

function clearNetworkCache() {
  cache = { at: 0, value: null };
  ssidCache = { at: 0, value: '' };
}

module.exports = {
  getNetworkSnapshot,
  clearNetworkCache,
  classifyType,
  parseNetshSsid,
  prefixFromNetmask,
  typeLabelOf,
};