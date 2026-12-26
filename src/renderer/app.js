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
    ethernet: svg('<rect x="4" y="4" width="16" height="14" rx="2"/><path d="M8 21h8M12 18v3"/><path d="M8 10h8M8 13.5h5"/>'),
    spark: svg('<circle cx="12" cy="12" r="2.6"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9L18 18M18 6l-2.1 2.1M8.1 15.9L6 18"/>'),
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
    alert: svg('<path d="M12 3.5l9.2 16a1.5 1.5 0 0 1-1.3 2.2H4.1A1.5 1.5 0 0 1 2.8 19.5z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none"/>'),
    info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/>'),
    restart: svg('<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>'),
    trash: svg('<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 12a2 2 0 0 0 2 1.8h5a2 2 0 0 0 2-1.8l1-12"/><path d="M10 11v5.5M14 11v5.5"/>'),
  };

  const KIND_ICON = {
    laptop: svg('<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 20h20"/>'),
    phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
    tablet: svg('<rect x="4.5" y="2.5" width="15" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
    desktop: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
    watch: svg('<circle cx="12" cy="12" r="5"/><path d="M9.5 7L9 2.5h6L14.5 7M9.5 17L9 21.5h6L14.5 17"/>'),
  };
  const kindIcon = (kind) => KIND_ICON[kind] || KIND_ICON.laptop;
  const KIND_LABEL = { laptop: '笔记本电脑', phone: '手机', tablet: '平板', desktop: '台式机', watch: '手表' };
  const kindLabel = (kind) => KIND_LABEL[kind] || '设备';

  // ------------------------------------------------------------ 新手引导内容
  const ONBOARDING_STEPS = [
    {
      kicker: '01 · 入圈',
      title: '打开，就在同一个圈',
      text: '同一片 Wi-Fi 下，所有打开 Send King 的设备会自动出现在同一个 Send-圈里。没有主机，也不用配对。',
      art: `<svg class="ob-svg" viewBox="0 0 420 204" role="presentation">
        <circle class="ob-ring-fill" cx="210" cy="102" r="94"/>
        <circle class="ob-dot-soft" cx="146" cy="58" r="2.2"/>
        <circle class="ob-dot-soft" cx="282" cy="152" r="2.2"/>
        <circle class="ob-dot-soft" cx="292" cy="54" r="1.8"/>
        <circle class="ob-dot-soft" cx="132" cy="150" r="1.8"/>
        <circle class="ob-bubble" cx="173.4" cy="65.4" r="22"/>
        <rect x="170.2" y="50" width="6.4" height="11" rx="2" fill="none" stroke="#fff" stroke-width="1.2"/>
        <text x="173.4" y="72.5" text-anchor="middle" class="ob-white-small">小米 15</text>
        <text x="173.4" y="81" text-anchor="middle" class="ob-white-small-2">在线</text>
        <circle class="ob-bubble" cx="246.6" cy="65.4" r="22"/>
        <rect x="240.5" y="52" width="12.2" height="8" rx="1.5" fill="none" stroke="#fff" stroke-width="1.2"/>
        <path d="M243 62.5h7" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/>
        <text x="246.6" y="72.5" text-anchor="middle" class="ob-white-small">办公 PC</text>
        <text x="246.6" y="81" text-anchor="middle" class="ob-white-small-2">在线</text>
        <circle class="ob-bubble" cx="173.4" cy="138.6" r="22"/>
        <rect x="170.2" y="123" width="6.4" height="11" rx="2" fill="none" stroke="#fff" stroke-width="1.2"/>
        <text x="173.4" y="145.5" text-anchor="middle" class="ob-white-small">vivo X80</text>
        <text x="173.4" y="154" text-anchor="middle" class="ob-white-small-2">在线</text>
        <circle class="ob-bubble" cx="246.6" cy="138.6" r="22"/>
        <rect x="240.2" y="124" width="12.8" height="9.5" rx="2" fill="none" stroke="#fff" stroke-width="1.2"/>
        <text x="246.6" y="145.5" text-anchor="middle" class="ob-white-small">MatePad</text>
        <text x="246.6" y="154" text-anchor="middle" class="ob-white-small-2">在线</text>
        <circle class="ob-bubble ob-bubble-self" cx="210" cy="102" r="23.5"/>
        <rect x="204.6" y="84.5" width="10.8" height="7.6" rx="1.5" fill="none" stroke="#fff" stroke-width="1.3"/>
        <path d="M202.6 94.2h14.8" stroke="#fff" stroke-width="1.3" stroke-linecap="round"/>
        <text x="210" y="108" text-anchor="middle" class="ob-white-small">本机</text>
        <text x="210" y="117.5" text-anchor="middle" class="ob-white-small-2">MateBook</text>
      </svg>`,
    },
    {
      kicker: '02 · 发送',
      title: '一传多，或只发给指定设备',
      text: '点「发送文件」选好文件就会立即发给圈内设备；也可以切到「指定设备」，左右切换后只发给选中的几台。',
      art: `<svg class="ob-svg" viewBox="0 0 420 204" role="presentation">
        <rect class="ob-card-soft" x="70" y="12" width="280" height="36" rx="12"/>
        <rect class="ob-card" x="74" y="16" width="135" height="28" rx="9"/>
        <text x="141" y="34" text-anchor="middle" class="ob-small ob-accent-text">一传多</text>
        <text x="279" y="34" text-anchor="middle" class="ob-small-2">指定设备</text>
        <rect class="ob-card" x="28" y="78" width="128" height="74" rx="16"/>
        <rect class="ob-card-soft" x="40" y="92" width="34" height="34" rx="10"/>
        <path class="ob-stroke-thin" d="M51 101h12l5 5v12H51z"/>
        <text x="82" y="106" class="ob-small">项目方案.pdf</text>
        <text x="82" y="122" class="ob-small-2">2.4 MB</text>
        <path class="ob-line" d="M158 115h44" stroke-dasharray="4 5"/>
        <circle class="ob-dot" cx="180" cy="115" r="3"/>
        <rect class="ob-card" x="212" y="58" width="168" height="36" rx="11"/>
        <rect class="ob-card-soft" x="220" y="65" width="22" height="22" rx="7"/>
        <rect class="ob-stroke-thin" x="227" y="69" width="8" height="13" rx="2"/>
        <text x="249" y="75" class="ob-small">小米 15</text>
        <circle cx="250" cy="84" r="2.5" class="ob-green-fill"/>
        <text x="256" y="87" class="ob-small-2">在线</text>
        <rect class="ob-card" x="212" y="99" width="168" height="36" rx="11"/>
        <rect class="ob-card-soft" x="220" y="106" width="22" height="22" rx="7"/>
        <rect class="ob-stroke-thin" x="225" y="110" width="12" height="9" rx="1.5"/>
        <text x="249" y="116" class="ob-small">办公 PC</text>
        <circle cx="250" cy="125" r="2.5" class="ob-green-fill"/>
        <text x="256" y="128" class="ob-small-2">在线</text>
        <rect class="ob-card" x="212" y="140" width="168" height="36" rx="11"/>
        <rect class="ob-card-soft" x="220" y="147" width="22" height="22" rx="7"/>
        <rect class="ob-stroke-thin" x="227" y="151" width="8" height="13" rx="2"/>
        <text x="249" y="157" class="ob-small">vivo X80</text>
        <circle cx="250" cy="166" r="2.5" class="ob-green-fill"/>
        <text x="256" y="169" class="ob-small-2">在线</text>
      </svg>`,
    },
    {
      kicker: '03 · 接收',
      title: '每一份分享，都由你决定',
      text: '对方发布后，你会收到一张接收确认弹窗：勾选想要的文件再接收，或直接拒绝。信任的设备可以自动接收。',
      art: `<svg class="ob-svg" viewBox="0 0 420 204" role="presentation">
        <rect class="ob-card" x="66" y="8" width="288" height="192" rx="20"/>
        <rect class="ob-card-soft" x="82" y="24" width="36" height="36" rx="11"/>
        <path class="ob-stroke" d="M92 36l8 9 8-9M91 48v6h18v-6"/>
        <text x="128" y="42" class="ob-small">小米 15 想与你分享 3 个文件</text>
        <rect class="ob-card-soft" x="182" y="50" width="42" height="16" rx="5"/>
        <text x="203" y="62" text-anchor="middle" class="ob-small-2">30 秒</text>
        <rect class="ob-card-soft" x="82" y="74" width="256" height="44" rx="12"/>
        <rect class="ob-card-accent" x="92" y="85" width="22" height="22" rx="7"/>
        <path class="ob-stroke-thin-w" d="M97 96l4 4 7-8"/>
        <text x="122" y="100" class="ob-small">项目方案.pdf</text>
        <text x="122" y="112" class="ob-small-2">2.4 MB</text>
        <rect class="ob-card-soft" x="82" y="122" width="256" height="44" rx="12"/>
        <rect class="ob-checkbox" x="92" y="133" width="22" height="22" rx="7"/>
        <text x="122" y="148" class="ob-small">预算表.xlsx</text>
        <text x="122" y="160" class="ob-small-2">356 KB</text>
        <rect class="ob-card-accent" x="252" y="170" width="86" height="20" rx="7"/>
        <text x="295" y="184" text-anchor="middle" class="ob-small ob-white">接收所选</text>
        <rect class="ob-card-soft" x="84" y="170" width="64" height="20" rx="7"/>
        <text x="116" y="184" text-anchor="middle" class="ob-small-2">拒绝</text>
      </svg>`,
    },
    {
      kicker: '04 · 秩序',
      title: '一次只有一台在发送',
      text: '发送权像一枚接力棒：一台在发送，其他设备自动排队。重要操作都会先弹窗确认，传输记录随时可以回看。',
      art: `<svg class="ob-svg" viewBox="0 0 420 204" role="presentation">
        <rect class="ob-node-self" x="28" y="72" width="132" height="64" rx="16"/>
        <rect class="ob-card-accent" x="40" y="86" width="34" height="34" rx="10"/>
        <path class="ob-stroke-thin-w" d="M50 108l6-10 6 10M52 104h8"/>
        <text x="84" y="98" class="ob-small">MateBook</text>
        <text x="84" y="113" class="ob-small-2">发送中 64%</text>
        <rect class="ob-progress-track" x="42" y="124" width="104" height="5" rx="2.5"/>
        <rect class="ob-progress-fill" x="42" y="124" width="66" height="5" rx="2.5"/>
        <path class="ob-stroke-2" d="M168 104h22M183 97l7 7-7 7" stroke-dasharray="0"/>
        <rect class="ob-card" x="198" y="72" width="96" height="64" rx="16"/>
        <rect class="ob-card-soft" x="208" y="86" width="28" height="28" rx="9"/>
        <rect class="ob-stroke-thin" x="216" y="92" width="12" height="16" rx="3"/>
        <text x="242" y="98" class="ob-small">小米 15</text>
        <rect class="ob-card-gold" x="208" y="120" width="62" height="6" rx="3"/>
        <text x="242" y="113" class="ob-small-2">排队第 1 位</text>
        <path class="ob-line" d="M302 104h8" stroke-dasharray="3 5"/>
        <rect class="ob-card" x="316" y="72" width="84" height="64" rx="16"/>
        <rect class="ob-card-soft" x="326" y="86" width="28" height="28" rx="9"/>
        <rect class="ob-stroke-thin" x="331" y="92" width="18" height="12" rx="2"/>
        <text x="358" y="98" class="ob-small">办公 PC</text>
        <text x="326" y="127" class="ob-small-2">等着接力</text>
      </svg>`,
    },
  ];
  const ONBOARD_KEY = 'sk.onboarding.v1';
  const THEME_KEY = 'sk.theme';
  const THEME_VALUES = ['system', 'light', 'dark', 'fresh'];
  let appliedTheme = '';
  let sentNativeTheme = '';

  /** 应用主题预设：写入 <html data-theme>，并通知 Electron 同步原生标题栏配色。 */
  function applyTheme(theme, opts = {}) {
    const next = THEME_VALUES.includes(theme) ? theme : 'system';
    if (next !== appliedTheme) {
      appliedTheme = next;
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        /* ignore */
      }
    }
    const notifyNative = opts.notifyNative !== false;
    if (notifyNative && IS_ELECTRON && sentNativeTheme !== next && window.sendking && typeof window.sendking.setTheme === 'function') {
      sentNativeTheme = next;
      try {
        window.sendking.setTheme(next);
      } catch {
        /* ignore */
      }
    }
  }

  // -------------------------------------------------------------------- state
  const IS_ELECTRON = !!(window.sendking && window.sendking.isElectron);
  // 移动端：Capacitor WebView 中运行的同一套界面（后端是内嵌的 Node 运行时）
  const IS_MOBILE = !IS_ELECTRON && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  document.body.classList.toggle('is-electron', IS_ELECTRON);
  document.body.classList.toggle('is-win', IS_ELECTRON && window.sendking.platform === 'win32');
  document.body.classList.toggle('is-darwin', IS_ELECTRON && window.sendking.platform === 'darwin');
  document.body.classList.toggle('is-mobile', IS_MOBILE);

  const APK_BRIDGE = IS_MOBILE && /Android/i.test(navigator.userAgent || '') ? window.SendKingAndroid : null;

  // 首帧先用本地缓存的主题，避免等待 SSE 状态时闪一下默认主题；真正的来源是服务端 settings.theme
  try {
    applyTheme(localStorage.getItem(THEME_KEY) || 'system', { notifyNative: false });
  } catch {
    applyTheme('system', { notifyNative: false });
  }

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
    return okCount;
  }

  async function autoPublishDraft() {
    const res = await api('POST', '/api/send/publish');
    if (res.ok) {
      showToast('已开始发送，等待对方确认', 'success');
      return true;
    }
    const msg = (res.data && res.data.error) || '';
    if (res.status === 400 && msg.includes('没有其他设备')) {
      showToast('文件已就绪，等设备入圈后点「发布分享」', 'info');
      return false;
    }
    await toastError(res, '发送失败，请稍后再试');
    return false;
  }

  function pickFilesMobile(withDir, opts = {}) {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.display = 'none';
    if (withDir) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      input.remove();
      const okCount = await uploadDraftFiles(files, withDir);
      if (opts.autoPublish && okCount > 0) await autoPublishDraft();
      else if (opts.releaseIfEmpty) api('POST', '/api/token/action', { action: 'leave' });
    });
    input.addEventListener('cancel', () => {
      input.remove();
      if (opts.releaseIfEmpty) api('POST', '/api/token/action', { action: 'leave' });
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
  let toastTimer = null;
  let localEpoch = 0;
  const sigs = {};
  const bubbleEls = new Map();
  let ghostEls = [];
  let confirmState = null; // { resolve, opts, lastFocus }
  let onboardOpen = false;
  let onboardStep = 0;
  let onboardDir = 1;
  let updatePromptOpen = false;
  let updateDismissedVersion = '';
  let updateReturnFocus = null;
  let updateNotesKey = '';
  let deviceDetail = null; // { id, anchorEl, trigger } 当前打开的设备详情浮层
  let detailSig = '';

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

    // 后台下载完成（用户曾点「稍后」收起弹窗）时重新询问是否立即重启更新
    const wasDownloading = !!(prevState && prevState.update && prevState.update.status === 'downloading');
    const nowDownloaded = !!(next.update && next.update.status === 'downloaded');

    firstState = false;
    if (next.settings) applyTheme(next.settings.theme || 'system');
    render();
    if (wasDownloading && nowDownloaded) maybeUpdatePrompt(true);
  }

  // ------------------------------------------------------------------- render
  function render() {
    if (!state) return;
    const selfNameEl = $('#self-name');
    if (selfNameEl) selfNameEl.textContent = state.self.name;
    renderHeader();
    renderCircle();
    renderSidePanel();
    renderLanCard();
    renderDeviceDetail();
    renderDock();
    renderReceivingDock();
    renderIncoming();
    renderHistory();
    renderSettings();
    renderClearButton();
    maybeAutoOnboarding();
    maybeUpdatePrompt();
  }

  function renderHeader() {
    const sub = $('#circle-sub');
    if (!sub) return;
    const n = state.peers.length + 1;
    sub.textContent = state.peers.length === 0 ? '同一片网络，同一个圈' : `同频 ${n} 台 · 自动成圈`;
  }

  // -------------------------------------------------------------- circle view
  function getPageSize() {
    // 每页最多 6 台同圈设备：保证圆形气泡沿内环绕圈不重叠；超窄屏降为 5 台
    return window.innerWidth < 380 ? 5 : 6;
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
        ${isSelf ? '<span class="bubble-self-tag">本机</span>' : ''}
        <span class="bubble-icon" aria-hidden="true">${kindIcon(device.kind)}</span>
        <span class="bubble-main">
          <span class="bubble-name"></span>
          <span class="bubble-status"><span class="bubble-status-dot" aria-hidden="true"></span><span class="bubble-status-text"></span></span>
        </span>
        <span class="bubble-progress" aria-hidden="true"></span>
        <span class="bubble-badge" hidden></span>
        <span class="bubble-check" aria-hidden="true" hidden>${ICON.check}</span>
      </div>`;
    const refs = {
      slot,
      bubble: $('.bubble', slot),
      progressBar: $('.bubble-progress', slot),
      name: $('.bubble-name', slot),
      statusText: $('.bubble-status-text', slot),
      badge: $('.bubble-badge', slot),
      check: $('.bubble-check', slot),
    };
    return refs;
  }

  // 圈内设备（含本机）统一分页排布；本机不再固定居中，所有设备等权分布在圆内。
  function allCircleDevices() {
    if (!state) return [];
    return [{ device: state.self, isSelf: true }, ...state.peers.map((p) => ({ device: p, isSelf: false }))];
  }

  function circlePageData() {
    const pageSize = getPageSize();
    const all = allCircleDevices();
    const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
    const page = Math.max(0, Math.min(circlePage, totalPages - 1));
    return { pageSize, all, totalPages, page, pageDevices: all.slice(page * pageSize, page * pageSize + pageSize) };
  }

  function deviceIp(device, isSelf) {
    if (isSelf) return (state.network && state.network.ip) || (device.addresses && device.addresses[0]) || '';
    return device.ip || '';
  }

  function findCircleDevice(id) {
    if (!state) return null;
    if (state.self.id === id) return { device: state.self, isSelf: true };
    const p = state.peers.find((x) => x.id === id);
    return p ? { device: p, isSelf: false } : null;
  }

  function renderCircle() {
    const orbit = $('#orbit');
    const stage = $('#stage');
    if (!orbit || !stage || !state) return;
    const peers = state.peers;
    const pageData = circlePageData();
    circlePage = pageData.page;
    const { totalPages, pageDevices } = pageData;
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
    // #stage-status 只承载发送权 / 发送进度；设备台数放在右侧「圈内设备」标题下，避免重复。
    const statusEl = $('#stage-status');
    const statusText = !t.holderId && peers.length === 0 ? '等待同频设备' : tokenText;
    if (statusEl.dataset.text !== statusText) {
      statusEl.dataset.text = statusText;
      statusEl.innerHTML = `${statusText === '等待同频设备' ? ICON.spark : ICON.wifi}<span>${esc(statusText)}</span>`;
    }

    // --- prepare slots: this page's devices (self and peers are peers in the circle)
    const wanted = new Map();
    for (const item of pageDevices) wanted.set(item.device.id, item);

    for (const [id, refs] of bubbleEls) {
      if (!wanted.has(id)) {
        refs.slot.remove();
        bubbleEls.delete(id);
      }
    }

    const selecting = t.holderId === me() && t.phase === 'preparing' && state.draft && Array.isArray(state.draft.targets);
    const selectedIds = selecting ? state.draft.targets : [];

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
      refs.progressBar.style.setProperty('--p', String(Math.max(0, Math.min(100, info.p || 0)) / 100));
      if (info.badge) {
        refs.badge.hidden = false;
        refs.badge.textContent = String(info.badge);
      } else {
        refs.badge.hidden = true;
      }
      const selectable = !isSelf && selecting;
      let cls = `bubble-slot is-interactive ${info.cls}`;
      if (isSelf) cls += ' bubble--self-slot';
      if (selectable) {
        cls += ' is-selectable';
        if (selectedIds.includes(id)) cls += ' is-selected';
      }
      if (!isSelf && freshUntil.get(id) > now) cls += ' is-new';
      if (refs.slot.className !== cls) refs.slot.className = cls;
      refs.slot.tabIndex = 0;
      refs.slot.setAttribute('role', 'button');
      if (selectable) {
        refs.slot.dataset.selectDevice = id;
        delete refs.slot.dataset.deviceInfo;
        refs.slot.setAttribute('aria-pressed', String(selectedIds.includes(id)));
        refs.slot.title = `${device.name} · 点按${selectedIds.includes(id) ? '取消选择' : '选为接收设备'}`;
      } else {
        delete refs.slot.dataset.selectDevice;
        refs.slot.removeAttribute('aria-pressed');
        refs.slot.dataset.deviceInfo = id;
        refs.slot.setAttribute('aria-haspopup', 'dialog');
        refs.slot.title = `${device.name}${isSelf ? '（本机）' : ''} · 点按查看详情`;
      }
      const aria = selectable
        ? `${device.name}，${info.status}${selectedIds.includes(id) ? '，已选择为接收设备' : '，点按选择为接收设备'}`
        : `${device.name}${isSelf ? '（本机）' : ''}，${info.status}，点按查看详情`;
      if (refs.slot.getAttribute('aria-label') !== aria) refs.slot.setAttribute('aria-label', aria);
    }

    const visibleIds = new Set(pageDevices.map((x) => x.device.id));
    if (deviceDetail && !visibleIds.has(deviceDetail.id)) closeDeviceInfo(false);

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
        emptyEl.innerHTML = `<p class="stage-empty-title">静候同频</p><p class="stage-empty-sub">同一片网络里，打开 Send King 的设备，会循着信号出现在这里。</p>`;
      }
    }

    // --- pager
    const pager = $('#pager');
    stage.classList.toggle('has-pager', totalPages > 1);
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
  }

  // ----------------------------------------------------- 圈左下角：局域网信息
  function renderLanCard() {
    const card = $('#lan-card');
    if (!card || !state) return;
    const net = state.network || {};
    const netSig = JSON.stringify([
      net.available,
      net.type,
      net.title,
      net.ip,
      net.prefix,
      net.interfaceName,
      (net.interfaces || []).map((x) => [x.name, x.address]),
    ]);
    if (sigs.lanCard === netSig) return;
    sigs.lanCard = netSig;

    if (!net.available) {
      card.classList.add('is-offline');
      card.dataset.type = 'none';
      card.innerHTML = `<span class="lan-ico" aria-hidden="true">${ICON.wifi}</span><span class="lan-main"><span class="lan-title">未连接局域网</span><span class="lan-sub">请连接 Wi-Fi 或有线网络</span></span>`;
      card.title = '未检测到可用的局域网连接';
      card.setAttribute('aria-label', '当前未连接局域网');
      return;
    }
    const type = net.type || 'lan';
    const title = net.title || net.typeLabel || '局域网';
    const ip = net.ip || '未获取 IP';
    const iface = net.interfaceName || '';
    card.classList.remove('is-offline');
    card.dataset.type = type;
    card.innerHTML = `<span class="lan-ico" aria-hidden="true">${type === 'wifi' ? ICON.wifi : ICON.ethernet}</span>
      <span class="lan-main"><span class="lan-title">${esc(title)}</span><span class="lan-sub"><span class="lan-ip">${esc(ip)}</span>${iface ? `<span class="lan-iface"> · ${esc(iface)}</span>` : ''}</span></span>`;
    const full = `${title} · ${ip}${net.prefix ? `/${net.prefix}` : ''}${iface ? ` · ${iface}` : ''}`;
    card.title = full;
    card.setAttribute('aria-label', `当前局域网：${title}，IP ${ip}${iface ? `，网卡 ${iface}` : ''}`);
  }

  // --------------------------------------------------------- 右栏：圈内设备
  function renderSidePanel() {
    if (!state) return;
    const t = state.token;
    const myId = me();
    const selecting = t.holderId === myId && t.phase === 'preparing' && state.draft && Array.isArray(state.draft.targets);
    const selectedIds = selecting ? state.draft.targets : [];
    const devices = allCircleDevices();

    // 标题副文案只负责设备台数与交互提示；发送权状态交给圈顶部胶囊，避免重复。
    const overview = $('#side-overview');
    const overviewText = `同频 ${devices.length} 台 · ${selecting ? '点按设备勾选目标' : '点按查看详情'}`;
    if (overview && overview.textContent !== overviewText) overview.textContent = overviewText;

    // 右栏是「设备目录」：只展示身份（类型 · IP）与可点按提示，实时状态留给圈内气泡和左栏进度，
    // 指定设备模式下每行变为带勾选框的选择按钮。
    const items = devices.map(({ device, isSelf }) => {
      const info = bubbleInfo(device, isSelf);
      const selectable = !isSelf && selecting;
      const selected = selectable && selectedIds.includes(device.id);
      const ip = deviceIp(device, isSelf);
      // 本机 IP 已在圈左下角局域网卡片展示，这里只显示设备类型，避免重复与截断。
      const meta = isSelf ? kindLabel(device.kind) : [kindLabel(device.kind), ip].filter(Boolean).join(' · ');
      const inner = `<span class="side-device-ico${isSelf ? ' is-self' : ''}" aria-hidden="true">${kindIcon(device.kind)}</span>
        <span class="side-device-main"><span class="side-device-name">${esc(device.name)}</span><span class="side-device-meta">${esc(meta)}</span></span>
        ${selectable
          ? `<span class="side-check" aria-hidden="true">${ICON.check}</span>`
          : isSelf
            ? '<span class="side-tag">本机</span>'
            : `<span class="side-chevron" aria-hidden="true">${ICON.chevronRight}</span>`}`;
      const label = selectable
        ? `${device.name}，${info.status}${selected ? '，已选择为接收设备' : '，点按选择为接收设备'}`
        : `${device.name}${isSelf ? '（本机）' : ''}，${info.status}${ip ? `，IP ${ip}` : ''}，点按查看详情`;
      const row = selectable
        ? `<li><button class="side-device is-selectable" type="button" data-select-device="${esc(device.id)}" aria-pressed="${selected}" aria-label="${esc(label)}">${inner}</button></li>`
        : `<li><button class="side-device is-clickable" type="button" data-device-info="${esc(device.id)}" aria-haspopup="dialog" aria-label="${esc(label)}">${inner}</button></li>`;
      return { sig: [device.id, device.name, device.kind, isSelf, ip, selectable, selected], row };
    });
    const devSig = JSON.stringify(items.map((x) => x.sig));
    const listEl = $('#side-devices');
    if (listEl && sigs.sideDevices !== devSig) {
      const active = document.activeElement;
      const activeSel = active && listEl.contains(active) && active.dataset ? active.dataset.selectDevice || null : null;
      const activeInfo = active && listEl.contains(active) && active.dataset ? active.dataset.deviceInfo || null : null;
      sigs.sideDevices = devSig;
      listEl.innerHTML = items.map((x) => x.row).join('');
      if (activeSel) {
        const btn = [...listEl.querySelectorAll('[data-select-device]')].find((el) => el.dataset.selectDevice === activeSel);
        if (btn) btn.focus({ preventScroll: true });
      } else if (activeInfo) {
        const btn = [...listEl.querySelectorAll('[data-device-info]')].find((el) => el.dataset.deviceInfo === activeInfo);
        if (btn) btn.focus({ preventScroll: true });
      }
    }

    const recent = state.history.slice(0, 3);
    const recentSig = JSON.stringify(
      recent.map((r) => [r.id, r.status, r.direction, r.peerName, r.totalSize, r.ts, r.fileNames, (r.files || []).length, r.detail])
    );
    if (sigs.sideRecent !== recentSig) {
      sigs.sideRecent = recentSig;
      const root = $('#side-recent');
      if (root) {
        if (!recent.length) {
          root.innerHTML = '<p class="side-empty">还没有传输记录，发一次文件就会出现在这里。</p>';
        } else {
          root.innerHTML = recent
            .map((r) => {
              const names = r.fileNames && r.fileNames.length ? r.fileNames : (r.files || []).map((f) => f.name);
              const count = names.length || 0;
              const first = names[0] ? `${names[0]}${count > 1 ? ` 等 ${count} 个` : ''}` : '';
              const status = histStatusText(r);
              const title = `${r.direction === 'received' ? '收到' : '发给'} ${r.peerName || '圈内设备'}${status ? ` · ${status}` : ''}`;
              const sub = [first, fmtBytes(r.totalSize), fmtClock(r.ts)].filter(Boolean).join(' · ');
              const icoCls =
                r.status === 'done' && r.direction === 'received'
                  ? ' is-received'
                  : r.status === 'failed' || r.status === 'rejected'
                    ? ' is-bad'
                    : '';
              return `<div class="side-recent-row">
                <span class="side-recent-ico${icoCls}" aria-hidden="true">${r.direction === 'received' ? ICON.received : ICON.sent}</span>
                <span class="side-recent-main"><span class="side-recent-title">${esc(title)}</span><span class="side-recent-sub">${esc(sub)}</span></span>
              </div>`;
            })
            .join('');
        }
      }
    }
  }

  // --------------------------------------------------- 设备详情浮层 + 点击动画
  function pulseBubbleTap(slot) {
    if (!slot || REDUCED_MOTION) return;
    slot.classList.remove('is-tapped');
    void slot.offsetWidth;
    slot.classList.add('is-tapped');
    clearTimeout(slot.__tapTimer);
    slot.__tapTimer = setTimeout(() => slot.classList.remove('is-tapped'), 560);
  }

  function positionDevicePopover() {
    const pop = $('#device-popover');
    if (!pop || pop.hidden || !deviceDetail) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const sheet = vw <= 640;
    pop.classList.toggle('is-sheet', sheet);
    if (sheet) {
      pop.style.left = '';
      pop.style.top = '';
      pop.style.transformOrigin = '';
      return;
    }
    const rect = pop.getBoundingClientRect();
    const w = rect.width || 280;
    const h = rect.height || 210;
    let anchor = null;
    if (deviceDetail.anchorEl && document.contains(deviceDetail.anchorEl)) {
      try {
        anchor = deviceDetail.anchorEl.getBoundingClientRect();
      } catch {
        anchor = null;
      }
    }
    if (!anchor || (!anchor.width && !anchor.height)) {
      anchor = { left: vw / 2, top: vh / 2, width: 0, height: 0, right: vw / 2, bottom: vh / 2 };
    }
    const gap = 10;
    let left = anchor.left + anchor.width / 2 - w / 2;
    left = Math.max(12, Math.min(vw - w - 12, left));
    let top = anchor.bottom + gap;
    let below = true;
    if (top + h > vh - 12) {
      top = anchor.top - h - gap;
      below = false;
    }
    if (top < 12) top = 12;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    const ox = Math.max(18, Math.min(w - 18, anchor.left + anchor.width / 2 - left));
    pop.style.transformOrigin = `${Math.round(ox)}px ${below ? '0%' : '100%'}`;
  }

  function renderDeviceDetail(forceOpen = false) {
    const pop = $('#device-popover');
    if (!pop) return;
    if (!deviceDetail) {
      if (!pop.hidden) {
        pop.hidden = true;
        pop.innerHTML = '';
        pop.classList.remove('is-sheet');
      }
      return;
    }
    const found = findCircleDevice(deviceDetail.id);
    if (!found) {
      closeDeviceInfo(false);
      return;
    }
    const { device, isSelf } = found;
    const info = bubbleInfo(device, isSelf);
    const ip = deviceIp(device, isSelf);
    const port = device.port || (isSelf ? state.self.port : '');
    const trusted = state.settings && Array.isArray(state.settings.trusted) ? state.settings.trusted : [];
    const trust = trusted.some((t) => t && t.id === device.id) ? '已信任 · 自动接收' : '每次接收前确认';
    const fourthLabel = isSelf ? '所在网络' : '接收方式';
    const fourthValue = isSelf ? (state.network && (state.network.title || state.network.typeLabel)) || '局域网' : trust;
    const dotCls =
      info.cls === 'is-preparing' || info.cls === 'is-sending' || info.cls === 'is-queued'
        ? ' is-active'
        : info.cls === 'is-receiving' || info.cls === 'is-done'
          ? ' is-success'
          : '';
    const sig = JSON.stringify([device.id, device.name, device.kind, info.cls, info.status, ip, port, fourthLabel, fourthValue, isSelf]);
    if (forceOpen || pop.hidden || sig !== detailSig) {
      const hadFocus = pop.contains(document.activeElement);
      detailSig = sig;
      pop.hidden = false;
      pop.innerHTML = `
        <div class="device-pop-head">
          <span class="device-pop-ico${isSelf ? ' is-self' : ''}" aria-hidden="true">${kindIcon(device.kind)}</span>
          <span class="device-pop-head-main">
            <span class="device-pop-kicker">${isSelf ? '本机' : '圈内设备'}</span>
            <h3 class="device-pop-title" id="device-popover-title">${esc(device.name)}</h3>
          </span>
          <button class="icon-btn device-pop-close" type="button" data-action="close-device-info" aria-label="关闭设备详情">${ICON.x}</button>
        </div>
        <div class="device-pop-status"><span class="device-pop-dot${dotCls}" aria-hidden="true"></span><span class="device-pop-status-text${dotCls}">${esc(info.status)}</span>${isSelf ? '<span class="side-tag">本机</span>' : ''}</div>
        <dl class="device-pop-grid">
          <div><dt>设备类型</dt><dd>${esc(kindLabel(device.kind))}</dd></div>
          <div><dt>IP 地址</dt><dd class="is-mono">${esc(ip || '未获取')}</dd></div>
          <div><dt>端口</dt><dd class="is-mono">${port ? esc(String(port)) : '—'}</dd></div>
          <div><dt>${fourthLabel}</dt><dd>${esc(fourthValue)}</dd></div>
        </dl>`;
      if (hadFocus) {
        const closeBtn = $('[data-action="close-device-info"]', pop);
        if (closeBtn) closeBtn.focus({ preventScroll: true });
      }
    } else {
      pop.hidden = false;
    }
    positionDevicePopover();
    if (forceOpen) {
      const closeBtn = $('[data-action="close-device-info"]', pop);
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    }
  }

  function openDeviceInfo(id, anchorEl, trigger) {
    if (!findCircleDevice(id)) return;
    deviceDetail = { id, anchorEl: anchorEl || trigger || null, trigger: trigger || anchorEl || null };
    detailSig = '';
    renderDeviceDetail(true);
  }

  function closeDeviceInfo(restoreFocus = true) {
    if (!deviceDetail) return;
    const trigger = deviceDetail.trigger;
    deviceDetail = null;
    detailSig = '';
    const pop = $('#device-popover');
    if (pop) {
      pop.hidden = true;
      pop.innerHTML = '';
      pop.classList.remove('is-sheet');
      pop.style.left = '';
      pop.style.top = '';
      pop.style.transformOrigin = '';
    }
    if (restoreFocus && trigger && document.contains(trigger)) {
      try {
        trigger.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }

  // 圆形气泡布局比例（相对大圆半径 R），按本页设备总数（含本机）计算：
  // 所有设备等权分布在同一条内环上，不设中心设备；orbit = 中心到圈心距离，
  // dia = 所有设备共用的气泡直径，ghost = 空圈占位气泡直径。
  // 气泡沿环均匀分布，相邻圆心距始终大于气泡直径，设备越多气泡越小、轨道略外移。
  const BUBBLE_REL = {
    1: { orbit: 0.54, dia: 0.46, ghost: 0.26 },
    2: { orbit: 0.46, dia: 0.46 },
    3: { orbit: 0.5, dia: 0.42 },
    4: { orbit: 0.52, dia: 0.38 },
    5: { orbit: 0.55, dia: 0.32 },
    6: { orbit: 0.57, dia: 0.28 },
    7: { orbit: 0.58, dia: 0.25 },
  };
  // 起始角度（度）：4 台落在四个斜角避开顶部状态胶囊与底部信息卡；其余从正上方起均匀分布。
  const BUBBLE_START = { 1: 0, 2: -90, 3: -90, 4: -135, 5: -90, 6: -90, 7: -90 };

  function layoutOrbit() {
    const stage = $('#stage');
    if (!stage || stage.hidden) return;
    if (!state) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    const { pageDevices } = circlePageData();
    const total = pageDevices.length;
    const empty = state.peers.length === 0;
    const blocked = empty && localNetworkBlocked();

    // 正圆 Send-圈：直径取水平与垂直可用空间的较小值，尽量占满舞台并保持完整正圆。
    // 空圈时底部为静候文案与局域网信息卡预留高度；有设备时圆圈铺满（底部悬浮信息卡与分页胶囊）。
    const marginX = w < 640 ? 10 : 16;
    const topPad = w < 640 ? 8 : 12;
    const bottomReserve = empty ? (blocked ? 166 : 132) : 0;
    const bottomPad = w < 640 ? 8 : 12;
    const ringSize = Math.max(120, Math.min(w - marginX * 2, h - topPad - bottomReserve - bottomPad));
    const radius = ringSize / 2;
    const cy = topPad + (h - topPad - bottomReserve) / 2;
    stage.style.setProperty('--ring', `${Math.round(ringSize)}px`);
    stage.style.setProperty('--ring-cy', `${cy.toFixed(1)}px`);

    const rel = BUBBLE_REL[Math.min(7, Math.max(1, total))] || BUBBLE_REL[6];
    const dia = radius * rel.dia;
    const ghostDia = empty ? radius * rel.ghost : 0;
    const icon = Math.max(16, Math.round(dia * 0.24));
    const nameSize = Math.max(10.5, Math.min(16, dia * 0.125));
    const statusSize = Math.max(9.5, Math.min(12.5, dia * 0.092));
    stage.style.setProperty('--node-dia', `${Math.round(dia)}px`);
    stage.style.setProperty('--node-dia-self', `${Math.round(dia)}px`);
    stage.style.setProperty('--node-icon', `${icon}px`);
    stage.style.setProperty('--node-name-size', `${nameSize.toFixed(1)}px`);
    stage.style.setProperty('--node-status-size', `${statusSize.toFixed(1)}px`);
    stage.style.setProperty('--ghost-dia', `${Math.round(ghostDia)}px`);

    const orbitR = radius * rel.orbit;
    const visible = new Set();
    const start = ((BUBBLE_START[total] ?? -90) * Math.PI) / 180;
    pageDevices.forEach(({ device }, i) => {
      const refs = bubbleEls.get(device.id);
      if (!refs) return;
      // 只有一台设备时居中显示；两台及以上全部均匀分布在环上，不再区分中心与环绕。
      const x = total > 1 ? Math.cos(start + (i * 2 * Math.PI) / total) * orbitR : 0;
      const y = total > 1 ? Math.sin(start + (i * 2 * Math.PI) / total) * orbitR : 0;
      refs.slot.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      visible.add(device.id);
    });
    for (const [id, refs] of bubbleEls) {
      if (!visible.has(id)) refs.slot.style.transform = 'translate(0px, 0px)';
    }
    ghostEls.forEach((g, i) => {
      const angle = -Math.PI * 0.75 + (i * 2 * Math.PI) / ghostEls.length;
      g.style.transform = `translate(${(Math.cos(angle) * orbitR).toFixed(1)}px, ${(Math.sin(angle) * orbitR).toFixed(1)}px)`;
    });
  }

  // --------------------------------------------------------------------- dock
  const REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function animatePanel(root) {
    const card = root && root.firstElementChild;
    if (!card || REDUCED_MOTION) return;
    card.classList.add('panel-enter');
    card.addEventListener('animationend', () => card.classList.remove('panel-enter'), { once: true });
  }

  function setDockHTML(html, kind) {
    const root = $('#dock');
    root.innerHTML = html;
    if (sigs.dockKind !== kind) {
      sigs.dockKind = kind;
      animatePanel(root);
    }
  }

  function prepareTargetsPanelHTML(d) {
    const pick = Array.isArray(d.targets);
    const sel = pick ? d.targets : [];
    // 设备选择统一放在右栏「圈内设备」与圈内气泡里，左栏只解释规则和显示已选台数。
    const hint = pick
      ? `点按圈内设备，或在「圈内设备」里勾选${state.peers.length ? '' : '；圈内还没有其他设备'}。${sel.length ? `已选 ${sel.length} 台。` : '至少选 1 台才能发布。'}`
      : '同时发给圈内所有其他设备，各自决定是否接收。';
    return `<p class="mode-hint">${esc(hint)}</p>`;
  }

  function syncPrepare(d) {
    const pick = Array.isArray(d.targets);
    const sel = pick ? d.targets : [];
    const tabs = $('.mode-tabs');
    if (tabs) tabs.dataset.mode = pick ? 'pick' : 'all';
    const tabAll = $('#mode-tab-all');
    const tabPick = $('#mode-tab-pick');
    if (tabAll) tabAll.setAttribute('aria-selected', String(!pick));
    if (tabPick) tabPick.setAttribute('aria-selected', String(pick));
    const panel = $('#target-panel');
    if (panel) {
      panel.innerHTML = prepareTargetsPanelHTML(d);
      panel.setAttribute('aria-labelledby', pick ? 'mode-tab-pick' : 'mode-tab-all');
    }
    const totalTargets = pick ? sel.length : state.peers.length;
    const canPublish = d.files.length > 0 && totalTargets > 0 && state.peers.length > 0;
    const pub = $('#btn-publish');
    if (pub) pub.disabled = !canPublish;
    const meta = $('#dock-foot-meta');
    if (meta) {
      meta.textContent = `${d.files.length ? `${d.files.length} 个文件 · ${fmtBytes(d.totalSize)}` : '还没有选择文件'}${pick ? ` · 已选 ${sel.length} 台` : ''}`;
    }
  }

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
        setDockHTML(sendingPanelHTML(s), 'sending');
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
      const baseSig = JSON.stringify({
        n: localEpoch,
        files: d.files.map((f) => [f.id, f.name, f.size, f.relPath]),
        peers: state.peers.map((p) => [p.id, p.name, p.kind]),
      });
      const sig = JSON.stringify({ baseSig, targets: d.targets, e: sel.join(',') });
      if (sigs.dock === sig) return;
      const sameBase = sigs.dockKind === 'prepare' && sigs.dockBase === baseSig && $('#mode-tab-all');
      sigs.dock = sig;
      sigs.dockBase = baseSig;
      if (sameBase) {
        // 只更新标签、设备选择与按钮状态，面板不重绘，滑动指示块保持连续动画
        syncPrepare(d);
        return;
      }
      const fileItems = d.files
        .map(
          (f) => `<li class="draft-chip">
            <span class="chip-ico" aria-hidden="true">${ICON.file}</span>
            <span class="draft-chip-main"><span class="draft-chip-name">${esc(f.name)}</span><span class="draft-chip-sub">${fmtBytes(f.size)}${f.relPath && f.relPath !== f.name ? ` · ${esc(f.relPath)}` : ''}</span></span>
            <button class="icon-btn" type="button" data-action="remove-draft" data-id="${esc(f.id)}" aria-label="移除 ${esc(f.name)}">${ICON.x}</button>
          </li>`
        )
        .join('');

      setDockHTML(
        `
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
            <div class="mode-tabs" role="tablist" aria-label="发送方式" data-mode="${pick ? 'pick' : 'all'}">
              <span class="mode-thumb" aria-hidden="true"></span>
              <button class="mode-tab" type="button" role="tab" id="mode-tab-all" aria-selected="${!pick}" aria-controls="target-panel" data-targets-value="all">一传多</button>
              <button class="mode-tab" type="button" role="tab" id="mode-tab-pick" aria-selected="${pick}" aria-controls="target-panel" data-targets-value="pick">指定设备</button>
            </div>
          </div>
          <div class="target-panel" id="target-panel" role="tabpanel" aria-labelledby="${pick ? 'mode-tab-pick' : 'mode-tab-all'}">${prepareTargetsPanelHTML(d)}</div>
          <div class="dock-foot">
            <span class="dock-foot-meta" id="dock-foot-meta">${d.files.length ? `${d.files.length} 个文件 · ${fmtBytes(d.totalSize)}` : '还没有选择文件'}${pick ? ` · 已选 ${sel.length} 台` : ''}</span>
            <button class="btn btn--prominent" id="btn-publish" type="button" data-action="publish" ${canPublish ? '' : 'disabled'}>${ICON.send}<span>发布分享</span></button>
          </div>
        </div>`,
        'prepare'
      );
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
      setDockHTML(
        `
        <div class="dock-card">
          <div class="dock-head">
            <div class="dock-head-main">
              <span class="dock-title">发送权使用中</span>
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
        </div>`,
        'occupied'
      );
      return;
    }

    // 4) idle
    const sig = JSON.stringify({ n: localEpoch, idle: true, peers: state.peers.length });
    if (sigs.dock === sig) return;
    sigs.dock = sig;
    setDockHTML(
      `
      <div class="dock-card">
        <div class="dock-head">
          <div class="dock-head-main">
            <span class="dock-title">把文件分享给圈里的人</span>
          </div>
          <button class="btn btn--prominent" type="button" data-action="quick-send">${ICON.send}<span>发送文件</span></button>
        </div>
        <p class="dock-note">${
          state.peers.length
            ? '选好文件后立即发给圈内设备，也可以把文件直接拖进窗口。对方确认后开始传输。'
            : '同一片网络里，等另一台设备打开 Send King，它就会出现在圈里。'
        }</p>
        ${
          state.peers.length
            ? `<div class="dock-quick-alt"><button class="btn btn--tinted btn--sm" type="button" data-action="prepare-send">${ICON.spark}<span>指定设备发送</span></button></div>`
            : ''
        }
      </div>`,
      'idle'
    );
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
      const firstCard = el.firstElementChild;
      if (firstCard && !REDUCED_MOTION) {
        firstCard.classList.add('panel-enter');
        firstCard.addEventListener('animationend', () => firstCard.classList.remove('panel-enter'), { once: true });
      }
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

  // --------------------------------------------------------- 通用二次确认弹窗
  function trapFocus(container, e) {
    const focusables = $$(
      'button:not([disabled]):not([hidden]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      container
    ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const idx = focusables.indexOf(document.activeElement);
    let nextEl;
    if (e.shiftKey) nextEl = idx <= 0 ? last : focusables[idx - 1];
    else nextEl = idx === -1 || idx === focusables.length - 1 ? first : focusables[idx + 1];
    e.preventDefault();
    nextEl.focus();
  }

  function confirmAction(opts = {}) {
    // 同一时刻只保留一个确认弹窗；旧的按取消处理
    if (confirmState) resolveConfirm(false, true);
    return new Promise((resolve) => {
      const scrim = $('#confirm-scrim');
      const sheet = $('#confirm-sheet');
      const danger = opts.tone === 'danger';
      const iconEl = $('#confirm-icon');
      iconEl.className = `confirm-icon${danger ? ' confirm-icon--danger' : ''}`;
      iconEl.innerHTML = opts.icon || (danger ? ICON.alert : ICON.info);
      $('#confirm-title').textContent = opts.title || '请确认';
      const msgEl = $('#confirm-message');
      msgEl.textContent = opts.message || '';
      msgEl.hidden = !opts.message;
      const checkWrap = $('#confirm-check-wrap');
      const checkEl = $('#confirm-check');
      if (opts.checkbox) {
        checkWrap.hidden = false;
        $('#confirm-check-label').textContent = opts.checkbox.label || '';
        checkEl.checked = opts.checkbox.checked !== false;
      } else {
        checkWrap.hidden = true;
        checkEl.checked = false;
      }
      $('#confirm-cancel').textContent = opts.cancelLabel || '取消';
      const ok = $('#confirm-ok');
      ok.textContent = opts.confirmLabel || '确定';
      ok.className = `btn ${danger ? 'btn--danger' : 'btn--prominent'}`;
      scrim.classList.remove('is-closing');
      scrim.hidden = false;
      sheet.scrollTop = 0;
      const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      confirmState = { resolve, returnFocus, closing: false, opts, checkEl: opts.checkbox ? checkEl : null };
      const target = danger ? $('#confirm-cancel') : ok;
      requestAnimationFrame(() => {
        if (confirmState && !confirmState.closing) target.focus({ preventScroll: true });
      });
    });
  }

  function resolveConfirm(result, instant) {
    const st = confirmState;
    if (!st || st.closing) return;
    st.closing = true;
    const scrim = $('#confirm-scrim');
    const resolved = st.opts.checkbox ? { ok: !!result, checked: !!(st.checkEl && st.checkEl.checked) } : result;
    const finish = () => {
      if (confirmState !== st) return;
      scrim.hidden = true;
      scrim.classList.remove('is-closing');
      confirmState = null;
      if (st.returnFocus && document.contains(st.returnFocus)) {
        try {
          st.returnFocus.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
      st.resolve(resolved);
      if (result && typeof st.opts.onResolved === 'function') st.opts.onResolved();
    };
    if (instant || REDUCED_MOTION) {
      finish();
      return;
    }
    scrim.classList.add('is-closing');
    setTimeout(finish, 150);
  }

  // ---------------------------------------------------------------- 新手引导
  let onboardReturnFocus = null;

  function onboardingSeen() {
    // 服务端 settings 才是持久来源：桌面端每次启动端口不同，按 origin 隔离的 localStorage 会丢失
    if (state && state.settings && state.settings.onboardingSeen) return true;
    try {
      return localStorage.getItem(ONBOARD_KEY) === '1';
    } catch {
      return false;
    }
  }

  function markOnboardingSeen() {
    if (state && state.settings) state.settings.onboardingSeen = true;
    try {
      localStorage.setItem(ONBOARD_KEY, '1');
    } catch {
      /* ignore */
    }
    api('POST', '/api/settings', { onboardingSeen: true });
  }

  function maybeAutoOnboarding() {
    if (onboardOpen || confirmState || updatePromptOpen || !state) return;
    if (state.incoming && state.incoming.length) return;
    if (onboardingSeen()) return;
    openOnboarding(0);
  }

  function renderOnboarding(dir) {
    const step = ONBOARDING_STEPS[onboardStep];
    if (!step) return;
    $('#onboard-visual').innerHTML = step.art;
    $('#onboard-kicker').textContent = step.kicker;
    $('#onboard-title').textContent = step.title;
    $('#onboard-text').textContent = step.text;
    $('#onboard-dots').innerHTML = ONBOARDING_STEPS.map((_, i) => `<span${i === onboardStep ? ' class="is-active"' : ''}></span>`).join('');
    const back = $('#onboard-back');
    const next = $('#onboard-next');
    back.hidden = onboardStep === 0;
    next.textContent = onboardStep === ONBOARDING_STEPS.length - 1 ? '开始使用' : '下一步';
    if (dir) {
      const copy = $('#onboard-copy');
      copy.classList.remove('is-swapping', 'is-left');
      // 强制回流后再加类，让每一步切换都有方向感的淡入动画
      void copy.offsetWidth;
      if (dir < 0) copy.classList.add('is-left');
      copy.classList.add('is-swapping');
    }
  }

  function openOnboarding(step) {
    if (onboardOpen) {
      onboardGoto(step - onboardStep);
      return;
    }
    onboardOpen = true;
    onboardStep = Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, step || 0));
    onboardReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    renderOnboarding(0);
    $('#onboard-scrim').hidden = false;
    requestAnimationFrame(() => {
      const next = $('#onboard-next');
      if (next && onboardOpen) next.focus({ preventScroll: true });
    });
  }

  function closeOnboarding() {
    if (!onboardOpen) return;
    onboardOpen = false;
    markOnboardingSeen();
    $('#onboard-scrim').hidden = true;
    const back = onboardReturnFocus;
    onboardReturnFocus = null;
    if (back && document.contains(back)) {
      try {
        back.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    // 新手引导结束后，如果启动时已经发现新版本，再弹出升级询问
    maybeUpdatePrompt();
  }

  function onboardGoto(delta) {
    const next = onboardStep + delta;
    if (next < 0) return;
    if (next >= ONBOARDING_STEPS.length) {
      closeOnboarding();
      return;
    }
    onboardStep = next;
    renderOnboarding(delta);
    const btn = delta > 0 ? $('#onboard-next') : $('#onboard-back');
    if (btn && !btn.hidden) btn.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ 升级询问弹窗
  /** 把 release notes 的轻量 Markdown 安全渲染为 DOM（先转义，再处理标题/列表/加粗/行内代码） */
  function renderNotes(md) {
    const text = String(md || '').replace(/\r/g, '').trim();
    if (!text) return '<p class="upd-p">本次更新带来稳定性改进与细节优化。</p>';
    const inline = (s) =>
      s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    const out = [];
    let inList = false;
    const closeList = () => {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) {
        closeList();
        continue;
      }
      const h = /^#{1,4}\s+(.*)$/.exec(line);
      if (h) {
        closeList();
        out.push(`<p class="upd-h">${inline(h[1])}</p>`);
        continue;
      }
      const li = /^[-*•]\s+(.*)$/.exec(line);
      if (li) {
        if (!inList) {
          out.push('<ul class="upd-list">');
          inList = true;
        }
        out.push(`<li>${inline(li[1])}</li>`);
        continue;
      }
      closeList();
      out.push(`<p class="upd-p">${inline(line)}</p>`);
    }
    closeList();
    return out.join('');
  }

  function updateTipText(u) {
    const st = u.status;
    const apkMode = u.mode === 'apk';
    if (st === 'available') {
      if (u.mode === 'portable') return '下载完成后自动替换当前程序并重启，无需安装或卸载，设置与记录都会保留。';
      if (u.mode === 'nsis') return '下载完成后将静默覆盖安装到当前安装目录并重启，无需卸载，设置、记录与缓存数据都会保留。';
      if (apkMode) return '在应用内下载 APK，完成后按系统提示覆盖安装，无需卸载旧版本，数据不受影响。';
      if (IS_MOBILE && u.platform === 'android') return '下载 APK 后直接覆盖安装，无需卸载旧版本，数据不受影响。';
      if (IS_MOBILE && u.platform === 'ios') return 'iOS 版为未签名安装包，请使用自签工具（如 AltStore / Sideloadly）安装新版。';
      return '将前往 GitHub Releases 下载对应平台的安装包，安装后数据与设置保持不变。';
    }
    if (st === 'downloading') return apkMode ? '正在应用内下载 APK，可先继续使用，完成后点击「安装更新」。' : '正在后台下载更新，可先继续使用，完成后点击「重启并更新」即可。';
    if (st === 'downloaded') {
      if (apkMode) return '首次安装需要允许 Send King「安装未知应用」，按系统提示覆盖安装，数据不受影响。';
      if (u.mode === 'portable') return '新版本已下载完成，重启后自动替换当前程序，无需手动安装。';
      if (u.mode === 'nsis') return '新版本已下载完成，点击「重启并更新」后会静默覆盖当前安装目录并重新启动。';
      return '新版本已下载完成，重启即可完成安装。';
    }
    if (st === 'error') return u.error || '检查更新失败，请稍后重试。';
    return '';
  }

  function renderUpdatePrompt() {
    if (!state || !state.update) return;
    const u = state.update;
    const st = u.status || 'idle';
    const p = Math.max(0, Math.min(100, Number(u.percent) || 0));
    const ver = u.latestVersion ? `v${u.latestVersion}` : '';
    const title = $('#update-title');
    if (title) {
      const t = ver ? `发现新版本 ${ver}` : '发现新版本';
      if (title.textContent !== t) title.textContent = t;
    }
    const metaParts = [];
    if (state.version) metaParts.push(`当前 v${state.version}`);
    if (u.assetName) metaParts.push(u.assetName);
    if (u.size) metaParts.push(fmtBytes(u.size));
    const meta = $('#update-meta');
    if (meta) {
      const m = metaParts.join(' · ');
      if (meta.textContent !== m) meta.textContent = m;
    }
    const notes = $('#update-notes');
    if (notes) {
      const key = `${u.latestVersion || ''}|${u.notes || ''}`;
      if (key !== updateNotesKey) {
        updateNotesKey = key;
        notes.innerHTML = renderNotes(u.notes);
        notes.scrollTop = 0;
      }
    }
    const prog = $('#update-progress');
    if (prog) prog.hidden = st !== 'downloading';
    if (st === 'downloading') {
      const wrap = $('#update-bar-wrap');
      if (wrap) wrap.setAttribute('aria-valuenow', String(p));
      const bar = $('#update-bar');
      if (bar) bar.style.width = `${Math.max(2, p)}%`;
      const pt = $('#update-progress-text');
      if (pt) pt.textContent = `${p}%${u.size ? ` · ${fmtBytes(u.size)}` : ''}`;
    }
    const tip = $('#update-tip');
    if (tip) {
      const text = updateTipText(u);
      if (tip.textContent !== text) tip.textContent = text;
      tip.classList.toggle('is-error', st === 'error');
    }
    const primary = $('#update-primary');
    const later = $('#update-later');
    if (primary) {
      const inApp = u.mode === 'portable' || u.mode === 'nsis' || u.mode === 'apk';
      let label = '立即更新';
      let disabled = false;
      if (st === 'available') label = inApp ? '立即更新' : '前往下载';
      else if (st === 'downloading') {
        label = `下载中 ${p}%`;
        disabled = true;
      } else if (st === 'downloaded') label = u.mode === 'apk' ? '安装更新' : u.mode === 'portable' || u.mode === 'nsis' ? '重启并更新' : '重启并安装';
      else if (st === 'error') label = '重新检查';
      else if (st === 'checking') {
        label = '检查中…';
        disabled = true;
      }
      if (primary.textContent !== label) primary.textContent = label;
      primary.disabled = disabled;
    }
    if (later) {
      const l = st === 'downloading' ? '后台下载' : '稍后';
      if (later.textContent !== l) later.textContent = l;
    }
  }

  function maybeUpdatePrompt(force) {
    if (!state || !state.update) return;
    const u = state.update;
    const eligible = u.status === 'available' || u.status === 'downloading' || u.status === 'downloaded';
    if (!eligible) return;
    const ver = u.latestVersion || '';
    if (force) updateDismissedVersion = '';
    if (updatePromptOpen) {
      renderUpdatePrompt();
      return;
    }
    if (!force && updateDismissedVersion === ver) return;
    if (onboardOpen || confirmState || (state.incoming && state.incoming.length)) return;
    updatePromptOpen = true;
    updateReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    renderUpdatePrompt();
    $('#update-scrim').hidden = false;
    requestAnimationFrame(() => {
      if (!updatePromptOpen) return;
      const primary = $('#update-primary');
      const target = primary && !primary.disabled ? primary : $('#update-later');
      if (target) target.focus({ preventScroll: true });
    });
  }

  function dismissUpdatePrompt() {
    if (!updatePromptOpen) return;
    updatePromptOpen = false;
    if (state && state.update) updateDismissedVersion = state.update.latestVersion || '';
    $('#update-scrim').hidden = true;
    const back = updateReturnFocus;
    updateReturnFocus = null;
    if (back && document.contains(back)) {
      try {
        back.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }

  function hideUpdatePromptForIncoming() {
    if (!updatePromptOpen) return;
    updatePromptOpen = false;
    $('#update-scrim').hidden = true;
    updateReturnFocus = null;
  }

  // ---------------------------------------------------------- incoming dialog
  function renderIncoming() {
    const scrim = $('#scrim');
    const sheet = $('#incoming-sheet');
    const list = state.incoming;
    // 接收确认优先于升级询问：先收起更新弹窗，等接收处理完再恢复显示
    if (list.length && updatePromptOpen) hideUpdatePromptForIncoming();
    if (!list.length) {
      if (!scrim.hidden) {
        scrim.hidden = true;
        sheet.innerHTML = '';
        sigs.incoming = '';
        incomingSel = { id: null, checked: new Set(), trust: false };
      }
      maybeAutoOnboarding();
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
    if (btn.textContent !== '清空') btn.textContent = '清空';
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
      storage: state.storage || null,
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

    const theme = THEME_VALUES.includes(s.theme) ? s.theme : 'system';
    const themeOption = (value, label) =>
      `<button class="theme-option" type="button" role="radio" aria-checked="${theme === value}" data-action="set-theme" data-theme="${value}"><span class="theme-swatch theme-swatch--${value}" aria-hidden="true"></span><span>${label}</span></button>`;

    root.innerHTML = `
      <h2 class="list-section-header">外观</h2>
      <div class="list">
        <div class="list-row theme-row">
          <div class="set-row-main">
            <span class="set-row-title" id="lbl-theme">主题</span>
            <span class="set-row-desc">随系统自动切换，或固定为你喜欢的配色</span>
          </div>
          <div class="theme-picker" role="radiogroup" aria-labelledby="lbl-theme">
            ${themeOption('system', '随系统')}${themeOption('light', '明亮')}${themeOption('dark', '黑暗')}${themeOption('fresh', '清新')}
          </div>
        </div>
      </div>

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
        ${
          s.autoStartAvailable
            ? `<div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title" id="lbl-autostart">开机自启动</span>
            <span class="set-row-desc">登录 Windows 后自动启动 Send King，随时接收圈内文件</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${!!s.autoStart}" aria-labelledby="lbl-autostart" data-action="toggle-setting" data-setting="autoStart"></button>
        </div>`
            : ''
        }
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
        <div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title" id="lbl-confirm-abandon">放弃发送前确认</span>
            <span class="set-row-desc">关闭后点击「放弃发送权」会立即释放，不再弹出确认弹窗</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${s.confirmAbandon !== false}" aria-labelledby="lbl-confirm-abandon" data-action="toggle-setting" data-setting="confirmAbandon"></button>
        </div>
      </div>
      ${trustedRows}

      <h2 class="list-section-header">软件更新</h2>
      <div class="list">${updateHTML(state.update)}</div>

      <h2 class="list-section-header">帮助</h2>
      <div class="list">
        <div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title">新手引导</span>
            <span class="set-row-desc">重新查看 Send-圈、一传多与接收确认的使用说明</span>
          </div>
          <button class="btn btn--tinted btn--sm" type="button" data-action="show-onboarding">重新查看</button>
        </div>
      </div>

      <h2 class="list-section-header">关于</h2>
      <div class="list">
        <div class="list-row"><span class="set-row-title">版本</span><span class="set-row-value">Send King ${esc(state.version)}</span></div>
        <div class="list-row"><span class="set-row-title">设备 ID</span><span class="set-row-value">${esc(state.self.id.replace(/-/g, '').slice(0, 8).toUpperCase())}</span></div>
        <div class="list-row"><span class="set-row-title">自动发现</span><span class="set-row-value">局域网广播 · UDP 53320</span></div>
        <div class="list-row"><span class="set-row-title">开源仓库</span><span class="set-row-value">github.com/IBUSHIVIP/Send-King</span></div>
        ${
          state.storage && state.storage.dataDir
            ? `<div class="list-row">
          <div class="set-row-main">
            <span class="set-row-title">数据与缓存</span>
            <span class="set-row-desc" style="word-break:break-all">${esc(state.storage.dataDir)}</span>
          </div>
          <button class="btn btn--tinted btn--sm" type="button" data-action="open-path" data-path="${esc(state.storage.dataDir)}">打开</button>
        </div>`
            : ''
        }
      </div>`;
  }

  function updateHTML(u) {
    if (!u) {
      return `<div class="list-row"><div class="set-row-main"><span class="set-row-title">软件更新</span><span class="set-row-desc">当前环境不支持应用内更新</span></div></div>`;
    }
    const st = u.status || 'idle';
    const apkMode = u.mode === 'apk';
    const inApp = u.mode === 'portable' || u.mode === 'nsis' || apkMode;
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
      } else if (u.mode === 'nsis') {
        desc = `新版本 v${esc(u.latestVersion)} 已下载，重启后静默覆盖安装到当前安装目录`;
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
      if (st === 'available' && u.mode === 'nsis') {
        block += `<p class="set-row-desc">下载完成后将静默覆盖安装到当前安装目录并重启，无需卸载，设置、记录与缓存数据都会保留。</p>`;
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
      }

  // ------------------------------------------------------------------ actions
  async function toastError(res, fallback) {
    const msg = (res && res.data && res.data.error) || fallback || '操作失败，请重试';
    showToast(msg, 'error');
  }

  async function quickSend() {
    if (!state) return;
    if (!state.peers.length) {
      showToast('圈内还没有其他设备，等设备入圈后再发送', 'info');
      return;
    }
    if (IS_MOBILE) {
      const res = await api('POST', '/api/token/action', { action: 'acquire' });
      if (!res.ok) {
        await toastError(res, '无法连接发送协调者，请稍后再试');
        return;
      }
      const r = res.data.result || {};
      if (r.granted) pickFilesMobile(false, { autoPublish: true, releaseIfEmpty: true });
      else if (r.position > 0) showToast(`已排队第 ${r.position} 位，轮到你后会自动打开发送面板`, 'info');
      return;
    }
    if (!window.sendking) {
      showToast('请在 Send King 桌面窗口中选择文件', 'info');
      return;
    }
    const paths = await window.sendking.pickFiles();
    if (!paths || !paths.length) return;
    const res = await api('POST', '/api/token/action', { action: 'acquire', paths, autoPublish: true });
    if (!res.ok) {
      await toastError(res, '无法开始发送，请稍后再试');
      return;
    }
    const r = res.data.result || {};
    if (r.published) showToast('已开始发送，等待对方确认', 'success');
    else if (r.granted) showToast('文件已就绪，点「发布分享」即可发送', 'info');
    else if (r.position > 0) showToast(`已排队第 ${r.position} 位，轮到你后会直接发送`, 'info');
  }

  async function act(name, el) {
    switch (name) {
      case 'acquire': {
        const res = await api('POST', '/api/token/action', { action: 'acquire' });
        if (!res.ok) await toastError(res, '无法连接发送协调者，请稍后再试');
        break;
      }
      case 'quick-send': {
        await quickSend();
        break;
      }
      case 'prepare-send': {
        if (!state.peers.length) {
          showToast('圈内还没有其他设备，等设备入圈后再发送', 'info');
          break;
        }
        const res = await api('POST', '/api/token/action', { action: 'acquire' });
        if (!res.ok) {
          await toastError(res, '无法连接发送协调者，请稍后再试');
          break;
        }
        const r = res.data.result || {};
        if (r.granted) await api('POST', '/api/draft/targets', { targets: [] });
        break;
      }
      case 'leave': {
        const d = state.draft || {};
        const hasDraft = (d.files && d.files.length > 0) || Array.isArray(d.targets);
        let ok = true;
        const ask = state.settings.confirmAbandon !== false;
        if (ask) {
          const res = await confirmAction({
            title: '放弃发送？',
            message: hasDraft
              ? '已选的草稿和接收设备选择会被清除，发送权将释放给下一位。'
              : '发送权将被释放，其他设备可以立即开始发送。',
            confirmLabel: '放弃发送',
            cancelLabel: '继续准备',
            tone: 'danger',
            checkbox: { label: '每次放弃发送前都询问', checked: true },
          });
          ok = !!(res && res.ok);
          if (ok && !res.checked) {
            state.settings.confirmAbandon = false;
            api('POST', '/api/settings', { confirmAbandon: false });
          }
        }
        if (!ok) break;
        await api('POST', '/api/token/action', { action: 'leave' });
        if (!ask) showToast('已放弃发送，发送权已释放', 'success');
        break;
      }
      case 'cancel-queue': {
        const paused = state.draft && state.draft.intentCount;
        const ok = await confirmAction({
          title: '退出排队？',
          message: paused
            ? `退出后不会再自动打开发送面板，已暂存的 ${paused} 个待发送文件会保留。`
            : '退出后轮到你时不会自动打开发送面板，可以稍后重新排队。',
          confirmLabel: '退出排队',
          cancelLabel: '继续排队',
          tone: 'danger',
        });
        if (!ok) break;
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
        const ok = await confirmAction({
          title: '取消本次发送？',
          message: '正在接收的设备会立即停止下载，已经传出的部分不会保留。',
          confirmLabel: '取消发送',
          cancelLabel: '继续发送',
          tone: 'danger',
        });
        if (!ok) break;
        await api('POST', '/api/send/cancel');
        break;
      }
      case 'cancel-receive': {
        const ok = await confirmAction({
          title: '停止接收？',
          message: '已下载的部分不会保留，你可以稍后请对方重新分享。',
          confirmLabel: '停止接收',
          cancelLabel: '继续接收',
          tone: 'danger',
        });
        if (!ok) break;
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
      case 'set-theme': {
        const nextTheme = el.dataset.theme;
        const curTheme = (state.settings && state.settings.theme) || 'system';
        if (!THEME_VALUES.includes(nextTheme) || nextTheme === curTheme) break;
        // 先即时预览，再持久化；失败则回滚
        state.settings.theme = nextTheme;
        applyTheme(nextTheme);
        sigs.settings = '';
        renderSettings();
        const chosen = $(`[data-action="set-theme"][data-theme="${nextTheme}"]`);
        if (chosen) chosen.focus({ preventScroll: true });
        const res = await api('POST', '/api/settings', { theme: nextTheme });
        if (!res.ok) {
          state.settings.theme = curTheme;
          applyTheme(curTheme);
          sigs.settings = '';
          renderSettings();
          showToast('主题切换失败，请重试', 'error');
        }
        break;
      }
      case 'toggle-setting': {
        const key = el.dataset.setting;
        const cur = !!state.settings[key];
        const res = await api('POST', '/api/settings', { [key]: !cur });
        if (res.ok) {
          if (res.data && res.data.settings) {
            state.settings = res.data.settings;
            sigs.settings = '';
            renderSettings();
          }
          if (key === 'stealth') showToast(!cur ? '已开启隐身模式，圈内设备看不到你' : '已关闭隐身模式', 'info');
          else if (key === 'autoStart') showToast(!cur ? '已开启开机自启动' : '已关闭开机自启动', 'info');
        } else if (key === 'autoStart') {
          showToast((res.data && res.data.error) || '设置开机自启动失败', 'error');
        }
        break;
      }
      case 'remove-trusted': {
        const trusted = (state.settings.trusted || []).find((t) => t.id === el.dataset.id);
        const name = trusted ? trusted.name : '这台设备';
        const ok = await confirmAction({
          title: '移除信任设备？',
          message: `移除「${name}」后，它再次分享文件时会重新询问你是否接收。`,
          confirmLabel: '移除',
          cancelLabel: '取消',
          tone: 'danger',
        });
        if (!ok) break;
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
        closeDeviceInfo(false);
        circlePage = Math.max(0, circlePage - 1);
        renderCircle();
        break;
      }
      case 'page-next': {
        closeDeviceInfo(false);
        circlePage += 1;
        renderCircle();
        break;
      }
      case 'close-device-info': {
        closeDeviceInfo();
        break;
      }
      case 'check-update': {
        const res = await api('POST', '/api/update/check');
        if (!res.ok) {
          await toastError(res);
          break;
        }
        const u = (res.data && res.data.update) || {};
        if (state && u && u.status) state.update = u;
        if (u.status === 'available') {
          // 手动检查发现新版本：同样用带更新说明的弹窗询问是否升级
          maybeUpdatePrompt(true);
        } else if (u.status === 'not-available') showToast('已是最新版本', 'info');
        else if (u.status === 'error') showToast(u.error || '检查更新失败', 'error');
        break;
      }
      case 'update-later': {
        dismissUpdatePrompt();
        break;
      }
      case 'update-primary': {
        const u = (state && state.update) || {};
        if (u.status === 'available') {
          await act('download-update', el);
        } else if (u.status === 'downloaded') {
          await act('install-update', el);
        } else if (u.status === 'error') {
          await act('check-update', el);
        }
        break;
      }
      case 'download-update': {
        const u = state.update || {};
        if (u.mode === 'portable' || u.mode === 'nsis' || u.mode === 'apk') {
          const res = await api('POST', '/api/update/download');
          if (!res.ok) await toastError(res);
          // 升级询问弹窗内已有进度与提示，不再叠加底部 toast；设置页手动下载仍保留提示
          else if (!updatePromptOpen) {
            if (u.mode === 'portable' || u.mode === 'nsis') showToast('已开始下载更新，完成后可一键重启更新', 'info');
            else if (u.mode === 'apk') showToast('已开始下载更新，完成后点击「安装更新」', 'info');
            else showToast('已开始下载更新，下载完成后可一键重启安装', 'info');
          }
        } else {
          const url = IS_MOBILE && u.platform === 'android' && u.downloadUrl ? u.downloadUrl : u.releaseUrl || u.downloadUrl;
          if (url) await openExternal(url);
        }
        break;
      }
      case 'install-update': {
        const u = state.update || {};
        const busyTransfer = !!(state.sending || state.receiving.length > 0);
        const versionLabel = u.latestVersion ? ` v${u.latestVersion}` : '';
        if (u.mode === 'apk') {
          const ok = await confirmAction({
            title: '安装更新？',
            message: `即将安装${versionLabel}并调起系统安装程序，按提示覆盖安装即可，数据不受影响。${busyTransfer ? '当前正在传输，安装会中断这一次传输。' : ''}`,
            confirmLabel: '继续安装',
            cancelLabel: '稍后再说',
            tone: busyTransfer ? 'danger' : undefined,
            icon: ICON.restart,
          });
          if (!ok) break;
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
        const nsisMode = u.mode === 'nsis';
        const installMsg = nsisMode
          ? `Send King 将退出并静默覆盖安装${versionLabel}到当前安装目录，完成后自动重新启动；设置、传输记录与缓存数据都会保留。${busyTransfer ? '当前正在传输，重启会中断这一次传输。' : ''}`
          : `Send King 将重启并完成${versionLabel}更新，当前设置和传输记录都会保留。${busyTransfer ? '当前正在传输，重启会中断这一次传输。' : ''}`;
        const ok = await confirmAction({
          title: '重启并更新？',
          message: installMsg,
          confirmLabel: '重启并更新',
          cancelLabel: '稍后再说',
          tone: busyTransfer ? 'danger' : undefined,
          icon: ICON.restart,
        });
        if (!ok) break;
        const res = await api('POST', '/api/update/install');
        if (!res.ok) await toastError(res);
        else if (res.data && res.data.result && res.data.result.ok === false) {
          showToast((res.data.update && res.data.update.error) || '无法开始更新，请重新下载后再试', 'error');
        } else showToast(nsisMode ? '正在退出并静默更新…' : '正在重启并安装更新…', 'info');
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
      case 'show-onboarding': {
        openOnboarding(0);
        break;
      }
      case 'onboard-skip': {
        closeOnboarding();
        break;
      }
      case 'onboard-back': {
        onboardGoto(-1);
        break;
      }
      case 'onboard-next': {
        onboardGoto(1);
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
  function updateNavIndicator() {
    const nav = $('#top-nav');
    const ind = $('#nav-indicator');
    if (!nav || !ind) return;
    const active = $('.nav-item[aria-current="page"]', nav);
    if (!active || active.hidden || active.offsetParent === null) return;
    ind.style.width = `${active.offsetWidth}px`;
    ind.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function switchView(name) {
    if (!['circle', 'history', 'settings'].includes(name)) return;
    if (name !== 'circle' && deviceDetail) closeDeviceInfo(false);
    const changed = currentView !== name;
    currentView = name;
    $$('.view').forEach((v) => {
      const show = v.dataset.view === name;
      v.hidden = !show;
      if (show) {
        if (!REDUCED_MOTION) {
          v.classList.remove('view-enter');
          void v.offsetWidth;
          v.classList.add('view-enter');
          v.addEventListener('animationend', () => v.classList.remove('view-enter'), { once: true });
        }
      } else {
        v.classList.remove('view-enter');
      }
    });
    $$('.nav-item, .tab').forEach((b) => {
      if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    updateNavIndicator();
    if (name === 'circle') requestAnimationFrame(() => layoutOrbit());
    void changed;
  }

  // ------------------------------------------------------------------- events
  async function onDocumentClick(e) {
    // 二次确认弹窗优先拦截
    if (e.target.closest && (e.target.closest('#confirm-cancel') || e.target === $('#confirm-scrim'))) {
      resolveConfirm(false);
      return;
    }
    if (e.target.closest && e.target.closest('#confirm-ok')) {
      resolveConfirm(true);
      return;
    }
    if (e.target.closest && e.target.closest('#confirm-sheet')) return;

    // 设备详情浮层：点外部关闭；点气泡或右侧设备行打开/切换，指定设备模式下点按仍为勾选。
    if (deviceDetail && !e.target.closest('#device-popover') && !e.target.closest('[data-device-info]') && !e.target.closest('[data-select-device]')) {
      closeDeviceInfo(false);
    }
    const infoBtn = e.target.closest ? e.target.closest('[data-device-info]') : null;
    if (infoBtn) {
      const slot = infoBtn.closest('.bubble-slot');
      if (slot) pulseBubbleTap(slot);
      const id = infoBtn.dataset.deviceInfo;
      const sameTrigger = deviceDetail && deviceDetail.id === id && deviceDetail.trigger === infoBtn;
      if (sameTrigger) closeDeviceInfo();
      else openDeviceInfo(id, slot ? slot.querySelector('.bubble') || slot : infoBtn, infoBtn);
      return;
    }

    const viewBtn = e.target.closest('.nav-item, .tab');
    if (viewBtn) {
      switchView(viewBtn.dataset.view);
      return;
    }
    if (e.target.closest('[data-action="open-history"]')) {
      switchView('history');
      return;
    }

    const selectBtn = e.target.closest('[data-select-device]');
    if (selectBtn) {
      const slot = selectBtn.closest('.bubble-slot');
      if (slot) pulseBubbleTap(slot);
      closeDeviceInfo(false);
      toggleSelectDevice(selectBtn.dataset.selectDevice);
      return;
    }

    const targetBtn = e.target.closest('[data-targets-value]');
    if (targetBtn) {
      const v = targetBtn.dataset.targetsValue;
      // 已经是当前标签时不重复提交，避免「指定设备」被误清空
      if (v === 'all') {
        if (!Array.isArray(state.draft.targets)) return;
        api('POST', '/api/draft/targets', { targets: 'all' });
      } else if (v === 'pick') {
        if (Array.isArray(state.draft.targets)) return;
        api('POST', '/api/draft/targets', { targets: [] });
      }
      return;
    }

    if (e.target.closest('#btn-clear-history')) {
      const count = state.history.length;
      const ok = await confirmAction({
        title: '清空传输记录？',
        message: `共 ${count} 条记录将被删除，已接收的文件和正在进行的传输不受影响。`,
        confirmLabel: '清空记录',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!ok) return;
      const res = await api('POST', '/api/history/clear');
      if (res.ok) {
        localEpoch++;
        showToast('已清空传输记录', 'success');
        render();
      } else {
        await toastError(res, '清空失败，请重试');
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
    // 1) 确认弹窗在最上层
    if (confirmState) {
      if (e.key === 'Escape') {
        e.preventDefault();
        resolveConfirm(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        trapFocus($('#confirm-sheet'), e);
      }
      return;
    }
    // 2) 升级询问弹窗
    if (updatePromptOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissUpdatePrompt();
      } else if (e.key === 'Tab') {
        trapFocus($('#update-sheet'), e);
      }
      return;
    }
    // 3) 接收确认弹窗（层级高于新手引导）
    if (state && state.incoming.length) {
      if (e.key === 'Escape') {
        const inc = state.incoming[0];
        if (inc) {
          e.preventDefault();
          api('POST', `/api/incoming/${encodeURIComponent(inc.id)}/reject`, {});
        }
      } else if (e.key === 'Tab') {
        trapFocus($('#incoming-sheet'), e);
      }
      return;
    }
    // 3) 新手引导
    if (onboardOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeOnboarding();
      } else if (e.key === 'Tab') {
        trapFocus($('#onboard-sheet'), e);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onboardGoto(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onboardGoto(-1);
      }
      return;
    }
    if (deviceDetail && e.key === 'Escape') {
      e.preventDefault();
      closeDeviceInfo();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const el = document.activeElement;
      if (el && el.dataset && el.dataset.selectDevice) {
        e.preventDefault();
        const slot = el.closest('.bubble-slot');
        if (slot) pulseBubbleTap(slot);
        closeDeviceInfo(false);
        toggleSelectDevice(el.dataset.selectDevice);
        return;
      }
      if (el && el.dataset && el.dataset.deviceInfo) {
        e.preventDefault();
        const slot = el.closest('.bubble-slot');
        if (slot) pulseBubbleTap(slot);
        if (deviceDetail && deviceDetail.id === el.dataset.deviceInfo && deviceDetail.trigger === el) closeDeviceInfo();
        else openDeviceInfo(el.dataset.deviceInfo, slot ? slot.querySelector('.bubble') || slot : el, el);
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
    const res = await api('POST', '/api/token/action', { action: 'acquire', paths, autoPublish: true });
    if (!res.ok) {
      await toastError(res, '无法开始发送，请稍后再试');
      return;
    }
    const r = res.data.result || {};
    if (r.published) showToast('已开始发送，等待对方确认', 'success');
    else if (r.granted) showToast('文件已就绪，点「发布分享」即可发送', 'info');
    else if (r.position > 0) showToast(`已排队第 ${r.position} 位，轮到你后会直接发送`, 'info');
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
    const navRo = new ResizeObserver(() => updateNavIndicator());
    const navEl = $('#top-nav');
    if (navEl) navRo.observe(navEl);
    window.addEventListener('resize', () => {
      const totalDevices = state ? state.peers.length + 1 : 1;
      circlePage = Math.min(circlePage, Math.max(0, Math.ceil(totalDevices / getPageSize()) - 1));
      updateNavIndicator();
      if (state) {
        renderHeader();
        renderCircle();
      }
      if (deviceDetail) positionDevicePopover();
    });
    window.addEventListener('scroll', () => {
      if (deviceDetail) positionDevicePopover();
    }, true);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => updateNavIndicator()).catch(() => {});

    setInterval(tickCountdowns, 250);
  }

  // --------------------------------------------------------------------- boot
  bindEvents();
  connect();
  requestAnimationFrame(() => {
    updateNavIndicator();
    if (state) renderCircle();
  });
})();