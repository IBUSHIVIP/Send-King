'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeFileName } = require('./util');

const RENDERER_DIR = process.env.SK_RENDERER_DIR ? path.resolve(process.env.SK_RENDERER_DIR) : path.join(__dirname, '..', 'renderer');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('无效的 JSON'), { statusCode: 400 });
  }
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain' });
    res.end('Method Not Allowed');
    return;
  }
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (rel.includes('\0')) {
    res.writeHead(400);
    res.end();
    return;
  }
  const abs = path.resolve(RENDERER_DIR, '.' + rel);
  if (abs !== RENDERER_DIR && !abs.startsWith(RENDERER_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'content-length': st.size,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(abs).pipe(res);
  });
}

function leaderOnly(app, res) {
  if (app.token.authoritative) return true;
  sendJson(res, 409, { error: 'not leader', leaderId: app.token.leaderId });
  return false;
}

async function handleApi(app, req, res, url, method) {
  const p = url.pathname;

  // ----------------------------------------------------------- local UI API
  if (method === 'GET' && p === '/api/state') return sendJson(res, 200, app.getState());
  if (method === 'GET' && p === '/api/diag') return sendJson(res, 200, app.getDiagnostics());

  if (method === 'GET' && p === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res._lastPing = Date.now();
    res.write(`data: ${JSON.stringify(app.getState())}\n\n`);
    app.sseClients.add(res);
    req.on('close', () => {
      app.sseClients.delete(res);
    });
    return;
  }

  if (method === 'POST' && p === '/api/token/action') {
    const body = await readJsonBody(req);
    if (body.action === 'acquire') {
      const r = await app.transfer.queueIntent(body.paths || [], { autoPublish: !!body.autoPublish });
      if (r && r.error) return sendJson(res, 503, { error: '无法连接发送协调者，请稍后再试' });
      return sendJson(res, 200, { ok: true, result: r });
    }
    if (body.action === 'leave') {
      await app.token.leave();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 400, { error: 'unknown action' });
  }

  // Mobile: raw-body upload into the draft (files cannot be addressed by path inside a WebView)
  if (method === 'POST' && p === '/api/draft/upload') {
    const holding = app.token.isHolder && app.token.view.phase === 'preparing';
    if (!holding) return sendJson(res, 409, { error: '当前没有发送权' });
    const decode = (v) => {
      const raw = String(v || '');
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    };
    const originalName = decode(req.headers['x-file-name']) || '文件';
    const rel = decode(req.headers['x-file-rel']);
    const outDir = path.join(app.store.dataDir, 'outbox');
    fs.mkdirSync(outDir, { recursive: true });
    const abs = path.join(outDir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeFileName(originalName)}`);
    let size = 0;
    try {
      size = await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(abs);
        let n = 0;
        let done = false;
        const fail = (err) => {
          if (done) return;
          done = true;
          try {
            ws.destroy();
          } catch {
            /* ignore */
          }
          reject(err);
        };
        req.on('data', (c) => {
          n += c.length;
        });
        req.on('aborted', () => fail(new Error('aborted')));
        req.on('error', fail);
        ws.on('error', fail);
        ws.on('finish', () => {
          if (done) return;
          done = true;
          resolve(n);
        });
        req.pipe(ws);
      });
    } catch {
      try {
        fs.unlinkSync(abs);
      } catch {
        /* ignore */
      }
      if (!res.headersSent) sendJson(res, 400, { error: '上传中断' });
      return;
    }
    app.transfer.addUploaded({ absPath: abs, originalName, relPath: rel, size });
    return sendJson(res, 200, { ok: true, draft: app.transfer.getDraft() });
  }

  if (method === 'POST' && p.startsWith('/api/draft/')) {
    const holding = app.token.isHolder && app.token.view.phase === 'preparing';
    if (!holding) return sendJson(res, 409, { error: '当前没有发送权' });
    const body = await readJsonBody(req);
    if (p === '/api/draft/add') {
      app.transfer.addPaths(body.paths || []);
    } else if (p === '/api/draft/remove') {
      app.transfer.removeDraftFile(String(body.fileId || ''));
    } else if (p === '/api/draft/clear') {
      app.transfer.clearDraft();
    } else if (p === '/api/draft/targets') {
      app.transfer.setTargets(body.targets === 'all' ? 'all' : Array.isArray(body.targets) ? body.targets : 'all');
    } else {
      return sendJson(res, 404, { error: 'not found' });
    }
    return sendJson(res, 200, { ok: true, draft: app.transfer.getDraft() });
  }

  if (method === 'POST' && p === '/api/send/publish') {
    const r = await app.transfer.publish();
    return sendJson(res, 200, { ok: true, ...r });
  }

  if (method === 'POST' && p === '/api/send/cancel') {
    await app.transfer.cancelSend();
    return sendJson(res, 200, { ok: true });
  }

  const incomingMatch = p.match(/^\/api\/incoming\/([^/]+)\/(accept|reject)$/);
  if (method === 'POST' && incomingMatch) {
    const body = await readJsonBody(req);
    const id = decodeURIComponent(incomingMatch[1]);
    if (incomingMatch[2] === 'accept') {
      const r = app.transfer.acceptIncoming(id, body.fileIds, !!body.trust);
      return sendJson(res, 200, { ok: true, ...r });
    }
    const r = app.transfer.rejectIncoming(id);
    return sendJson(res, 200, { ok: true, ...r });
  }

  if (method === 'POST' && p === '/api/receive/cancel') {
    const body = await readJsonBody(req);
    app.transfer.cancelReceiving(String(body.key || ''));
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/settings') {
    const body = await readJsonBody(req);
    const patch = {};
    for (const k of ['deviceName', 'saveDir', 'stealth', 'autoAcceptTrusted', 'confirmAbandon', 'theme', 'onboardingSeen', 'autoStart']) {
      if (body[k] !== undefined) patch[k] = body[k];
    }
    const result = app.updateSettings(patch);
    if (result && result.ok === false) {
      return sendJson(res, 400, { ok: false, error: result.error || '设置失败', settings: app.getState().settings });
    }
    return sendJson(res, 200, { ok: true, settings: app.getState().settings });
  }

  if (method === 'POST' && p === '/api/trust/remove') {
    const body = await readJsonBody(req);
    app.store.removeTrusted(String(body.id || ''));
    app.push();
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/history/clear') {
    app.store.clearHistory();
    app.push();
    return sendJson(res, 200, { ok: true });
  }

  // ------------------------------------------------------------ in-app update
  if (method === 'POST' && p.startsWith('/api/update/')) {
    if (!app.updater) return sendJson(res, 503, { error: '当前环境不支持应用内更新' });
    if (p === '/api/update/check') {
      const update = await app.updater.check();
      return sendJson(res, 200, { ok: true, update });
    }
    if (p === '/api/update/download') {
      // 自动更新 / 免安装版 / Android 应用内更新：开始后台下载并即时返回；仅 iOS 等手动模式由界面打开发布页
      app.updater.download().catch(() => {});
      return sendJson(res, 200, { ok: true, update: app.updater.getState() });
    }
    if (p === '/api/update/install') {
      const r = app.updater.install();
      return sendJson(res, 200, { ok: true, result: r, update: app.updater.getState() });
    }
    return sendJson(res, 404, { error: 'not found' });
  }

  // ------------------------------------------------------------- peer API
  if (method === 'GET' && p === '/api/token/state') {
    if (!app.token.authoritative) return sendJson(res, 409, { error: 'not leader', leaderId: app.token.leaderId });
    return sendJson(res, 200, app.token.apiState());
  }

  if (method === 'POST' && p === '/api/token/request') {
    if (!leaderOnly(app, res)) return;
    const body = await readJsonBody(req);
    const r = app.token.apiRequest({ id: String(body.id || ''), name: String(body.name || '设备') });
    return sendJson(res, 200, r);
  }

  if (method === 'POST' && p === '/api/token/release') {
    if (!leaderOnly(app, res)) return;
    const body = await readJsonBody(req);
    const r = app.token.apiRelease(String(body.id || ''));
    return sendJson(res, 200, r);
  }

  if (method === 'POST' && p === '/api/token/phase') {
    if (!leaderOnly(app, res)) return;
    const body = await readJsonBody(req);
    const r = app.token.apiPhase(String(body.id || ''), String(body.phase || ''));
    return sendJson(res, 200, r);
  }

  if (method === 'POST' && p === '/api/token/renew') {
    if (!leaderOnly(app, res)) return;
    const body = await readJsonBody(req);
    const r = app.token.apiRenew(String(body.id || ''));
    return sendJson(res, 200, r);
  }

  if (method === 'POST' && p === '/api/incoming') {
    const body = await readJsonBody(req);
    const { id, promise } = app.transfer.createIncoming(body);
    res.on('close', () => {
      if (!res.writableEnded) app.transfer.abortIncoming(id);
    });
    const decision = await promise;
    if (!res.writableEnded && !res.destroyed) sendJson(res, 200, decision);
    return;
  }

  if (method === 'PUT' && p === '/api/receive/file') {
    return app.transfer.handleReceiveFile(req, res, url.searchParams);
  }

  if (method === 'GET' && p === '/api/receive/status') {
    return sendJson(res, 200, app.transfer.handleStatus(url.searchParams));
  }

  sendJson(res, 404, { error: 'not found' });
}

function createRequestHandler(app) {
  return async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(app, req, res, url, req.method || 'GET');
      } else {
        serveStatic(req, res, decodeURIComponent(url.pathname));
      }
    } catch (err) {
      const code = (err && err.statusCode) || 500;
      if (!res.headersSent) sendJson(res, code, { error: (err && err.message) || 'server error' });
      else if (!res.writableEnded) res.end();
    }
  };
}

module.exports = { createRequestHandler };