'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const {
  newId,
  sleep,
  safeRelPath,
  safeFileName,
  expandPaths,
} = require('./util');

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sanitizeName(name) {
  return String(name || '设备').slice(0, 40) || '设备';
}

/**
 * Share lifecycle:
 *   draft (files chosen while holding the token)
 *   -> publish (targets get an incoming request, they choose)
 *   -> transfer (accepted receivers receive files one after another, resumable)
 * and the receiving half of the same protocol.
 */
class TransferManager extends EventEmitter {
  constructor(ctx) {
    super();
    // ctx: { self(), peers(), store, token, broadcast(obj), callJson(url, opts), notify(kind, text), push() }
    this.ctx = ctx;
    this.decisionWindowMs = Number(process.env.SK_DECISION_WINDOW_MS) > 0 ? Number(process.env.SK_DECISION_WINDOW_MS) : 30000;
    this.incomingWindowMs = Number(process.env.SK_INCOMING_WINDOW_MS) > 0 ? Number(process.env.SK_INCOMING_WINDOW_MS) : 30000;

    this.draft = { files: [], targets: 'all' };
    this.intentPaths = [];
    this.intentAutoPublish = false;
    this._autoPublish = false;

    this.sending = null; // internal active share
    this._share = null; // files + abs paths of the active share
    this.incoming = new Map(); // decisionId -> entry (pending confirmations)
    this.receiving = new Map(); // `${fromId}:${shareId}` -> rec
    this.completed = new Map(); // completed receives kept for status queries

    this._queue = [];
    this._workerRunning = false;
    this._allDecided = false;
    this._decisionTimer = null;
    this._cancelled = false;
    this._activeReq = null;
    this._progressTimer = null;
    this._lastProgressEmit = 0;
    this._speed = 0;
    this._lastRenewAt = 0;
    this._lastActivity = null;
    this._samples = [];
  }

  // ------------------------------------------------------------------ draft
  getDraft() {
    const files = this.draft.files.map((f) => ({
      id: f.id,
      name: f.name,
      relPath: f.relPath,
      size: f.size,
    }));
    return {
      files,
      targets: this.draft.targets,
      totalSize: this.draft.files.reduce((a, f) => a + f.size, 0),
      intentCount: this.intentPaths.length,
    };
  }

  addPaths(paths) {
    const items = expandPaths(paths || []);
    const existing = new Set(this.draft.files.map((f) => f.path));
    for (const it of items) {
      if (existing.has(it.path)) continue;
      this.draft.files.push({ id: newId(), ...it });
    }
    this.ctx.push();
    return { added: items.length, total: this.draft.files.length };
  }

  /**
   * Mobile clients upload picked files as raw request bodies; the HTTP layer
   * stores them under the data dir and registers them as draft items here.
   */
  addUploaded({ absPath, originalName, relPath, size }) {
    if (!absPath) return { added: 0, total: this.draft.files.length };
    const existing = new Set(this.draft.files.map((f) => f.path));
    if (existing.has(absPath)) return { added: 0, total: this.draft.files.length };
    const name = safeFileName(originalName || path.basename(absPath));
    const rel = safeRelPath(relPath || name, name);
    const st = (() => {
      try {
        return fs.statSync(absPath);
      } catch {
        return null;
      }
    })();
    if (!st || !st.isFile()) return { added: 0, total: this.draft.files.length };
    this.draft.files.push({ id: newId(), path: absPath, relPath: rel, name, size: Number(size) || st.size });
    this.ctx.push();
    return { added: 1, total: this.draft.files.length };
  }

  removeDraftFile(fileId) {
    this.draft.files = this.draft.files.filter((f) => f.id !== fileId);
    this.ctx.push();
  }

  clearDraft() {
    this.draft = { files: [], targets: 'all' };
    this.intentPaths = [];
    this.intentAutoPublish = false;
    this._autoPublish = false;
    this.ctx.push();
  }

  setTargets(targets) {
    if (targets === 'all') this.draft.targets = 'all';
    else if (Array.isArray(targets)) this.draft.targets = [...new Set(targets.map(String))];
    this.ctx.push();
  }

  /** User dropped / picked files: take the token first, keep files as intent while queued. */
  async queueIntent(paths, opts = {}) {
    const token = this.ctx.token;
    const wants = (paths || []).filter(Boolean);
    const auto = !!opts.autoPublish;
    if (token.isHolder && token.view.phase === 'preparing') {
      this.addPaths(wants);
      if (!auto) return { granted: true, immediate: true };
      this._autoPublish = true;
      const pub = await this._tryAutoPublish();
      return { granted: true, immediate: true, ...pub };
    }
    const res = await token.acquire();
    if (res && res.error) {
      this.ctx.notify('error', '无法连接发送协调者，请稍后再试');
      return res;
    }
    if (res && res.granted) {
      if (wants.length) this.addPaths(wants);
      if (!auto || !wants.length) return res;
      this._autoPublish = true;
      const pub = await this._tryAutoPublish();
      return { ...res, ...pub };
    }
    if (wants.length) {
      this.intentPaths = [...this.intentPaths, ...wants];
      if (auto) this.intentAutoPublish = true;
      this.ctx.push();
    }
    return res;
  }

  /** 选好文件后一步发送：有接收目标就立即发布，否则保留草稿等待手动发布。 */
  async _tryAutoPublish() {
    if (!this._autoPublish) return { published: false };
    this._autoPublish = false;
    const { token, self, peers, push } = this.ctx;
    if (!(token.isHolder && token.view.phase === 'preparing')) return { published: false };
    if (!this.draft.files.length) return { published: false };
    const peerMap = peers();
    const myId = self().id;
    const targetIds =
      this.draft.targets === 'all'
        ? [...peerMap.keys()].filter((id) => id !== myId)
        : this.draft.targets.filter((id) => id !== myId && peerMap.has(id));
    if (!targetIds.length) return { published: false };
    try {
      const r = await this.publish();
      return { published: true, ...r };
    } catch (err) {
      push();
      return { published: false, publishError: (err && err.message) || '发送失败' };
    }
  }

  onTokenGranted() {
    const hadIntent = this.intentPaths.length > 0;
    const auto = this.intentAutoPublish;
    this.intentAutoPublish = false;
    if (hadIntent) {
      this.addPaths(this.intentPaths);
      this.intentPaths = [];
    }
    this.ctx.push();
    if (hadIntent && auto) {
      this._autoPublish = true;
      this._tryAutoPublish().catch(() => {});
    }
  }

  onTokenLost() {
    if (this.sending) return; // finalize path handles its own state
    const hadDraft = this.draft.files.length > 0 || this.intentPaths.length > 0;
    if (hadDraft) {
      this.clearDraft();
      this.ctx.notify('info', '发送权已释放，未发布的文件已清空');
    } else {
      this.intentAutoPublish = false;
      this._autoPublish = false;
    }
  }

  // ---------------------------------------------------------------- publish
  async publish() {
    const { token, self, peers, notify, push } = this.ctx;
    if (!(token.isHolder && token.view.phase === 'preparing')) {
      throw httpError(409, '当前没有发送权');
    }
    if (!this.draft.files.length) throw httpError(400, '还没有选择文件');
    if (this.sending) throw httpError(409, '上一次发送还没结束');

    const peerMap = peers();
    let targetIds;
    if (this.draft.targets === 'all') targetIds = [...peerMap.keys()].filter((id) => id !== self().id);
    else targetIds = this.draft.targets.filter((id) => id !== self().id && peerMap.has(id));
    if (!targetIds.length) throw httpError(400, '圈内没有其他设备');

    const shareFiles = this.draft.files.map((f) => ({
      fileId: f.id,
      name: f.name,
      relPath: f.relPath,
      size: f.size,
    }));
    const absPaths = new Map(this.draft.files.map((f) => [f.id, f.path]));
    const shareId = newId();
    const now = Date.now();
    const totalSize = shareFiles.reduce((a, f) => a + f.size, 0);

    this._share = { shareId, files: shareFiles, absPaths, fromId: self().id, fromName: self().name };
    this._lastFileNames = shareFiles.map((f) => f.name).slice(0, 5);
    this._lastOpenPath = this.draft.files.length ? path.dirname(this.draft.files[0].path) : '';
    this._cancelled = false;
    this._allDecided = false;
    this._queue = [];
    this._workerRunning = false;
    this._speed = 0;
    this._samples = [];

    const receivers = targetIds.map((id) => ({
      id,
      name: peerMap.get(id).name,
      status: 'pending',
      acceptedFileIds: null,
      totalSize: 0,
      sentBytes: 0,
      percent: 0,
      error: '',
    }));

    this.sending = {
      shareId,
      phase: 'waiting',
      createdAt: now,
      decisionDeadline: now + this.decisionWindowMs,
      fileCount: shareFiles.length,
      totalSize,
      total: 0,
      sent: 0,
      percent: 0,
      speed: 0,
      etaMs: null,
      receivers,
    };
    this.draft = { files: [], targets: 'all' };
    this.intentPaths = [];
    this.intentAutoPublish = false;
    this._autoPublish = false;

    await token.setPhase('published');

    if (this._decisionTimer) clearTimeout(this._decisionTimer);
    this._decisionTimer = setTimeout(() => this._closeDecisionWindow(), this.decisionWindowMs);

    this._broadcastActivity('waiting');
    push();

    for (const r of receivers) {
      this._invite(r, this._share).catch(() => {});
    }
    return { shareId, receivers: receivers.length };
  }

  async _invite(receiver, share) {
    const peer = this.ctx.peers().get(receiver.id);
    if (!peer) {
      receiver.status = 'offline';
      this._checkAllDecided();
      return;
    }
    const body = {
      shareId: share.shareId,
      fromId: share.fromId,
      fromName: share.fromName,
      files: share.files,
      totalSize: share.files.reduce((a, f) => a + f.size, 0),
      sentAt: Date.now(),
    };
    let data = null;
    try {
      const res = await this.ctx.callJson(`http://${peer.ip}:${peer.port}/api/incoming`, {
        method: 'POST',
        body,
        timeout: this.decisionWindowMs + 2500,
      });
      data = res.data;
    } catch {
      data = null;
    }
    if (!this.sending || this.sending.shareId !== share.shareId || this._cancelled) return;
    if (receiver.status !== 'pending') return;

    if (data && data.decision === 'accept' && Array.isArray(data.fileIds)) {
      const valid = data.fileIds.filter((fid) => share.files.some((f) => f.fileId === fid));
      if (valid.length) {
        receiver.status = 'accepted';
        receiver.acceptedFileIds = valid;
        receiver.totalSize = share.files
          .filter((f) => valid.includes(f.fileId))
          .reduce((a, f) => a + f.size, 0);
        receiver.acceptedAt = Date.now();
        this._queue.push(receiver);
        this._recomputeTotals();
        this._startWorker();
      } else {
        receiver.status = 'rejected';
      }
    } else if (data && data.decision === 'reject') {
      receiver.status = 'rejected';
    } else {
      receiver.status = 'timeout';
    }
    this._checkAllDecided();
    this.ctx.push();
  }

  _checkAllDecided() {
    if (!this.sending) return;
    const pending = this.sending.receivers.some((r) => r.status === 'pending');
    if (!pending) {
      this._allDecided = true;
      if (this._decisionTimer) {
        clearTimeout(this._decisionTimer);
        this._decisionTimer = null;
      }
      this._maybeFinish();
    }
  }

  _closeDecisionWindow() {
    this._decisionTimer = null;
    if (!this.sending || this._allDecided) return;
    for (const r of this.sending.receivers) {
      if (r.status === 'pending') r.status = 'timeout';
    }
    this._allDecided = true;
    this.ctx.push();
    this._maybeFinish();
  }

  _recomputeTotals() {
    if (!this.sending) return;
    let total = 0;
    for (const r of this.sending.receivers) {
      if (r.acceptedFileIds) total += r.totalSize;
    }
    this.sending.total = total;
  }

  _startWorker() {
    if (this._workerRunning) return;
    this._workerRunning = true;
    (async () => {
      try {
        while (this._queue.length && !this._cancelled) {
          const r = this._queue.shift();
          if (r.status !== 'accepted') continue;
          r.status = 'transferring';
          if (this.ctx.token.isHolder && this.ctx.token.view.phase === 'published') {
            await this.ctx.token.setPhase('transferring');
          }
          await this._sendToReceiver(r);
          this._recomputeTotals();
          this.ctx.push();
        }
      } finally {
        this._workerRunning = false;
        this._maybeFinish();
      }
    })();
  }

  _maybeFinish() {
    if (!this.sending) return;
    if (this._cancelled) {
      this._finalize('cancelled');
      return;
    }
    if (!this._allDecided || this._workerRunning || this._queue.length) return;
    const rs = this.sending.receivers;
    const done = rs.filter((r) => r.status === 'done').length;
    const anyAccepted = rs.some((r) => r.acceptedFileIds);
    if (done > 0) this._finalize('done');
    else if (anyAccepted) this._finalize('failed');
    else this._finalize('rejected');
  }

  _finalize(result) {
    if (!this.sending) return;
    const sending = this.sending;
    if (this._decisionTimer) {
      clearTimeout(this._decisionTimer);
      this._decisionTimer = null;
    }
    for (const r of sending.receivers) {
      if (r.status === 'pending') r.status = 'timeout';
    }
    const doneCount = sending.receivers.filter((r) => r.status === 'done').length;
    this._broadcastActivity(result, { final: true, sent: result === 'done' ? sending.total : sending.sent });
    this.sending = null;
    this._share = null;
    this._queue = [];
    this._activeReq = null;

    this.ctx.store.addHistory({
      direction: 'sent',
      peerId: sending.receivers.map((r) => r.id).join(','),
      peerName: sending.receivers.map((r) => r.name).join('、'),
      files: [],
      fileNames: this._lastFileNames || [],
      totalSize: sending.totalSize,
      status: result === 'done' ? 'done' : result,
      openPath: this._lastOpenPath || '',
      detail:
        result === 'done'
          ? `已送达 ${doneCount} 台设备`
          : result === 'rejected'
            ? '对方拒绝接收'
            : result === 'cancelled'
              ? '已取消发送'
              : result === 'failed'
                ? '发送失败'
                : '',
    });

    (async () => {
      try {
        if (this.ctx.token.isHolder) await this.ctx.token.leave();
      } catch {
        /* ignore */
      }
      if (result === 'done') this.ctx.notify('success', `已发送给 ${doneCount} 台设备`);
      else if (result === 'rejected') this.ctx.notify('info', '对方拒绝接收');
      else if (result === 'failed') this.ctx.notify('error', '发送失败，对方可能已离线');
      else if (result === 'cancelled') this.ctx.notify('info', '已取消发送');
      this.ctx.push();
    })();
    this.ctx.push();
  }

  async cancelSend() {
    if (!this.sending) return;
    this._cancelled = true;
    if (this._activeReq) {
      try {
        this._activeReq.destroy(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
      } catch {
        /* ignore */
      }
    }
    this._finalize('cancelled');
  }

  async _sendToReceiver(r) {
    const peer = this.ctx.peers().get(r.id);
    if (!peer) {
      r.status = 'failed';
      r.error = '设备已离线';
      return;
    }
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (this._cancelled) return;
      try {
        await this._sendFiles(r, peer);
        r.status = 'done';
        r.percent = 100;
        r.sentBytes = r.totalSize;
        return;
      } catch (err) {
        if (this._cancelled) return;
        if (err && err.code === 'PEER_CANCELLED') {
          r.status = 'cancelled';
          r.error = '对方取消了接收';
          return;
        }
        if (err && err.code === 'PEER_OFFLINE') {
          r.status = 'failed';
          r.error = '设备已离线';
          return;
        }
        lastErr = err;
        r.retries = attempt + 1;
        if (attempt < 3) {
          this.ctx.notify('info', `网络中断，正在续传（${attempt + 1}/3）…`);
          await sleep(500 * (attempt + 1));
        }
      }
    }
    r.status = 'failed';
    r.error = (lastErr && lastErr.message) || '传输失败';
  }

  async _sendFiles(r, peer) {
    const share = this._share;
    const { shareId, fromId } = share;
    const qs = new URLSearchParams({ shareId, fromId });
    const st = await this.ctx.callJson(`http://${peer.ip}:${peer.port}/api/receive/status?${qs}`, { timeout: 3000 });
    if (!st.ok) throw new Error('无法读取对方接收进度');
    const have = (st.data && st.data.files) || {};
    const files = share.files.filter((f) => r.acceptedFileIds.includes(f.fileId));
    let doneBytes = 0;
    r.sentBytes = 0;
    for (const f of files) {
      let offset = Number(have[f.fileId] || 0);
      if (!Number.isFinite(offset) || offset < 0 || offset > f.size) offset = 0;
      if (offset >= f.size) {
        doneBytes += f.size;
        r.sentBytes = doneBytes;
        r.percent = r.totalSize ? Math.min(100, Math.round((doneBytes / r.totalSize) * 100)) : 0;
        this._scheduleProgress();
        continue;
      }
      await this._putFile(r, peer, f, offset, doneBytes);
      doneBytes += f.size;
      r.sentBytes = doneBytes;
      r.percent = r.totalSize ? Math.min(100, Math.round((doneBytes / r.totalSize) * 100)) : 0;
      this._scheduleProgress();
    }
  }

  _putFile(r, peer, f, offset, baseBytes) {
    const share = this._share;
    return new Promise((resolve, reject) => {
      const absPath = share.absPaths.get(f.fileId);
      let stat;
      try {
        stat = fs.statSync(absPath);
      } catch {
        reject(new Error('源文件已不存在'));
        return;
      }
      if (stat.size !== f.size) {
        reject(new Error('源文件已发生变化'));
        return;
      }
      const qs = new URLSearchParams({
        shareId: share.shareId,
        fromId: share.fromId,
        fromName: share.fromName,
        fileId: f.fileId,
        relPath: f.relPath,
        size: String(f.size),
      });
      const req = http.request(
        {
          host: peer.ip,
          port: peer.port,
          method: 'PUT',
          path: `/api/receive/file?${qs}`,
          headers: {
            'content-type': 'application/octet-stream',
            'x-offset': String(offset),
            'content-length': String(f.size - offset),
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (text += c));
          res.on('end', () => {
            if (this._activeReq === req) this._activeReq = null;
            if (res.statusCode === 200) {
              try {
                resolve(JSON.parse(text || '{}'));
              } catch {
                resolve({});
              }
            } else if (res.statusCode === 409) {
              reject(Object.assign(new Error('对方取消了接收'), { code: 'PEER_CANCELLED' }));
            } else if (res.statusCode === 410) {
              reject(new Error('需要重新对齐进度'));
            } else {
              reject(new Error(`接收方返回 ${res.statusCode}`));
            }
          });
        }
      );
      this._activeReq = req;
      req.on('error', (err) => {
        if (this._activeReq === req) this._activeReq = null;
        if (this._cancelled) {
          reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
        } else {
          reject(err);
        }
      });

      const stream = fs.createReadStream(absPath, { start: offset, end: f.size - 1 });
      let sentThis = 0;
      stream.on('error', (err) => {
        req.destroy();
        reject(err);
      });
      stream.on('data', (chunk) => {
        sentThis += chunk.length;
        r.sentBytes = baseBytes + sentThis;
        r.percent = r.totalSize ? Math.min(100, Math.round((r.sentBytes / r.totalSize) * 100)) : 0;
        this._lastRenewIfNeeded();
        this._scheduleProgress();
      });
      stream.pipe(req);
    });
  }

  _lastRenewIfNeeded() {
    const now = Date.now();
    if (now - this._lastRenewAt > 10000) {
      this._lastRenewAt = now;
      this.ctx.token.renew().catch(() => {});
    }
  }

  _scheduleProgress() {
    const now = Date.now();
    if (now - this._lastProgressEmit >= 200) {
      this._emitProgress();
    } else if (!this._progressTimer) {
      this._progressTimer = setTimeout(() => {
        this._progressTimer = null;
        this._emitProgress();
      }, 200);
    }
  }

  _emitProgress() {
    if (!this.sending) return;
    this._lastProgressEmit = Date.now();
    const s = this.sending;
    let sent = 0;
    let total = 0;
    for (const r of s.receivers) {
      if (!r.acceptedFileIds) continue;
      total += r.totalSize;
      sent += r.status === 'done' ? r.totalSize : Math.min(r.sentBytes || 0, r.totalSize);
    }
    s.total = total;
    s.sent = sent;
    s.percent = total ? Math.min(100, Math.round((sent / total) * 1000) / 10) : 0;
    const t = Date.now();
    this._samples.push({ t, sent });
    while (this._samples.length > 2 && t - this._samples[0].t > 1500) this._samples.shift();
    if (this._samples.length >= 2) {
      const first = this._samples[0];
      const last = this._samples[this._samples.length - 1];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0.25) {
        const inst = Math.max(0, (last.sent - first.sent) / dt);
        this._speed = this._speed ? this._speed * 0.55 + inst * 0.45 : inst;
      }
    }
    s.speed = Math.round(this._speed);
    s.etaMs = s.speed > 0 && total > sent ? Math.round(((total - sent) / s.speed) * 1000) : total && total <= sent ? 0 : null;
    if (s.phase === 'waiting' && s.receivers.some((r) => r.status === 'transferring' || r.status === 'done')) {
      s.phase = 'transferring';
    }
    this._lastActivity = this._activitySnapshot(s, s.phase);
    if (s.phase === 'transferring') this._broadcastActivity('transferring');
    this.ctx.push();
  }

  _activitySnapshot(s, phase, extra = {}) {
    return {
      t: 'activity',
      id: this.ctx.self().id,
      fromId: this.ctx.self().id,
      fromName: this.ctx.self().name,
      shareId: s ? s.shareId : null,
      phase,
      fileCount: s ? s.fileCount : 0,
      totalSize: s ? s.totalSize : 0,
      sent: s ? s.sent : 0,
      total: s ? s.total : 0,
      percent: s ? s.percent : 0,
      speed: s ? s.speed : 0,
      etaMs: s ? s.etaMs : null,
      receivers: s ? s.receivers.map((r) => ({ id: r.id, name: r.name, status: r.status })) : [],
      ts: Date.now(),
      ...extra,
    };
  }

  _broadcastActivity(phase, extra = {}) {
    const s = this.sending;
    const activity = s ? this._activitySnapshot(s, phase, extra) : { ...(this._lastActivity || {}), ...extra, phase };
    this._lastActivity = activity;
    this.ctx.broadcast(activity);
  }

  // -------------------------------------------------------------- receiving
  createIncoming(meta) {
    const id = newId();
    const windowMs = this.incomingWindowMs;
    const files = (Array.isArray(meta.files) ? meta.files : [])
      .slice(0, 2000)
      .map((f) => ({
        fileId: String(f.fileId),
        name: String(f.name || '文件').slice(0, 255),
        relPath: safeRelPath(f.relPath || f.name, String(f.name || '文件').slice(0, 120)),
        size: Math.max(0, Number(f.size) || 0),
      }))
      .filter((f) => f.fileId);
    const entry = {
      id,
      shareId: String(meta.shareId || ''),
      fromId: String(meta.fromId || ''),
      fromName: sanitizeName(meta.fromName),
      files,
      totalSize: files.reduce((a, f) => a + f.size, 0),
      createdAt: Date.now(),
      expiresAt: Date.now() + windowMs,
      state: 'pending',
      settled: false,
      _resolve: null,
      _timer: null,
    };

    let resolvePromise;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    entry._resolve = resolvePromise;

    if (!entry.fromId || entry.fromId === this.ctx.self().id || !files.length) {
      entry.settled = true;
      resolvePromise({ decision: 'reject' });
      return { id, promise };
    }

    const s = this.ctx.store.get();
    if (s.stealth) {
      entry.settled = true;
      resolvePromise({ decision: 'reject' });
      return { id, promise };
    }
    if (s.autoAcceptTrusted && this.ctx.store.isTrusted(entry.fromId)) {
      entry.settled = true;
      const ids = files.map((f) => f.fileId);
      this._startReceiving(entry, ids);
      resolvePromise({ decision: 'accept', fileIds: ids });
      this.ctx.push();
      return { id, promise };
    }

    entry._timer = setTimeout(() => this._finishIncoming(entry, 'timeout'), windowMs);
    this.incoming.set(id, entry);
    this.ctx.notify('incoming', `${entry.fromName} 想与你分享 ${entry.files.length} 个文件`);
    this.ctx.push();
    return { id, promise };
  }

  _finishIncoming(entry, decision, fileIds) {
    if (entry.settled) return;
    entry.settled = true;
    if (entry._timer) clearTimeout(entry._timer);
    this.incoming.delete(entry.id);
    if (decision === 'accept') {
      this._startReceiving(entry, fileIds);
      entry._resolve({ decision: 'accept', fileIds });
    } else {
      entry._resolve({ decision });
    }
    this.ctx.push();
  }

  acceptIncoming(id, fileIds, trust) {
    const entry = this.incoming.get(id);
    if (!entry) throw httpError(404, '该分享已失效');
    let valid;
    if (Array.isArray(fileIds)) valid = entry.files.filter((f) => fileIds.includes(f.fileId)).map((f) => f.fileId);
    else valid = entry.files.map((f) => f.fileId);
    if (!valid.length) throw httpError(400, '请至少选择一个文件');
    if (trust) this.ctx.store.addTrusted(entry.fromId, entry.fromName);
    this._finishIncoming(entry, 'accept', valid);
    return { ok: true, accepted: valid.length };
  }

  rejectIncoming(id) {
    const entry = this.incoming.get(id);
    if (!entry) throw httpError(404, '该分享已失效');
    this._finishIncoming(entry, 'reject');
    return { ok: true };
  }

  abortIncoming(id) {
    const entry = this.incoming.get(id);
    if (entry) this._finishIncoming(entry, 'timeout');
  }

  _startReceiving(entry, fileIds) {
    const key = `${entry.fromId}:${entry.shareId}`;
    if (this.receiving.has(key)) this.receiving.delete(key);
    const files = entry.files.filter((f) => fileIds.includes(f.fileId));
    const rec = {
      key,
      shareId: entry.shareId,
      fromId: entry.fromId,
      fromName: entry.fromName,
      files,
      totalSize: files.reduce((a, f) => a + f.size, 0),
      received: Object.fromEntries(files.map((f) => [f.fileId, 0])),
      dir: null,
      state: 'waiting',
      createdAt: Date.now(),
      aborted: false,
      _active: null,
      _lastEmit: 0,
      _emitTimer: null,
    };
    this.receiving.set(key, rec);
  }

  /** PUT /api/receive/file — receives one stream from the sender. */
  handleReceiveFile(req, res, query) {
    const shareId = String(query.get('shareId') || '');
    const fromId = String(query.get('fromId') || '');
    const fromName = sanitizeName(query.get('fromName'));
    const fileId = String(query.get('fileId') || '');
    const key = `${fromId}:${shareId}`;

    const done = this.completed.get(key);
    if (done && done.files[fileId] != null) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, bytes: done.files[fileId] }));
      req.resume();
      return;
    }

    const rec = this.receiving.get(key);
    if (!rec || rec.aborted) {
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'cancelled' }));
      req.resume();
      return;
    }
    const file = rec.files.find((f) => f.fileId === fileId);
    if (!file) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown file' }));
      req.resume();
      return;
    }
    let offset = parseInt(req.headers['x-offset'] || '0', 10);
    if (!Number.isFinite(offset) || offset < 0 || offset > file.size) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad offset' }));
      req.resume();
      return;
    }

    if (!rec.dir) {
      rec.dir = path.join(
        this.ctx.store.get().saveDir,
        `${safeFileName(rec.fromName)}-${String(shareId).slice(0, 6)}`
      );
    }
    const rel = safeRelPath(file.relPath, file.name);
    const dirAbs = path.resolve(rec.dir);
    const filePath = path.resolve(dirAbs, rel);
    if (filePath !== dirAbs && !filePath.startsWith(dirAbs + path.sep)) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad path' }));
      req.resume();
      return;
    }
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    } catch (err) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'mkdir failed' }));
      req.resume();
      return;
    }
    if (offset > 0 && !fs.existsSync(filePath)) {
      res.writeHead(410, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'reset' }));
      req.resume();
      return;
    }

    let ws;
    try {
      ws = fs.createWriteStream(filePath, { flags: offset > 0 ? 'r+' : 'w', start: offset });
    } catch {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'open failed' }));
      req.resume();
      return;
    }

    let written = offset;
    let finished = false;
    rec.state = 'receiving';
    rec.received[fileId] = written;
    rec._active = { fileId, req, ws };

    const fail = (status) => {
      if (finished) return;
      finished = true;
      try {
        ws.destroy();
      } catch {
        /* ignore */
      }
      try {
        if (!res.headersSent) {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'write failed' }));
        }
      } catch {
        /* ignore */
      }
    };

    req.on('data', (chunk) => {
      if (rec.aborted) {
        req.destroy();
        return;
      }
      written += chunk.length;
      rec.received[fileId] = Math.min(written, file.size);
      this._recvProgress(rec);
    });
    req.on('error', () => {
      if (!finished) {
        finished = true;
        try {
          ws.destroy();
        } catch {
          /* ignore */
        }
      }
    });
    req.on('aborted', () => {
      if (!finished) {
        finished = true;
        try {
          ws.destroy();
        } catch {
          /* ignore */
        }
      }
    });
    ws.on('error', () => fail(500));
    req.pipe(ws);
    ws.on('finish', () => {
      if (finished) return;
      finished = true;
      rec.received[fileId] = wroteAll() ? file.size : written;
      if (rec._active && rec._active.fileId === fileId) rec._active = null;
      const complete = rec.files.every((f) => (rec.received[f.fileId] || 0) >= f.size);
      if (complete) this._completeReceiving(rec);
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, bytes: written }));
      }
      this.ctx.push();
    });

    function wroteAll() {
      return written >= file.size;
    }
  }

  _recvProgress(rec) {
    const now = Date.now();
    if (now - rec._lastEmit >= 200) {
      rec._lastEmit = now;
      this.ctx.push();
    } else if (!rec._emitTimer) {
      rec._emitTimer = setTimeout(() => {
        rec._emitTimer = null;
        rec._lastEmit = Date.now();
        this.ctx.push();
      }, 200);
    }
  }

  _completeReceiving(rec) {
    rec.complete = true;
    rec.completedAt = Date.now();
    this.completed.set(rec.key, { files: { ...rec.received }, complete: true, ts: Date.now(), dir: rec.dir });
    this.receiving.delete(rec.key);
    this.ctx.store.addHistory({
      direction: 'received',
      peerId: rec.fromId,
      peerName: rec.fromName,
      files: rec.files.map((f) => ({ name: f.name, size: f.size })),
      fileNames: rec.files.map((f) => f.name),
      totalSize: rec.totalSize,
      status: 'done',
      openPath: rec.dir || '',
      detail: `已保存 ${rec.files.length} 个文件`,
    });
    this.ctx.notify('success', `已接收 ${rec.files.length} 个文件，保存在 ${rec.dir || ''}`);
    this.ctx.push();
  }

  handleStatus(query) {
    const key = `${query.get('fromId') || ''}:${query.get('shareId') || ''}`;
    const rec = this.receiving.get(key);
    const comp = this.completed.get(key);
    if (rec) return { files: { ...rec.received }, complete: false };
    if (comp) return { files: { ...comp.files }, complete: true };
    return { files: {}, complete: false };
  }

  cancelReceiving(key) {
    const rec = this.receiving.get(key);
    if (!rec) return;
    rec.aborted = true;
    try {
      if (rec._active) {
        rec._active.ws.destroy();
        rec._active.req.destroy();
      }
    } catch {
      /* ignore */
    }
    this.receiving.delete(key);
    this.ctx.store.addHistory({
      direction: 'received',
      peerId: rec.fromId,
      peerName: rec.fromName,
      files: rec.files.map((f) => ({ name: f.name, size: f.size })),
      fileNames: rec.files.map((f) => f.name),
      totalSize: rec.totalSize,
      status: 'cancelled',
      openPath: rec.dir || '',
      detail: '已取消接收',
    });
    this.ctx.notify('info', '已取消接收');
    this.ctx.push();
  }

  // -------------------------------------------------------------- snapshots
  getIncomingList() {
    return [...this.incoming.values()].map((e) => ({
      id: e.id,
      shareId: e.shareId,
      fromId: e.fromId,
      fromName: e.fromName,
      files: e.files,
      totalSize: e.totalSize,
      createdAt: e.createdAt,
      expiresAt: e.expiresAt,
      trusted: this.ctx.store.isTrusted(e.fromId),
    }));
  }

  getReceivingList() {
    return [...this.receiving.values()].map((r) => {
      const receivedTotal = r.files.reduce((a, f) => a + Math.min(r.received[f.fileId] || 0, f.size), 0);
      return {
        key: r.key,
        shareId: r.shareId,
        fromId: r.fromId,
        fromName: r.fromName,
        fileCount: r.files.length,
        totalSize: r.totalSize,
        received: receivedTotal,
        percent: r.totalSize ? Math.min(100, Math.round((receivedTotal / r.totalSize) * 1000) / 10) : 0,
        state: r.state,
        dir: r.dir || '',
      };
    });
  }

  getSending() {
    const s = this.sending;
    if (!s) return null;
    return {
      shareId: s.shareId,
      phase: s.phase,
      decisionDeadline: s.decisionDeadline,
      fileCount: s.fileCount,
      totalSize: s.totalSize,
      total: s.total,
      sent: s.sent,
      percent: s.percent,
      speed: s.speed,
      etaMs: s.etaMs,
      receivers: s.receivers.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        percent:
          r.status === 'done'
            ? 100
            : r.totalSize
              ? Math.min(100, Math.round(((r.sentBytes || 0) / r.totalSize) * 1000) / 10)
              : r.percent || 0,
        sent: r.sentBytes || 0,
        totalSize: r.totalSize,
        error: r.error || '',
      })),
    };
  }

  getLastActivity() {
    return this._lastActivity;
  }

  tick() {
    const now = Date.now();
    for (const [key, c] of this.completed) {
      if (now - c.ts > 15 * 60 * 1000) this.completed.delete(key);
    }
  }

  stop() {
    if (this._decisionTimer) clearTimeout(this._decisionTimer);
    for (const e of this.incoming.values()) {
      if (e._timer) clearTimeout(e._timer);
      try {
        e._resolve({ decision: 'reject' });
      } catch {
        /* ignore */
      }
    }
    this.incoming.clear();
    for (const rec of this.receiving.values()) {
      try {
        if (rec._active) {
          rec._active.ws.destroy();
          rec._active.req.destroy();
        }
      } catch {
        /* ignore */
      }
    }
  }
}

module.exports = { TransferManager, httpError };