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
  const bottomNav = document.getElementById('bottom-nav');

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
  };

  const router = createRouter({
    mount: viewRoot,
    sidebarNav,
    bottomNav,
    views,
    ctx,
    getBadge: () => srsDueCount,
  });
  ctx.router = router;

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