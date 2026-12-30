/* ==========================================================================
   A&P Vocab — Application entry point
   ---------------------------------------------------------------------------
   Boots the shell: theme, service worker, IndexedDB, data loader, router.
   Everything is zero-build vanilla ES modules — serve the folder with
   `python3 -m http.server --directory app 8080` and open http://localhost:8080
   ========================================================================== */

import * as store from './db/store.js';
import * as loader from './data/loader.js';
import * as srs from './engine/srs.js';
import * as dailyPlan from './engine/dailyPlan.js';
import { createRouter, ROUTES, DEFAULT_ROUTE } from './router.js';
import { views } from './views/index.js';

const THEME_KEY = 'ap_vocab_theme';

/* --------------------------------------------------------------------------
   PWA install (beforeinstallprompt / appinstalled)
   --------------------------------------------------------------------------
   These listeners are registered at module load time — Android Chrome can
   fire `beforeinstallprompt` before DOMContentLoaded / boot(). The event's
   default mini-infobar is suppressed (preventDefault) so the install offer
   goes through our own topbar button + Settings card instead.
   -------------------------------------------------------------------------- */

/** Deferred BeforeInstallPromptEvent from the browser (null = unavailable). */
let deferredInstallPrompt = null;
const pwaInstallSubscribers = new Set();

/** True when running as an installed PWA (standalone display mode). */
function isStandaloneDisplay() {
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  } catch (_) {
    return false;
  }
}

function notifyPwaInstall() {
  for (const fn of pwaInstallSubscribers) {
    try {
      fn();
    } catch (_) {
      /* A misbehaving subscriber must never break the shell. */
    }
  }
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  notifyPwaInstall();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  notifyPwaInstall();
});

/* --------------------------------------------------------------------------
   Toasts
   -------------------------------------------------------------------------- */

const toastRegion = document.getElementById('toast-region');

function toast(message, tone = 'info', timeout = 3200) {
  if (!toastRegion) return;
  const node = document.createElement('div');
  node.className = `toast toast--${tone}`;
  node.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
  node.textContent = message;
  toastRegion.appendChild(node);
  const remove = () => {
    node.classList.add('is-leaving');
    node.addEventListener('animationend', () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 600);
  };
  const timer = setTimeout(remove, timeout);
  node.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}

/* --------------------------------------------------------------------------
   Theme
   -------------------------------------------------------------------------- */

function systemTheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyThemePreference(preference) {
  const resolved = preference === 'light' || preference === 'dark' ? preference : systemTheme();
  document.documentElement.setAttribute('data-theme', resolved);
  try {
    localStorage.setItem(THEME_KEY, preference || 'system');
  } catch (_) {
    /* private mode */
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1a35' : '#16305c');

  const icon = document.getElementById('theme-icon-path');
  if (icon) {
    icon.setAttribute(
      'd',
      resolved === 'dark'
        ? 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.66-5.66 1.41-1.41M4.93 19.07l1.41-1.41m0-11.32L4.93 4.93m14.14 14.14-1.41-1.41M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'
        : 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'
    );
  }
  return resolved;
}

/* --------------------------------------------------------------------------
   Network status
   -------------------------------------------------------------------------- */

function initNetworkStatus() {
  const wrap = document.getElementById('net-status');
  const label = document.getElementById('net-status-label');
  if (!wrap || !label) return;

  const update = () => {
    const online = navigator.onLine;
    wrap.classList.toggle('is-online', online);
    wrap.classList.toggle('is-offline', !online);
    label.textContent = online ? '온라인' : '오프라인';
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

/* --------------------------------------------------------------------------
    Left slide-out drawer (mobile < 768px — Option A: no bottom tab bar)
    --------------------------------------------------------------------------
    The sidebar is the persistent desktop grid column AND the mobile
    slide-out drawer. Opened by the header ☰ button, an edge swipe or a
    right-swipe gesture; closed by ✕, backdrop tap, Escape, nav clicks or any
    route change. Body scroll locks while open.
    -------------------------------------------------------------------------- */

const DRAWER_SWIPE_IGNORE = '.day-strip, .chips, input, select, textarea, .modal';

function isMobileViewport() {
  return window.innerWidth < 768;
}

function fmtKo(n) {
  return new Intl.NumberFormat('ko-KR').format(Number(n) || 0);
}

function initDrawer() {
  const sidebar = document.getElementById('sidebar-nav');
  const backdrop = document.getElementById('drawer-backdrop');
  const menuBtn = document.getElementById('btn-menu');
  const closeBtn = document.getElementById('btn-drawer-close');
  if (!sidebar) return { open() {}, close() {}, toggle() {}, isOpen: () => false };

  let open = false;

  function syncAria() {
    if (menuBtn) menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function openDrawer() {
    if (open || !isMobileViewport()) return;
    open = true;
    sidebar.classList.add('is-open');
    document.body.classList.add('drawer-open');
    syncAria();
    if (backdrop) {
      backdrop.hidden = false;
      /* Two frames so the browser paints the un-hidden backdrop first —
         the opacity transition then fades it in smoothly. */
      requestAnimationFrame(() =>
        requestAnimationFrame(() => backdrop.classList.add('is-open'))
      );
    }
  }

  function closeDrawer() {
    if (!open) return;
    open = false;
    sidebar.classList.remove('is-open');
    document.body.classList.remove('drawer-open');
    syncAria();
    if (backdrop) {
      backdrop.classList.remove('is-open');
      /* Keep the node in the layout until the fade-out finishes. */
      setTimeout(() => {
        if (!open && backdrop) backdrop.hidden = true;
      }, 260);
    }
  }

  function toggleDrawer() {
    if (open) closeDrawer();
    else openDrawer();
  }

  menuBtn?.addEventListener('click', toggleDrawer);
  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  /* Any nav item / subject shortcut inside the drawer closes it. */
  sidebar.addEventListener('click', (event) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('.nav-item, .sidebar__shortcut')
    ) {
      closeDrawer();
    }
  });

  /* Any hash/route change closes the drawer. */
  window.addEventListener('hashchange', () => closeDrawer());

  /* Escape closes the drawer. */
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open) closeDrawer();
  });

  /* Resizing back to desktop always collapses the drawer. */
  window.addEventListener('resize', () => {
    if (!isMobileViewport() && open) closeDrawer();
  });

  /* --- Touch swipe gestures (mobile only) ---------------------------------
     Open : swipe right (→) starting in the left/inner zone (12px..half the
            screen — the 0–12px strip belongs to the Android system edge-back
            gesture, so it is deliberately ignored).
     Close: swipe left (←) anywhere while the drawer is open.
     Containers with their own horizontal scrolling are left untouched. */
  let swipe = null;

  document.addEventListener(
    'touchstart',
    (event) => {
      if (!isMobileViewport() || event.touches.length !== 1) {
        swipe = null;
        return;
      }
      const touch = event.touches[0];
      const target = event.target;
      if (target instanceof Element && target.closest(DRAWER_SWIPE_IGNORE)) {
        swipe = null;
        return;
      }
      swipe = { x: touch.clientX, y: touch.clientY };
    },
    { passive: true }
  );

  document.addEventListener(
    'touchend',
    (event) => {
      if (!swipe) return;
      const start = swipe;
      swipe = null;
      if (!isMobileViewport() || !event.changedTouches.length) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;

      if (open) {
        /* Close gesture: decisive left swipe. */
        if (dx < -45 && Math.abs(dx) > Math.abs(dy) * 1.3) closeDrawer();
        return;
      }
      /* Open gesture: right swipe from the left/inner zone. */
      const inZone =
        start.x >= 12 && start.x <= Math.max(180, window.innerWidth * 0.5);
      if (inZone && dx > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        openDrawer();
      }
    },
    { passive: true }
  );

  return {
    open: openDrawer,
    close: closeDrawer,
    toggle: toggleDrawer,
    isOpen: () => open,
  };
}

/* Compact live day summary for the drawer header ("Day 1 · 18/50" or the
   total word count). Refreshed after every data load and route change. */
async function refreshDrawerSummary() {
  const node = document.getElementById('drawer-day-summary');
  if (!node) return;
  const state = loader.getState();
  if (state.status === loader.STATUS.LOADING || state.status === loader.STATUS.IDLE) {
    node.textContent = '데이터 불러오는 중…';
    return;
  }
  if (!state.available) {
    node.textContent = '데이터 없음';
    return;
  }
  try {
    const [srsMap, settings, days] = await Promise.all([
      store.getAllSrs(),
      store.getAllSettings(),
      store.getAllStudyDays(),
    ]);
    const todayDate = store.todayKey();
    const today = days.find((day) => day && day.date === todayDate);
    const day =
      today ||
      dailyPlan.resolveOrCreateTodayPlan(
        days,
        loader.getIndexEntries(),
        srsMap,
        settings,
        todayDate
      ).day;
    const total = (day.flashcardWordIds || []).length;
    const viewed = (day.viewedWordIds || []).length;
    node.textContent =
      total > 0 ? `Day ${day.dayNumber} · ${viewed}/${total}` : `${fmtKo(state.totalWords)}단어`;
  } catch (_) {
    node.textContent = `${fmtKo(state.totalWords)}단어`;
  }
}

/* --------------------------------------------------------------------------
   Service worker
   -------------------------------------------------------------------------- */

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (!window.isSecureContext && location.hostname !== 'localhost') return null;

  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {
      scope: './',
    });
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          toast('새 버전이 준비되었습니다. 새로고침하면 적용됩니다.', 'info', 6000);
        }
      });
    });
    return registration;
  } catch (err) {
    console.warn('[sw] registration failed:', err);
    return null;
  }
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */

async function boot() {
  const viewRoot = document.getElementById('view');
  const sidebarNav = document.getElementById('sidebar-nav');

  initNetworkStatus();

  /* Theme ---------------------------------------------------------------- */
  let themePreference = 'system';
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      themePreference = stored;
    }
  } catch (_) {
    /* ignore */
  }
  applyThemePreference(themePreference);

  document.getElementById('btn-theme')?.addEventListener('click', async () => {
    const current =
      document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    themePreference = current === 'dark' ? 'light' : 'dark';
    applyThemePreference(themePreference);
    try {
      await store.setSetting('theme', themePreference);
    } catch (_) {
      /* ignore */
    }
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (themePreference === 'system') applyThemePreference('system');
  });

  /* PWA install ----------------------------------------------------------- */
  const pwaInstall = {
    /** True when the browser is ready to show its native install dialog. */
    canInstall: () => Boolean(deferredInstallPrompt) && !isStandaloneDisplay(),
    /** True when already running as an installed standalone app. */
    isStandalone: () => isStandaloneDisplay(),
    /**
     * Opens the native browser install dialog. Resolves with
     * `{ outcome: 'accepted' | 'dismissed' | 'unavailable' }`.
     */
    promptInstall: async () => {
      const event = deferredInstallPrompt;
      if (!event || typeof event.prompt !== 'function') {
        return { outcome: 'unavailable' };
      }
      event.prompt();
      let outcome = 'dismissed';
      try {
        const choice = await event.userChoice;
        if (choice && choice.outcome) outcome = choice.outcome;
      } catch (_) {
        /* userChoice can reject on some engines — the dialog did open. */
      }
      deferredInstallPrompt = null;
      notifyPwaInstall();
      return { outcome };
    },
    /** Subscribe to install-state changes. Returns an unsubscribe function. */
    subscribe: (fn) => {
      if (typeof fn !== 'function') return () => {};
      pwaInstallSubscribers.add(fn);
      return () => pwaInstallSubscribers.delete(fn);
    },
  };

  const installBtn = document.getElementById('btn-install');
  const syncInstallButton = () => {
    if (installBtn) installBtn.hidden = !pwaInstall.canInstall();
  };
  pwaInstall.subscribe(syncInstallButton);
  syncInstallButton();

  installBtn?.addEventListener('click', async () => {
    const { outcome } = await pwaInstall.promptInstall();
    if (outcome === 'dismissed') {
      toast('설치가 취소되었습니다. 설정 화면에서 다시 설치할 수 있습니다.', 'info');
    }
  });

  window.addEventListener('appinstalled', () => {
    toast('A&P Vocab 앱이 설치되었습니다!', 'success', 5000);
  });

  /* Database ------------------------------------------------------------- */
  let dbReady = true;
  try {
    await store.openDatabase();
    const settings = await store.getAllSettings();
    if (settings.theme && settings.theme !== themePreference) {
      themePreference = settings.theme;
      applyThemePreference(themePreference);
    }
  } catch (err) {
    dbReady = false;
    console.error('[store] IndexedDB unavailable:', err);
    toast(`학습 기록을 저장할 수 없습니다: ${err.message}`, 'danger', 6000);
  }

  /* Data ----------------------------------------------------------------- */
  const refreshHeader = () => {
    const state = loader.getState();
    const subtitle = document.getElementById('header-subtitle');
    const version = document.getElementById('data-version');
    if (subtitle) {
      subtitle.textContent = state.available
        ? `FAA 항공정비사 단어장 · ${state.totalWords.toLocaleString('ko-KR')} 단어`
        : 'FAA 항공정비사 단어장';
    }
    if (version) {
      version.textContent = state.manifest?.version
        ? `데이터 버전: ${state.manifest.version}`
        : '데이터 버전: 없음 (Phase 1 셸)';
    }
  };
  loader.subscribe(refreshHeader);

  /* Router --------------------------------------------------------------- */
  /* Cached SRS due count — the router's getBadge is called synchronously, so
     views refresh it via ctx.refreshBadge() after data load / each review. */
  let srsDueCount = 0;
  async function refreshSrsBadge() {
    try {
      const srsMap = await store.getAllSrs();
      srsDueCount = srs.countDue(loader.getIndexEntries(), srsMap);
    } catch (_) {
      srsDueCount = 0;
    }
    return srsDueCount;
  }

  const ctx = {
    dbReady,
    router: null,
    toast,
    /* Native PWA install controls (topbar button + Settings card). */
    pwaInstall,
    /* Transient preset handed from one view to the next (dashboard links). */
    nextPreset: null,
    setTheme: (preference) => {
      themePreference = preference;
      applyThemePreference(preference);
    },
    refreshBadge: async () => {
      await refreshSrsBadge();
      router.refresh();
    },
    /* The drawer's live day summary ("Day 1 · 2/10"). Views call this right
       after data changes (e.g. the settings save applying a new daily goal)
       so the sidebar updates immediately without waiting for a route change. */
    refreshDrawerSummary,
  };

  const router = createRouter({
    mount: viewRoot,
    sidebarNav,
    views,
    ctx,
    getBadge: () => srsDueCount,
  });
  ctx.router = router;

  /* Mobile left slide-out drawer (Option A — no bottom tab bar on phones). */
  const drawer = initDrawer();
  ctx.drawer = drawer;

  /* Subject shortcuts in the drawer/sidebar deep-link into #/chapters with
     the subject preset pre-applied (the drawer closes itself on navigation). */
  for (const btn of sidebarNav?.querySelectorAll('.sidebar__shortcut') || []) {
    btn.addEventListener('click', () => {
      const subject = btn.dataset.subject;
      if (subject) router.navigate('chapters', { preset: { subject } });
    });
  }

  /* Keep the drawer's live day summary in sync with data + route changes. */
  window.addEventListener('hashchange', () => refreshDrawerSummary());
  loader.subscribe(() => refreshDrawerSummary());

  /* Load data, then render (the shell is already interactive). ----------- */
  const dataPromise = loader.loadData();

  router.start();

  dataPromise
    .then(async (state) => {
      refreshHeader();
      await refreshSrsBadge();
      if (!state.available && state.status === loader.STATUS.EMPTY) {
        toast('단어 데이터가 아직 없습니다. Phase 1 셸 미리보기 상태입니다.', 'info', 5000);
      }
      router.rerender();
      router.refresh();
      refreshDrawerSummary();
    })
    .catch((err) => {
      console.error('[loader] unexpected failure:', err);
    });

  /* Service worker (after first paint so it never blocks the shell). ----- */
  registerServiceWorker();

  /* Dev/debug handle ------------------------------------------------------ */
  window.__AP_VOCAB__ = {
    version: '1.0.0',
    store,
    loader,
    router,
    drawer,
    routes: ROUTES,
    defaultRoute: DEFAULT_ROUTE,
    toast,
    pwaInstall,
    setTheme: (p) => {
      themePreference = p;
      applyThemePreference(p);
    },
    state: () => ({
      ...loader.getState(),
      theme: themePreference,
      dbReady,
    }),
  };

  console.info(
    '%cA&P Vocab%c 셸 준비 완료 — window.__AP_VOCAB__ 로 디버깅할 수 있습니다.',
    'color:#0ea5e9;font-weight:700',
    'color:inherit'
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}