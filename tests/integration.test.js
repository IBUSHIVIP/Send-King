'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// Short windows keep the test fast.
process.env.SK_DECISION_WINDOW_MS = '1800';
process.env.SK_INCOMING_WINDOW_MS = '1800';

const { SendKingApp } = require('../src/main/app');
const { sleep } = require('../src/main/util');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sendking-test-'));

function makeApp(key, name) {
  const dataDir = path.join(ROOT, key, 'data');
  const saveDir = path.join(ROOT, key, 'received');
  fs.mkdirSync(saveDir, { recursive: true });
  return new SendKingApp({ dataDir, saveDir, name, kind: 'laptop' });
}

async function api(app, method, p, body) {
  const res = await fetch(`http://127.0.0.1:${app.port}${p}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, data };
}

async function waitFor(label, fn, timeout = 12000, interval = 100) {
  const started = Date.now();
  let lastErr;
  while (Date.now() - started < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timeout: ${label}${lastErr ? ' :: ' + lastErr.message : ''}`);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function makeSourceFiles(dir) {
  fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
  const files = [];
  const small = path.join(dir, 'readme.txt');
  fs.writeFileSync(small, '你好，Send King！\nhello circle\n');
  files.push(small);
  const bin = path.join(dir, 'photos', 'random-1.bin');
  fs.writeFileSync(bin, crypto.randomBytes(1024 * 1024 * 2 + 137));
  files.push(bin);
  const nested = path.join(dir, 'photos', 'deep');
  fs.mkdirSync(nested, { recursive: true });
  const bin2 = path.join(nested, 'random-2.bin');
  fs.writeFileSync(bin2, crypto.randomBytes(300 * 1024));
  files.push(bin2);
  return files;
}

test('Send King core: circle discovery, single sender token, one-to-many share', async (t) => {
  const A = makeApp('a', '阿杰的笔记本');
  const B = makeApp('b', '小米 15');
  const C = makeApp('c', '办公室 PC');
  const apps = [A, B, C];
  // 只统计本测试创建的设备：同一局域网里可能正运行着真实的 Send King 实例
  const testIds = new Set(apps.map((app) => app.store.get().deviceId));
  const tp = (app) => app.getState().peers.filter((p) => testIds.has(p.id));
  t.after(async () => {
    for (const app of apps) await app.stop();
  });

  await A.start();
  await B.start();
  await C.start();

  // ---- 1. opening the app = joining the circle automatically
  await waitFor('A sees 2 peers', () => tp(A).length === 2);
  await waitFor('B sees 2 peers', () => tp(B).length === 2);
  await waitFor('C sees 2 peers', () => tp(C).length === 2);
  const stA0 = A.getState();
  const peersA0 = tp(A);
  assert.equal(peersA0.length, 2);
  assert.equal(peersA0[0].name === '小米 15' || peersA0[0].name === '办公室 PC', true);
  assert.equal(stA0.token.phase, 'idle');

  // ---- 2. token: only one sender at a time, others queue FIFO
  const r1 = await api(A, 'POST', '/api/token/action', { action: 'acquire' });
  assert.equal(r1.status, 200);
  await waitFor('A holds token', () => A.getState().token.holderId === A.store.get().deviceId);
  await waitFor('B sees A as holder', () => B.getState().token.holderId === A.store.get().deviceId);
  await waitFor('C sees A as holder', () => C.getState().token.holderId === A.store.get().deviceId);

  const rB = await api(B, 'POST', '/api/token/action', { action: 'acquire' });
  assert.equal(rB.status, 200);
  assert.equal(rB.data.result.granted, false);
  assert.equal(rB.data.result.position, 1);
  const rC = await api(C, 'POST', '/api/token/action', { action: 'acquire' });
  assert.equal(rC.data.result.granted, false);
  assert.equal(rC.data.result.position, 2);
  await waitFor('A queue has B then C', () => {
    const q = A.getState().token.queue.map((x) => x.id);
    return q.length === 2 && q[0] === B.store.get().deviceId && q[1] === C.store.get().deviceId;
  });

  // ---- 3. A publishes a folder + files to everyone
  const srcDir = path.join(ROOT, 'src');
  const files = makeSourceFiles(srcDir);
  const add = await api(A, 'POST', '/api/draft/add', { paths: [srcDir] });
  assert.equal(add.data.draft.files.some((f) => f.relPath.replace(/\\\\/g, '/') === 'src/photos/random-1.bin'), true);
  assert.equal(add.status, 200);
  assert.equal(add.data.draft.files.length, 3);
  assert.ok(add.data.draft.totalSize > 2 * 1024 * 1024);

  const pub = await api(A, 'POST', '/api/send/publish');
  assert.equal(pub.status, 200, JSON.stringify(pub.data));

  // B and C both get a confirmation card
  await waitFor('B incoming', () => B.getState().incoming.length === 1);
  await waitFor('C incoming', () => C.getState().incoming.length === 1);
  const incB = B.getState().incoming[0];
  const incC = C.getState().incoming[0];
  assert.equal(incB.files.length, 3);
  assert.equal(incB.fromName, '阿杰的笔记本');

  // B accepts only the txt file; C accepts everything
  const txtFile = incB.files.find((f) => f.name === 'readme.txt');
  const accB = await api(B, 'POST', `/api/incoming/${incB.id}/accept`, { fileIds: [txtFile.fileId] });
  assert.equal(accB.status, 200);
  const accC = await api(C, 'POST', `/api/incoming/${incC.id}/accept`, {});
  assert.equal(accC.status, 200);

  await waitFor('A finished sending', () => A.getState().sending === null && A.getState().history.length >= 1, 20000);
  const histA = A.getState().history[0];
  assert.equal(histA.direction, 'sent');
  assert.equal(histA.status, 'done');

  // B received only the txt file, contents identical
  await waitFor('B received', () => B.getState().receiving.length === 0 && B.getState().history.length >= 1);
  const recDirB = B.getState().history[0].openPath;
  const gotTxt = path.join(recDirB, 'src', 'readme.txt');
  assert.equal(fs.existsSync(gotTxt), true);
  assert.equal(sha256(gotTxt), sha256(files[0]));
  assert.equal(fs.existsSync(path.join(recDirB, 'src', 'photos', 'random-1.bin')), false);

  // C received all three, folder structure preserved
  await waitFor('C received', () => C.getState().receiving.length === 0 && C.getState().history.length >= 1);
  const recDirC = C.getState().history[0].openPath;
  assert.equal(sha256(path.join(recDirC, 'src', 'readme.txt')), sha256(files[0]));
  assert.equal(sha256(path.join(recDirC, 'src', 'photos', 'random-1.bin')), sha256(files[1]));
  assert.equal(sha256(path.join(recDirC, 'src', 'photos', 'deep', 'random-2.bin')), sha256(files[2]));

  // ---- 4. token released -> B (first in queue) is promoted automatically
  await waitFor('B promoted to holder', () => B.getState().token.holderId === B.store.get().deviceId && B.getState().token.phase === 'preparing');
  await waitFor('A sees B holder', () => A.getState().token.holderId === B.store.get().deviceId);
  assert.equal(A.getState().token.queue.length, 1);

  // ---- 5. B sends to A (accept) and C (reject)
  const addB = await api(B, 'POST', '/api/draft/add', { paths: [files[1]] });
  assert.equal(addB.status, 200);
  const pubB = await api(B, 'POST', '/api/send/publish');
  assert.equal(pubB.status, 200, JSON.stringify(pubB.data));
  await waitFor('A incoming from B', () => A.getState().incoming.length === 1);
  await waitFor('C incoming from B', () => C.getState().incoming.length === 1);
  await api(A, 'POST', `/api/incoming/${A.getState().incoming[0].id}/accept`, {});
  await api(C, 'POST', `/api/incoming/${C.getState().incoming[0].id}/reject`, {});
  await waitFor('B finished (mixed result)', () => B.getState().sending === null && B.getState().history[0].id !== histA.id, 20000);
  const histB = B.getState().history[0];
  assert.equal(histB.direction, 'sent');
  assert.equal(histB.status, 'done');
  assert.match(histB.detail, /已送达 1 台设备/);
  const recDirA = A.getState().history[0].openPath;
  await waitFor('A saved file', () => fs.existsSync(path.join(A.getState().history[0].openPath, 'random-1.bin')));
  assert.equal(sha256(path.join(recDirA, 'random-1.bin')), sha256(files[1]));
  // rejected receiver shows the updated state on the sender
  assert.equal(C.getState().incoming.length, 0);

  // ---- 6. C is promoted next, publishes, everyone rejects -> token released
  await waitFor('C promoted', () => C.getState().token.holderId === C.store.get().deviceId);
  await waitFor('C can prepare', () => C.getState().token.phase === 'preparing');
  await api(C, 'POST', '/api/draft/add', { paths: [files[0]] });
  const pubC = await api(C, 'POST', '/api/send/publish');
  assert.equal(pubC.status, 200, JSON.stringify(pubC.data));
  await waitFor('A incoming from C', () => A.getState().incoming.length === 1);
  await waitFor('B incoming from C', () => B.getState().incoming.length === 1);
  await api(A, 'POST', `/api/incoming/${A.getState().incoming[0].id}/reject`, {});
  // B lets it time out on purpose
  await waitFor('C sending null after reject/timeout', () => C.getState().sending === null, 10000);
  assert.equal(C.getState().history[0].status, 'rejected');
  await waitFor('token free', () => C.getState().token.holderId === null && C.getState().token.phase === 'idle');
  // B's pending card expired on its own
  await waitFor('B incoming expired', () => B.getState().incoming.length === 0, 5000);

  // ---- 7. queue cancel: B acquires, A queues, A cancels
  const acq = await api(B, 'POST', '/api/token/action', { action: 'acquire' });
  assert.equal(acq.status, 200);
  await waitFor('B holds again', () => B.getState().token.holderId === B.store.get().deviceId, 5000);
  await api(A, 'POST', '/api/token/action', { action: 'acquire' });
  await waitFor('A queued', () => A.getState().myToken.position === 1, 5000);
  await api(A, 'POST', '/api/token/action', { action: 'leave' });
  await waitFor('A no longer queued', () => A.getState().myToken.position === 0 && A.getState().token.queue.length === 0, 5000);
  await api(B, 'POST', '/api/token/action', { action: 'leave' });
  await waitFor('token free again', () => B.getState().token.holderId === null, 5000);

  // ---- 8. stealth mode hides a device and makes it ignore the circle
  const setStealth = await api(C, 'POST', '/api/settings', { stealth: true });
  assert.equal(setStealth.status, 200);
  await waitFor('A no longer sees C', () => tp(A).length === 1, 9000);
  await waitFor('B no longer sees C', () => tp(B).length === 1, 9000);
  await waitFor('C sees nobody', () => tp(C).length === 0, 3000);
  await api(C, 'POST', '/api/settings', { stealth: false });
  await waitFor('C is back', () => tp(A).length === 2 && tp(C).length === 2, 9000);

  // ---- 9. a fourth device appears automatically
  const D = makeApp('d', 'iPad');
  testIds.add(D.store.get().deviceId);
  await D.start();
  apps.push(D);
  await waitFor('D sees 3 peers', () => tp(D).length === 3, 9000);
  await waitFor('A sees D', () => tp(A).length === 3, 9000);
  assert.ok(D.getState().settings);
});

test('移动端上传：/api/draft/upload 把文件写入发件箱并加入草稿', async () => {
  process.env.SK_NO_SWEEP = '1';
  const dataDir = path.join(ROOT, 'upload', 'data');
  const saveDir = path.join(ROOT, 'upload', 'received');
  fs.mkdirSync(saveDir, { recursive: true });
  const U = new SendKingApp({ dataDir, saveDir, name: '手机', kind: 'phone' });
  await U.start();
  try {
    // 没有发送权时拒绝上传
    const denied = await fetch(`http://127.0.0.1:${U.port}/api/draft/upload`, {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent('a.txt'), 'content-type': 'application/octet-stream' },
      body: Buffer.from('nope'),
    });
    assert.equal(denied.status, 409);

    const acq = await api(U, 'POST', '/api/token/action', { action: 'acquire' });
    assert.equal(acq.status, 200, JSON.stringify(acq.data));
    await waitFor(
      'sole device holds token',
      () => {
        const s = U.getState();
        return s.myToken.isHolder && s.token.phase === 'preparing';
      },
      6000
    );

    const body = Buffer.from('hello from a phone webview');
    const res = await fetch(`http://127.0.0.1:${U.port}/api/draft/upload`, {
      method: 'POST',
      headers: {
        'x-file-name': encodeURIComponent('旅行照片.jpg'),
        'x-file-rel': encodeURIComponent('相册/旅行照片.jpg'),
        'content-type': 'application/octet-stream',
      },
      body,
    });
    assert.equal(res.status, 200, await res.clone().text());
    const st = U.getState();
    assert.equal(st.draft.files.length, 1);
    assert.equal(st.draft.files[0].name, '旅行照片.jpg');
    assert.equal(st.draft.files[0].relPath.split(/[\\/]/).join('/'), '相册/旅行照片.jpg');
    assert.equal(st.draft.files[0].size, body.length);

    // 上传的文件真实落盘在 dataDir/outbox 下
    const uploaded = fs.readdirSync(path.join(dataDir, 'outbox'));
    assert.equal(uploaded.length, 1);
    assert.equal(fs.readFileSync(path.join(dataDir, 'outbox', uploaded[0]), 'utf8'), body.toString('utf8'));

    // 移除草稿文件
    const rm = await api(U, 'POST', '/api/draft/remove', { fileId: st.draft.files[0].id });
    assert.equal(rm.status, 200);
    assert.equal(U.getState().draft.files.length, 0);
  } finally {
    delete process.env.SK_NO_SWEEP;
    await U.stop();
  }
});

test('应用内更新：版本比较与各平台安装包选择', () => {
  const { compareVersions, pickAsset } = require('../src/main/updater');
  assert.equal(compareVersions('1.2.0', '1.1.0'), 1);
  assert.equal(compareVersions('v1.1.1', '1.1.0'), 1);
  assert.equal(compareVersions('1.1.0', '1.1.0'), 0);
  assert.equal(compareVersions('1.1.0', '1.10.0'), -1);
  const assets = [
    { name: 'Send-King-1.2.0-win-x64.exe', browser_download_url: 'https://example.invalid/portable.exe', size: 85e6 },
    { name: 'Send-King-1.2.0-mac-arm64.dmg', browser_download_url: 'https://example.invalid/arm.dmg' },
    { name: 'Send-King-1.2.0-mac-x64.dmg', browser_download_url: 'https://example.invalid/x64.dmg' },
    { name: 'Send-King-1.2.0-linux-x86_64.AppImage', browser_download_url: 'https://example.invalid/linux.AppImage' },
    { name: 'Send-King-1.2.0-android.apk', browser_download_url: 'https://example.invalid/app.apk' },
    { name: 'Send-King-1.2.0-unsigned.ipa', browser_download_url: 'https://example.invalid/app.ipa' },
  ];
  assert.equal(pickAsset(assets, 'win32', 'x64').name, 'Send-King-1.2.0-win-x64.exe');
  assert.equal(pickAsset(assets, 'darwin', 'arm64').name, 'Send-King-1.2.0-mac-arm64.dmg');
  assert.equal(pickAsset(assets, 'darwin', 'x64').name, 'Send-King-1.2.0-mac-x64.dmg');
  assert.equal(pickAsset(assets, 'linux', 'x64').name, 'Send-King-1.2.0-linux-x86_64.AppImage');
  assert.equal(pickAsset(assets, 'android', 'arm64-v8a').name, 'Send-King-1.2.0-android.apk');
  assert.equal(pickAsset(assets, 'ios', 'arm64').name, 'Send-King-1.2.0-unsigned.ipa');
  // 免安装版是唯一 exe 时也能被选中
  assert.equal(pickAsset(assets, 'win32', 'x64').browser_download_url, 'https://example.invalid/portable.exe');
});

test('VPN / 代理兼容：过滤虚拟网卡地址并优先物理局域网地址', () => {
  const util = require('../src/main/util');
  // 虚拟网卡正则与地址判定（Clash fake-ip 198.18/15、APIPA、回环）
  assert.equal(util.isVirtualAddress('198.18.0.1'), true);
  assert.equal(util.isVirtualAddress('198.19.255.1'), true);
  assert.equal(util.isVirtualAddress('169.254.10.2'), true);
  assert.equal(util.isVirtualAddress('127.0.0.1'), true);
  assert.equal(util.isVirtualAddress('192.168.1.23'), false);
  for (const name of ['Meta', 'Clash', 'utun3', 'tun0', 'WireGuard Tunnel', 'Tailscale', 'vEthernet (WSL)', 'VMware Network Adapter VMnet8', 'TAP-Windows Adapter V9', 'docker0']) {
    assert.equal(util.VIRTUAL_IFACE_RE.test(name), true, name);
  }
  for (const name of ['WLAN', '以太网', 'Ethernet', 'Wi-Fi', 'en0', 'wlan0', 'eth0', 'enp3s0']) {
    assert.equal(util.VIRTUAL_IFACE_RE.test(name), false, name);
  }
  // 当前环境的广播地址 / 本机地址不得包含 VPN 虚拟网卡
  const addrs = util.localAddresses().map((a) => a.address);
  assert.ok(addrs.every((ip) => !util.isVirtualAddress(ip) && !/^198\.1[89]\./.test(ip)));
  assert.ok(util.broadcastAddresses().every((ip) => ip !== '198.18.0.3'));
  // 对端 hello 带物理地址时，即便 rinfo 来自假 IP 虚拟网卡，也应选物理地址
  assert.equal(util.choosePeerAddress(['192.168.1.50'], '198.18.0.7'), '192.168.1.50');
  assert.equal(util.choosePeerAddress([], '198.18.0.7'), '198.18.0.7');
  assert.equal(util.choosePeerAddress(['198.18.0.8', '10.99.99.9'], '198.18.0.7'), '10.99.99.9');
});

test('默认保存位置为桌面，旧版默认目录自动迁移', () => {
  const { defaultSaveDir, legacySaveDir, Store } = require('../src/main/config');
  const dir = defaultSaveDir(path.join('C:', 'Users', 'demo', 'Desktop'));
  assert.equal(path.basename(dir), 'Desktop');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-cfg-'));
  try {
    fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ saveDir: legacySaveDir(), deviceName: '旧设备' }));
    const st = new Store(tmp, { desktopDir: path.join('C:', 'Users', 'demo', 'Desktop'), name: '旧设备' });
    assert.equal(path.basename(st.get().saveDir), 'Desktop');
    // 用户自定义的目录保持不变
    const tmp2 = path.join(tmp, 'custom');
    fs.mkdirSync(tmp2, { recursive: true });
    fs.writeFileSync(path.join(tmp2, 'settings.json'), JSON.stringify({ saveDir: path.join(tmp, '我的文件夹') }));
    const st2 = new Store(tmp2, { desktopDir: path.join('C:', 'Users', 'demo', 'Desktop') });
    assert.equal(st2.get().saveDir, path.join(tmp, '我的文件夹'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('免安装版应用内更新：下载到临时目录并进入 downloaded 状态', async () => {
  const http = require('node:http');
  const { UpdateManager } = require('../src/main/updater');
  const payload = Buffer.from('MZ-fake-portable-exe');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const um = new UpdateManager({ currentVersion: '1.0.0', platform: 'win32', arch: 'x64', portable: true });
    assert.equal(um.getState().mode, 'portable');
    um._patch({
      status: 'available',
      mode: 'portable',
      latestVersion: '1.1.0',
      assetName: 'Send-King-1.1.0-win-x64.exe',
      downloadUrl: `http://127.0.0.1:${port}/Send-King-1.1.0-win-x64.exe`,
      size: payload.length,
    });
    const st = await um.download();
    assert.equal(st.status, 'downloaded');
    assert.equal(st.percent, 100);
    assert.ok(fs.existsSync(um._downloadedFile));
    assert.equal(fs.readFileSync(um._downloadedFile).length, payload.length);
    fs.rmSync(um._downloadedFile, { force: true });
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('Android 应用内更新：APK 下载到应用私有 updates 目录，安装交给原生桥', async () => {
  const http = require('node:http');
  const os = require('node:os');
  const path = require('node:path');
  const { UpdateManager } = require('../src/main/updater');
  const payload = Buffer.from('PK-fake-android-apk');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const updateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-apk-test-'));
  try {
    const port = srv.address().port;
    const um = new UpdateManager({ currentVersion: '1.2.0', platform: 'android', arch: 'arm64', apk: true, updateDir });
    assert.equal(um.getState().mode, 'apk');
    um._patch({
      status: 'available',
      mode: 'apk',
      latestVersion: '1.2.1',
      assetName: 'Send-King-1.2.1-android.apk',
      downloadUrl: `http://127.0.0.1:${port}/Send-King-1.2.1-android.apk`,
      size: payload.length,
    });
    const st = await um.download();
    assert.equal(st.status, 'downloaded');
    assert.equal(st.percent, 100);
    assert.equal(um._downloadedFile, path.join(updateDir, 'send-king-update.apk'));
    assert.equal(fs.readFileSync(um._downloadedFile).length, payload.length);
    assert.deepEqual(um.install(), { ok: false, needsNative: true });
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(updateDir, { recursive: true, force: true });
  }
});

test('Android 17 本地网络权限：清单声明、启动申请并提供界面授权入口', () => {
  const root = path.join(__dirname, '..');
  const manifest = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android\.permission\.ACCESS_LOCAL_NETWORK/);
  const activity = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'sendking', 'app', 'MainActivity.java'),
    'utf8'
  );
  assert.match(activity, /ACCESS_LOCAL_NETWORK/);
  assert.match(activity, /requestPermissions/);
  assert.match(activity, /localNetworkStatus/);
  assert.match(activity, /requestLocalNetwork/);
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  assert.match(renderer, /localNetworkBlocked/);
  assert.match(renderer, /grant-local-network/);
  // 同一个局域网内的所有设备自动组成一个圈：发现消息必须带 hello / tstate / activity 广播
  const discovery = fs.readFileSync(path.join(root, 'src', 'main', 'discovery.js'), 'utf8');
  assert.match(discovery, /t: 'hello'/);
  assert.match(discovery, /lanSubnetTargets\(\)/);
});

test('Android 17 本地网络权限门控后再启动 Node 内核（startMode=manual + 原生网络信息）', () => {
  const root = path.join(__dirname, '..');
  const cap = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));
  assert.equal(cap.plugins && cap.plugins.Nodejs && cap.plugins.Nodejs.startMode, 'manual');
  const shell = fs.readFileSync(path.join(root, 'src', 'mobile', 'shell', 'index.html'), 'utf8');
  assert.match(shell, /Plugins\.Nodejs/);
  assert.match(shell, /plugin\.start\(/);
  assert.match(shell, /localNetworkStatus/);
  assert.match(shell, /sk-local-network/);
  // Shell 里不能再用自动跳转的孤儿逻辑：必须授权后再 start 并探测本地服务
  assert.match(shell, /\/api\/state/);
  const activity = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'sendking', 'app', 'MainActivity.java'),
    'utf8'
  );
  assert.match(activity, /writeAndroidNetworkInfo/);
  assert.match(activity, /android-network\.json/);
  const mobileNode = fs.readFileSync(path.join(root, 'src', 'mobile', 'node', 'index.js'), 'utf8');
  assert.match(mobileNode, /SK_ANDROID_NET_FILE/);
});

test('Android 原生网卡信息（SK_ANDROID_NET_FILE）参与局域网网卡合并与逐接口广播目标', () => {
  const util = require('../src/main/util');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-nethint-'));
  const netFile = path.join(dir, 'android-network.json');
  fs.writeFileSync(netFile, JSON.stringify([{ name: 'wlan0', address: '10.88.66.23', netmask: '255.255.255.0', broadcast: '10.88.66.255' }]));
  const prev = process.env.SK_ANDROID_NET_FILE;
  process.env.SK_ANDROID_NET_FILE = netFile;
  try {
    const ifaces = util.lanInterfaces();
    assert.ok(ifaces.some((i) => i.address === '10.88.66.23' && i.name === 'wlan0'));
    const targets = util.lanBroadcastTargets();
    const t = targets.find((x) => x.address === '10.88.66.255');
    assert.ok(t, '应包含原生网卡对应的定向广播地址');
    assert.equal(t.iface, '10.88.66.23');
    assert.ok(util.broadcastAddresses().includes('10.88.66.255'));
    assert.ok(util.lanSubnetTargets().some((x) => x.iface === '10.88.66.23' && /^10\.88\.66\.\d+$/.test(x.ip)));
  } finally {
    if (prev === undefined) delete process.env.SK_ANDROID_NET_FILE;
    else process.env.SK_ANDROID_NET_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows 便携版静默更新：wscript VBS 原地替换且不依赖 cmd / ping', async () => {
  const { portableUpdateScript, UpdateManager } = require('../src/main/updater');
  const script = portableUpdateScript();
  assert.match(script, /WScript\.Sleep/);
  assert.match(script, /MoveFile/);
  assert.doesNotMatch(script, /\bcmd\b|ping\b|\/c\b/i);
  const updaterSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'updater.js'), 'utf8');
  assert.match(updaterSrc, /apply-update\.vbs/);
  assert.match(updaterSrc, /wscript\.exe/);
  assert.doesNotMatch(updaterSrc, /apply-update\.cmd/);

  if (process.platform !== 'win32') return;
  // 用 dumb .exe 走一遍真实替换：旧文件 -> .old，新文件 -> 目标文件
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-vbs-'));
  const target = path.join(dir, 'Send King.exe');
  const next = path.join(dir, 'download.exe');
  fs.writeFileSync(target, 'OLD-BINARY');
  fs.writeFileSync(next, 'NEW-BINARY');
  const vbs = path.join(dir, 'apply-update.vbs');
  fs.writeFileSync(vbs, script, 'ascii');
  const { spawnSync } = require('node:child_process');
  const r = spawnSync('wscript.exe', ['//nologo', '//B', vbs], {
    env: { ...process.env, SK_TARGET: target, SK_NEW: next, SK_TEST_NO_START: '1' },
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(r.status, 0, `wscript exit=${r.status} stderr=${String(r.stderr || '')}`);
  assert.equal(fs.readFileSync(target, 'utf8'), 'NEW-BINARY');
  assert.equal(fs.existsSync(target + '.old'), false);
  fs.rmSync(dir, { recursive: true, force: true });

  // UpdateManager 安装动作会启动 wscript（不启动 cmd），并触发 onQuit
  let quit = 0;
  const um = new UpdateManager({ currentVersion: '1.2.2', platform: 'win32', arch: 'x64', portable: true, updateDir: dir + '-mgr', onQuit: () => quit++ });
  fs.mkdirSync(dir + '-mgr', { recursive: true });
  const t2 = path.join(dir + '-mgr', 'app.exe');
  const n2 = path.join(dir + '-mgr', 'new.exe');
  fs.writeFileSync(t2, 'OLD');
  fs.writeFileSync(n2, 'NEW');
  const prevPortable = process.env.PORTABLE_EXECUTABLE_FILE;
  process.env.PORTABLE_EXECUTABLE_FILE = t2;
  try {
    um._downloadedFile = n2;
    um._applyPortableUpdate();
    await new Promise((res) => setTimeout(res, 2500));
    assert.equal(quit, 1);
    // 测试环境里不会重启 .exe，只校验替换脚本确实生成并被 wscript 执行
    assert.equal(fs.existsSync(path.join(dir + '-mgr', 'apply-update.vbs')), true);
  } finally {
    if (prevPortable === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;
    else process.env.PORTABLE_EXECUTABLE_FILE = prevPortable;
    try { fs.rmSync(dir + '-mgr', { recursive: true, force: true }); } catch {}
  }
});

test('v1.2.4 回归：更新重启不继承旧版 SK_VERSION，并暴露 /api/diag 诊断数据', async () => {
  const { portableUpdateEnv } = require('../src/main/updater');
  const env = portableUpdateEnv({ SK_VERSION: '1.2.2', SK_ANDROID_NET_FILE: '/tmp/x', FOO: '1' }, 'C:/a.exe', 'C:/b.exe');
  assert.equal(env.SK_VERSION, undefined);
  assert.equal(env.SK_ANDROID_NET_FILE, undefined);
  assert.equal(env.FOO, '1');
  assert.equal(env.SK_TARGET, 'C:/a.exe');
  assert.equal(env.SK_NEW, 'C:/b.exe');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const setIdx = mainSrc.indexOf('process.env.SK_VERSION = app.getVersion()');
  const reqIdx = mainSrc.indexOf("const { SendKingApp } = require('./app')");
  assert.ok(setIdx > 0 && reqIdx > setIdx, 'SK_VERSION 必须在 require("./app") 之前设置');

  const dataDir = path.join(ROOT, 'diag', 'data');
  const saveDir = path.join(ROOT, 'diag', 'received');
  fs.mkdirSync(saveDir, { recursive: true });
  const app = new SendKingApp({ dataDir, saveDir, name: '诊断机', kind: 'laptop' });
  await app.start();
  try {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/diag`);
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.equal(d.kind, 'laptop');
    assert.equal(typeof d.httpPort, 'number');
    assert.ok(Array.isArray(d.interfaces));
    assert.ok(Array.isArray(d.broadcastTargets));
    assert.ok(d.discovery && typeof d.discovery.sent === 'number' && typeof d.discovery.recv === 'number');
  } finally {
    await app.stop();
  }
});

test('v1.2.5 设备名称：优先读取原生真实设备名，自动迁移旧占位名并保留自定义名称', () => {
  const { Store } = require('../src/main/config');
  const { nativeDeviceName, isGenericDeviceName, cleanDeviceName, VIRTUAL_IFACE_RE } = require('../src/main/util');
  const prevName = process.env.SK_NAME;
  const prevInfo = process.env.SK_DEVICE_INFO_FILE;
  delete process.env.SK_NAME;

  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-name-'));
  const infoFile = path.join(t, 'device-info.json');
  fs.writeFileSync(infoFile, JSON.stringify({ name: 'vivo X80', platform: 'android' }));
  process.env.SK_DEVICE_INFO_FILE = infoFile;
  try {
    assert.equal(nativeDeviceName(), 'vivo X80');

    // 首次启动（没有 settings.json）直接使用原生层写入的设备名
    const fresh = new Store(path.join(t, 'fresh'), {});
    assert.equal(fresh.get().deviceName, 'vivo X80');

    // 旧版默认占位名 -> 升级后自动替换为真实设备名
    const migratedDir = path.join(t, 'migrated');
    fs.mkdirSync(migratedDir, { recursive: true });
    fs.writeFileSync(path.join(migratedDir, 'settings.json'), JSON.stringify({ deviceName: '我的手机' }));
    assert.equal(new Store(migratedDir, {}).get().deviceName, 'vivo X80');

    // 用户手动改过的名字保持不变
    const customDir = path.join(t, 'custom');
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(path.join(customDir, 'settings.json'), JSON.stringify({ deviceName: '小明的手机' }));
    assert.equal(new Store(customDir, {}).get().deviceName, '小明的手机');

    // 名称清洗：去控制字符、压缩空白、限制 32 字符
    assert.equal(cleanDeviceName('  My\tPC\n  '), 'My PC');
    assert.equal(cleanDeviceName('a'.repeat(40)).length, 32);
    fs.writeFileSync(infoFile, '{broken');
    assert.equal(nativeDeviceName(), '');
    assert.equal(isGenericDeviceName('我的手机'), true);
    assert.equal(isGenericDeviceName('小明的手机'), false);

    // 蜂窝网卡不应被当成物理局域网网卡
    assert.equal(VIRTUAL_IFACE_RE.test('ccmni2'), true);
    assert.equal(VIRTUAL_IFACE_RE.test('rmnet0'), true);
    assert.equal(VIRTUAL_IFACE_RE.test('wlan0'), false);
  } finally {
    if (prevName === undefined) delete process.env.SK_NAME;
    else process.env.SK_NAME = prevName;
    if (prevInfo === undefined) delete process.env.SK_DEVICE_INFO_FILE;
    else process.env.SK_DEVICE_INFO_FILE = prevInfo;
    fs.rmSync(t, { recursive: true, force: true });
  }

  // 原生层写入真实设备名的关键逻辑与移动端运行时接线
  const root = path.join(__dirname, '..');
  const java = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'sendking', 'app', 'MainActivity.java'), 'utf8');
  assert.match(java, /writeAndroidDeviceInfo\(\)/);
  assert.match(java, /Settings\.Global\.DEVICE_NAME/);
  assert.match(java, /device-info\.json/);
  const swift = fs.readFileSync(path.join(root, 'ios', 'App', 'App', 'AppDelegate.swift'), 'utf8');
  assert.match(swift, /UIDevice\.current\.name/);
  assert.match(swift, /device-info\.json/);
  const mobileNode = fs.readFileSync(path.join(root, 'src', 'mobile', 'node', 'index.js'), 'utf8');
  assert.match(mobileNode, /SK_DEVICE_INFO_FILE/);
  assert.doesNotMatch(mobileNode, /SK_NAME\s*=\s*['"]我的手机['"]/);
});

test('v1.2.7 Windows 任务栏图标：内置窗口图标与图标源同步，AppID 按图标哈希刷新', () => {
  const root = path.join(__dirname, '..');
  const buildIco = fs.readFileSync(path.join(root, 'build', 'icon.ico'));
  const runtimeIco = fs.readFileSync(path.join(root, 'src', 'main', 'icon.ico'));
  assert.ok(buildIco.length > 10000, 'build/icon.ico should contain the multi-size icon');
  assert.deepEqual(runtimeIco, buildIco, 'src/main/icon.ico must stay in sync with build/icon.ico');

  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  assert.match(mainSrc, /icon:\s*WINDOW_ICON/);
  assert.match(mainSrc, /function windowsAppUserModelId\(\)/);
  assert.match(mainSrc, /crypto\.createHash\('sha1'\)/);
  assert.match(mainSrc, /com\.sendking\.app\./);
  assert.match(mainSrc, /app\.setAppUserModelId\(windowsAppUserModelId\(\)\)/);
});

test('v1.2.8 UI 重构：顶部导航、圆角卡片、模式标签、统一确认弹窗与新手引导', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');

  // 顶部菜单：三个主导航项 + 滑动指示块 + 本机名称；不再有侧栏/底部 tabbar
  assert.match(html, /<header class="topbar" id="topbar">/);
  assert.equal((html.match(/class="nav-item"/g) || []).length, 3);
  assert.match(html, /id="nav-indicator"/);
  assert.match(html, /id="self-name"/);
  assert.doesNotMatch(html, /class="sidebar|class="tabbar|id="sidebar-self-name"/);
  assert.doesNotMatch(js, /sidebar-self-name|bubble-ring|clearArmed/);

  // v1.4.0 起设备节点改为圆形气泡（大圆内嵌圆形气泡）
  assert.match(css, /--radius-lg:\s*20px/);
  assert.match(css, /\.bubble\s*\{[\s\S]*?width:\s*var\(--node-dia\);\s*height:\s*var\(--node-dia\);[\s\S]*?border-radius:\s*50%/);
  assert.doesNotMatch(css, /--bubble\s*:/);
  assert.match(css, /--text-caption-2:\s*0\.6875rem/);

  // 一传多 / 指定设备：两个左右切换的 tag 标签与滑动拇指
  assert.match(js, /class="mode-tabs"[^>]*role="tablist"/);
  assert.match(js, /class="mode-thumb"/);
  assert.match(js, /data-targets-value="all"[^>]*>一传多</);
  assert.match(js, /data-targets-value="pick"[^>]*>指定设备</);
  assert.match(css, /\.mode-tabs\[data-mode="pick"\]\s+\.mode-thumb\s*\{\s*transform:\s*translateX\(100%\)/);

  // 二次确认统一弹窗：清空、放弃、取消发送/接收、移除信任设备、安装更新
  assert.match(html, /id="confirm-scrim"/);
  assert.match(js, /function confirmAction\(opts = \{\}\)/);
  for (const title of ['清空传输记录？', '放弃发送？', '退出排队？', '取消本次发送？', '停止接收？', '移除信任设备？', '重启并更新？', '安装更新？']) {
    assert.ok(js.includes(`title: '${title}'`), `missing confirm dialog: ${title}`);
  }
  assert.match(js, /async function onDocumentClick\(e\)/);
  assert.match(js, /resolveConfirm\(true\)/);
  assert.doesNotMatch(js, /confirm\(/);

  // 新手引导：4 步、首次自动展示、可跳过/重看
  assert.match(html, /id="onboard-scrim"/);
  assert.match(js, /const ONBOARDING_STEPS = \[/);
  assert.equal((js.match(/kicker: '0[1-4] · /g) || []).length, 4);
  assert.match(js, /ONBOARD_KEY = 'sk\.onboarding\.v1'/);
  assert.match(js, /function maybeAutoOnboarding\(\)/);
  assert.match(js, /data-action="show-onboarding"/);
  assert.match(js, /trapFocus\(\$\('#onboard-sheet'\), e\)/);

  // 正圆 Send-圈：宽高同为 ringSize，圆形气泡在圈内等比缩放排布
  assert.match(js, /const ringSize = Math\.max\(120, Math\.min\(w - marginX \* 2, h - topPad - bottomReserve - bottomPad\)\)/);
  assert.match(js, /const BUBBLE_REL = \{/);
  assert.match(js, /const BUBBLE_START = \{ 1: 0, 2: -90, 3: -90, 4: -135, 5: -90, 6: -90, 7: -90 \}/);
  assert.match(css, /\.stage::before\s*\{[\s\S]*?width:\s*var\(--ring\);\s*height:\s*var\(--ring\);\s*transform:\s*translate\(-50%, -50%\);\s*border-radius:\s*50%;\s*background:\s*var\(--ring-fill\)/);
  assert.match(css, /\.stage::after\s*\{[\s\S]*?width:\s*var\(--ring\);\s*height:\s*var\(--ring\);\s*transform:\s*translate\(-50%, -50%\);\s*border-radius:\s*50%/);
  // 圈视图精简：移除重复的页头标题与引导入口（引导仍保留在设置 → 帮助）
  assert.doesNotMatch(html, /id="circle-sub"/);
  assert.doesNotMatch(html, /data-action="show-onboarding"/);
  assert.match(js, /data-action="show-onboarding"/);

  // 新手引导 SVG 不得使用 CSS 渐变作为 fill（SVG fill 不支持渐变字符串，会渲染成黑色）
  assert.doesNotMatch(css, /\.ob-node[^{]*\{[^}]*fill:\s*var\(--node-/);
  assert.doesNotMatch(css, /\.ob-ring-fill[^{]*\{[^}]*fill:\s*var\(--ring-fill\)/);
});

test('v1.2.8 + v1.3.0 + v1.4.0 + v1.6.0 + v1.7.0 截图验收：24 张截图与 README 更新齐全', () => {
  const root = path.join(__dirname, '..');
  const shots = [
    '00-onboarding-light.png',
    '01-empty-circle-light.png',
    '02-circle-4devices-light.png',
    '03-device-detail-light.png',
    '04-preparing-light.png',
    '05-queued-light.png',
    '06-preparing-pick-light.png',
    '07-waiting-light.png',
    '08-incoming-light.png',
    '09-transferring-light.png',
    '10-receiving-light.png',
    '11-history-light.png',
    '12-settings-light.png',
    '13-circle-dark.png',
    '14-preparing-dark.png',
    '15-incoming-dark.png',
    '16-narrow-circle.png',
    '17-narrow-incoming.png',
    '18-confirm-dialog-light.png',
    '19-theme-fresh-light.png',
    '20-update-prompt-light.png',
    '21-update-downloading-light.png',
    '22-update-prompt-dark.png',
    '23-abandon-confirm-light.png',
  ];
  for (const name of shots) {
    const p = path.join(root, 'docs', 'screenshots', name);
    assert.ok(fs.existsSync(p), `missing screenshot ${name}`);
    assert.ok(fs.statSync(p).size > 15000, `screenshot too small ${name}`);
  }
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.ok(readme.includes('24 张'), 'README should mention 24 screenshots');
  assert.ok(readme.includes('一传多'), 'README should describe 一传多 / 指定设备');
  assert.ok(readme.includes('新手引导'), 'README should describe onboarding');
  assert.ok(!readme.includes('每页最多 8 台'), 'README should reflect 6 per page');
});

test('v1.2.9 更新检查改用 Electron net.fetch：信任系统证书（Steam++/代理/抓包根证书）并流式下载', async () => {
  const http = require('node:http');
  const os2 = require('node:os');
  const root = path.join(__dirname, '..');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const updaterSrc = fs.readFileSync(path.join(root, 'src', 'main', 'updater.js'), 'utf8');
  assert.match(mainSrc, /const \{[^}]*\bnet\b[^}]*\} = require\('electron'\)/);
  assert.match(mainSrc, /netFetch:\s*\(url, init\) => net\.fetch\(url, init\)/);
  assert.match(updaterSrc, /function defaultNetFetch\(\)/);
  assert.match(updaterSrc, /electron\.net\.fetch\(url, init\)/);
  assert.match(updaterSrc, /if \(this\.netFetch\) return this\._netGetJson\(url\)/);
  assert.match(updaterSrc, /if \(this\.netFetch\) return this\._netDownload\(url, dest\)/);
  // 证书类错误给出可操作的中文提示，不再直接暴露 Node 英文报错
  const { UpdateManager, describeNetError } = require('../src/main/updater');
  assert.match(describeNetError(new Error('unable to verify the first certificate')), /证书校验失败/);
  assert.match(describeNetError(new Error('net::ERR_CERT_AUTHORITY_INVALID')), /证书校验失败/);
  assert.equal(describeNetError(new Error('检查更新超时')), '检查更新超时');

  // 模拟桌面端 netFetch：本地 HTTP 提供 release + 302 跳转 + 分块文件流
  const payload = Buffer.alloc(64 * 1024 + 7, 7);
  const hitHeaders = [];
  const srv = http.createServer((req, res) => {
    hitHeaders.push(req.headers['user-agent'] || '');
    if (req.url === '/releases/latest') {
      const body = JSON.stringify({
        tag_name: 'v9.9.9',
        draft: false,
        html_url: 'https://github.com/IBUSHIVIP/Send-King/releases/tag/v9.9.9',
        body: '## v9.9.9',
        assets: [{ name: 'Send-King-9.9.9-win-x64.exe', size: payload.length, browser_download_url: `http://127.0.0.1:${srv.address().port}/redirect` }],
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/asset' });
      res.end();
    } else if (req.url === '/asset') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
      for (let i = 0; i < payload.length; i += 8192) res.write(payload.subarray(i, i + 8192));
      res.end();
    } else {
      res.writeHead(404);
      res.end('{}');
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const updateDir = fs.mkdtempSync(path.join(os2.tmpdir(), 'sk-netfetch-test-'));
  try {
    const um = new UpdateManager({
      currentVersion: '1.2.8',
      platform: 'win32',
      arch: 'x64',
      portable: true,
      updateDir,
      netFetch: (u, init) => fetch(u, init),
    });
    assert.equal(um.getState().mode, 'portable');
    const rel = await um._httpGetJson(`http://127.0.0.1:${srv.address().port}/releases/latest`);
    assert.equal(rel.tag_name, 'v9.9.9');
    um._patch({
      status: 'available',
      mode: 'portable',
      latestVersion: '9.9.9',
      assetName: rel.assets[0].name,
      downloadUrl: rel.assets[0].browser_download_url,
      size: rel.assets[0].size,
    });
    const done = await um.download();
    assert.equal(done.status, 'downloaded');
    assert.equal(done.percent, 100);
    assert.ok(fs.existsSync(um._downloadedFile));
    assert.deepEqual(fs.readFileSync(um._downloadedFile), payload);
    assert.ok(hitHeaders.every((h) => h === 'Send-King-Updater'), 'netFetch requests carry updater UA');
    // 404 → NO_RELEASE
    const srv404 = http.createServer((req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise((r) => srv404.listen(0, '127.0.0.1', r));
    try {
      await assert.rejects(
        () => um._httpGetJson(`http://127.0.0.1:${srv404.address().port}/x`),
        (e) => e.code === 'NO_RELEASE'
      );
    } finally {
      await new Promise((r) => srv404.close(r));
    }
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(updateDir, { recursive: true, force: true });
  }
});

test('v1.3.0 新手引导只提示一次：已读状态写入服务端设置并跨重启保留', async (t) => {
  const root = path.join(__dirname, '..');
  const { Store } = require('../src/main/config');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const httpSrc = fs.readFileSync(path.join(root, 'src', 'main', 'http.js'), 'utf8');
  const cfgSrc = fs.readFileSync(path.join(root, 'src', 'main', 'config.js'), 'utf8');

  // 默认未看过；update 只接受布尔值
  const dir = path.join(ROOT, 'v130-store');
  const saveDir = path.join(ROOT, 'v130-store-recv');
  fs.mkdirSync(saveDir, { recursive: true });
  const s1 = new Store(dir, { name: '测试机', saveDir });
  assert.equal(s1.get().onboardingSeen, false);
  assert.equal(s1.update({ onboardingSeen: 'yes' }).onboardingSeen, false);
  assert.equal(s1.update({ onboardingSeen: true }).onboardingSeen, true);
  // 重新加载磁盘设置后依然为 true（这就是“只弹一次”的依据）
  const s2 = new Store(dir, { name: '测试机', saveDir });
  assert.equal(s2.get().onboardingSeen, true);
  assert.match(cfgSrc, /onboardingSeen:\s*false/);
  assert.match(httpSrc, /'theme',\s*'onboardingSeen'/);

  // 渲染层：优先读服务端设置，关闭引导时写回服务端；localStorage 仅作旧版兼容
  assert.match(renderer, /if \(state && state\.settings && state\.settings\.onboardingSeen\) return true;/);
  assert.match(renderer, /state\.settings\.onboardingSeen = true/);
  assert.match(renderer, /api\('POST', '\/api\/settings', \{ onboardingSeen: true \}\)/);
  assert.match(renderer, /markOnboardingSeen\(\)/);

  // 真实 HTTP 往返 + 重启（新的随机端口，localStorage 已不可用）
  const dataDir = path.join(ROOT, 'v130-onboard', 'data');
  const recv = path.join(ROOT, 'v130-onboard', 'recv');
  fs.mkdirSync(recv, { recursive: true });
  const first = new SendKingApp({ dataDir, saveDir: recv, name: '测试机', kind: 'laptop' });
  await first.start();
  const port1 = first.port;
  try {
    const r = await api(first, 'POST', '/api/settings', { onboardingSeen: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.settings.onboardingSeen, true);
    assert.equal(first.getState().settings.onboardingSeen, true);
  } finally {
    await first.stop();
  }
  const second = new SendKingApp({ dataDir, saveDir: recv, name: '测试机', kind: 'laptop' });
  await second.start();
  t.after(async () => {
    await second.stop();
  });
  assert.notEqual(second.port, port1);
  assert.equal(second.getState().settings.onboardingSeen, true, 'onboardingSeen must survive restart on a new port');
});

test('v1.3.0 主题预设：随系统 / 明亮 / 黑暗 / 清新，含服务端持久化与原生标题栏同步', async (t) => {
  const root = path.join(__dirname, '..');
  const { Store, THEMES } = require('../src/main/config');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(root, 'src', 'main', 'preload.js'), 'utf8');
  const httpSrc = fs.readFileSync(path.join(root, 'src', 'main', 'http.js'), 'utf8');

  assert.deepEqual(THEMES, ['system', 'light', 'dark', 'fresh']);
  assert.match(renderer, /const THEME_VALUES = \['system', 'light', 'dark', 'fresh'\]/);
  for (const label of ['随系统', '明亮', '黑暗', '清新']) {
    assert.ok(renderer.includes(`'${label}'`), `missing theme label ${label}`);
  }
  assert.match(renderer, /role="radiogroup"/);
  assert.match(renderer, /data-action="set-theme" data-theme="\$\{value\}"/);
  assert.match(renderer, /case 'set-theme'/);
  assert.match(renderer, /function applyTheme\(theme, opts = \{\}\)/);
  assert.match(renderer, /document\.documentElement\.dataset\.theme =/);
  // CSS：显式深色块 + 清新块 + 默认跟随系统的深色媒体查询排除 light/fresh
  assert.match(css, /:root\[data-theme="dark"\]\s*\{/);
  assert.match(css, /:root\[data-theme="fresh"\]\s*\{/);
  assert.match(css, /:root:not\(\[data-theme="light"\]\):not\(\[data-theme="fresh"\]\)/);
  assert.match(css, /\.theme-picker\s*\{/);
  assert.match(css, /\.theme-option\s*\{/);
  // 原生层：主题同步到 titleBarOverlay 与窗口背景，preload 暴露 setTheme
  assert.match(mainSrc, /function applyNativeTheme\(theme\)/);
  assert.match(mainSrc, /ipcMain\.on\('app:set-theme'/);
  assert.match(mainSrc, /applyNativeTheme\(sk\.store\.get\(\)\.theme\)/);
  assert.match(mainSrc, /win\.setTitleBarOverlay\(overlayColors\(\)\)/);
  assert.match(preloadSrc, /setTheme: \(theme\) => ipcRenderer\.send\('app:set-theme', theme\)/);
  assert.match(httpSrc, /'theme',\s*'onboardingSeen'/);

  // 存储：默认 system，合法值落盘，非法值忽略
  const dir = path.join(ROOT, 'v130-theme');
  const saveDir = path.join(ROOT, 'v130-theme-recv');
  fs.mkdirSync(saveDir, { recursive: true });
  const st = new Store(dir, { name: '测试机', saveDir });
  assert.equal(st.get().theme, 'system');
  assert.equal(st.update({ theme: 'neon' }).theme, 'system');
  assert.equal(st.update({ theme: 'fresh' }).theme, 'fresh');
  assert.equal(new Store(dir, { name: '测试机', saveDir }).get().theme, 'fresh');

  // 真实 HTTP 往返
  const dataDir = path.join(ROOT, 'v130-theme-api', 'data');
  const recv = path.join(ROOT, 'v130-theme-api', 'recv');
  fs.mkdirSync(recv, { recursive: true });
  const app1 = new SendKingApp({ dataDir, saveDir: recv, name: '测试机', kind: 'laptop' });
  await app1.start();
  t.after(async () => {
    await app1.stop();
  });
  for (const theme of ['dark', 'light', 'fresh', 'system']) {
    const r = await api(app1, 'POST', '/api/settings', { theme });
    assert.equal(r.status, 200);
    assert.equal(r.data.settings.theme, theme);
    assert.equal(app1.getState().settings.theme, theme);
  }
});

test('v1.3.0 轻量化：零运行时依赖、移除 electron-updater、裁剪 dxcompiler.dll（v1.4.0 回退 in-process-gpu）', async () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const updaterSrc = fs.readFileSync(path.join(root, 'src', 'main', 'updater.js'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');

  // 运行时零第三方依赖；electron-updater 已彻底移除
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'no runtime dependencies');
  assert.ok(!pkg.devDependencies['electron-updater']);
  assert.ok(!lock.includes('node_modules/electron-updater'));
  assert.doesNotMatch(mainSrc, /electron-updater|electronUpdater/);
  assert.doesNotMatch(updaterSrc, /electron-updater|electronUpdater/);
  assert.doesNotMatch(renderer, /electron-updater|mode === 'auto'/);
  assert.doesNotMatch(updaterSrc, /_bindAuto|_onAutoError|quitAndInstall/);
  const { UpdateManager } = require('../src/main/updater');
  assert.equal(new UpdateManager({ currentVersion: '1.3.0', platform: 'win32', portable: true, netFetch: async () => {} }).getState().mode, 'portable');
  assert.equal(new UpdateManager({ currentVersion: '1.3.0', platform: 'android', apk: true, netFetch: async () => {} }).getState().mode, 'apk');
  assert.equal(new UpdateManager({ currentVersion: '1.3.0', platform: 'darwin', netFetch: async () => {} }).getState().mode, 'manual');

  // v1.4.0 回归：禁止启用 --in-process-gpu（v1.3.0 在 Windows 真机桌面导致整窗白屏）
  assert.doesNotMatch(mainSrc, /appendSwitch\('in-process-gpu'\)/);
  assert.match(mainSrc, /不要启用 --in-process-gpu/);

  // 打包钩子：win32 删除 dxcompiler.dll（约 24.6MB），其它平台不动
  assert.equal(pkg.build.afterPack, './scripts/after-pack.cjs');
  assert.equal(pkg.build.asar, true);
  assert.equal(pkg.build.compression, 'maximum');
  const hook = require('../scripts/after-pack.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-afterpack-'));
  try {
    const dll = path.join(tmp, 'dxcompiler.dll');
    fs.writeFileSync(dll, Buffer.alloc(128));
    await hook({ electronPlatformName: 'darwin', appOutDir: tmp });
    assert.equal(fs.existsSync(dll), true, 'non-win32 keeps dxcompiler.dll');
    await hook({ electronPlatformName: 'win32', appOutDir: tmp });
    assert.equal(fs.existsSync(dll), false, 'win32 strips dxcompiler.dll');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.4.0 启动自动检查更新弹窗、圆形气泡 Send-圈布局与几何约束', () => {
  const root = path.join(__dirname, '..');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const mobileSrc = fs.readFileSync(path.join(root, 'src', 'mobile', 'node', 'index.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');

  // 启动自动检查：桌面打包版与移动端启动后都会自动 check，结果经 SSE 推进升级询问弹窗
  assert.match(mainSrc, /if \(app\.isPackaged\) \{\s*setTimeout\(async \(\) => \{\s*try \{\s*await updater\.check\(\);/);
  assert.doesNotMatch(mainSrc, /发现新版本 \$\{st\.latestVersion\}，可在「设置」中更新/);
  assert.match(mobileSrc, /setTimeout\(async \(\) => \{\s*try \{\s*await sk\.updater\.check\(\);/);

  // 升级询问弹窗：版本、大小、格式化更新说明、稍后 / 立即更新、进度条
  assert.match(html, /id="update-scrim"/);
  assert.match(html, /id="update-title"/);
  assert.match(html, /id="update-meta"/);
  assert.match(html, /id="update-notes"/);
  assert.match(html, /id="update-progress"/);
  assert.match(html, /data-action="update-later"/);
  assert.match(html, /data-action="update-primary"/);
  assert.match(js, /function renderNotes\(md\)/);
  assert.match(js, /function renderUpdatePrompt\(\)/);
  assert.match(js, /function maybeUpdatePrompt\(force\)/);
  assert.match(js, /case 'update-later'/);
  assert.match(js, /case 'update-primary'/);
  assert.match(js, /trapFocus\(\$\('#update-sheet'\), e\)/);
  assert.match(js, /maybeUpdatePrompt\(true\)/);
  assert.match(js, /notes\.innerHTML = renderNotes\(u\.notes\)/);
  assert.match(js, /\.replace\(\/&\/g, '&amp;'\)/);
  assert.match(css, /\.update-scrim\s*\{\s*z-index:\s*70;/);
  assert.match(css, /\.incoming-sheet, \.confirm-sheet, \.onboard-sheet, \.update-sheet/);

  // 圆形气泡几何：所有设备（含本机）等权分布在同一条内环，相邻气泡不重叠、不越过边界
  const relSrc = js.match(/const BUBBLE_REL = (\{[\s\S]*?\});/);
  assert.ok(relSrc, 'BUBBLE_REL not found');
  const rel = Function(`return (${relSrc[1]})`)();
  for (let n = 1; n <= 7; n++) {
    const { orbit, dia } = rel[n];
    assert.ok(orbit + dia / 2 <= 0.8, `n=${n}: 气泡超出圆圈安全边界`);
    if (n >= 2) {
      const chord = 2 * orbit * Math.sin(Math.PI / n);
      assert.ok(chord > dia + 0.02, `n=${n}: 相邻气泡重叠`);
    }
  }
  assert.ok(rel[1].orbit + rel[1].ghost / 2 <= 0.7, '空圈占位气泡应在圈内');
  assert.ok(rel[1].orbit - (rel[1].dia + rel[1].ghost) / 2 >= 0.05, '空圈占位气泡不应压住中心的本机');
});

test('v1.4.1 单实例：重复启动直接退出并把已有窗口恢复聚焦，不再继续 boot', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');

  // 第二次启动拿不到单实例锁：只 quit，绝不注册 / 执行 boot（旧版缺少分支保护会继续启动本地服务并报 ERR_FAILED）
  assert.match(mainSrc, /isPrimaryInstance = app\.requestSingleInstanceLock\(\)/);
  assert.match(mainSrc, /if \(!isPrimaryInstance\) \{\s*(?:\/\/[^\n]*\n\s*)*app\.quit\(\);\s*\} else \{\s*app\.on\('second-instance', \(\) => focusMainWindow\(\)\);/);
  assert.equal((mainSrc.match(/app\.whenReady\(\)\.then\(boot\)/g) || []).length, 1);
  assert.match(mainSrc, /if \(isPrimaryInstance\) \{\s*app\.whenReady\(\)\.then\(boot\)/);

  // 聚焦已有窗口：还原最小化、短暂置顶绕过 Windows 前台锁定、聚焦并移到最上层
  assert.match(mainSrc, /function focusMainWindow\(\)/);
  assert.match(mainSrc, /win\.isMinimized\(\)\) win\.restore\(\)/);
  assert.match(mainSrc, /win\.setAlwaysOnTop\(true\);\s*win\.setAlwaysOnTop\(false\)/);
  assert.match(mainSrc, /win\.show\(\);\s*win\.focus\(\);\s*if \(process\.platform !== 'darwin'\) \{\s*try \{\s*win\.moveTop\(\);/);
  assert.match(mainSrc, /app\.focus\(\{ steal: true \}\)/);
  assert.match(mainSrc, /win\.once\('ready-to-show', \(\) => \{\s*win\.show\(\);\s*if \(focusRequested\) focusMainWindow\(\);/);
});

test('v1.5.0 三栏 Send-圈布局、Windows 便携版启动缓存与仅 Windows+Android 发布范围', async () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const cfgSrc = fs.readFileSync(path.join(root, 'src', 'main', 'config.js'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const yml = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

  // ---- 三栏布局：顶部通栏 + 左侧圈内设备 + 中间发送栏 + 右侧正圆 Send-圈
  const layoutAt = html.indexOf('class="circle-layout"');
  const stageAt = html.indexOf('class="stage" id="stage"');
  const sendAt = html.indexOf('id="send-panel"');
  const infoAt = html.indexOf('id="info-panel"');
  assert.ok(layoutAt > 0 && infoAt > layoutAt && sendAt > infoAt && stageAt > sendAt, 'DOM 顺序应为 圈内设备 → 发送栏 → Send-圈（与桌面三栏视觉顺序一致）');
  for (const id of ['send-panel', 'info-panel', 'side-overview', 'side-devices', 'side-recent', 'side-body', 'lan-card', 'device-popover']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.ok(!html.includes('id="side-devices-count"'), '设备台数只在标题副文案出现一次，避免重复');
  assert.match(html, /id="dock"/);
  assert.match(html, /id="receiving-dock"/);
  assert.match(html, /data-action="open-history"/);
  assert.ok(html.indexOf('id="dock"') > sendAt && html.indexOf('id="dock"') < stageAt, '发送面板 dock 应位于中间发送栏内');

  // CSS：≥1024px 三栏网格（设备 / 发送 / 圈）；左栏纵向发送面板 + 底部常驻发布按钮；窄屏默认单列圈优先
  assert.match(css, /@media \(min-width: 1024px\)\s*\{[\s\S]*?\.circle-layout\s*\{[\s\S]*?grid-template-columns: 248px 216px minmax\(0, 1fr\);[\s\S]*?grid-template-areas: "info send stage";/);
  assert.match(css, /\.circle-layout\s*\{\s*display:\s*flex;\s*flex-direction:\s*column;/);
  assert.match(css, /\.circle-layout > \.stage\s*\{\s*order:\s*1;\s*\}/);
  assert.match(css, /\.circle-layout > #send-panel\s*\{\s*order:\s*2;\s*\}/);
  assert.match(css, /\.circle-layout > #info-panel\s*\{\s*order:\s*3;\s*\}/);
  assert.match(css, /\.circle-layout > \.stage\s*\{[^}]*height:\s*100%/);
  assert.match(css, /\.side-panel--left \.dock-card\s*\{[^}]*background:\s*transparent/);
  assert.match(css, /\.side-panel--left \.dock-foot\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?bottom:\s*0;/);
  assert.match(css, /\.side-panel--left \.draft-chips\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.side-panel--left \.mode-tabs\s*\{[^}]*width:\s*100%/);
  assert.match(css, /\.side-panel--left \.device-chips\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.side-panel--left \.pill\s*\{[^}]*white-space:\s*normal/);
  assert.match(css, /\.side-body--send\s*\{[^}]*overflow-x:\s*hidden/);
  assert.match(css, /\.side-device-status\.is-active/);
  assert.match(css, /\.side-recent-ico\.is-received/);

  // 渲染逻辑：圈内设备由 SSE 状态驱动，按签名增量更新设备与最近传输，不在每次进度推送时重建整栏
  assert.match(js, /function renderSidePanel\(\)/);
  assert.match(js, /renderCircle\(\);\s*renderSidePanel\(\);\s*renderLanCard\(\);\s*renderDeviceDetail\(\);\s*renderDock\(\);/);
  assert.match(js, /sigs\.sideDevices !== devSig/);
  assert.match(js, /sigs\.sideRecent !== recentSig/);
  assert.match(js, /data-select-device="\$\{esc\(device\.id\)\}"/);
  assert.match(js, /class="side-device is-selectable"/);
  assert.match(js, /class="side-device is-clickable"/);
  assert.match(js, /r\.direction === 'received' \? '收到' : '发给'/);
  assert.match(js, /e\.target\.closest\('\[data-action="open-history"\]'\)/);
  assert.match(js, /switchView\('history'\)/);

  // ---- Windows 启动优化：便携版按版本缓存解压目录，并保留更新器依赖的 PORTABLE_EXECUTABLE_FILE 与 ExecWait
  const { patchPortableTemplate } = require('../scripts/patch-portable.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-portable-template-'));
  try {
    const fixture = path.join(tmpDir, 'portable.nsi');
    fs.writeFileSync(
      fixture,
      [
        '!include "common.nsh"',
        'Section',
        '  StrCpy $INSTDIR "$PLUGINSDIR\\app"',
        '  !ifdef UNPACK_DIR_NAME',
        '    StrCpy $INSTDIR "$TEMP\\${UNPACK_DIR_NAME}"',
        '  !endif',
        '',
        '  RMDir /r $INSTDIR',
        '  SetOutPath $INSTDIR',
        '',
        '  !insertmacro extractEmbeddedAppPackage',
        '',
        '  System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0\'',
        '  System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH").r0\'',
        '  ${StdUtils.GetAllParameters} $R0 0',
        '',
        '\tExecWait "$INSTDIR\\${APP_EXECUTABLE_FILENAME} $R0" $0',
        '  SetErrorLevel $0',
        '',
        '  SetOutPath $EXEDIR',
        '\tRMDir /r $INSTDIR',
        'SectionEnd',
        '',
      ].join('\n')
    );
    const r1 = patchPortableTemplate(fixture);
    assert.equal(r1.patched, true);
    const out = fs.readFileSync(fixture, 'utf8');
    assert.match(out, /SENDKING_PORTABLE_CACHE/);
    assert.match(out, /StrCpy \$INSTDIR "\$LOCALAPPDATA\\SendKing\\app-\$\{VERSION\}"/);
    assert.match(out, /IfFileExists "\$INSTDIR\\\.sendking-ready" 0 sendking_extract_app/);
    assert.match(out, /IfFileExists "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" sendking_cache_ready sendking_extract_app/);
    assert.match(out, /FileWrite \$9 "\$\{VERSION\}"/);
    assert.match(out, /sendking_cache_ready:\s*\n\s*System::Call 'Kernel32::SetEnvironmentVariable\(t, t\)i \("PORTABLE_EXECUTABLE_DIR"/);
    assert.match(out, /PORTABLE_EXECUTABLE_FILE/);
    assert.match(out, /ExecWait "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\} \$R0" \$0/);
    const exitPart = out.slice(out.indexOf('SetOutPath $EXEDIR'));
    assert.doesNotMatch(exitPart, /RMDir \/r \$INSTDIR/, '退出时不再删除缓存目录');
    assert.equal(patchPortableTemplate(fixture).patched, false, '补丁应幂等');
    // v1.8.0 起 Windows 改为 NSIS 安装版，不再构建便携版；补丁脚本仅作为历史兼容留存，afterPack 只负责瘦身
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const afterPackSrc = fs.readFileSync(path.join(root, 'scripts', 'after-pack.cjs'), 'utf8');
  assert.match(afterPackSrc, /dxcompiler\.dll/);
  assert.doesNotMatch(afterPackSrc, /patch-portable/);
  assert.ok(!pkg.build.portable || !('unpackDirName' in pkg.build.portable), '不再依赖每次启动解压到 TEMP 的 unpackDirName');

  // 主进程并行启动：setProxy 与本地服务并行；Store 启动时仅首次/迁移写盘
  assert.match(mainSrc, /Promise\.all\(\[sk\.start\(\), proxyReady\]\)/);
  assert.match(mainSrc, /function bootMark\(label\)/);
  assert.match(mainSrc, /bootMark\('window-loaded'\)/);
  assert.match(cfgSrc, /let dirty = !savedObj/);
  assert.match(cfgSrc, /if \(dirty\) this\._save\(\);/);
  const { Store } = require('../src/main/config');
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-store-nowrite-'));
  try {
    const saveDir = path.join(storeDir, 'recv');
    const first = new Store(path.join(storeDir, 'data'), { name: '测试机', saveDir });
    const settingsPath = path.join(storeDir, 'data', 'settings.json');
    assert.equal(first.get().deviceName, '测试机');
    assert.ok(fs.existsSync(settingsPath), '首次启动应写入默认设置');
    const mtime1 = fs.statSync(settingsPath).mtimeMs;
    await new Promise((r) => setTimeout(r, 40));
    const second = new Store(path.join(storeDir, 'data'), { name: '测试机', saveDir });
    assert.equal(second.get().deviceName, '测试机');
    assert.equal(fs.statSync(settingsPath).mtimeMs, mtime1, '设置未变化时重启不应重复写盘');
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }

  // ---- CI：只保留 windows + android 两个 job，不再打包 macOS / Linux / iOS；Windows 改为 NSIS 安装包
  const jobsPart = yml.split(/^jobs:\s*$/m)[1] || '';
  const jobNames = [...jobsPart.matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(jobNames, ['windows', 'android']);
  assert.match(yml, /electron-builder --win nsis --x64 --publish always/);
  assert.match(yml, /electron-builder --win nsis --x64 --publish never/);
  assert.doesNotMatch(yml, /patch-portable|--win portable/);
  assert.match(yml, /runs-on: windows-latest/);
  assert.match(yml, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(yml, /runs-on:\s*macos|macos-(?:latest|\d)|xcodebuild|AppImage|\.dmg|\.deb|\.ipa|^ {2}ios:/im);
  assert.doesNotMatch(yml, /matrix:/);
  assert.equal(pkg.build.win.target[0].target, 'nsis');
  assert.ok(!pkg.build.portable, '不再构建免安装便携版');

  // README 同步
  assert.match(readme, /当前 Release 仅构建这两个平台/);
  assert.match(readme, /圈内设备/);
  assert.match(readme, /LOCALAPPDATA/);
  assert.match(readme, /26 项测试/);
  assert.match(readme, /仅 Windows \/ Android/);
  assert.match(readme, /三栏/);
});

test('v1.6.0 局域网信息卡、设备等权无中心排布、左右栏去重与设备详情点击动画', async () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src', 'main', 'app.js'), 'utf8');
  const utilSrc = fs.readFileSync(path.join(root, 'src', 'main', 'util.js'), 'utf8');
  const activity = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'sendking', 'app', 'MainActivity.java'), 'utf8');

  // ---- 局域网信息模块：接口分类、SSID 解析、掩码前缀与演示快照
  const netInfo = require('../src/main/network-info');
  assert.equal(netInfo.classifyType('WLAN'), 'wifi');
  assert.equal(netInfo.classifyType('Wi-Fi 3'), 'wifi');
  assert.equal(netInfo.classifyType('wlan0'), 'wifi');
  assert.equal(netInfo.classifyType('以太网'), 'ethernet');
  assert.equal(netInfo.classifyType('Ethernet 2'), 'ethernet');
  assert.equal(netInfo.classifyType('eth0'), 'ethernet');
  assert.equal(netInfo.classifyType('android0', 'wifi'), 'wifi');
  assert.equal(netInfo.classifyType('usb0', 'ethernet'), 'ethernet');
  assert.equal(netInfo.classifyType('ppp0'), 'lan');
  assert.equal(netInfo.classifyType('ppp0', 'ethernet'), 'ethernet');
  assert.equal(netInfo.prefixFromNetmask('255.255.252.0'), 22);
  assert.equal(netInfo.prefixFromNetmask('255.255.255.0'), 24);
  assert.equal(netInfo.prefixFromNetmask('bad'), 24);
  assert.equal(netInfo.parseNetshSsid('    状态 : 已连接\n    SSID : Send King 5G\n    BSSID : aa:bb:cc'), 'Send King 5G');
  assert.equal(netInfo.parseNetshSsid('    BSSID : aa:bb:cc\n    SSID : <unknown>'), '');
  const hadDemo = process.env.SK_NETWORK_DEMO;
  process.env.SK_NETWORK_DEMO = '1';
  netInfo.clearNetworkCache();
  const demo = netInfo.getNetworkSnapshot({ force: true });
  assert.equal(demo.available, true);
  assert.equal(demo.type, 'wifi');
  assert.equal(demo.typeLabel, 'Wi-Fi');
  assert.equal(demo.ssid, 'Send-King Lab');
  assert.equal(demo.title, 'Wi-Fi · Send-King Lab');
  assert.equal(demo.ip, '192.168.3.24');
  assert.equal(demo.prefix, 24);
  assert.equal(demo.interfaceName, 'WLAN');
  assert.equal(netInfo.getNetworkSnapshot().title, 'Wi-Fi · Send-King Lab');
  if (hadDemo === undefined) delete process.env.SK_NETWORK_DEMO;
  else process.env.SK_NETWORK_DEMO = hadDemo;
  netInfo.clearNetworkCache();

  // 主进程状态中包含 network，且首次启动即可读取（不依赖移动端提示文件）
  assert.match(appSrc, /const \{ getNetworkSnapshot \} = require\('\.\/network-info'\)/);
  assert.match(appSrc, /network: getNetworkSnapshot\(\),/);
  assert.match(utilSrc, /transport: transport === 'wifi' \|\| transport === 'ethernet' \? transport : ''/);
  assert.match(activity, /private String activeTransport\(\)/);
  assert.match(activity, /private String currentWifiSsid\(\)/);
  assert.match(activity, /TRANSPORT_WIFI/);
  assert.match(activity, /\\"transport\\":\\"/);
  assert.match(activity, /\\"ssid\\":\\"/);

  const netApp = makeApp('v160-network', 'Network Probe');
  await netApp.start();
  try {
    const s = netApp.getState();
    assert.ok(s.network && typeof s.network === 'object', 'state.network should exist');
    assert.equal(typeof s.network.available, 'boolean');
    assert.ok(Array.isArray(s.network.interfaces));
    if (s.network.available) {
      assert.ok(['wifi', 'ethernet', 'lan'].includes(s.network.type));
      assert.ok(s.network.title && s.network.typeLabel);
      assert.match(s.network.ip, /^\d{1,3}(\.\d{1,3}){3}$/);
      assert.ok(s.network.interfaceName);
      assert.ok(s.network.prefix >= 1 && s.network.prefix <= 32);
    } else {
      assert.equal(s.network.type, 'none');
    }
  } finally {
    await netApp.stop();
  }

  // ---- 左下角局域网卡片：位于 stage 内、分页左侧，空圈时为文案让位
  const stageStart = html.indexOf('class="stage" id="stage"');
  const lanAt = html.indexOf('id="lan-card"');
  const pagerAt = html.indexOf('id="pager"');
  assert.ok(stageStart > 0 && lanAt > stageStart && pagerAt > lanAt, 'lan-card 应位于 stage 内且在分页之前');
  assert.match(js, /function renderLanCard\(\)/);
  assert.match(js, /const net = state\.network \|\| \{\};/);
  assert.match(js, /type === 'wifi' \? ICON\.wifi : ICON\.ethernet/);
  assert.match(js, /stage\.classList\.toggle\('has-pager', totalPages > 1\)/);
  assert.match(css, /\.lan-card\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?left:\s*14px;[\s\S]*?bottom:\s*14px;/);
  assert.match(css, /\.stage\.has-pager \.lan-card\s*\{[^}]*max-width:\s*calc\(100% - 150px\)/);
  assert.match(css, /\.lan-card\[data-type="ethernet"\] \.lan-ico/);
  assert.match(css, /\.lan-card\.is-offline \.lan-ico/);
  assert.match(css, /\.pager\s*\{[\s\S]*?right:\s*14px;[\s\S]*?bottom:\s*14px;/);
  assert.doesNotMatch(css, /\.pager\s*\{[\s\S]*?left:\s*50%;[\s\S]*?transform:\s*translateX\(-50%\);/);
  assert.match(css, /\.stage-empty\s*\{[\s\S]*?bottom:\s*72px;/);

  // ---- 圈内设备不再有中心：含本机在内等权分布在同一内环
  assert.match(js, /function allCircleDevices\(\)/);
  assert.match(js, /return \[\{ device: state\.self, isSelf: true \}, \.\.\.state\.peers\.map\(\(p\) => \(\{ device: p, isSelf: false \}\)\)\];/);
  assert.match(js, /for \(const item of pageDevices\) wanted\.set\(item\.device\.id, item\);/);
  assert.match(js, /const x = total > 1 \? Math\.cos\(start \+ \(i \* 2 \* Math\.PI\) \/ total\) \* orbitR : 0;/);
  assert.match(js, /const y = total > 1 \? Math\.sin\(start \+ \(i \* 2 \* Math\.PI\) \/ total\) \* orbitR : 0;/);
  assert.doesNotMatch(js, /selfRefs\.slot\.style\.transform = 'translate\(0px, 0px\)';/, '本机不应再固定居中');
  assert.doesNotMatch(js, /const selfDia =/);
  const relSrc = js.match(/const BUBBLE_REL = (\{[\s\S]*?\});/);
  const rel = Function(`return (${relSrc[1]})`)();
  for (let n = 1; n <= 7; n++) {
    const { orbit, dia } = rel[n];
    assert.ok(orbit + dia / 2 <= 0.8, `n=${n} 超出安全边界`);
    if (n >= 2) assert.ok(2 * orbit * Math.sin(Math.PI / n) > dia + 0.02, `n=${n} 相邻重叠`);
  }
  assert.equal((js.match(/pagePeers/g) || []).length, 0, '分页与布局统一按全部圈内设备处理，不再单独区分 peers');
  assert.match(css, /\.bubble-slot\.is-interactive \.bubble:hover/);
  assert.match(css, /\.bubble-slot\.is-interactive \.bubble:active/);

  // ---- 左右栏去重：左侧发送流程，右侧圈内设备目录 + 最近传输
  const prepFn = js.slice(js.indexOf('function prepareTargetsPanelHTML'), js.indexOf('function syncPrepare'));
  assert.ok(prepFn.length > 0);
  assert.doesNotMatch(prepFn, /device-chips|select-chip|data-select-device/, '左栏不再重复设备选择列表');
  assert.match(prepFn, /return `<p class="mode-hint">\$\{esc\(hint\)\}<\/p>`;/);
  assert.match(prepFn, /圈内设备/);

  const sideFn = js.slice(js.indexOf('function renderSidePanel'), js.indexOf('// --------------------------------------------------- 设备详情浮层'));
  assert.ok(sideFn.length > 0);
  assert.doesNotMatch(sideFn, /tokenText|发送权空闲|side-devices-count/, '右栏不再重复发送权状态与设备计数');
  assert.match(sideFn, /同频 \$\{devices\.length\} 台/);
  assert.match(sideFn, /点按设备勾选目标/);
  assert.match(sideFn, /点按查看详情/);
  assert.match(sideFn, /const meta = isSelf \? kindLabel\(device\.kind\) : \[kindLabel\(device\.kind\), ip\]\.filter\(Boolean\)\.join\(' · '\);/);
  assert.match(sideFn, /class="side-device is-clickable"[^>]*data-device-info=/);
  assert.match(sideFn, /class="side-device is-selectable"/);
  assert.match(sideFn, /side-chevron/);
  assert.ok(sideFn.indexOf('最近传输') === -1, '最近传输标题在静态 HTML 中，渲染函数只更新数据');
  assert.ok(!html.includes('id="side-devices-count"'));
  assert.match(html, /<h2 class="side-title">圈内设备<\/h2>/);
  assert.match(html, /id="side-overview">同频 1 台 · 点按查看详情/);
  assert.ok(!html.includes('<h3>设备</h3>'));

  // 圈顶部状态胶囊只显示发送权 / 进度，不再拼接「同频 N 台」
  assert.match(js, /const statusText = !t\.holderId && peers\.length === 0 \? '等待同频设备' : tokenText;/);
  assert.doesNotMatch(js, /同频 \$\{peers\.length \+ 1\} 台 · \$\{tokenText\}/);

  // 左侧发送栏：去掉空闲「发送权空闲」胶囊与占用态实时状态胶囊，避免和顶部重复
  assert.ok(!js.includes('occupied-activity'));
  assert.ok(!js.includes('updateOccupiedLive'));
  const idleFn = js.slice(js.indexOf('// 4) idle'), js.indexOf('function sendingPanelHTML'));
  assert.doesNotMatch(idleFn, /pill--green|发送权空闲/);
  const occupiedFn = js.slice(js.indexOf('// 3) someone else holds the token'), js.indexOf('// 4) idle'));
  assert.match(occupiedFn, /<span class="dock-title">发送权使用中<\/span>/);
  assert.doesNotMatch(occupiedFn, /pill pill--accent|occupied-activity/);

  // ---- 设备详情浮层：气泡与设备行均可点按，带点按回弹 / 涟漪动画
  assert.match(html, /<div class="device-popover" id="device-popover" role="dialog" aria-modal="false" aria-labelledby="device-popover-title" hidden><\/div>/);
  assert.match(js, /function openDeviceInfo\(id, anchorEl, trigger\)/);
  assert.match(js, /function closeDeviceInfo\(restoreFocus = true\)/);
  assert.match(js, /function positionDevicePopover\(\)/);
  assert.match(js, /function renderDeviceDetail\(forceOpen = false\)/);
  assert.match(js, /function pulseBubbleTap\(slot\)/);
  assert.match(js, /data-action="close-device-info"/);
  assert.match(js, /device-pop-grid/);
  assert.match(js, /device-pop-kicker/);
  assert.match(js, /每次接收前确认/);
  assert.match(js, /已信任 · 自动接收/);
  assert.match(js, /设备类型/);
  assert.match(js, /IP 地址/);
  assert.match(js, /port \? esc\(String\(port\)\) : '—'/);
  assert.match(js, /pop\.classList\.toggle\('is-sheet', sheet\)/);
  assert.match(js, /if \(deviceDetail && e\.key === 'Escape'\)/);
  assert.match(js, /el\.dataset\.deviceInfo/);
  assert.match(js, /const sameTrigger = deviceDetail && deviceDetail\.id === id && deviceDetail\.trigger === infoBtn;/);
  assert.match(js, /deviceDetail\) closeDeviceInfo\(false\);/);
  assert.match(js, /window\.addEventListener\('scroll', \(\) => \{\s*if \(deviceDetail\) positionDevicePopover\(\);\s*\}, true\)/);
  assert.match(js, /refs\.slot\.dataset\.deviceInfo = id;/);
  assert.match(js, /refs\.slot\.setAttribute\('aria-haspopup', 'dialog'\)/);
  assert.match(js, /refs\.slot\.tabIndex = 0;/);
  assert.match(js, /点按查看详情/);
  assert.match(js, /点按选为接收设备|点按\$\{selectedIds\.includes\(id\) \? '取消选择' : '选为接收设备'\}/);

  assert.match(css, /\.device-popover\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*50;/);
  assert.match(css, /\.device-popover\[hidden\]\s*\{\s*display:\s*none !important;/);
  assert.match(css, /@keyframes device-pop-in/);
  assert.match(css, /@keyframes device-sheet-in/);
  assert.match(css, /\.device-popover\.is-sheet\s*\{[\s\S]*?bottom:\s*calc\(10px \+ env\(safe-area-inset-bottom\)\);/);
  assert.match(css, /\.device-pop-close:focus-visible/);
  assert.match(css, /\.bubble-slot\.is-tapped \.bubble\s*\{\s*animation:\s*bubble-tap/);
  assert.match(css, /\.bubble-slot\.is-tapped::after\s*\{[\s\S]*?animation:\s*tap-ripple/);
  assert.match(css, /@keyframes bubble-tap\s*\{[\s\S]*?scale\(0\.91\)[\s\S]*?scale\(1\.055\)/);
  assert.match(css, /@keyframes tap-ripple/);
  assert.match(css, /\.bubble-slot\.is-interactive:focus-visible \.bubble/);
  assert.match(css, /\.side-device-meta\s*\{[\s\S]*?text-overflow:\s*ellipsis;/);
  assert.match(css, /button\.side-device\.is-clickable:focus-visible/);
  assert.ok(fs.existsSync(path.join(root, 'docs', 'screenshots', '03-device-detail-light.png')));
  assert.ok(fs.statSync(path.join(root, 'docs', 'screenshots', '03-device-detail-light.png')).size > 15000);
  assert.ok(fs.readFileSync(path.join(root, 'scripts', 'capture.js'), 'utf8').includes("process.env.SK_NETWORK_DEMO = '1'"));
});

test('v1.7.0 安卓启动修复、三栏重排、放弃发送确认偏好与选完即发', async (t) => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const transferSrc = fs.readFileSync(path.join(root, 'src', 'main', 'transfer.js'), 'utf8');
  const cfgSrc = fs.readFileSync(path.join(root, 'src', 'main', 'config.js'), 'utf8');
  const httpSrc = fs.readFileSync(path.join(root, 'src', 'main', 'http.js'), 'utf8');
  const buildSrc = fs.readFileSync(path.join(root, 'scripts', 'build-mobile.mjs'), 'utf8');

  // ---- 1) Android 启动即闪退：移动端 Node 运行时漏拷贝 network-info.js
  assert.match(buildSrc, /'network-info\.js'/, 'build-mobile 核心拷贝清单必须包含 network-info.js');
  assert.match(buildSrc, /requires \.\/\$\{req\}, but it is missing from mobile\/www\/nodejs/);
  execFileSync(process.execPath, ['scripts/build-mobile.mjs'], { cwd: root, stdio: 'pipe' });
  const nodeDir = path.join(root, 'mobile', 'www', 'nodejs');
  assert.ok(fs.existsSync(path.join(nodeDir, 'network-info.js')), 'mobile/www/nodejs/network-info.js 应已生成');
  assert.equal(
    fs.readFileSync(path.join(nodeDir, 'network-info.js'), 'utf8'),
    fs.readFileSync(path.join(root, 'src', 'main', 'network-info.js'), 'utf8')
  );
  for (const f of fs.readdirSync(nodeDir).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(nodeDir, f), 'utf8');
    for (const m of src.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
      const req = m[1];
      const candidates = [req, `${req}.js`, path.join(req, 'index.js')].map((p) => path.join(nodeDir, p));
      assert.ok(candidates.some((p) => fs.existsSync(p)), `mobile/${f} 的相对依赖 ./${req} 缺失`);
    }
  }
  const graph = execFileSync(process.execPath, ['-e', "require('./mobile/www/nodejs/app.js'); console.log('mobile module graph ok')"], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(graph, /mobile module graph ok/);

  // ---- 2) 三栏顺序：圈内设备最左 → 发送中间 → Send-圈最右；窄屏保持圈优先
  assert.match(html, /id="info-panel"[\s\S]*id="send-panel"[\s\S]*class="stage" id="stage"/);
  assert.match(css, /grid-template-columns: 248px 216px minmax\(0, 1fr\);/);
  assert.match(css, /grid-template-areas: "info send stage";/);
  assert.match(css, /\.circle-layout > \.stage\s*\{\s*order:\s*1;\s*\}/);
  assert.match(css, /\.circle-layout > #send-panel\s*\{\s*order:\s*2;\s*\}/);
  assert.match(css, /\.circle-layout > #info-panel\s*\{\s*order:\s*3;\s*\}/);

  // ---- 3) 放弃发送权确认弹窗：可勾选「每次放弃发送前都询问」，并可在设置中重新开启
  assert.match(html, /id="confirm-check-wrap"[\s\S]*id="confirm-check"[\s\S]*class="confirm-check-label" id="confirm-check-label"/);
  assert.match(js, /const checkWrap = \$\('#confirm-check-wrap'\);/);
  assert.match(js, /checkWrap\.hidden = false;/);
  assert.match(js, /checkEl\.checked = opts\.checkbox\.checked !== false;/);
  assert.match(js, /st\.opts\.checkbox \? \{ ok: !!result, checked: !!\(st\.checkEl && st\.checkEl\.checked\) \} : result/);
  assert.match(js, /checkbox: \{ label: '每次放弃发送前都询问', checked: true \}/);
  assert.match(js, /if \(ok && !res\.checked\) \{\s*state\.settings\.confirmAbandon = false;\s*api\('POST', '\/api\/settings', \{ confirmAbandon: false \}\);/);
  assert.match(js, /const ask = state\.settings\.confirmAbandon !== false;/);
  assert.match(js, /data-action="toggle-setting" data-setting="confirmAbandon"/);
  assert.match(js, /id="lbl-confirm-abandon">放弃发送前确认/);
  assert.match(cfgSrc, /confirmAbandon: true,/);
  assert.match(cfgSrc, /typeof patch\.confirmAbandon === 'boolean'/);
  assert.match(httpSrc, /'confirmAbandon'/);
  assert.match(css, /\.confirm-check\s*\{[\s\S]*?min-height:\s*44px;/);
  assert.match(css, /\.confirm-check\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(css, /\.confirm-check input:checked \+ \.check-box/);

  // ---- 4) 一步发送：选完文件 / 拖入即发布，保留指定设备入口与排队自动发送
  const quickFn = js.slice(js.indexOf('async function quickSend()'), js.indexOf('async function act(name, el)'));
  assert.ok(quickFn.length > 0);
  assert.match(quickFn, /action: 'acquire', paths, autoPublish: true/);
  assert.match(quickFn, /pickFilesMobile\(false, \{ autoPublish: true, releaseIfEmpty: true \}\)/);
  assert.match(js, /async function autoPublishDraft\(\)/);
  assert.match(js, /if \(opts\.autoPublish && okCount > 0\) await autoPublishDraft\(\);/);
  assert.match(js, /input\.addEventListener\('cancel', \(\) => \{/);
  const idleFn = js.slice(js.indexOf('// 4) idle'), js.indexOf('function sendingPanelHTML'));
  assert.match(idleFn, /data-action="quick-send"/);
  assert.match(idleFn, /<span>发送文件<\/span>/);
  assert.match(idleFn, /data-action="prepare-send"/);
  assert.match(idleFn, /指定设备发送/);
  assert.match(idleFn, /选好文件后立即发给圈内设备/);
  assert.doesNotMatch(idleFn, /点「发送文件」或把文件拖进窗口/);
  assert.match(js, /case 'prepare-send':[\s\S]*?action: 'acquire'[\s\S]*?\/api\/draft\/targets', \{ targets: \[\] \}/);
  assert.match(js, /const res = await api\('POST', '\/api\/token\/action', \{ action: 'acquire', paths, autoPublish: true \}\);/);
  assert.match(css, /\.dock-quick-alt\s*\{[\s\S]*?margin-top:\s*12px;/);
  assert.match(transferSrc, /async _tryAutoPublish\(\)/);
  assert.match(transferSrc, /return \{ granted: true, immediate: true, \.\.\.pub \};/);
  assert.match(transferSrc, /this\.intentAutoPublish = true;/);
  assert.match(transferSrc, /if \(hadIntent && auto\) \{[\s\S]*?this\._autoPublish = true;[\s\S]*?this\._tryAutoPublish\(\)\.catch/);
  assert.match(httpSrc, /queueIntent\(body\.paths \|\| \[\], \{ autoPublish: !!body\.autoPublish \}\)/);

  // ---- 行为验证：设置持久化 + 立即自动发布 + 排队轮到后自动发布
  const S = makeApp('v170-s', '发送端');
  const R = makeApp('v170-r', '接收端');
  t.after(async () => {
    await S.stop();
    await R.stop();
  });
  await S.start();
  await R.start();
  const sId = S.store.get().deviceId;
  const rId = R.store.get().deviceId;
  await waitFor(
    'v170 peers',
    () => S.getState().peers.some((p) => p.id === rId) && R.getState().peers.some((p) => p.id === sId),
    12000
  );
  await waitFor('v170 token leader synced', () => {
    const a = S.getState();
    const b = R.getState();
    return !!a.leaderId && a.leaderId === b.leaderId && a.token.leaderId === a.leaderId && a.token.phase === 'idle';
  }, 12000);

  assert.equal(S.getState().settings.confirmAbandon, true, '默认每次放弃发送前都确认');
  const off = await api(S, 'POST', '/api/settings', { confirmAbandon: false });
  assert.equal(off.status, 200);
  assert.equal(off.data.settings.confirmAbandon, false);
  await waitFor('confirmAbandon off', () => S.getState().settings.confirmAbandon === false);
  const on = await api(S, 'POST', '/api/settings', { confirmAbandon: true });
  assert.equal(on.data.settings.confirmAbandon, true);
  await waitFor('confirmAbandon on', () => S.getState().settings.confirmAbandon === true);

  const quick1 = path.join(ROOT, 'v170-quick-1.txt');
  fs.writeFileSync(quick1, 'quick send one\n');
  const acq = await api(S, 'POST', '/api/token/action', { action: 'acquire', paths: [quick1], autoPublish: true });
  assert.equal(acq.status, 200, JSON.stringify(acq.data));
  assert.equal(acq.data.result.granted, true);
  assert.equal(acq.data.result.published, true, '空闲时选完文件应立即发布');
  await waitFor('R incoming quick 1', () => R.getState().incoming.length === 1);
  assert.equal(R.getState().incoming[0].files[0].name, 'v170-quick-1.txt');
  await api(R, 'POST', `/api/incoming/${encodeURIComponent(R.getState().incoming[0].id)}/reject`, {});
  await waitFor('S quick 1 finished', () => S.getState().sending === null, 15000);
  await waitFor('S token idle after quick 1', () => {
    const st = S.getState();
    return st.token.holderId === null && st.token.phase === 'idle';
  }, 8000);

  const hold = await api(S, 'POST', '/api/token/action', { action: 'acquire' });
  assert.equal(hold.data.result.granted, true);
  await waitFor('S preparing token', () => S.getState().token.holderId === sId && S.getState().token.phase === 'preparing');
  const quick2 = path.join(ROOT, 'v170-quick-2.txt');
  fs.writeFileSync(quick2, 'quick send two\n');
  const queued = await api(R, 'POST', '/api/token/action', { action: 'acquire', paths: [quick2], autoPublish: true });
  assert.equal(queued.status, 200, JSON.stringify(queued.data));
  assert.equal(queued.data.result.granted, false);
  assert.equal(queued.data.result.position, 1);
  await waitFor('R queued', () => R.getState().myToken.position === 1);
  await api(S, 'POST', '/api/token/action', { action: 'leave' });
  await waitFor('R auto published after promotion', () => {
    const st = R.getState();
    return st.token.holderId === rId && !!st.sending && st.sending.phase === 'waiting';
  }, 12000);
  await waitFor('S incoming quick 2', () => S.getState().incoming.length === 1);
  assert.equal(S.getState().incoming[0].files[0].name, 'v170-quick-2.txt');
});

test('v1.8.0 Windows 安装包、安装目录数据存储、开机自启动与静默覆盖更新', async (t) => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const yml = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src', 'main', 'app.js'), 'utf8');
  const httpSrc = fs.readFileSync(path.join(root, 'src', 'main', 'http.js'), 'utf8');
  const rendererSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const installer = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8');

  // ---- 1. 打包配置：Windows 目标由 portable 改为 NSIS 安装包，可改安装目录、无管理员权限要求
  assert.equal(pkg.version, '1.8.0');
  assert.match(pkg.build.win.artifactName, /^Send-King-Setup-\$\{version\}-win-\$\{arch\}\.\$\{ext\}$/);
  assert.deepEqual(pkg.build.win.target, [{ target: 'nsis', arch: ['x64'] }]);
  assert.equal(pkg.build.portable, undefined);
  assert.equal(pkg.build.nsis.oneClick, false);
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.nsis.allowElevation, false);
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.match(yml, /name: Windows Installer/);
  assert.match(yml, /npx electron-builder --win nsis --x64 --publish always/);
  assert.match(yml, /gh release upload "\$TAG" release-assets\/\*\.apk --clobber/);
  assert.doesNotMatch(yml, /softprops\/action-gh-release/, 'Android 发布改用 gh release upload，避免与 electron-builder 并发建 Release 冲突');
  assert.match(yml, /gh release create "\$TAG" --draft --title "Send King \$TAG"/);

  // ---- 2. 安装 / 卸载脚本：自启动页、强制当前用户、更新保留 data、清理 LocalAppData 缓存
  assert.match(installer, /!macro customInit[\s\S]*?ReadRegStr \$0 HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "SendKing"[\s\S]*?!macroend/);
  assert.match(installer, /!macro customInstallMode[\s\S]*?StrCpy \$isForceCurrentInstall "1"[\s\S]*?!macroend/);
  assert.match(installer, /!macro customPageAfterChangeDir[\s\S]*?Page custom AutoStartPageCreate AutoStartPageLeave[\s\S]*?!macroend/);
  assert.match(installer, /登录 Windows 后自动启动 Send King/);
  assert.match(installer, /安装目录下的 data 文件夹/);
  assert.match(installer, /!macro customInstall[\s\S]*?WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "SendKing"/);
  assert.match(installer, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "SendKing"/);
  assert.match(installer, /Delete "\$LOCALAPPDATA\\\$\{APP_INSTALLER_STORE_FILE\}"/);
  assert.match(installer, /RMDir \/r "\$LOCALAPPDATA\\send-king-updater"/);
  assert.match(installer, /!macro customUnInstall[\s\S]*?\$\{IfNot\} \$\{isUpdated\}[\s\S]*?DeleteRegValue HKCU/);
  assert.match(installer, /!macro customRemoveFiles[\s\S]*?\$\{If\} \$\{isUpdated\}[\s\S]*?\$\{AndIf\} \$1 != "data"[\s\S]*?\$\{Else\}[\s\S]*?RMDir \/r "\$INSTDIR"[\s\S]*?!macroend/);
  // 覆盖更新遍历目录时必须以 FindNext 的 $1 / 错误标志判断结束；用 $0 句柄判断会在删除文件后死循环
  assert.match(installer, /\$\{DoWhile\} \$1 != ""/);
  assert.match(installer, /FindNext \$0 \$1\s*\r?\n\s*\$\{If\} \$\{Errors\}[\s\S]*?\$\{Break\}[\s\S]*?\$\{LoopWhile\} \$1 != ""/);
  assert.doesNotMatch(installer, /DoWhile\} \$0 != ""|LoopWhile\} \$0 != ""/);

  // ---- 3. 主进程：安装版在单实例锁与 ready 之前重定向所有路径到 <安装目录>\data
  const idxUserData = mainSrc.indexOf("app.setPath('userData', installedLayout.dataDir)");
  const idxLock = mainSrc.indexOf('app.requestSingleInstanceLock()');
  assert.ok(idxUserData > 0 && idxLock > 0 && idxUserData < idxLock, '数据路径重定向必须早于单实例锁');
  assert.match(mainSrc, /IS_INSTALLED_BUILD = app\.isPackaged && process\.platform === 'win32' && !process\.env\.PORTABLE_EXECUTABLE_FILE/);
  assert.match(mainSrc, /locations\.installedDataLayout\(path\.dirname\(process\.execPath\)\)/);
  for (const p of ['sessionData', 'logs', 'crashDumps', 'temp']) {
    assert.match(mainSrc, new RegExp(`app\\.setPath\\('${p}', installedLayout\\.`));
  }
  assert.match(mainSrc, /locations\.finalizeInstalledLayout\(installedLayout, installedLegacy\)/);
  assert.match(mainSrc, /new AutostartManager\(\{ exePath: process\.execPath \}\)/);
  assert.match(mainSrc, /new SendKingApp\(\{ dataDir, desktopDir: app\.getPath\('desktop'\), autostart, storage \}\)/);
  assert.match(mainSrc, /if \(!HAS_CUSTOM_DATA_DIR && !process\.env\.SK_MULTI\)/);
  assert.match(mainSrc, /const nsis = IS_INSTALLED_BUILD && !portable/);
  assert.match(mainSrc, /installedLayout\s*\?\s*installedLayout\.updatesDir/);
  assert.match(httpSrc, /'onboardingSeen', 'autoStart'/);
  assert.match(appSrc, /autoStartAvailable: !!this\.autoStartAvailable/);
  assert.match(appSrc, /storage: this\.storage/);
  assert.match(appSrc, /this\.autostart\.setEnabled\(want\)/);

  // ---- 4. 安装目录数据布局、旧便携版数据迁移与缓存清理
  const locations = require('../src/main/locations');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-v180-locations-'));
  try {
    const installDir = path.join(base, 'My Apps', 'Send King');
    const layout = locations.installedDataLayout(installDir);
    assert.equal(layout.installDir, path.resolve(installDir));
    assert.equal(layout.dataDir, path.join(path.resolve(installDir), 'data'));
    for (const key of ['sessionDir', 'logsDir', 'crashDumpsDir', 'tempDir', 'updatesDir']) {
      assert.ok(layout[key].startsWith(layout.dataDir + path.sep), `${key} 必须位于安装目录 data 下`);
    }
    locations.ensureInstalledDirs(layout);
    for (const dir of [layout.dataDir, layout.sessionDir, layout.logsDir, layout.crashDumpsDir, layout.tempDir, layout.updatesDir]) {
      assert.ok(fs.existsSync(dir), `应创建目录 ${dir}`);
    }

    const env = {
      APPDATA: path.join(base, 'Roaming'),
      LOCALAPPDATA: path.join(base, 'Local'),
      TEMP: path.join(base, 'SysTemp'),
      TMP: path.join(base, 'SysTemp'),
      SystemRoot: 'C:\\Windows',
    };
    const legacyApp = path.join(env.APPDATA, 'Send King');
    fs.mkdirSync(legacyApp, { recursive: true });
    fs.writeFileSync(path.join(legacyApp, 'settings.json'), JSON.stringify({ deviceName: '旧便携版设备', theme: 'fresh', confirmAbandon: true }));
    fs.writeFileSync(path.join(legacyApp, 'history.json'), JSON.stringify([{ id: 'old-1' }]));
    fs.writeFileSync(path.join(legacyApp, 'Cache.bin'), 'cache');
    const oldPortable = path.join(env.LOCALAPPDATA, 'SendKing', 'app-1.7.0');
    fs.mkdirSync(oldPortable, { recursive: true });
    fs.writeFileSync(path.join(oldPortable, 'dummy.dll'), 'old');
    const oldUpdaterCache = path.join(env.LOCALAPPDATA, 'send-king-updater');
    fs.mkdirSync(oldUpdaterCache, { recursive: true });
    fs.writeFileSync(path.join(oldUpdaterCache, 'installer.exe'), 'installer-cache');
    const oldTempUpdate = path.join(env.TEMP, 'send-king-update');
    fs.mkdirSync(oldTempUpdate, { recursive: true });
    fs.writeFileSync(path.join(oldTempUpdate, 'Send-King-1.7.0-win-x64.exe'), 'old-setup');
    fs.writeFileSync(path.join(env.TEMP, 'other-app.tmp'), 'keep');

    // 安装目录 data 中已有的上次更新安装包与临时文件会在启动时清理
    fs.writeFileSync(path.join(layout.updatesDir, 'Send-King-Setup-1.7.0-win-x64.exe'), 'old-setup');
    fs.writeFileSync(path.join(layout.updatesDir, 'apply-update.vbs'), 'old-script');
    fs.writeFileSync(path.join(layout.tempDir, 'leftover.tmp'), 'leftover');

    const legacy = locations.legacyLocations(env, 'win32');
    assert.deepEqual(legacy.appDataDirs, [legacyApp, path.join(env.APPDATA, 'send-king')]);
    assert.deepEqual(legacy.oldUpdateDirs, [oldTempUpdate]);
    assert.deepEqual(legacy.oldPortableCaches, [path.join(env.LOCALAPPDATA, 'SendKing')]);
    assert.deepEqual(legacy.oldUpdaterCacheDirs, [oldUpdaterCache]);

    const result = locations.finalizeInstalledLayout(layout, legacy);
    assert.equal(result.migration.migrated, true);
    assert.equal(result.migration.from, legacyApp);
    const migratedSettings = JSON.parse(fs.readFileSync(path.join(layout.dataDir, 'settings.json'), 'utf8'));
    assert.equal(migratedSettings.deviceName, '旧便携版设备');
    assert.equal(migratedSettings.theme, 'fresh');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(layout.dataDir, 'history.json'), 'utf8')), [{ id: 'old-1' }]);
    assert.equal(fs.existsSync(legacyApp), false, '迁移后应清理旧 AppData 目录');
    assert.equal(fs.existsSync(path.join(env.LOCALAPPDATA, 'SendKing')), false, '应清理旧免安装缓存');
    assert.equal(fs.existsSync(oldUpdaterCache), false, '应清理旧更新缓存');
    assert.equal(fs.existsSync(oldTempUpdate), false, '应清理旧 TEMP 更新包目录');
    assert.equal(fs.existsSync(path.join(env.TEMP, 'other-app.tmp')), true, '不能误删其它程序的临时文件');
    assert.equal(fs.existsSync(path.join(layout.updatesDir, 'Send-King-Setup-1.7.0-win-x64.exe')), false);
    assert.equal(fs.existsSync(path.join(layout.updatesDir, 'apply-update.vbs')), false);
    assert.equal(fs.existsSync(path.join(layout.tempDir, 'leftover.tmp')), false);

    // 已有新设置时不覆盖；且如果安装目录恰好位于旧缓存目录内，不能删除旧缓存（否则会删掉自己）
    fs.writeFileSync(path.join(layout.dataDir, 'settings.json'), JSON.stringify({ deviceName: '新安装版' }));
    locations.ensureInstalledDirs(layout);
    const again = locations.migrateLegacyData(layout, legacy);
    assert.equal(again.migrated, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(layout.dataDir, 'settings.json'), 'utf8')).deviceName, '新安装版');

    const nestedEnv = {
      APPDATA: path.join(base, 'Roaming2'),
      LOCALAPPDATA: path.join(base, 'Local2'),
      TEMP: path.join(base, 'SysTemp2'),
      TMP: path.join(base, 'SysTemp2'),
    };
    const oldCache2 = path.join(nestedEnv.LOCALAPPDATA, 'SendKing');
    const nestedInstall = path.join(oldCache2, 'custom-install');
    fs.mkdirSync(path.join(oldCache2, 'app-1.7.0'), { recursive: true });
    fs.writeFileSync(path.join(oldCache2, 'app-1.7.0', 'keep.txt'), 'x');
    const nestedLayout = locations.installedDataLayout(nestedInstall);
    locations.cleanupLegacyLocations(nestedLayout, locations.legacyLocations(nestedEnv, 'win32'));
    assert.equal(fs.existsSync(path.join(oldCache2, 'app-1.7.0', 'keep.txt')), true, '安装目录在旧缓存内时不可清理该缓存');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  // ---- 5. 开机自启动控制器：只操作 HKCU\...\Run 的 SendKing 值，不弹出命令行窗口
  const auto = require('../src/main/autostart');
  assert.equal(auto.RUN_KEY, 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run');
  assert.equal(auto.VALUE_NAME, 'SendKing');
  assert.deepEqual(auto.buildQueryArgs(), ['query', auto.RUN_KEY, '/v', 'SendKing']);
  assert.deepEqual(auto.buildEnableArgs('C:\\Program Files\\Send King\\Send King.exe'), [
    'add',
    auto.RUN_KEY,
    '/v',
    'SendKing',
    '/t',
    'REG_SZ',
    '/d',
    '"C:\\Program Files\\Send King\\Send King.exe"',
    '/f',
  ]);
  assert.deepEqual(auto.buildDisableArgs(), ['delete', auto.RUN_KEY, '/v', 'SendKing', '/f']);
  assert.equal(auto.parseRunValue('\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    SendKing    REG_SZ    "C:\\Apps\\Send King\\Send King.exe"\r\n'), 'C:\\Apps\\Send King\\Send King.exe');
  assert.equal(auto.parseRunValue(''), '');

  let regValue = '';
  const regCalls = [];
  const mockExec = (exe, args, opts) => {
    regCalls.push({ exe, args, opts });
    assert.equal(opts.windowsHide, true, 'reg.exe 调用必须隐藏窗口');
    if (args[0] === 'query') {
      if (!regValue) throw new Error('not found');
      return `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    SendKing    REG_SZ    ${regValue}\r\n`;
    }
    if (args[0] === 'add') {
      regValue = args[args.indexOf('/d') + 1];
      return '';
    }
    if (args[0] === 'delete') {
      if (!regValue) throw new Error('not found');
      regValue = '';
      return '';
    }
    return '';
  };
  const exePath = path.join(base, 'Install Dir', 'Send King.exe');
  const mgr = new auto.AutostartManager({ platform: 'win32', exePath, regExe: 'C:\\Windows\\System32\\reg.exe', execFile: mockExec });
  assert.equal(mgr.available, true);
  assert.equal(mgr.isEnabled(), false);
  const on = mgr.setEnabled(true);
  assert.deepEqual(on, { ok: true, enabled: true });
  assert.equal(mgr.isEnabled(), true);
  assert.equal(mgr.getRegisteredPath(), exePath);
  assert.ok(regCalls.some((c) => c.args[0] === 'add' && c.args.includes(`"${exePath}"`)));
  const off = mgr.setEnabled(false);
  assert.deepEqual(off, { ok: true, enabled: false });
  assert.equal(mgr.isEnabled(), false);
  const linuxMgr = new auto.AutostartManager({ platform: 'linux', exePath: '/opt/send-king', execFile: mockExec });
  assert.equal(linuxMgr.available, false);
  assert.equal(linuxMgr.setEnabled(true).ok, false);

  // ---- 6. 更新器：nsis 模式、Setup 资产优先、下载到安装目录 data\updates、无窗口静默更新脚本
  const { UpdateManager, pickAsset, nsisUpdateScript, nsisUpdateEnv } = require('../src/main/updater');
  const assets = [
    { name: 'Send-King-1.7.0-win-x64.exe', browser_download_url: 'https://example.test/portable.exe' },
    { name: 'Send-King-Setup-1.8.0-win-x64.exe', browser_download_url: 'https://example.test/setup.exe' },
    { name: 'Send-King-1.8.0-android.apk', browser_download_url: 'https://example.test/app.apk' },
  ];
  assert.equal(pickAsset(assets, 'win32', 'x64').name, 'Send-King-Setup-1.8.0-win-x64.exe');
  assert.equal(pickAsset(assets, 'android', 'arm64').name, 'Send-King-1.8.0-android.apk');

  const upBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-v180-updater-'));
  try {
    const installDir = path.join(upBase, 'Install With Space');
    const dataDir = path.join(installDir, 'data');
    const updatesDir = path.join(dataDir, 'updates');
    const exeInInstall = path.join(installDir, 'Send King.exe');
    fs.mkdirSync(updatesDir, { recursive: true });
    fs.mkdirSync(upBase, { recursive: true });
    // 预置一个旧安装包，下载新包后应清理旧包
    fs.writeFileSync(path.join(updatesDir, 'Send-King-Setup-1.7.0-win-x64.exe'), 'old');

    const payload = Buffer.from('fake-setup-binary-v180');
    let downloadUrlSeen = '';
    const fakeNetFetch = async (url) => {
      downloadUrlSeen = url;
      let sent = false;
      return {
        status: 200,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(payload.length) : null) },
        body: {
          getReader() {
            return {
              async read() {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: new Uint8Array(payload) };
              },
            };
          },
        },
      };
    };
    const um = new UpdateManager({
      currentVersion: '1.8.0',
      platform: 'win32',
      arch: 'x64',
      nsis: true,
      updateDir: updatesDir,
      installDir,
      exePath: exeInInstall,
      netFetch: fakeNetFetch,
      env: { SystemRoot: 'C:\\Windows', SK_VERSION: '1.8.0', SK_DATA_DIR: dataDir, SK_UPDATE_DIR: updatesDir },
      wscriptPath: 'wscript.exe',
    });
    assert.equal(um.getState().mode, 'nsis');
    um._patch({
      status: 'available',
      latestVersion: '1.8.1',
      notes: '更新说明',
      downloadUrl: 'https://example.test/Send-King-Setup-1.8.1-win-x64.exe',
      assetName: 'Send-King-Setup-1.8.1-win-x64.exe',
      size: payload.length,
    });
    const afterDownload = await um.download();
    assert.equal(downloadUrlSeen, 'https://example.test/Send-King-Setup-1.8.1-win-x64.exe');
    assert.equal(afterDownload.status, 'downloaded');
    assert.equal(afterDownload.percent, 100);
    const downloadedPath = path.join(updatesDir, 'Send-King-Setup-1.8.1-win-x64.exe');
    assert.ok(fs.existsSync(downloadedPath), '安装包应下载到安装目录 data\\updates');
    assert.deepEqual(fs.readFileSync(downloadedPath), payload);
    assert.equal(fs.existsSync(path.join(updatesDir, 'Send-King-Setup-1.7.0-win-x64.exe')), false, '应清理上一次遗留的安装包');
    // 不会写到系统 TEMP 下
    assert.equal(fs.existsSync(path.join(os.tmpdir(), 'send-king-update', 'Send-King-Setup-1.8.1-win-x64.exe')), false);

    // 静默更新：生成无窗口 VBS，参数通过环境变量传递（兼容中文 / 空格路径），不继承旧进程的 SK_DATA_DIR
    const spawnCalls = [];
    um.spawnFn = (host, args, opts) => {
      spawnCalls.push({ host, args, opts });
      return { on() {}, unref() {} };
    };
    let quitCount = 0;
    um.onQuit = () => {
      quitCount++;
    };
    const installRes = um.install();
    assert.equal(installRes.ok, true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].host, 'wscript.exe');
    assert.equal(spawnCalls[0].opts.windowsHide, true);
    assert.equal(spawnCalls[0].opts.detached, true);
    assert.equal(spawnCalls[0].args[0], '//nologo');
    assert.equal(spawnCalls[0].args[1], '//B');
    const scriptPath = spawnCalls[0].args[2];
    assert.equal(scriptPath, path.join(updatesDir, 'apply-update.vbs'));
    const env = spawnCalls[0].opts.env;
    assert.equal(env.SK_SETUP, downloadedPath);
    assert.equal(env.SK_INSTALL_DIR, installDir);
    assert.equal(env.SK_APP_EXE, exeInInstall);
    assert.equal(env.SK_PID, String(process.pid));
    assert.equal(env.SK_DATA_DIR, undefined, '新版本必须重新按安装目录推导数据路径');
    assert.equal(env.SK_UPDATE_DIR, undefined);
    assert.equal(env.SK_VERSION, undefined);
    const script = fs.readFileSync(scriptPath, 'ascii');
    assert.match(script, /Option Explicit/);
    assert.match(script, /Win32_Process WHERE ProcessId/);
    assert.match(script, /cmd = """" & setup & """ \/S \/D=" & installDir/);
    assert.match(script, /sh\.Run cmd, 0, True/);
    assert.match(script, /fso\.DeleteFile setup, True/);
    assert.match(script, /sh\.Run """" & appExe & """", 1, False/);
    assert.match(script, /fso\.DeleteFile WScript\.ScriptFullName, True/);
    assert.ok(!/[^\x00-\x7f]/.test(nsisUpdateScript()), 'VBS 脚本必须全部为 ASCII');
    assert.ok(!/[^\x00-\x7f]/.test(require('../src/main/updater').portableUpdateScript()), '便携版 VBS 也保持 ASCII');
    await sleep(650);
    assert.equal(quitCount, 1, '启动 VBS 后应退出旧程序以释放文件锁');
    assert.equal(fs.existsSync(scriptPath), true);

    const envTest = nsisUpdateEnv({ SK_VERSION: '1.8.0', SK_DATA_DIR: 'd', SK_UPDATE_DIR: 'u', KEEP: '1' }, {
      setup: 's',
      installDir: 'C:\\应用\\Send King',
      appExe: 'C:\\应用\\Send King\\Send King.exe',
      pid: 4321,
      testNoStart: true,
    });
    assert.equal(envTest.SK_INSTALL_DIR, 'C:\\应用\\Send King');
    assert.equal(envTest.KEEP, '1');
    assert.equal(envTest.SK_TEST_NO_START, '1');
    assert.equal(envTest.SK_DATA_DIR, undefined);
    assert.equal(envTest.SK_VERSION, undefined);

    // 没有下载包 / 安装目录非法时，install 返回失败并给出错误文案，而不是启动脚本
    const bad = new UpdateManager({
      currentVersion: '1.8.0',
      platform: 'win32',
      nsis: true,
      installDir: '',
      updateDir: updatesDir,
      spawnFn: () => {
        throw new Error('should not spawn');
      },
    });
    bad._patch({ status: 'downloaded', mode: 'nsis' });
    bad._downloadedFile = path.join(updatesDir, 'missing.exe');
    const badRes = bad.install();
    assert.equal(badRes.ok, false);
    assert.match(bad.getState().error, /安装目录|安装包/);
  } finally {
    fs.rmSync(upBase, { recursive: true, force: true });
  }

  // ---- 7. 设置接口：开机自启动开关读写、失败回滚、持久化隔离
  const fakeState = { enabled: false, calls: [], queries: 0 };
  const fakeAuto = {
    available: true,
    isEnabled() {
      fakeState.queries++;
      return fakeState.enabled;
    },
    setEnabled(v) {
      fakeState.calls.push(v);
      fakeState.enabled = v;
      return { ok: true, enabled: v };
    },
  };
  const installApp = new SendKingApp({
    dataDir: path.join(ROOT, 'v180-installed', 'data'),
    saveDir: path.join(ROOT, 'v180-installed', 'received'),
    name: '安装版 PC',
    kind: 'laptop',
    autostart: fakeAuto,
    storage: { installed: true, installDir: 'C:\\Apps\\Send King', dataDir: 'C:\\Apps\\Send King\\data', updatesDir: 'C:\\Apps\\Send King\\data\\updates' },
  });
  t.after(() => installApp.stop());
  await installApp.start();
  const st0 = installApp.getState();
  assert.equal(st0.settings.autoStartAvailable, true);
  assert.equal(st0.settings.autoStart, false);
  assert.equal(st0.storage.installed, true);
  assert.equal(st0.storage.dataDir, 'C:\\Apps\\Send King\\data');
  assert.equal(fakeState.queries, 1, 'getState 不应反复调用注册表查询');
  for (let i = 0; i < 4; i++) installApp.getState();
  assert.equal(fakeState.queries, 1);

  const enableRes = await api(installApp, 'POST', '/api/settings', { autoStart: true });
  assert.equal(enableRes.status, 200, JSON.stringify(enableRes.data));
  assert.equal(enableRes.data.ok, true);
  assert.equal(enableRes.data.settings.autoStart, true);
  assert.equal(installApp.getState().settings.autoStart, true);
  assert.deepEqual(fakeState.calls, [true]);
  assert.equal('autoStart' in installApp.store.get(), false, '开机自启动状态由系统注册表维护，不写入 settings.json');
  assert.equal(fakeState.queries, 1, '切换后直接更新缓存状态，不额外查询');
  const disableRes = await api(installApp, 'POST', '/api/settings', { autoStart: false });
  assert.equal(disableRes.status, 200);
  assert.equal(disableRes.data.settings.autoStart, false);
  assert.deepEqual(fakeState.calls, [true, false]);

  const failApp = new SendKingApp({
    dataDir: path.join(ROOT, 'v180-fail', 'data'),
    saveDir: path.join(ROOT, 'v180-fail', 'received'),
    name: '启动项失败',
    kind: 'laptop',
    autostart: {
      available: true,
      isEnabled: () => false,
      setEnabled: () => ({ ok: false, enabled: false, error: '写入系统启动项失败' }),
    },
  });
  t.after(() => failApp.stop());
  await failApp.start();
  const failRes = await api(failApp, 'POST', '/api/settings', { autoStart: true });
  assert.equal(failRes.status, 400);
  assert.equal(failRes.data.ok, false);
  assert.equal(failRes.data.error, '写入系统启动项失败');
  assert.equal(failApp.getState().settings.autoStart, false);

  const plainApp = makeApp('v180-plain', '普通环境');
  t.after(() => plainApp.stop());
  await plainApp.start();
  assert.equal(plainApp.getState().settings.autoStartAvailable, false);
  assert.equal(plainApp.getState().settings.autoStart, false);
  const plainRes = await api(plainApp, 'POST', '/api/settings', { autoStart: true });
  assert.equal(plainRes.status, 400);
  assert.match(plainRes.data.error, /不支持开机自启动/);

  // ---- 8. 渲染层：nsis 更新文案、按钮、确认弹窗，以及设置页的开机自启动 / 数据目录入口
  assert.match(rendererSrc, /u\.mode === 'nsis'/);
  assert.match(rendererSrc, /静默覆盖安装到当前安装目录/);
  assert.match(rendererSrc, /const inApp = u\.mode === 'portable' \|\| u\.mode === 'nsis' \|\| u\.mode === 'apk'/);
  assert.match(rendererSrc, /const inApp = u\.mode === 'portable' \|\| u\.mode === 'nsis' \|\| apkMode/);
  assert.match(rendererSrc, /u\.mode === 'portable' \|\| u\.mode === 'nsis' \? '重启并更新'/);
  assert.match(rendererSrc, /const nsisMode = u\.mode === 'nsis'/);
  assert.match(rendererSrc, /s\.autoStartAvailable/);
  assert.match(rendererSrc, /data-action="toggle-setting" data-setting="autoStart"/);
  assert.match(rendererSrc, /登录 Windows 后自动启动 Send King/);
  assert.match(rendererSrc, /state\.storage && state\.storage\.dataDir/);
  assert.match(rendererSrc, /已开启开机自启动/);
  assert.match(rendererSrc, /设置开机自启动失败/);
});
