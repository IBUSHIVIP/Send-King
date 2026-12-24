'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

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

/** Compute broadcast addresses for every external IPv4 interface. */
function broadcastAddresses() {
  const set = new Set(['255.255.255.255']);
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const info of list || []) {
        if (info.family !== 'IPv4' || info.internal) continue;
        const ip = info.address.split('.').map(Number);
        const mask = (info.netmask || '255.255.255.0').split('.').map(Number);
        if (ip.length !== 4 || mask.length !== 4) continue;
        const b = ip.map((v, i) => (v & mask[i]) | (~mask[i] & 255));
        set.add(b.join('.'));
      }
    }
  } catch {
    /* ignore */
  }
  return [...set];
}

/**
 * Enumerate the usable host addresses of every external IPv4 subnet.
 * Used as a unicast fallback for discovery on networks / platforms where
 * UDP broadcast is filtered (Android Wi-Fi power save, iOS multicast policy).
 */
function subnetHosts() {
  const out = [];
  const self = new Set();
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const info of list || []) {
        if (info.family === 'IPv4' && !info.internal) self.add(info.address);
      }
    }
    for (const list of Object.values(ifaces)) {
      for (const info of list || []) {
        if (info.family !== 'IPv4' || info.internal) continue;
        const ip = info.address.split('.').map(Number);
        const mask = (info.netmask || '255.255.255.0').split('.').map(Number);
        if (ip.length !== 4 || mask.length !== 4) continue;
        const ipNum = ((ip[0] << 24) | (ip[1] << 16) | (ip[2] << 8) | ip[3]) >>> 0;
        const maskNum = ((mask[0] << 24) | (mask[1] << 16) | (mask[2] << 8) | mask[3]) >>> 0;
        const net = ipNum & maskNum;
        const size = (~maskNum >>> 0) + 1;
        if (!size || size > 1024 || size < 4) continue; // skip /21 and larger (too noisy)
        for (let h = 1; h < size - 1; h++) {
          const addr = (net + h) >>> 0;
          const s = `${(addr >>> 24) & 255}.${(addr >>> 16) & 255}.${(addr >>> 8) & 255}.${addr & 255}`;
          if (!self.has(s)) out.push(s);
        }
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** List local IPv4 addresses (for the settings panel). */
function localAddresses() {
  const out = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifaces)) {
      for (const info of list || []) {
        if (info.family === 'IPv4' && !info.internal) out.push({ name, address: info.address });
      }
    }
  } catch {
    /* ignore */
  }
  return out;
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

/** Small JSON HTTP call to a peer with a hard timeout. */
async function callJson(url, { method = 'GET', body, timeout = 5000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  newId,
  shortId,
  sleep,
  safeSegment,
  safeRelPath,
  safeFileName,
  broadcastAddresses,
  subnetHosts,
  localAddresses,
  expandPaths,
  readJson,
  writeJsonAtomic,
  callJson,
};