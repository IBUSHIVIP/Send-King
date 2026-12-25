/* Send King — 渲染层（无框架，SSE 驱动） */
(() => {
  'use strict';

  // ------------------------------------------------------------------ helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function fmtSpeed(bps) {
    if (!bps || bps <= 0) return '';
    return `${fmtBytes(bps)}/s`;
  }

  function fmtEta(ms) {
    if (ms == null) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    if (s <= 1) return '即将完成';
    if (s < 60) return `还剩 ${s} 秒`;
    const m = Math.floor(s / 60);
    return `还剩 ${m} 分 ${String(s % 60).padStart(2, '0')} 秒`;
  }

  function fmtClock(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const diff = Math.round((b - a) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  // -------------------------------------------------------------------- icons
  const svg = (inner) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

  const ICON = {
    wifi: svg('<path d="M2 9.2a15.5 15.5 0 0 1 20 0"/><path d="M5.2 12.6a10.8 10.8 0 0 1 13.6 0"/><path d="M8.6 16a5.8 5.8 0 0 1 6.8 0"/><circle cx="12" cy="19.3" r="1" fill="currentColor" stroke="none"/>'),
    clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    send: svg('<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>'),
    inbox: svg('<path d="M3 13l3-7h12l3 7v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 13h5l1.5 2.5h5L16 13h5"/>'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
    file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
    chevronLeft: svg('<path d="M15 5l-7 7 7 7"/>'),
    chevronRight: svg('<path d="M9 5l7 7-7 7"/>'),
    sent: svg('<path d="M7 17L17 7"/><path d="M8 7h9v9"/>'),
    received: svg('<path d="M17 7L7 17"/><path d="M7 11v6h6"/>'),
    circle: svg('<circle cx="12" cy="12" r="9"/>'),
  };

  const KIND_ICON = {
    laptop: svg('<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 20h20"/>'),
    phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
    tablet: svg('<rect x="4.5" y="2.5" width="15" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
    desktop: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
    watch: svg('<circle cx="12" cy="12" r="5"/><path d="M9.5 7L9 2.5h6L14.5 7M9.5 17L9 21.5h6L14.5 17"/>'),
  };
  const kindIcon = (kind) => KIND_ICON[kind] || KIND_ICON.laptop;

  // -------------------------------------------------------------------- state
  const IS_ELECTRON = !!(window.sendking && window.sendking.isElectron);
  // 移动端：Capacitor WebView 中运行的同一套界面（后端是内嵌的 Node 运行时）
  const IS_MOBILE = !IS_ELECTRON && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  document.body.classList.toggle('is-electron', IS_ELECTRON);
  document.body.classList.toggle('is-mobile', IS_MOBILE);

  const APK_BRIDGE = IS_MOBILE && /Android/i.test(navigator.userAgent || '') ? window.SendKingAndroid : null;

  // Android 17（API 37）起必须获得「本地网络」运行时权限，否则局域网发现 / 传输会被系统拦截
  function localNetworkBlocked() {
    if (!IS_MOBILE || !/Android/i.test(navigator.userAgent || '')) return false;
    const bridge = APK_BRIDGE || window.SendKingAndroid;
    if (!bridge || typeof bridge.localNetworkStatus !== 'function') return false;
    try {
      return String(bridge.localNetworkStatus()) !== 'granted';
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ 外部链接
  async function openExternal(url) {
    if (!url) return;
    if (window.sendking && window.sendking.openExternal) {
      try {
        const ok = await window.sendking.openExternal(url);
        if (ok) return;
      } catch {
        /* fall through */
      }
    }
    try {
      const w = window.open(url, '_system');
      if (!w) window.open(url, '_blank');
    } catch {
      try {
        window.location.href = url;
      } catch {
        /* ignore */
      }
    }
  }

  // ------------------------------------------------------------ 移动端选择文件
  async function uploadDraftFiles(files, withRel) {
    const list = [...files];
    if (!list.length) return;
    let okCount = 0;
    let lastErr = '';
    for (const f of list) {
      const rel = withRel ? f.webkitRelativePath || f.name : f.name;
      try {
        const res = await fetch('/api/draft/upload', {
          method: 'POST',
          headers: {
            'x-file-name': encodeURIComponent(f.name),
            'x-file-rel': encodeURIComponent(rel),
            'content-type': 'application/octet-stream',
          },
          body: f,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) okCount++;
        else lastErr = data.error || '添加失败';
      } catch {
        lastErr = '添加失败，请重试';
      }
    }
    if (okCount) showToast(`已添加 ${okCount} 个文件`, 'success');
    else if (lastErr) showToast(lastErr, 'error');
  }

  function pickFilesMobile(withDir) {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.display = 'none';
    if (withDir) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      input.remove();
      uploadDraftFiles(files, withDir);
    });
    document.body.appendChild(input);
    input.click();
  }

  let state = null;
  let prevState = null;
  let currentView = 'circle';
  let circlePage = 0;
  let firstState = true;
  let knownPeers = new Set();
  let freshUntil = new Map(); // peer id -> ts (entrance animation)
  let flashUntil = new Map(); // device id -> ts (done flash)
  let lastNoticeId = 0;
  let listSelectMode = 'all'; // UI mirror for "指定设备"
  let incomingSel = { id: null, checked: new Set(), trust: false };
  let clearArmed = false;
  let clearTimer = null;
  let toastTimer = null;
  let localEpoch = 0;
  const sigs = {};
  const bubbleEls = new Map();
  let ghostEls = [];

  const me = () => state.self.id;

  // --------------------------------------------------------------------- API
  async function api(method, path, body) {
    try {
      const res = await fetch(path, {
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
      return { ok: res.ok, status: res.status, data: data || {} };
    } catch (err) {
      return { ok: false, status: 0, data: { error: '网络请求失败' } };
    }
  }

  function showToast(text, kind) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-show'), 3200);
    void kind;
  }

  // ---------------------------------------------------------------------- SSE
  function connect() {
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        onState(JSON.parse(ev.data));
      } catch {
        /* ignore */
      }
    };
    es.onerror = () => {
      /* EventSource reconnects automatically */
    };
  }

  function onState(next) {
    prevState = state;
    state = next;

    const now = Date.now();
    const ids = new Set(next.peers.map((p) => p.id));
    for (const id of ids) {
      if (!knownPeers.has(id) && !firstState) freshUntil.set(id, now + 1600);
    }
    for (const id of [...freshUntil.keys()]) if (!ids.has(id)) freshUntil.delete(id);
    knownPeers = ids;

    // completion flash for bubbles
    if (prevState) {
      const pSend = prevState.sending;
      const nSend = next.sending;
      const collect = (s) => (s ? new Map(s.receivers.map((r) => [r.id, r.status])) : new Map());
      const before = collect(pSend);
      const after = collect(nSend);
      for (const [id, st] of after) {
        if (st === 'done' && before.get(id) !== 'done') flashUntil.set(id, now + 2400);
      }
      if (pSend && !nSend) {
        for (const [id, st] of before) {
          if (st === 'done' || after.get(id) === 'done') flashUntil.set(id, now + 2400);
        }
        const last = next.history && next.history[0];
        if (last && last.direction === 'sent' && last.ts >= now - 4000 && last.status === 'done') flashUntil.set(next.self.id, now + 2400);
      }
    }

    // transient notice -> toast + native notification
    const n = next.notice;
    if (n && n.id !== lastNoticeId) {
      lastNoticeId = n.id;
      if (!firstState) {
        // 收到分享由全屏确认卡片本身提示，不再叠加 toast
        if (n.kind !== 'incoming') showToast(n.text, n.kind);
        if ((n.kind === 'incoming' || n.kind === 'turn') && typeof Notification !== 'undefined') {
          try {
            if (document.hidden && Notification.permission === 'granted') new Notification('Send King', { body: n.text });
          } catch {
            /* ignore */
          }
        }
      }
    }

    firstState = false;
    render();
  }

  // ------------------------------------------------------------------- render
  function render() {
    if (!state) return;
    $('#sidebar-self-name').textContent = state.self.name;
    renderHeader();
    renderCircle();
    renderDock();
    renderReceivingDock();
    renderIncoming();
    renderHistory();
    renderSettings();
    renderClearButton();
  }

  function renderHeader() {
    const n = state.peers.length + 1;
    const sub = $('#circle-sub');
    const narrow = window.innerWidth < 720;
    sub.textContent =
      state.peers.length === 0 ? '打开即入圈 · 等待其他设备' : narrow ? `圈内 ${n} 台设备` : `圈内 ${n} 台设备 · 自动发现`;
  }

  // -------------------------------------------------------------- circle view
  function getPageSize() {
    const w = window.innerWidth;
    if (w < 640) return 6;
    if (w < 900) return 6;
    return 8;
  }

  function statusIcon(cls) {
    return cls === 'is-preparing' ? ICON.clock : cls === 'is-queued' ? ICON.clock : ICON.circle;
  }

  function bubbleInfo(device, isSelf) {
    const myId = me();
    const t = state.token;
    const sending = state.sending;
    const now = Date.now();
    const info = { cls: 'is-idle', status: '在线', p: 0, badge: 0 };

    if (flashUntil.get(device.id) > now) {
      info.cls = 'is-done';
      info.status = isSelf ? '已发送' : '已接收';
      info.p = 100;
      return info;
    }

    if (isSelf) {
      if (t.holderId === myId) {
        if (t.phase === 'preparing') {
          info.cls = 'is-preparing';
          info.status = '准备发送';
          info.p = Math.max(0, Math.min(100, ((t.expiresAt - now) / 60000) * 100));
        } else if (sending) {
          info.cls = 'is-sending';
          info.status = sending.phase === 'waiting' ? '等待确认' : `发送中 ${Math.floor(sending.percent)}%`;
          info.p = sending.phase === 'waiting' ? 6 : sending.percent;
        }
      } else if (state.myToken.position > 0) {
        info.cls = 'is-queued';
        info.status = `排队第 ${state.myToken.position} 位`;
        info.badge = state.myToken.position;
      } else if (state.receiving.length > 0) {
        const rec = state.receiving[0];
        info.cls = 'is-receiving';
        info.status = `接收中 ${Math.floor(rec.percent)}%`;
        info.p = rec.percent;
      }
      return info;
    }

    const activity = state.activities[device.id];
    const queueIdx = t.queue.findIndex((q) => q.id === device.id);
    const asReceiver = sending ? sending.receivers.find((r) => r.id === device.id) : null;

    if (t.holderId === device.id) {
      if (t.phase === 'preparing') {
        info.cls = 'is-preparing';
        info.status = '准备发送';
        info.p = Math.max(0, Math.min(100, ((t.expiresAt - now) / 60000) * 100));
      } else if (activity && (activity.phase === 'waiting' || activity.phase === 'transferring')) {
        info.cls = 'is-sending';
        if (activity.phase === 'waiting') {
          info.status = '等待确认';
          info.p = 6;
        } else {
          info.status = `发送中 ${Math.floor(activity.percent || 0)}%`;
          info.p = activity.percent || 0;
        }
      } else {
        info.cls = 'is-preparing';
        info.status = '准备发送';
      }
      return info;
    }

    if (asReceiver) {
      const map = {
        pending: ['is-idle', '等待确认'],
        accepted: ['is-receiving', '即将接收'],
        transferring: ['is-receiving', `接收中 ${Math.floor(asReceiver.percent)}%`],
        done: ['is-done', '已接收'],
        rejected: ['is-idle', '已拒绝'],
        timeout: ['is-idle', '未回应'],
        cancelled: ['is-idle', '已取消'],
        failed: ['is-idle', '未送达'],
        offline: ['is-idle', '已离线'],
      };
      const hit = map[asReceiver.status] || ['is-idle', '在线'];
      info.cls = hit[0];
      info.status = hit[1];
      if (asReceiver.status === 'transferring') info.p = asReceiver.percent;
      if (asReceiver.status === 'accepted') info.p = 4;
      return info;
    }

    if (queueIdx >= 0) {
      info.cls = 'is-queued';
      info.status = `排队第 ${queueIdx + 1} 位`;
      info.badge = queueIdx + 1;
      return info;
    }
    return info;
  }

  function createBubbleSlot(device, isSelf) {
    const slot = document.createElement('div');
    slot.className = 'bubble-slot';
    slot.dataset.id = device.id;
    if (isSelf) slot.dataset.self = 'true';
    slot.setAttribute('role', 'listitem');
    slot.innerHTML = `
      <div class="bubble${isSelf ? ' bubble--self' : ''}">
        <svg class="bubble-ring" viewBox="0 0 100 100" aria-hidden="true">
          <circle class="track" cx="50" cy="50" r="46"></circle>
          <circle class="ind" cx="50" cy="50" r="46"></circle>
        </svg>
        ${isSelf ? '<span class="bubble-self-tag">我</span>' : ''}
        <span class="bubble-icon" aria-hidden="true">${kindIcon(device.kind)}</span>
        <span class="bubble-name"></span>
        <span class="bubble-status"><span class="bubble-status-dot" aria-hidden="true"></span><span class="bubble-status-text"></span></span>
        <span class="bubble-badge" hidden></span>
        <span class="bubble-check" aria-hidden="true" hidden>${ICON.check}</span>
      </div>`;
    const refs = {
      slot,
      bubble: $('.bubble', slot),
      ring: $('.bubble-ring', slot),
      name: $('.bubble-name', slot),
      statusText: $('.bubble-status-text', slot),
      badge: $('.bubble-badge', slot),
      check: $('.bubble-check', slot),
    };
    return refs;
  }

  function renderCircle() {
    const orbit = $('#orbit');
    const stage = $('#stage');
    const peers = state.peers;
    const pageSize = getPageSize();
    const totalPages = Math.max(1, Math.ceil(peers.length / pageSize));
    circlePage = Math.max(0, Math.min(circlePage, totalPages - 1));
    const pagePeers = peers.slice(circlePage * pageSize, circlePage * pageSize + pageSize);
    const now = Date.now();

    // --- stage status line
    const t = state.token;
    let tokenText;
    if (!t.holderId) tokenText = '发送权空闲';
    else if (t.holderId === me()) tokenText = t.phase === 'preparing' ? '我在准备发送' : '我正在发送';
    else {
      const a = state.activities[t.holderId];
      if (t.phase === 'preparing') tokenText = `等待 ${t.holderName} 选择文件`;
      else if (a && a.phase === 'transferring') tokenText = `${t.holderName} 正在发送 ${Math.floor(a.percent || 0)}%`;
      else if (a && a.phase === 'waiting') tokenText = `${t.holderName} 等待接收`;
      else tokenText = `${t.holderName} 正在发送`;
    }
    const statusEl = $('#stage-status');
    const statusText = `圈内 ${peers.length + 1} 台 · ${tokenText}`;
    if (statusEl.dataset.text !== statusText) {
      statusEl.dataset.text = statusText;
      statusEl.innerHTML = `${ICON.wifi}<span>圈内 ${peers.length + 1} 台 · ${esc(tokenText)}</span>`;
    }

    // --- prepare slots (self + peers on this page)
    const wanted = new Map();
    wanted.set(state.self.id, { device: state.self, isSelf: true });
    for (const p of pagePeers) wanted.set(p.id, { device: p, isSelf: false });

    for (const [id, refs] of bubbleEls) {
      if (!wanted.has(id)) {
        refs.slot.remove();
        bubbleEls.delete(id);
      }
    }

    const selecting = t.holderId === me() && t.phase === 'preparing' && state.draft && Array.isArray(state.draft.targets);
    const selectedIds = selecting ? state.draft.targets : [];
    const myId = me();
    const selfSelected = true;

    for (const [id, { device, isSelf }] of wanted) {
      let refs = bubbleEls.get(id);
      if (!refs) {
        refs = createBubbleSlot(device, isSelf);
        bubbleEls.set(id, refs);
        orbit.appendChild(refs.slot);
      }
      const info = bubbleInfo(device, isSelf);
      const selected = !isSelf && selecting && selectedIds.includes(id);
      refs.name.textContent = device.name;
      refs.slot.title = isSelf ? `${device.name}（本机）` : device.name;
      refs.statusText.textContent = info.status;
      refs.check.hidden = !selected;
      refs.ring.style.setProperty('--p', String(Math.max(0, Math.min(100, info.p || 0))));
      if (info.badge) {
        refs.badge.hidden = false;
        refs.badge.textContent = String(info.badge);
      } else {
        refs.badge.hidden = true;
      }
      let cls = `bubble-slot ${info.cls}`;
      if (isSelf) cls += ' bubble--self-slot';
      if (!isSelf && selecting) {
        cls += ' is-selectable';
        if (selectedIds.includes(id)) cls += ' is-selected';
      }
      if (!isSelf && freshUntil.get(id) > now) cls += ' is-new';
      if (refs.slot.className !== cls) refs.slot.className = cls;
      const selectable = !isSelf && selecting;
      if (selectable) {
        refs.slot.dataset.selectDevice = id;
        refs.slot.setAttribute('aria-pressed', String(selectedIds.includes(id)));
        refs.slot.tabIndex = 0;
        refs.slot.setAttribute('role', 'button');
      } else {
        delete refs.slot.dataset.selectDevice;
        refs.slot.removeAttribute('aria-pressed');
        refs.slot.tabIndex = -1;
        refs.slot.setAttribute('role', 'listitem');
      }
      const aria = `${device.name}${isSelf ? '（本机）' : ''}，${info.status}${selectable ? (selectedIds.includes(id) ? '，已选择为接收设备' : '，点按选择为接收设备') : ''}`;
      if (refs.slot.getAttribute('aria-label') !== aria) refs.slot.setAttribute('aria-label', aria);
    }

    // --- empty circle: ghost bubbles + hint
    const empty = peers.length === 0;
    if (empty && ghostEls.length === 0) {
      for (let i = 0; i < 4; i++) {
        const g = document.createElement('div');
        g.className = 'ghost-slot';
        g.innerHTML = '<div class="ghost-bubble"></div>';
        orbit.appendChild(g);
        ghostEls.push(g);
      }
    } else if (!empty && ghostEls.length) {
      ghostEls.forEach((g) => g.remove());
      ghostEls = [];
    }
    const emptyEl = $('#stage-empty');
    emptyEl.hidden = !empty;
    if (empty) {
      if (localNetworkBlocked()) {
        emptyEl.innerHTML = `<p class="stage-empty-title">允许 Send King 访问本地网络</p><p class="stage-empty-sub">Android 17 起需要先授权「本地网络」，才能发现同一 Wi-Fi 下的其他设备。允许后它们会自动出现在 Send-圈里。</p><button class="btn btn--prominent btn--sm stage-empty-btn" type="button" data-action="grant-local-network">允许访问本地网络</button>`;
      } else {
        emptyEl.innerHTML = `<p class="stage-empty-title">圈里只有你</p><p class="stage-empty-sub">让其他设备连上同一局域网并打开 Send King，就会自动出现在 Send-圈里。</p>`;
      }
    }

    // --- pager
    const pager = $('#pager');
    if (totalPages > 1) {
      pager.hidden = false;
      const sig = `p${circlePage}/${totalPages}`;
      if (sigs.pager !== sig) {
        sigs.pager = sig;
        pager.innerHTML = `
          <button class="pager-btn" type="button" data-action="page-prev" aria-label="上一页" ${circlePage === 0 ? 'disabled' : ''}>${ICON.chevronLeft}</button>
          <span class="pager-label" aria-live="polite">${circlePage + 1} / ${totalPages}</span>
          <button class="pager-btn" type="button" data-action="page-next" aria-label="下一页" ${circlePage >= totalPages - 1 ? 'disabled' : ''}>${ICON.chevronRight}</button>`;
      }
    } else {
      pager.hidden = true;
    }

    layoutOrbit();
    void myId;
    void selfSelected;
  }

  function layoutOrbit() {
    const stage = $('#stage');
    if (!stage || stage.hidden) return;
    if (!state) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    stage.classList.toggle('is-compact', h < 430);
    const bubble = parseFloat(getComputedStyle(stage).getPropertyValue('--bubble')) || 112;
    const peers = state.peers;
    const pageSize = getPageSize();
    const totalPages = Math.max(1, Math.ceil(peers.length / pageSize));
    const page = Math.min(circlePage, totalPages - 1);
    const pagePeers = peers.slice(page * pageSize, page * pageSize + pageSize);
    const empty = pagePeers.length === 0;

    // 正圆轨道「Send-圈」：横纵共用同一个半径，气泡沿完整圆周均匀分布。
    // 半径取「水平可用空间」与「垂直可用空间（扣除顶部状态条、底部分页/空圈提示）」的较小值，
    // 顶部与底部留白不同时通过圆心下移来平衡，保证圆不会被压扁成椭圆。
    const ghostHalf = bubble * 0.25;
    const half = empty ? ghostHalf : bubble / 2;
    const topLimit = 62;
    const bottomReserve = empty ? (localNetworkBlocked() ? 156 : 82) : totalPages > 1 ? 72 : 12;
    const cy = topLimit + (h - topLimit - bottomReserve) / 2;
    const availX = w / 2 - 12 - half;
    const availY = (h - topLimit - bottomReserve) / 2 - half;
    const radius = Math.max(28, Math.min(availX, availY));
    const ringPad = half + 10;
    const ringSize = Math.round(2 * (radius + ringPad));
    stage.style.setProperty('--ring', `${ringSize}px`);
    stage.style.setProperty('--ring-cy', `${cy.toFixed(1)}px`);

    const visible = new Set();
    const selfRefs = bubbleEls.get(state.self.id);
    if (selfRefs) {
      selfRefs.slot.style.transform = 'translate(0px, 0px)';
      visible.add(state.self.id);
    }
    pagePeers.forEach((p, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / pagePeers.length;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      const refs = bubbleEls.get(p.id);
      if (refs) {
        refs.slot.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        visible.add(p.id);
      }
    });
    for (const [id, refs] of bubbleEls) {
      if (!visible.has(id)) refs.slot.style.transform = 'translate(0px, 0px)';
    }
    ghostEls.forEach((g, i) => {
      // 空圈时用斜向四个位置，避免被顶部状态条或底部文案遮挡
      const angle = -Math.PI * 0.75 + (i * 2 * Math.PI) / ghostEls.length;
      g.style.transform = `translate(${(Math.cos(angle) * radius).toFixed(1)}px, ${(Math.sin(angle) * radius).toFixed(1)}px)`;
    });
  }

  // --------------------------------------------------------------------- dock
  function renderDock() {
    const t = state.token;
    const myId = me();
    const isHolder = t.holderId === myId;

    // 1) active sending panel
    if (state.sending) {
      const s = state.sending;
      const structural = JSON.stringify({
        shareId: s.shareId,
        phase: s.phase,
        receivers: s.receivers.map((r) => [r.id, r.name, r.status]),
        deadline: s.decisionDeadline,
        n: localEpoch,
      });
      if (sigs.dock !== structural) {
        sigs.dock = structural;
        $('#dock').innerHTML = sendingPanelHTML(s);
      }
      updateSendingLive(s);
      return;
    }

    // 2) I hold the token: prepare panel
    if (isHolder && t.phase === 'preparing') {
      const d = state.draft;
      const pick = Array.isArray(d.targets);
      const sel = pick ? d.targets : [];
      const totalTargets = pick ? sel.length : state.peers.length;
      const canPublish = d.files.length > 0 && totalTargets > 0 && state.peers.length > 0;
      const sig = JSON.stringify({
        n: localEpoch,
        exp: t.expiresAt,
        files: d.files.map((f) => [f.id, f.name, f.size, f.relPath]),
        targets: d.targets,
        peers: state.peers.map((p) => [p.id, p.name]),
        e: sel.join(','),
      });
      if (sigs.dock === sig) return;
      sigs.dock = sig;
      const fileItems = d.files
        .map(
          (f) => `<li class="draft-chip">
            <span class="chip-ico" aria-hidden="true">${ICON.file}</span>
            <span class="draft-chip-main"><span class="draft-chip-name">${esc(f.name)}</span><span class="draft-chip-sub">${fmtBytes(f.size)}${f.relPath && f.relPath !== f.name ? ` · ${esc(f.relPath)}` : ''}</span></span>
            <button class="icon-btn" type="button" data-action="remove-draft" data-id="${esc(f.id)}" aria-label="移除 ${esc(f.name)}">${ICON.x}</button>
          </li>`
        )
        .join('');

      const chips = state.peers
        .map(
          (p) => `<button class="select-chip" type="button" data-select-device="${esc(p.id)}" aria-pressed="${sel.includes(p.id)}">${kindIcon(p.kind)}<span>${esc(p.name)}</span></button>`
        )
        .join('');

      $('#dock').innerHTML = `
        <div class="dock-card">
          <div class="dock-head">
            <div class="dock-head-main">
              <span class="pill pill--gold">${ICON.clock}<span>发送权剩余 <span data-deadline="${t.expiresAt}" data-count="short">60s</span></span></span>
              <span class="dock-title">准备发送</span>
            </div>
            <button class="btn btn--plain btn--sm" type="button" data-action="leave">放弃发送权</button>
          </div>
          <div class="draft-zone ${d.files.length ? '' : 'is-empty'}" id="draft-zone" ${d.files.length ? '' : 'role="button" tabindex="0" data-action="pick-files"'}>
            ${
              d.files.length
                ? `<ul class="draft-chips" aria-label="已选文件">${fileItems}</ul>`
                : `<span aria-hidden="true">${ICON.plus}</span><span>把文件拖到这里，或点击选择文件</span>`
            }
          </div>
          <div class="prep-row">
            <div class="dock-actions-row">
              <button class="btn btn--tinted btn--sm" type="button" data-action="pick-files">${ICON.plus}<span>添加文件</span></button>
              <button class="btn btn--tinted btn--sm" type="button" data-action="pick-folder">${ICON.folder}<span>添加文件夹</span></button>
            </div>
            <div class="target-row">
              <span class="target-label" id="target-label">发给</span>
              <div class="segmented" role="group" aria-labelledby="target-label">
                <button type="button" data-targets-value="all" aria-pressed="${!pick}">圈内所有人</button>
                <button type="button" data-targets-value="pick" aria-pressed="${pick}">指定设备</button>
              </div>
              ${pick ? `<div class="device-chips" role="group" aria-label="选择接收设备">${chips || '<span class="t-footnote t-secondary">圈内还没有其他设备</span>'}</div>` : ''}
            </div>
          </div>
          <div class="dock-foot">
            <span class="dock-foot-meta">${d.files.length ? `共 ${d.files.length} 个文件 · ${fmtBytes(d.totalSize)}` : '还没有选择文件'}${pick ? ` · 已选 ${sel.length} 台` : ''}</span>
            <button class="btn btn--prominent" type="button" data-action="publish" ${canPublish ? '' : 'disabled'}>${ICON.send}<span>发布分享</span></button>
          </div>
        </div>`;
      return;
    }

    // 3) someone else holds the token (or I am queued)
    if (t.holderId) {
      const a = state.activities[t.holderId];
      const pos = state.myToken.position;
      const sig = JSON.stringify({ n: localEpoch, h: t.holderId, hn: t.holderName, phase: t.phase, exp: t.expiresAt, pos, peers: state.peers.length });
      if (sigs.dock === sig) return;
      sigs.dock = sig;
      const canQueue = state.peers.length > 0;
      $('#dock').innerHTML = `
        <div class="dock-card">
          <div class="dock-head">
            <div class="dock-head-main">
              <span class="pill pill--accent">${ICON.clock}<span id="occupied-activity">${esc(t.holderName)} 正在准备</span></span>
              <span class="t-footnote t-secondary">同一时间只有一台设备可以发送</span>
            </div>
            ${
              pos > 0
                ? `<button class="btn btn--plain btn--sm" type="button" data-action="cancel-queue">取消排队</button>`
                : `<button class="btn btn--prominent" type="button" data-action="acquire" ${canQueue ? '' : 'disabled'}>${ICON.send}<span>排队发送</span></button>`
            }
          </div>
          ${
            pos > 0
              ? `<p class="dock-note">你排在 <strong>第 ${pos} 位</strong>，轮到你时会自动打开发送面板${state.draft && state.draft.intentCount ? `（已暂存 ${state.draft.intentCount} 个待发送文件）` : ''}。</p>`
              : `<p class="dock-note">${esc(t.holderName)} 用完发送权后，你可以立即接着发。</p>`
          }
        </div>`;
      updateOccupiedLive();
      return;
    }

    // 4) idle
    const sig = JSON.stringify({ n: localEpoch, idle: true, peers: state.peers.length });
    if (sigs.dock === sig) return;
    sigs.dock = sig;
    $('#dock').innerHTML = `
      <div class="dock-card">
        <div class="dock-head">
          <div class="dock-head-main">
            <span class="pill pill--green">${ICON.check}<span>发送权空闲</span></span>
            <span class="dock-title">把文件分享给圈里的人</span>
          </div>
          <button class="btn btn--prominent" type="button" data-action="acquire">${ICON.send}<span>发送文件</span></button>
        </div>
        <p class="dock-note">${state.peers.length ? '点「发送文件」或把文件拖进窗口。发布后，对方自己决定是否接收。' : '圈里还没有其他设备。让对方连上同一个 Wi-Fi 并打开 Send King，就能开始互传。'}</p>
      </div>`;
  }

  function sendingPanelHTML(s) {
    const rows = s.receivers
      .map((r) => {
        const map = {
          pending: ['等待确认', ''],
          accepted: ['已接受 · 等待传输', 'is-active'],
          transferring: [`接收中 ${Math.floor(r.percent)}%`, 'is-active'],
          done: ['已接收', 'is-success'],
          rejected: ['已拒绝', 'is-danger'],
          timeout: ['未回应', ''],
          cancelled: ['已取消', 'is-danger'],
          failed: ['未送达', 'is-danger'],
          offline: ['已离线', 'is-danger'],
        };
        const hit = map[r.status] || ['等待中', ''];
        const showBar = ['accepted', 'transferring', 'done'].includes(r.status);
        return `<li class="recv-row" data-rid="${esc(r.id)}">
          <span class="recv-row-name">${esc(r.name)}</span>
          <span class="recv-row-state ${hit[1]}">${esc(hit[0])}</span>
          ${showBar ? `<div class="bar"><i style="width:${r.status === 'done' ? 100 : Math.min(100, r.percent || 0)}%"></i></div>` : ''}
        </li>`;
      })
      .join('');
    return `
      <div class="dock-card">
        <div class="dock-head">
          <div class="dock-head-main">
            <span class="dock-title">正在分享 ${s.fileCount} 个文件</span>
            <span class="t-footnote t-secondary">共 ${fmtBytes(s.totalSize)}</span>
          </div>
          <button class="btn btn--plain btn--sm t-danger" type="button" data-action="cancel-send">取消本次发送</button>
        </div>
        <div class="progress-line">
          <span class="progress-big" id="send-percent">0%</span>
          <span class="progress-meta" id="send-meta"></span>
        </div>
        <div class="bar" id="send-bar"><i style="width:0%"></i></div>
        <ul class="recv-rows">${rows}</ul>
        <p class="dock-note" id="send-wait-note" ${s.phase === 'waiting' ? '' : 'hidden'}>等待对方确认，<span data-deadline="${s.decisionDeadline}" data-count="sec">30 秒</span>后未回应的设备视为不接收。</p>
      </div>`;
  }

  function updateSendingLive(s) {
    const percentEl = $('#send-percent');
    if (!percentEl) return;
    percentEl.textContent = `${Math.floor(s.percent)}%`;
    const parts = [];
    if (s.phase === 'waiting') parts.push('等待对方确认');
    if (s.speed > 0) parts.push(fmtSpeed(s.speed));
    if (s.phase === 'transferring' && s.etaMs != null) parts.push(fmtEta(s.etaMs));
    if (s.total > 0) parts.push(`${fmtBytes(s.sent)} / ${fmtBytes(s.total)}`);
    $('#send-meta').textContent = parts.join(' · ');
    const bar = $('#send-bar > i');
    if (bar) bar.style.width = `${Math.min(100, s.percent)}%`;
    const note = $('#send-wait-note');
    if (note) note.hidden = s.phase !== 'waiting';
    for (const r of s.receivers) {
      const row = $(`[data-rid="${r.id}"]`);
      if (!row) continue;
      const st = $('.recv-row-state', row);
      const map = {
        pending: '等待确认',
        accepted: '已接受 · 等待传输',
        transferring: `接收中 ${Math.floor(r.percent)}%`,
        done: '已接收',
        rejected: '已拒绝',
        timeout: '未回应',
        cancelled: '已取消',
        failed: '未送达',
        offline: '已离线',
      };
      const text = map[r.status] || '等待中';
      if (st.textContent !== text) st.textContent = text;
      let barEl = $('.bar > i', row);
      if (barEl) {
        if (r.status === 'done') barEl.style.width = '100%';
        else barEl.style.width = `${Math.min(100, r.percent || 0)}%`;
      }
    }
  }

  function updateOccupiedLive() {
    const el = $('#occupied-activity');
    if (!el || !state) return;
    const t = state.token;
    if (!t.holderId) return;
    const a = state.activities[t.holderId];
    let text;
    if (t.phase === 'preparing') text = `${t.holderName} 正在选择文件 · ${Math.max(0, Math.ceil((t.expiresAt - Date.now()) / 1000))}s`;
    else if (a && a.phase === 'transferring') text = `${t.holderName} 正在发送 ${Math.floor(a.percent || 0)}%${a.etaMs != null ? ` · ${fmtEta(a.etaMs)}` : ''}`;
    else if (a && a.phase === 'waiting') text = `${t.holderName} 等待对方确认`;
    else text = `${t.holderName} 正在发送`;
    el.textContent = text;
  }

  function renderReceivingDock() {
    const list = state.receiving;
    const el = $('#receiving-dock');
    const sig = list.map((r) => `${r.key}|${r.state}|${r.totalSize}|${r.fromName}`).join(';') + '#' + localEpoch;
    if (!list.length) {
      if (sigs.recvDock !== '') {
        sigs.recvDock = '';
        el.hidden = true;
        el.innerHTML = '';
      }
      return;
    }
    el.hidden = false;
    if (sigs.recvDock !== sig) {
      sigs.recvDock = sig;
      el.innerHTML = list
        .map(
          (r) => `<div class="dock-card recv-card" data-rkey="${esc(r.key)}">
            <div class="recv-card-head">
              <span class="dock-title">正在接收 ${r.fileCount} 个文件</span>
              <span class="t-footnote t-secondary">来自 ${esc(r.fromName)} · <span class="recv-pct">${Math.floor(r.percent)}%</span></span>
            </div>
            <div class="bar bar--green"><i style="width:${r.percent}%"></i></div>
            <div class="recv-card-foot">
              <span class="t-footnote t-secondary recv-bytes">${fmtBytes(r.received)} / ${fmtBytes(r.totalSize)}</span>
              <button class="btn btn--plain btn--sm t-danger" type="button" data-action="cancel-receive" data-key="${esc(r.key)}">取消接收</button>
            </div>
          </div>`
        )
        .join('');
    }
    for (const r of list) {
      const card = el.querySelector(`[data-rkey="${r.key}"]`);
      if (!card) continue;
      const i = $('.bar > i', card);
      if (i) i.style.width = `${Math.min(100, r.percent)}%`;
      const pct = $('.recv-pct', card);
      if (pct) pct.textContent = `${Math.floor(r.percent)}%`;
      const bytes = $('.recv-bytes', card);
      if (bytes) bytes.textContent = `${fmtBytes(r.received)} / ${fmtBytes(r.totalSize)}`;
    }
  }

  // ---------------------------------------------------------- incoming dialog
  function renderIncoming() {
    const scrim = $('#scrim');
    const sheet = $('#incoming-sheet');
    const list = state.incoming;
    if (!list.length) {
      if (!scrim.hidden) {
        scrim.hidden = true;
        sheet.innerHTML = '';
        sigs.incoming = '';
        incomingSel = { id: null, checked: new Set(), trust: false };
      }
      return;
    }
    const inc = list[0];
    if (incomingSel.id !== inc.id) {
      incomingSel = { id: inc.id, checked: new Set(inc.files.map((f) => f.fileId)), trust: false };
      sigs.incoming = '';
    }
    const valid = new Set(inc.files.map((f) => f.fileId));
    for (const id of [...incomingSel.checked]) if (!valid.has(id)) incomingSel.checked.delete(id);

    const sig = JSON.stringify({
      id: inc.id,
      checked: [...incomingSel.checked].sort(),
      trust: incomingSel.trust,
      trustable: !inc.trusted,
      files: inc.files.map((f) => [f.fileId, f.name, f.size]),
      n: localEpoch,
      exp: inc.expiresAt,
      sub: 0,
    });
    const wasHidden = scrim.hidden;
    if (sigs.incoming !== sig) {
      sigs.incoming = sig;
      const fileRows = inc.files
        .map(
          (f) => `<li class="inc-file"><label class="check-row">
            <input type="checkbox" data-inc-file="${esc(f.fileId)}" ${incomingSel.checked.has(f.fileId) ? 'checked' : ''}>
            <span class="check-box" aria-hidden="true">${ICON.check}</span>
            <span class="file-ico" aria-hidden="true">${ICON.file}</span>
            <span class="file-meta"><span class="file-name">${esc(f.name)}</span><span class="file-sub">${f.relPath && f.relPath !== f.name ? `${esc(f.relPath)} · ` : ''}${fmtBytes(f.size)}</span></span>
          </label></li>`
        )
        .join('');
      sheet.innerHTML = `
        <div class="inc-head">
          <span class="inc-icon" aria-hidden="true">${ICON.inbox}</span>
          <div>
            <h2 class="inc-title" id="inc-title">${esc(inc.fromName)} 想与你分享 ${inc.files.length} 个文件</h2>
            <p class="inc-sub">共 ${fmtBytes(inc.totalSize)} · <span data-deadline="${inc.expiresAt}" data-count="sec">30 秒</span>后自动忽略</p>
          </div>
        </div>
        <ul class="inc-files" aria-label="文件列表">${fileRows}</ul>
        ${
          inc.trusted
            ? ''
            : `<div class="trust-row"><span class="trust-text" id="trust-label">信任此设备，以后自动接收它的文件</span><button class="switch" type="button" role="switch" aria-checked="${incomingSel.trust}" aria-labelledby="trust-label" data-action="toggle-trust">${''}</button></div>`
        }
        <div class="inc-actions">
          <button class="btn btn--prominent btn--block" type="button" data-action="accept-incoming" ${incomingSel.checked.size ? '' : 'disabled'}>接收所选（${incomingSel.checked.size}）</button>
          <button class="btn btn--plain btn--block" type="button" data-action="reject-incoming">拒绝</button>
        </div>`;
      if (!wasHidden && !sheet.contains(document.activeElement)) {
        const firstInput = $('.check-row input', sheet);
        if (firstInput) firstInput.focus({ preventScroll: true });
      }
    }
    if (scrim.hidden) {
      scrim.hidden = false;
      $('#toast').classList.remove('is-show');
      setTimeout(() => {
        if (!sheet.contains(document.activeElement)) {
          const first = $('.btn--prominent', sheet) || sheet;
          first.focus({ preventScroll: true });
        }
      }, 30);
    }
  }

  // ------------------------------------------------------------------ history
  function renderClearButton() {
    const btn = $('#btn-clear-history');
    const has = state.history.length > 0;
    btn.hidden = !has;
    const label = clearArmed ? '确认清空？' : '清空';
    if (btn.textContent !== label) btn.textContent = label;
    $('#history-sub').textContent = has ? `共 ${state.history.length} 条记录` : '本机收到和发出的文件';
  }

  function histStatusText(r) {
    switch (r.status) {
      case 'done':
        return r.detail || (r.direction === 'received' ? '已接收' : '已送达');
      case 'rejected':
        return '对方已拒绝';
      case 'cancelled':
        return '已取消';
      case 'failed':
        return r.detail || '发送失败';
      default:
        return r.detail || '';
    }
  }

  function renderHistory() {
    if (!state) return;
    const sig = JSON.stringify({
      n: localEpoch,
      h: state.history.slice(0, 60).map((r) => [r.id, r.status, r.openPath, r.totalSize, r.ts]),
    });
    if (sigs.history === sig) return;
    sigs.history = sig;
    const root = $('#history-root');
    const hist = state.history;
    if (!hist.length) {
      root.innerHTML = `
        <div class="empty">
          <span class="empty-ico" aria-hidden="true">${ICON.inbox}</span>
          <p class="empty-title">还没有传输记录</p>
          <p class="empty-sub">在圈里发一次文件，发送和接收记录会出现在这里。</p>
        </div>`;
      return;
    }
    const groups = [];
    let cur = null;
    for (const r of hist) {
      const label = dayLabel(r.ts);
      if (!cur || cur.label !== label) {
        cur = { label, items: [] };
        groups.push(cur);
      }
      cur.items.push(r);
    }
    root.innerHTML = groups
      .map((g) => {
        const rows = g.items
          .map((r) => {
            const names = r.fileNames && r.fileNames.length ? r.fileNames : (r.files || []).map((f) => f.name);
            const count = names.length || 0;
            const title =
              r.direction === 'sent'
                ? `发送给 ${esc(r.peerName || '圈内设备')}${count ? ` · ${count} 个文件` : ''}`
                : `来自 ${esc(r.peerName || '圈内设备')}${count ? ` · ${count} 个文件` : ''}`;
            const first = names[0] ? `${esc(names[0])}${count > 1 ? ` 等 ${count} 个` : ''} · ` : '';
            const sub = `${first}${fmtBytes(r.totalSize)} · ${fmtClock(r.ts)} · ${esc(histStatusText(r))}`;
            const icoCls =
              r.status === 'done'
                ? r.direction === 'received'
                  ? 'hist-ico--received'
                  : ''
                : r.status === 'cancelled'
                  ? 'hist-ico--muted'
                  : 'hist-ico--bad';
            const ico = r.direction === 'received' ? ICON.received : ICON.sent;
            return `<div class="list-row hist-row">
              <span class="hist-ico ${icoCls}" aria-hidden="true">${ico}</span>
              <span class="hist-main"><span class="hist-title">${title}</span><span class="hist-sub">${sub}</span></span>
              ${window.sendking && r.openPath ? `<button class="btn btn--tinted btn--sm" type="button" data-action="open-path" data-path="${esc(r.openPath)}" aria-label="打开文件位置">打开</button>` : ''}
            </div>`;
          })
          .join('');
        return `<h2 class="list-section-header">${esc(g.label)}</h2><div class="list">${rows}</div>`;
      })
      .join('');
  }

  // ----------------------------------------------------------------- settings
  function renderSettings() {
    if (!state) return;
    const s = state.settings;
    const sig = JSON.stringify({
      n: localEpoch,
      s,
      id: state.self.id,
      addr: state.self.addresses,
      port: state.self.port,
      v: state.version,
      upd: state.update,
    });
    if (sigs.settings === sig) return;
    const root = $('#settings-root');
    const active = document.activeElement;
    if (active && root.contains(active) && active.tagName === 'INPUT') return; // 不打断输入
    sigs.settings = sig;
    const trustedRows = s.trusted.length
      ? `<h2 class="list-section-header">信任的设备</h2>
         <div class="list">${s.trusted
           .map(
             (t) => `<div class="list-row">
               <div class="set-row-main"><span class="set-row-title">${esc(t.name)}</span></div>
               <button class="btn btn--plain btn--sm t-danger" type="button" data-action="remove-trusted" data-id="${esc(t.id)}">移除</button>
             </div>`
           )
           .join('')}</div>`
      : '';

    root.innerHTML = `
      <h2 class="list-section-header">本机</h2>
      <div class="list">
        <div class="list-row">
          <label class="set-row-title" for="set-name">设备名称</label>
          <div class="set-edit">
            <input id="set-name" class="field field--inline" type="text" maxlength="32" value="${esc(s.deviceName)}" autocomplete="off" spellcheck="false" aria-label="设备名称">
            <button class="btn btn--tinted btn--sm" type="button" data-action="save-name">保存</button>
          </div>
        </div>
        ${
          IS_MOBILE
            ? `<div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title">保存位置</span>
            <span class="set-row-desc">应用内「Send King」文件夹</span>
          </div>
        </div>`
            : `<div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title">保存位置</span>
            <span class="set-row-desc" style="word-break:break-all">${esc(s.saveDir)}</span>
          </div>
          <div class="set-edit">
            <button class="btn btn--tinted btn--sm" type="button" data-action="open-save-dir">打开</button>
            <button class="btn btn--tinted btn--sm" type="button" data-action="pick-save-dir">更改</button>
          </div>
        </div>`
        }
        <div class="list-row">
          <span class="set-row-title">圈内地址</span>
          <span class="set-row-value">${state.self.addresses.length ? esc(state.self.addresses.join('、')) + ':' + state.self.port : '未发现局域网地址'}</span>
        </div>
      </div>

      <h2 class="list-section-header">隐私与接收</h2>
      <div class="list">
        <div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title" id="lbl-stealth">隐身模式</span>
            <span class="set-row-desc">开启后不出现在圈里，也不接收任何分享</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${!!s.stealth}" aria-labelledby="lbl-stealth" data-action="toggle-setting" data-setting="stealth"></button>
        </div>
        <div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title" id="lbl-auto">信任设备自动接收</span>
            <span class="set-row-desc">来自信任设备的分享不再询问，直接接收</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${!!s.autoAcceptTrusted}" aria-labelledby="lbl-auto" data-action="toggle-setting" data-setting="autoAcceptTrusted"></button>
        </div>
      </div>
      ${trustedRows}

      <h2 class="list-section-header">软件更新</h2>
      <div class="list">${updateHTML(state.update)}</div>

      <h2 class="list-section-header">关于</h2>
      <div class="list">
        <div class="list-row"><span class="set-row-title">版本</span><span class="set-row-value">Send King ${esc(state.version)}</span></div>
        <div class="list-row"><span class="set-row-title">设备 ID</span><span class="set-row-value">${esc(state.self.id.replace(/-/g, '').slice(0, 8).toUpperCase())}</span></div>
        <div class="list-row"><span class="set-row-title">自动发现</span><span class="set-row-value">局域网广播 · UDP 53320</span></div>
        <div class="list-row"><span class="set-row-title">开源仓库</span><span class="set-row-value">github.com/IBUSHIVIP/Send-King</span></div>
      </div>`;
  }

  function updateHTML(u) {
    if (!u) {
      return `<div class="list-row"><div class="set-row-main"><span class="set-row-title">软件更新</span><span class="set-row-desc">当前环境不支持应用内更新</span></div></div>`;
    }
    const st = u.status || 'idle';
    const apkMode = u.mode === 'apk';
    const inApp = u.mode === 'auto' || u.mode === 'portable' || apkMode;
    let desc = '';
    let action = '';
    if (st === 'idle') {
      desc = '点击检查是否有新版本';
      action = `<button class="btn btn--tinted btn--sm" type="button" data-action="check-update">检查更新</button>`;
    } else if (st === 'checking') {
      desc = '正在检查更新…';
      action = `<button class="btn btn--tinted btn--sm" type="button" disabled>检查中…</button>`;
    } else if (st === 'not-available') {
      desc = `已是最新版本${u.latestVersion ? `（v${esc(u.latestVersion)}）` : ''}`;
      action = `<button class="btn btn--tinted btn--sm" type="button" data-action="check-update">重新检查</button>`;
    } else if (st === 'available') {
      const label = inApp ? '下载更新' : IS_MOBILE && u.platform === 'android' ? '下载 APK' : '前往下载';
      desc = `发现新版本 v${esc(u.latestVersion)}`;
      action = `<button class="btn btn--prominent btn--sm" type="button" data-action="download-update">${label}</button>`;
    } else if (st === 'downloading') {
      desc = `正在下载更新 ${Number(u.percent) || 0}%`;
      action = `<button class="btn btn--tinted btn--sm" type="button" disabled>下载中…</button>`;
    } else if (st === 'downloaded') {
      if (apkMode) {
        desc = `新版本 v${esc(u.latestVersion)} 已下载，点击安装后按系统提示覆盖安装`;
        action = `<button class="btn btn--prominent btn--sm" type="button" data-action="install-update">安装更新</button>`;
      } else if (u.mode === 'portable') {
        desc = `新版本 v${esc(u.latestVersion)} 已下载，重启后自动替换并更新`;
        action = `<button class="btn btn--prominent btn--sm" type="button" data-action="install-update">重启并更新</button>`;
      } else {
        desc = `新版本 v${esc(u.latestVersion)} 已下载，重启即可完成更新`;
        action = `<button class="btn btn--prominent btn--sm" type="button" data-action="install-update">重启并安装</button>`;
      }
    } else if (st === 'error') {
      desc = u.error || '检查更新失败';
      action = `<button class="btn btn--tinted btn--sm" type="button" data-action="check-update">重试</button>`;
    }

    let detail = '';
    if (st === 'available' || st === 'downloading' || st === 'downloaded' || st === 'error') {
      const meta = [];
      if (u.latestVersion) meta.push(`v${esc(u.latestVersion)}`);
      if (u.assetName) meta.push(esc(u.assetName));
      if (u.size) meta.push(esc(fmtBytes(u.size)));
      let block = '';
      if (u.notes) block += `<p class="upd-notes">${esc(u.notes)}</p>`;
      if (st === 'downloading') {
        const p = Math.max(0, Math.min(100, Number(u.percent) || 0));
        block += `<div class="bar upd-bar" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="更新下载进度"><i style="width:${Math.max(2, p)}%"></i></div>`;
      }
      if (st === 'available' && !inApp) {
        const tip =
          IS_MOBILE && u.platform === 'android'
            ? '下载 APK 后直接覆盖安装，无需卸载旧版本，数据不受影响。'
            : IS_MOBILE && u.platform === 'ios'
              ? 'iOS 版为未签名安装包，请使用自签工具（如 AltStore / Sideloadly）安装新版。'
              : '将前往 GitHub Releases 下载对应平台的安装包，安装后数据与设置保持不变。';
        block += `<p class="set-row-desc">${tip}</p>`;
      }
      if (st === 'available' && u.mode === 'portable') {
        block += `<p class="set-row-desc">下载完成后自动替换当前程序并重启，无需安装或卸载，设置与记录都会保留。</p>`;
      }
      if (apkMode && st === 'available') {
        block += `<p class="set-row-desc">在应用内下载 APK，完成后直接调起系统安装程序覆盖安装，无需卸载旧版本，数据不受影响。</p>`;
      }
      if (apkMode && st === 'downloaded') {
        block += `<p class="set-row-desc">首次安装需要允许 Send King「安装未知应用」，按系统提示完成覆盖安装即可。</p>`;
      }
      if (st === 'error' && (u.downloadUrl || u.releaseUrl)) {
        block += `<div class="upd-links"><button class="btn btn--tinted btn--sm" type="button" data-action="open-release">打开发布页</button></div>`;
      }
      detail = `<div class="list-row upd-detail">${meta.length ? `<div class="upd-meta">${meta.join(' · ')}</div>` : ''}${block}</div>`;
    }

    return `<div class="list-row"><div class="set-row-main"><span class="set-row-title">软件更新</span><span class="set-row-desc">${desc}</span></div><div class="set-edit">${action}</div></div>${detail}`;
  }

  // --------------------------------------------------------------- countdowns
  function tickCountdowns() {
    const now = Date.now();
    $$('[data-deadline]').forEach((el) => {
      const remain = Math.max(0, Number(el.dataset.deadline) - now);
      const sec = Math.ceil(remain / 1000);
      const text = el.dataset.count === 'short' ? `${sec}s` : `${sec} 秒`;
      if (el.textContent !== text) el.textContent = text;
    });
    if (state && state.token.holderId) updateOccupiedLive();
  }

  // ------------------------------------------------------------------ actions
  async function toastError(res, fallback) {
    const msg = (res && res.data && res.data.error) || fallback || '操作失败，请重试';
    showToast(msg, 'error');
  }

  async function act(name, el) {
    switch (name) {
      case 'acquire': {
        const res = await api('POST', '/api/token/action', { action: 'acquire' });
        if (!res.ok) await toastError(res, '无法连接发送协调者，请稍后再试');
        break;
      }
      case 'leave':
      case 'cancel-queue': {
        await api('POST', '/api/token/action', { action: 'leave' });
        break;
      }
      case 'pick-files':
      case 'pick-folder': {
        if (IS_MOBILE) {
          pickFilesMobile(name === 'pick-folder');
          break;
        }
        if (!window.sendking) {
          showToast('请在 Send King 桌面窗口中选择文件', 'info');
          break;
        }
        const paths = name === 'pick-files' ? await window.sendking.pickFiles() : await window.sendking.pickFolder();
        if (paths && paths.length) {
          const res = await api('POST', '/api/draft/add', { paths });
          if (!res.ok) await toastError(res);
        }
        break;
      }
      case 'remove-draft': {
        await api('POST', '/api/draft/remove', { fileId: el.dataset.id });
        break;
      }
      case 'publish': {
        const res = await api('POST', '/api/send/publish');
        if (!res.ok) await toastError(res);
        break;
      }
      case 'cancel-send': {
        await api('POST', '/api/send/cancel');
        break;
      }
      case 'cancel-receive': {
        await api('POST', '/api/receive/cancel', { key: el.dataset.key });
        break;
      }
      case 'accept-incoming': {
        const inc = state.incoming[0];
        if (!inc) break;
        const fileIds = [...incomingSel.checked];
        const res = await api('POST', `/api/incoming/${encodeURIComponent(inc.id)}/accept`, { fileIds, trust: incomingSel.trust });
        if (!res.ok) await toastError(res);
        break;
      }
      case 'reject-incoming': {
        const inc = state.incoming[0];
        if (!inc) break;
        await api('POST', `/api/incoming/${encodeURIComponent(inc.id)}/reject`, {});
        break;
      }
      case 'toggle-trust': {
        incomingSel.trust = !incomingSel.trust;
        sigs.incoming = '';
        renderIncoming();
        const sw = $('#incoming-sheet [data-action="toggle-trust"]');
        if (sw) sw.focus({ preventScroll: true });
        break;
      }
      case 'save-name': {
        const input = $('#set-name');
        if (!input) break;
        const name = input.value.trim();
        if (!name) {
          showToast('设备名称不能为空', 'error');
          break;
        }
        const res = await api('POST', '/api/settings', { deviceName: name });
        if (res.ok) showToast('设备名称已更新', 'success');
        break;
      }
      case 'open-save-dir': {
        if (window.sendking && state.settings.saveDir) {
          const err = await window.sendking.openPath(state.settings.saveDir);
          if (err) showToast('无法打开该文件夹', 'error');
        }
        break;
      }
      case 'pick-save-dir': {
        if (!window.sendking) break;
        const dir = await window.sendking.pickSaveDir();
        if (dir) {
          const res = await api('POST', '/api/settings', { saveDir: dir });
          if (res.ok) showToast('保存位置已更新', 'success');
        }
        break;
      }
      case 'toggle-setting': {
        const key = el.dataset.setting;
        const cur = !!state.settings[key];
        const res = await api('POST', '/api/settings', { [key]: !cur });
        if (res.ok) {
          if (key === 'stealth') showToast(!cur ? '已开启隐身模式，圈内设备看不到你' : '已关闭隐身模式', 'info');
        }
        break;
      }
      case 'remove-trusted': {
        await api('POST', '/api/trust/remove', { id: el.dataset.id });
        break;
      }
      case 'open-path': {
        if (window.sendking && el.dataset.path) {
          const err = await window.sendking.openPath(el.dataset.path);
          if (err) showToast('无法打开该位置', 'error');
        }
        break;
      }
      case 'page-prev': {
        circlePage = Math.max(0, circlePage - 1);
        renderCircle();
        break;
      }
      case 'page-next': {
        circlePage += 1;
        renderCircle();
        break;
      }
      case 'check-update': {
        const res = await api('POST', '/api/update/check');
        if (!res.ok) {
          await toastError(res);
          break;
        }
        const u = (res.data && res.data.update) || {};
        if (u.status === 'available') showToast(`发现新版本 v${u.latestVersion}`, 'success');
        else if (u.status === 'not-available') showToast('已是最新版本', 'info');
        else if (u.status === 'error') showToast(u.error || '检查更新失败', 'error');
        break;
      }
      case 'download-update': {
        const u = state.update || {};
        if (u.mode === 'auto' || u.mode === 'portable' || u.mode === 'apk') {
          const res = await api('POST', '/api/update/download');
          if (!res.ok) await toastError(res);
          else if (u.mode === 'portable') showToast('已开始下载更新，完成后可一键重启更新', 'info');
          else if (u.mode === 'apk') showToast('已开始下载更新，完成后点击「安装更新」', 'info');
          else showToast('已开始下载更新，下载完成后可一键重启安装', 'info');
        } else {
          const url = IS_MOBILE && u.platform === 'android' && u.downloadUrl ? u.downloadUrl : u.releaseUrl || u.downloadUrl;
          if (url) await openExternal(url);
        }
        break;
      }
      case 'install-update': {
        const u = state.update || {};
        if (u.mode === 'apk') {
          const bridge = APK_BRIDGE || window.SendKingAndroid;
          if (!bridge || typeof bridge.installApk !== 'function') {
            showToast('当前版本不支持应用内安装，请重新下载安装包', 'error');
            break;
          }
          let result = '';
          try {
            result = String(bridge.installApk() || '');
          } catch {
            result = 'error';
          }
          if (result === 'permission') showToast('请允许 Send King 安装未知应用，返回后再点一次「安装更新」', 'info');
          else if (result === 'started') showToast('已打开系统安装程序，请按提示完成更新', 'info');
          else if (result === 'missing') showToast('更新包不存在，请重新下载', 'error');
          else showToast('无法打开系统安装程序，请检查「安装未知应用」权限', 'error');
          break;
        }
        const res = await api('POST', '/api/update/install');
        if (!res.ok) await toastError(res);
        else showToast('正在重启并安装更新…', 'info');
        break;
      }
      case 'grant-local-network': {
        const bridge = APK_BRIDGE || window.SendKingAndroid;
        if (bridge && typeof bridge.requestLocalNetwork === 'function') {
          try {
            bridge.requestLocalNetwork();
          } catch {
            showToast('请到系统设置中允许 Send King 访问本地网络', 'error');
          }
        } else {
          showToast('请到系统设置中允许 Send King 访问本地网络', 'info');
        }
        break;
      }
      case 'open-release': {
        const u = state.update || {};
        await openExternal(u.downloadUrl || u.releaseUrl || 'https://github.com/IBUSHIVIP/Send-King/releases');
        break;
      }
      default:
        break;
    }
  }

  async function toggleSelectDevice(id) {
    if (!state || state.token.holderId !== me() || state.token.phase !== 'preparing') return;
    const cur = Array.isArray(state.draft.targets) ? state.draft.targets : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    await api('POST', '/api/draft/targets', { targets: next });
  }

  // --------------------------------------------------------------- view switch
  function switchView(name) {
    if (!['circle', 'history', 'settings'].includes(name)) return;
    currentView = name;
    $$('.view').forEach((v) => {
      v.hidden = v.dataset.view !== name;
    });
    $$('.nav-item, .tab').forEach((b) => {
      if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (name === 'circle') requestAnimationFrame(() => layoutOrbit());
  }

  // ------------------------------------------------------------------- events
  function onDocumentClick(e) {
    const viewBtn = e.target.closest('.nav-item, .tab');
    if (viewBtn) {
      switchView(viewBtn.dataset.view);
      return;
    }

    const selectBtn = e.target.closest('[data-select-device]');
    if (selectBtn) {
      toggleSelectDevice(selectBtn.dataset.selectDevice);
      return;
    }

    const targetBtn = e.target.closest('[data-targets-value]');
    if (targetBtn) {
      const v = targetBtn.dataset.targetsValue;
      if (v === 'all') api('POST', '/api/draft/targets', { targets: 'all' });
      else if (!Array.isArray(state.draft.targets)) api('POST', '/api/draft/targets', { targets: [] });
      return;
    }

    if (e.target.closest('#btn-clear-history')) {
      if (!clearArmed) {
        clearArmed = true;
        clearTimer = setTimeout(() => {
          clearArmed = false;
          renderClearButton();
        }, 3000);
        renderClearButton();
      } else {
        clearArmed = false;
        clearTimeout(clearTimer);
        api('POST', '/api/history/clear').then(() => {
          localEpoch++;
          render();
        });
      }
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'open-path' || action === 'cancel-queue' || action === 'leave') e.preventDefault();
      act(action, actionEl);
    }
  }

  function onDocumentChange(e) {
    if (e.target && e.target.matches && e.target.matches('[data-inc-file]')) {
      const id = e.target.dataset.incFile;
      if (e.target.checked) incomingSel.checked.add(id);
      else incomingSel.checked.delete(id);
      sigs.incoming = '';
      renderIncoming();
    }
  }

  function onKeydown(e) {
    if (e.key === 'Escape' && state && state.incoming.length) {
      const inc = state.incoming[0];
      if (inc) api('POST', `/api/incoming/${encodeURIComponent(inc.id)}/reject`, {});
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const el = document.activeElement;
      if (el && el.dataset && el.dataset.selectDevice) {
        e.preventDefault();
        toggleSelectDevice(el.dataset.selectDevice);
        return;
      }
    }
    if (e.key === 'Enter') {
      const el = document.activeElement;
      if (el && el.id === 'set-name') {
        const btn = $('[data-action="save-name"]');
        if (btn) act('save-name', btn);
      } else if (el && el.id === 'draft-zone' && el.dataset.action === 'pick-files') {
        act('pick-files', el);
      }
    }
    if (e.key === 'Tab' && state && state.incoming.length) {
      const sheet = $('#incoming-sheet');
      const focusables = $$('button:not([disabled]), input, [tabindex="0"]', sheet).filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.types) {
      for (const t of dt.types) if (String(t).toLowerCase() === 'files') return true;
    }
    return false;
  }

  let dragDepth = 0;
  function setDropUI(on) {
    if (currentView !== 'circle') {
      if (on) switchView('circle');
      else return;
    }
    const stage = $('#stage');
    stage.classList.toggle('is-dropping', !!on);
  }

  async function handleDrop(files) {
    const list = [...files];
    if (!list.length) return;
    const paths = list.map((f) => (window.sendking ? window.sendking.getPathForFile(f) : '')).filter(Boolean);
    if (!paths.length) {
      showToast('拖拽发送请在 Send King 桌面窗口中使用', 'info');
      return;
    }
    const res = await api('POST', '/api/token/action', { action: 'acquire', paths });
    if (!res.ok) await toastError(res, '无法开始发送，请稍后再试');
  }

  function bindEvents() {
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('change', onDocumentChange);
    document.addEventListener('keydown', onKeydown);

    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      setDropUI(true);
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = 'copy';
      } catch {
        /* ignore */
      }
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDropUI(false);
    });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setDropUI(false);
      await handleDrop(e.dataTransfer.files);
    });

    window.addEventListener('sk-local-network', () => {
      if (state) renderCircle();
    });

    const ro = new ResizeObserver(() => layoutOrbit());
    ro.observe($('#stage'));
    window.addEventListener('resize', () => {
      circlePage = Math.min(circlePage, Math.max(0, Math.ceil((state ? state.peers.length : 0) / getPageSize()) - 1));
      if (state) {
        renderHeader();
        renderCircle();
      }
    });

    setInterval(tickCountdowns, 250);
  }

  // --------------------------------------------------------------------- boot
  bindEvents();
  connect();
  requestAnimationFrame(() => {
    if (state) renderCircle();
  });
})();