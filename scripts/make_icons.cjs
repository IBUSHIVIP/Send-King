#!/usr/bin/env node
/**
 * Generate every Send King icon / splash from the single source build/icon.svg.
 *
 * The SVG is rendered by Electron's Chromium canvas (gradients, filters, text and
 * shadows stay identical to the source file), then written to:
 *   - build/icon.png, build/icon.ico                  desktop / electron-builder
 *   - android/.../mipmap-<dpi>/ic_launcher*.png         legacy, round & adaptive foreground
 *   - android/.../drawable/ic_launcher_background.xml  adaptive gradient background
 *   - ios/.../AppIcon-512@2x.png                       opaque full-bleed iOS icon
 *   - android + iOS splash.png                         light launch screens
 *   - src/renderer/brand.png, src/mobile/shell/brand.png  in-app brand mark
 *
 * Usage (from the repo root):
 *   node scripts/make_icons.cjs
 *
 * No Python or native image tools required — only the Electron devDependency.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SVG_PATH = path.join(ROOT, 'build', 'icon.svg');

if (!process.versions.electron) {
  // Re-launch ourselves inside Electron (works on Windows / macOS / Linux).
  const electron = require('electron');
  const res = spawnSync(electron, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(res.status === null ? 1 : res.status);
}

const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-color-profile', 'srgb');

const SOURCE_SVG = fs.readFileSync(SVG_PATH, 'utf8');

/* ------------------------------------------------------------------ */
/* Browser-side renderer (runs inside Chromium via executeJavaScript)  */
/* ------------------------------------------------------------------ */
const PAGE_SCRIPT = String.raw`
const NS = 'http://www.w3.org/2000/svg';
const parser = new DOMParser();
const cache = { images: new Map(), artMetrics: null };

function buildSvg(kind, width, height) {
  const doc = parser.parseFromString(window.__ICON_SVG, 'image/svg+xml');
  const svg = doc.documentElement;
  const bgRects = [];
  for (const el of Array.from(svg.children)) {
    if (el.tagName === 'rect' && el.getAttribute('rx') === '116') bgRects.push(el);
  }
  if (kind === 'full' || kind === 'art') {
    bgRects.forEach((r) => r.remove());
  }
  if (kind === 'full') {
    const bg = doc.createElementNS(NS, 'rect');
    bg.setAttribute('x', '0');
    bg.setAttribute('y', '0');
    bg.setAttribute('width', '512');
    bg.setAttribute('height', '512');
    bg.setAttribute('fill', 'url(#bg2)');
    const dots = Array.from(svg.children).find((el) => el.tagName === 'g' && el.getAttribute('clip-path'));
    svg.insertBefore(bg, dots || svg.firstChild);
  }
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  return new XMLSerializer().serializeToString(svg);
}

function loadSvgImage(kind, width, height) {
  const key = kind + ':' + width + 'x' + height;
  if (cache.images.has(key)) return cache.images.get(key);
  const svgText = buildSvg(kind, width, height);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
  const promise = new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to rasterize SVG variant: ' + kind));
    img.src = url;
  });
  cache.images.set(key, promise);
  return promise;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { c, ctx };
}

// Rounded-square icon (exactly the uploaded SVG).
window.__renderIcon = async function (width, height) {
  const img = await loadSvgImage('rounded', width, height);
  const { c, ctx } = makeCanvas(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return c.toDataURL('image/png');
};

// Opaque full-bleed icon: same artwork on an edge-to-edge gradient (iOS / round masks).
window.__renderFull = async function (width, height) {
  const img = await loadSvgImage('full', width, height);
  const { c, ctx } = makeCanvas(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return c.toDataURL('image/png');
};

// Same full-bleed icon as raw RGB bytes (alpha channel stripped for the iOS AppIcon).
window.__renderFullRgb = async function (width, height) {
  const img = await loadSvgImage('full', width, height);
  const { ctx } = makeCanvas(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  const parts = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < rgb.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, rgb.subarray(i, i + CHUNK)));
  }
  return { width, height, b64: btoa(parts.join('')) };
};

// Full-bleed artwork clipped to a circle (legacy Android round icon).
window.__renderCircle = async function (size) {
  const img = await loadSvgImage('full', size, size);
  const { c, ctx } = makeCanvas(size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(img, 0, 0, size, size);
  ctx.restore();
  return c.toDataURL('image/png');
};

// Analyse the art-only layer once so adaptive foregrounds can be fitted to the safe circle.
window.__analyzeArt = async function () {
  if (cache.artMetrics) return cache.artMetrics;
  const SIZE = 1024;
  const img = await loadSvgImage('art', SIZE, SIZE);
  const { ctx } = makeCanvas(SIZE, SIZE);
  ctx.drawImage(img, 0, 0, SIZE, SIZE);
  const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
  let minX = SIZE, minY = SIZE, maxX = -1, maxY = -1;
  const pixels = [];
  const THRESHOLD = 20;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (data[(y * SIZE + x) * 4 + 3] > THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        pixels.push(x + 0.5, y + 0.5);
      }
    }
  }
  let cx = (minX + maxX + 1) / 2;
  let cy = (minY + maxY + 1) / 2;
  let rMax = 0;
  for (let i = 0; i < pixels.length; i += 2) {
    const dx = pixels[i] - cx;
    const dy = pixels[i + 1] - cy;
    const r = Math.sqrt(dx * dx + dy * dy);
    if (r > rMax) rMax = r;
  }
  cache.artMetrics = { size: SIZE, minX, minY, maxX, maxY, cx, cy, rMax };
  return cache.artMetrics;
};

// Android adaptive foreground: transparent canvas, artwork inside the safe zone circle
// (diameter = 61% of the 108dp layer, per Android's 66dp safe zone guidance).
window.__renderForeground = async function (size) {
  const m = await window.__analyzeArt();
  const img = await loadSvgImage('art', m.size, m.size);
  const { c, ctx } = makeCanvas(size, size);
  const factor = (0.305 * size) / m.rMax;
  ctx.translate(size / 2, size / 2);
  ctx.scale(factor, factor);
  ctx.translate(-m.cx, -m.cy);
  ctx.drawImage(img, 0, 0, m.size, m.size);
  return c.toDataURL('image/png');
};

// Launch screen: clean mist-white canvas + centered rounded icon with soft shadow.
// Returns raw RGB bytes (opaque) so the PNG stays small — splash bitmaps ship inside the apps.
window.__renderSplashRgb = async function (width, height) {
  const minSide = Math.min(width, height);
  const iconSize = Math.max(96, Math.round(minSide * 0.22));
  const icon = await loadSvgImage('rounded', iconSize, iconSize);
  const { ctx } = makeCanvas(width, height);
  ctx.fillStyle = '#F5F9FF';
  ctx.fillRect(0, 0, width, height);
  const x = Math.round((width - iconSize) / 2);
  const y = Math.round((height - iconSize) / 2);
  ctx.save();
  ctx.shadowColor = 'rgba(10, 40, 120, 0.26)';
  ctx.shadowBlur = Math.max(8, iconSize * 0.15);
  ctx.shadowOffsetY = Math.max(2, iconSize * 0.045);
  ctx.drawImage(icon, x, y, iconSize, iconSize);
  ctx.restore();
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  const parts = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < rgb.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, rgb.subarray(i, i + CHUNK)));
  }
  return { width, height, b64: btoa(parts.join('')) };
};
`;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
function dataUrlToBuffer(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Renderer did not return a PNG data URL');
  }
  return Buffer.from(dataUrl.slice(comma + 1), 'base64');
}

function writePng(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') throw new Error('Not a PNG: ' + file);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function listFiles(dir, name) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(p, name));
    else if (entry.name === name) out.push(p);
  }
  return out.sort();
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// Minimal truecolor (RGB, 8-bit, no alpha) PNG encoder — required for iOS AppIcons.
function encodeRgbPng(width, height, rgb) {
  if (rgb.length !== width * height * 3) throw new Error('RGB buffer size mismatch');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = require('node:zlib').deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Same RGB PNG, but with the PNG "Up" filter and max zlib compression — keeps the
// 2732px launch-splash bitmaps small (flat canvas + centered icon compresses ~20x).
function encodeRgbPngUp(width, height, rgb) {
  if (rgb.length !== width * height * 3) throw new Error('RGB buffer size mismatch');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1);
    const src = y * stride;
    if (y === 0) {
      raw[outRow] = 0; // None
      rgb.copy(raw, outRow + 1, src, src + stride);
    } else {
      raw[outRow] = 2; // Up
      const prev = src - stride;
      for (let i = 0; i < stride; i++) {
        raw[outRow + 1 + i] = (rgb[src + i] - rgb[prev + i]) & 0xff;
      }
    }
  }
  const idat = require('node:zlib').deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((entry, i) => {
    const o = i * 16;
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(entry.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += entry.png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

/* ------------------------------------------------------------------ */
/* Android adaptive-icon resources (gradient background + foreground)  */
/* ------------------------------------------------------------------ */
const ANDROID_BG_DRAWABLE = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr name="android:fillColor">
            <gradient
                android:startX="0"
                android:startY="0"
                android:endX="108"
                android:endY="108"
                android:type="linear">
                <item android:offset="0" android:color="#FFF7FBFF"/>
                <item android:offset="0.55" android:color="#FFE8F3FF"/>
                <item android:offset="1" android:color="#FFD4E8FF"/>
            </gradient>
        </aapt:attr>
    </path>
</vector>
`;

const ANDROID_BG_COLOR = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#E8F3FF</color>
</resources>
`;

const ANDROID_ADAPTIVE = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */
async function main() {
  if (!fs.existsSync(SVG_PATH)) throw new Error('Missing icon source: ' + SVG_PATH);

  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>window.__ICON_SVG = ${JSON.stringify(SOURCE_SVG).replace(/</g, '\\u003c')};</script><script>${PAGE_SCRIPT}</script></body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const render = async (fn, ...args) => dataUrlToBuffer(await js(`window.${fn}(${args.map((a) => JSON.stringify(a)).join(',')})`));
  const renderSplashPng = async (width, height) => {
    const rgb = await js(`window.__renderSplashRgb(${width}, ${height})`);
    return encodeRgbPngUp(rgb.width, rgb.height, Buffer.from(rgb.b64, 'base64'));
  };

  const written = [];

  // ---- desktop ----
  const iconPng = await render('__renderIcon', 1024, 1024);
  writePng(path.join(ROOT, 'build', 'icon.png'), iconPng);
  written.push('build/icon.png');

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoEntries = [];
  for (const size of icoSizes) {
    icoEntries.push({ size, png: await render('__renderIcon', size, size) });
  }
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), buildIco(icoEntries));
  // Runtime window / taskbar icon on Windows (bundled inside the app; Explorer's
  // taskbar icon cache is keyed by the AppID derived from this file's hash).
  fs.copyFileSync(path.join(ROOT, 'build', 'icon.ico'), path.join(ROOT, 'src', 'main', 'icon.ico'));
  written.push('build/icon.ico', 'src/main/icon.ico');

  // ---- in-app brand marks ----
  const brandPng = await render('__renderIcon', 256, 256);
  writePng(path.join(ROOT, 'src', 'renderer', 'brand.png'), brandPng);
  writePng(path.join(ROOT, 'src', 'mobile', 'shell', 'brand.png'), brandPng);
  written.push('src/renderer/brand.png', 'src/mobile/shell/brand.png');

  // ---- Android ----
  const res = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
  if (fs.existsSync(res)) {
    const metrics = await js('window.__analyzeArt()');
    console.log(
      `[icons] adaptive art metrics @1024: center=(${metrics.cx.toFixed(1)}, ${metrics.cy.toFixed(1)}), ` +
      `rMax=${metrics.rMax.toFixed(1)}px (${((metrics.rMax / metrics.size) * 100).toFixed(1)}% of layer)`
    );

    const legacy = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
    const foreground = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };
    for (const [dpi, size] of Object.entries(legacy)) {
      const dir = path.join(res, `mipmap-${dpi}`);
      writePng(path.join(dir, 'ic_launcher.png'), await render('__renderIcon', size, size));
      writePng(path.join(dir, 'ic_launcher_round.png'), await render('__renderCircle', size));
      written.push(`android mipmap-${dpi} legacy/round (${size}px)`);
    }
    for (const [dpi, size] of Object.entries(foreground)) {
      writePng(path.join(res, `mipmap-${dpi}`, 'ic_launcher_foreground.png'), await render('__renderForeground', size));
      written.push(`android mipmap-${dpi} foreground (${size}px)`);
    }
    fs.writeFileSync(path.join(res, 'drawable', 'ic_launcher_background.xml'), ANDROID_BG_DRAWABLE);
    fs.writeFileSync(path.join(res, 'values', 'ic_launcher_background.xml'), ANDROID_BG_COLOR);
    for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      fs.writeFileSync(path.join(res, 'mipmap-anydpi-v26', name), ANDROID_ADAPTIVE);
    }
    written.push('android adaptive-icon XML (gradient background + safe-zone foreground)');

    // ---- Android splashes (keep every existing file at its current size) ----
    const androidSplash = listFiles(res, 'splash.png');
    const splashCache = new Map();
    for (const file of androidSplash) {
      const { width, height } = pngSize(file);
      const key = `${width}x${height}`;
      if (!splashCache.has(key)) splashCache.set(key, await renderSplashPng(width, height));
      writePng(file, splashCache.get(key));
    }
    written.push(`android splash (${androidSplash.length} files)`);
  }

  // ---- iOS ----
  const iosIconDir = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
  if (fs.existsSync(iosIconDir)) {
    // Opaque full-bleed 1024px icon — encoded as RGB with no alpha channel for App Store / iOS.
    const rgb = await js('window.__renderFullRgb(1024, 1024)');
    writePng(
      path.join(iosIconDir, 'AppIcon-512@2x.png'),
      encodeRgbPng(rgb.width, rgb.height, Buffer.from(rgb.b64, 'base64'))
    );

    const iosSplashDir = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');
    if (fs.existsSync(iosSplashDir)) {
      const splash = await renderSplashPng(2732, 2732);
      for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
        writePng(path.join(iosSplashDir, name), splash);
      }
    }
    written.push('ios AppIcon + Splash (2732px)');
  }

  console.log(`[icons] rendered from build/icon.svg -> ${written.length} outputs`);
  for (const item of written) console.log('  - ' + item);
  win.destroy();
}

app.whenReady().then(async () => {
  try {
    await main();
    app.exit(0);
  } catch (err) {
    console.error('[icons] failed:', err && err.stack ? err.stack : err);
    app.exit(1);
  }
});

app.on('window-all-closed', () => {});