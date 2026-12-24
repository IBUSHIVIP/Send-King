'use strict';

const { EventEmitter } = require('node:events');
const { sleep } = require('./util');

const LEASE = {
  preparing: 60_000,
  published: 30_000,
  transferring: 150_000,
};

function idleView(leaderId) {
  return {
    leaderId,
    holderId: null,
    holderName: '',
    phase: 'idle',
    since: 0,
    expiresAt: 0,
    queue: [],
  };
}

function sameView(a, b) {
  return (
    a.leaderId === b.leaderId &&
    a.holderId === b.holderId &&
    a.phase === b.phase &&
    a.expiresAt === b.expiresAt &&
    a.since === b.since &&
    JSON.stringify(a.queue) === JSON.stringify(b.queue)
  );
}

/**
 * The "发送权" (send token) coordinator.
 *
 * There is no visible host. Every device independently computes the same
 * coordinator: the online device with the lexicographically smallest id.
 * That device owns the token state (holder + FIFO queue) and broadcasts it.
 * If the coordinator leaves, the next smallest id takes over seamlessly and
 * everyone who was waiting asks again.
 */
class TokenManager extends EventEmitter {
  constructor(ctx) {
    super();
    // ctx: { self(), peers() -> Map, broadcast(obj), callJson(url, opts), notify(kind, text) }
    this.ctx = ctx;
    this.view = idleView(null);
    this.authoritative = false;
    this.wanted = false;
    this._requesting = false;
    this._lastTstateAt = 0;
    this._lastBroadcastAt = 0;
    this._timer = null;
    this._stopped = false;
  }

  start() {
    this._timer = setInterval(() => this._tick(), 400);
    if (this._timer.unref) this._timer.unref();
    this._tick();
  }

  stop() {
    this._stopped = true;
    clearInterval(this._timer);
    if (this.authoritative) this._broadcastState();
  }

  get selfId() {
    return this.ctx.self().id;
  }

  get leaderId() {
    const ids = [this.selfId, ...this.ctx.peers().keys()].sort();
    return ids[0];
  }

  get isLeader() {
    return this.leaderId === this.selfId;
  }

  get isHolder() {
    return this.view.holderId === this.selfId;
  }

  get myPosition() {
    const i = this.view.queue.findIndex((q) => q.id === this.selfId);
    return i >= 0 ? i + 1 : 0;
  }

  snapshot() {
    return {
      leaderId: this.view.leaderId,
      holderId: this.view.holderId,
      holderName: this.view.holderName,
      phase: this.view.phase,
      since: this.view.since,
      expiresAt: this.view.expiresAt,
      queue: this.view.queue.map((q) => ({ ...q })),
      now: Date.now(),
    };
  }

  _leaderPeer() {
    return this.ctx.peers().get(this.leaderId) || null;
  }

  _url(peer, path) {
    return `http://${peer.ip}:${peer.port}${path}`;
  }

  _setView(next, { silent = false } = {}) {
    const prev = this.view;
    if (sameView(prev, next)) return;
    this.view = next;
    if (!silent) {
      if (prev.holderId !== this.selfId && next.holderId === this.selfId) {
        this.emit('granted');
      } else if (prev.holderId === this.selfId && next.holderId !== this.selfId) {
        this.emit('lost', {
          expired: next.phase === 'idle' && !!next.since && prev.expiresAt > 0 && Date.now() >= prev.expiresAt - 50,
        });
      }
      this.emit('change');
    }
  }

  // ------------------------------------------------------------------ leader
  _becomeLeader() {
    this.authoritative = true;
    this._lastBroadcastAt = 0;
    this.view = idleView(this.selfId);
    this.view.since = Date.now();
    this.emit('change');
    this._broadcastState();
  }

  _stepDown() {
    this.authoritative = false;
    this.view = idleView(this.leaderId);
    this.emit('change');
  }

  _broadcastState() {
    if (!this.authoritative || this._stopped) return;
    this._lastBroadcastAt = Date.now();
    this.ctx.broadcast({ t: 'tstate', id: this.selfId, token: this.snapshot(), ts: Date.now() });
  }

  _afterLocalChange() {
    this.emit('change');
    this._broadcastState();
  }

  _releaseInternal() {
    const next = { ...this.view, queue: [...this.view.queue] };
    next.holderId = null;
    next.holderName = '';
    next.phase = 'idle';
    next.expiresAt = 0;
    if (next.queue.length) {
      const n = next.queue.shift();
      next.holderId = n.id;
      next.holderName = n.name;
      next.phase = 'preparing';
      next.since = Date.now();
      next.expiresAt = Date.now() + LEASE.preparing;
      this._pendingPromote = n.id;
    } else {
      next.since = Date.now();
    }
    this._setView(next);
    this._broadcastState();
    if (this._pendingPromote) {
      const id = this._pendingPromote;
      this._pendingPromote = null;
      this.emit('promoted', { id, name: next.holderName });
    }
  }

  // ---- authoritative API (only valid on the coordinator) ----

  apiState() {
    return this.snapshot();
  }

  apiRequest(device) {
    if (!device || !device.id) return { granted: false, position: 0, state: this.snapshot() };
    const v = this.view;
    if (v.holderId === device.id) {
      return { granted: true, position: 0, state: this.snapshot() };
    }
    if (!v.holderId) {
      this._setView({
        ...v,
        queue: v.queue.filter((q) => q.id !== device.id),
        holderId: device.id,
        holderName: device.name || '设备',
        phase: 'preparing',
        since: Date.now(),
        expiresAt: Date.now() + LEASE.preparing,
      });
      this._broadcastState();
      return { granted: true, position: 0, state: this.snapshot() };
    }
    let queue = v.queue;
    let idx = queue.findIndex((q) => q.id === device.id);
    if (idx < 0) {
      queue = [...queue, { id: device.id, name: device.name || '设备' }];
      idx = queue.length - 1;
      this._setView({ ...v, queue });
      this._broadcastState();
    }
    return { granted: false, position: idx + 1, state: this.snapshot() };
  }

  apiRelease(deviceId) {
    const v = this.view;
    if (!deviceId) return { state: this.snapshot() };
    if (v.holderId === deviceId) {
      this._releaseInternal();
    } else if (v.queue.some((q) => q.id === deviceId)) {
      this._setView({ ...v, queue: v.queue.filter((q) => q.id !== deviceId) });
      this._broadcastState();
    }
    return { state: this.snapshot() };
  }

  apiPhase(deviceId, phase) {
    if (this.view.holderId !== deviceId || !LEASE[phase]) return { state: this.snapshot() };
    const now = Date.now();
    this._setView({ ...this.view, phase, since: now, expiresAt: now + LEASE[phase] });
    this._broadcastState();
    return { state: this.snapshot() };
  }

  apiRenew(deviceId) {
    if (this.view.holderId !== deviceId) return { state: this.snapshot() };
    const v = this.view;
    const now = Date.now();
    const expiresAt = now + (LEASE[v.phase] || LEASE.preparing);
    if (expiresAt - v.expiresAt > 3000) {
      this._setView({ ...v, expiresAt });
      this._broadcastState();
    }
    return { state: this.snapshot() };
  }

  removePeer(deviceId) {
    if (!this.authoritative) return;
    const v = this.view;
    if (v.holderId === deviceId) {
      this._releaseInternal();
    } else if (v.queue.some((q) => q.id === deviceId)) {
      this._setView({ ...v, queue: v.queue.filter((q) => q.id !== deviceId) });
      this._broadcastState();
    }
  }

  // ---------------------------------------------------------------- follower
  applyRemoteState(state) {
    if (!state || typeof state !== 'object') return;
    if (this.authoritative) return;
    if (state.leaderId !== this.leaderId) return;
    this._lastTstateAt = Date.now();
    this._setView({
      leaderId: state.leaderId,
      holderId: state.holderId || null,
      holderName: state.holderName || '',
      phase: state.phase || 'idle',
      since: state.since || 0,
      expiresAt: state.expiresAt || 0,
      queue: Array.isArray(state.queue) ? state.queue.map((q) => ({ ...q })) : [],
    });
  }

  async _pollLeader() {
    if (this._polling) return;
    const leader = this._leaderPeer();
    if (!leader) return;
    this._polling = true;
    try {
      const res = await this.ctx.callJson(this._url(leader, '/api/token/state'), { timeout: 1500 });
      if (res.ok && res.data) {
        this._lastTstateAt = Date.now();
        this.applyRemoteState(res.data);
      }
    } catch {
      /* leader may be restarting */
    } finally {
      this._polling = false;
    }
  }

  async _tick() {
    if (this._stopped) return;
    const computed = this.leaderId;
    const now = Date.now();

    if (computed === this.selfId) {
      if (!this.authoritative) this._becomeLeader();
      if (this.view.holderId && now > this.view.expiresAt) {
        this._releaseInternal();
      }
      if (now - this._lastBroadcastAt > 900) this._broadcastState();
      return;
    }

    if (this.authoritative) this._stepDown();

    if (this.view.leaderId !== computed) {
      this._setView(idleView(computed));
    }
    if (now - this._lastTstateAt > 2200) this._pollLeader();

    // Re-ask if we still want the token but are neither holding nor queued
    // (covers coordinator hand-over, lost packets after promotion, etc.).
    if (this.wanted && !this._requesting && this.view.holderId !== this.selfId && this.myPosition === 0) {
      const age = now - (this._lastRequestAt || 0);
      if (age > 700) this.acquire({ silent: true });
    }
  }

  // ------------------------------------------------------------- client side
  async acquire({ silent = false } = {}) {
    if (this._requesting) return { pending: true };
    this._requesting = true;
    this.wanted = true;
    this._lastRequestAt = Date.now();
    const me = { id: this.selfId, name: this.ctx.self().name };
    try {
      if (this.isLeader) {
        if (!this.authoritative) this._becomeLeader();
        return this.apiRequest(me);
      }
      const leader = this._leaderPeer();
      if (!leader) return { error: 'leader-unreachable' };
      const res = await this.ctx.callJson(this._url(leader, '/api/token/request'), {
        method: 'POST',
        body: me,
        timeout: 2500,
      });
      if (res.ok && res.data) {
        if (res.data.state) this.applyRemoteState(res.data.state);
        if (!silent && res.data.granted) this.emit('change');
        return res.data;
      }
      if (!silent) this.wanted = false;
      return { error: 'leader-unreachable' };
    } catch {
      if (!silent) this.wanted = false;
      return { error: 'leader-unreachable' };
    } finally {
      this._requesting = false;
    }
  }

  async leave() {
    this.wanted = false;
    const me = { id: this.selfId };
    try {
      if (this.isLeader) {
        if (this.authoritative) {
          this.apiRelease(me.id);
        }
        return { ok: true };
      }
      const leader = this._leaderPeer();
      if (!leader) return { ok: true };
      await this.ctx.callJson(this._url(leader, '/api/token/release'), {
        method: 'POST',
        body: me,
        timeout: 2000,
      });
      return { ok: true };
    } catch {
      return { ok: true };
    }
  }

  async setPhase(phase) {
    const me = { id: this.selfId, phase };
    if (this.isLeader && this.authoritative) {
      this.apiPhase(me.id, phase);
      return { ok: true };
    }
    const leader = this._leaderPeer();
    if (!leader) return { ok: false };
    try {
      const res = await this.ctx.callJson(this._url(leader, '/api/token/phase'), {
        method: 'POST',
        body: me,
        timeout: 2000,
      });
      if (res.ok && res.data?.state) this.applyRemoteState(res.data.state);
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }

  async renew() {
    const me = { id: this.selfId };
    if (this.isLeader && this.authoritative) {
      this.apiRenew(me.id);
      return { ok: true };
    }
    const leader = this._leaderPeer();
    if (!leader) return { ok: false };
    try {
      const res = await this.ctx.callJson(this._url(leader, '/api/token/renew'), {
        method: 'POST',
        body: me,
        timeout: 2000,
      });
      if (res.ok && res.data?.state) this.applyRemoteState(res.data.state);
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }
}

module.exports = { TokenManager, LEASE };