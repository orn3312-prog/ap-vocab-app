/* ==========================================================================
   A&P Vocab — Hash Router
   ---------------------------------------------------------------------------
   Routes
     #/dashboard  홈 (clean hero home)
     #/flashcards 플래시카드
     #/srs        SRS 복습
     #/quiz       퀴즈
     #/chapters   ATA 챕터 (47개) — ?subject=... 이면 전용 과목 허브
     #/search     검색·사전
     #/settings   설정·백업

   The router owns the hash, the navigation highlighting and the view mount.
   Views are plain functions `(root, ctx) => void | Promise<void>`.
   ========================================================================== */

const ICONS = {
  dashboard:
    '<svg viewBox="0 0 24 24"><path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 9h8V3h-8z"/></svg>',
  flashcards:
    '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="M7 5V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-1"/></svg>',
  srs: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/></svg>',
  quiz: '<svg viewBox="0 0 24 24"><path d="M9.1 9a3 3 0 1 1 4.2 2.7c-.8.4-1.3 1.2-1.3 2.1v.4"/><path d="M12 18h.01"/><rect x="3" y="3" width="18" height="18" rx="4"/></svg>',
  chapters:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>',
  search:
    '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.4-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
};

/** Canonical route table (single source of truth for nav + routing). */
export const ROUTES = Object.freeze([
  {
    id: 'dashboard',
    hash: '#/dashboard',
    ko: '홈',
    en: 'Home',
    title: '홈',
    icon: ICONS.dashboard,
    order: 1,
  },
  {
    id: 'flashcards',
    hash: '#/flashcards',
    ko: '플래시카드',
    en: 'Flashcards',
    title: '플래시카드',
    icon: ICONS.flashcards,
    order: 2,
  },
  {
    id: 'srs',
    hash: '#/srs',
    ko: 'SRS 복습',
    en: 'SRS Review',
    title: 'SRS 복습',
    icon: ICONS.srs,
    order: 3,
    badge: true,
  },
  {
    id: 'quiz',
    hash: '#/quiz',
    ko: '퀴즈',
    en: 'Quiz',
    title: '퀴즈',
    icon: ICONS.quiz,
    order: 4,
  },
  {
    id: 'chapters',
    hash: '#/chapters',
    ko: 'ATA 챕터',
    en: 'ATA Chapters',
    title: 'ATA 챕터',
    icon: ICONS.chapters,
    order: 5,
  },
  {
    id: 'search',
    hash: '#/search',
    ko: '검색',
    en: 'Search',
    title: '검색 · 사전',
    icon: ICONS.search,
    order: 6,
  },
  {
    id: 'settings',
    hash: '#/settings',
    ko: '설정',
    en: 'Settings',
    title: '설정 · 백업',
    icon: ICONS.settings,
    order: 7,
  },
]);

export const DEFAULT_ROUTE = 'dashboard';

/* Drawer "과목 바로가기" shortcuts — kept in sync with index.html. On
   `#/chapters?subject=X` the matching shortcut takes over the active
   highlight from the ATA 챕터 nav item, so the four sections read as
   visually distinct. */
const SUBJECT_SHORTCUTS = Object.freeze(['General', 'Airframe', 'Powerplant']);

/** Subject id carried by the current hash query (null when absent/invalid). */
function subjectFromHash() {
  const hash = window.location.hash || '';
  const qIndex = hash.indexOf('?');
  if (qIndex < 0) return null;
  const subject = new URLSearchParams(hash.slice(qIndex + 1)).get('subject');
  return SUBJECT_SHORTCUTS.includes(subject) ? subject : null;
}

export function getRoute(idOrHash) {
  /* Route lookup uses only the path segment — any `?...` query is ignored
     here (but PRESERVED by normaliseHash so filters survive in the URL). */
  const key = String(idOrHash || '').replace(/^#/, '').split('?')[0];
  return (
    ROUTES.find((r) => r.id === key) ||
    ROUTES.find((r) => r.hash === `#/${key}`) ||
    null
  );
}

/**
 * Normalise a raw hash to `#/<routeId>` while PRESERVING any query string
 * (e.g. `#/search?ata=ATA%2029` stays intact). Unknown routes fall back to
 * the default route and drop the query.
 */
export function normaliseHash(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '');
  const qIndex = raw.indexOf('?');
  const path = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
  const query = qIndex >= 0 ? raw.slice(qIndex) : '';
  return getRoute(path) ? `#/${path}${query}` : `#/${DEFAULT_ROUTE}`;
}

/* --------------------------------------------------------------------------
   Preset <-> URL query helpers
   --------------------------------------------------------------------------
   Presets can travel through the hash query string so chapter/subject filters
   survive navigation AND page reloads (`#/search?ata=ATA%2029`,
   `#/flashcards?ata=ATA%2029&subject=Airframe`, `#/quiz?wrongOnly=1`, ...).
   -------------------------------------------------------------------------- */

/** Preset keys that round-trip through the URL query (key -> param name). */
const PRESET_PARAM_KEYS = Object.freeze({
  ataChapter: 'ata',
  subject: 'subject',
  wrongOnly: 'wrongOnly',
  query: 'query',
  type: 'type',
  tier: 'tier',
  studyStatus: 'studyStatus',
});

/** Encode a preset/params object into a URL query string (`?ata=ATA%2029`). */
export function presetToQuery(source) {
  if (!source) return '';
  const parts = [];
  for (const [key, param] of Object.entries(PRESET_PARAM_KEYS)) {
    const value = source[key];
    if (value === undefined || value === null || value === '' || value === 'ALL') continue;
    if (key === 'wrongOnly') {
      if (value) parts.push(`${param}=1`);
      continue;
    }
    parts.push(`${param}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Decode a URL query string back into preset-style keys (`?ata=...` -> ataChapter). */
export function queryToPreset(search) {
  const out = {};
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const ata = params.get('ata');
  if (ata) out.ataChapter = ata;
  const subject = params.get('subject');
  if (subject) out.subject = subject;
  const wrongOnly = params.get('wrongOnly');
  if (wrongOnly) out.wrongOnly = wrongOnly !== '0';
  for (const key of ['query', 'type', 'tier', 'studyStatus']) {
    const value = params.get(key);
    if (value) out[key] = value;
  }
  return out;
}

/**
 * Read (and consume) the preset for `routeId`: the router's shared one-shot
 * preset store merged with the current hash query params. Falls back to the
 * legacy `ctx.nextPreset` hand-off when no router is available.
 *
 * @param {object} ctx view context
 * @param {string} routeId
 * @returns {object|null}
 */
export function consumeRoutePreset(ctx, routeId) {
  const router = ctx && ctx.router;
  if (router && typeof router.consumePreset === 'function') {
    return router.consumePreset(routeId);
  }
  const legacy =
    ctx && ctx.nextPreset && ctx.nextPreset.routeId === routeId
      ? ctx.nextPreset.preset
      : null;
  if (ctx) ctx.nextPreset = null;
  return legacy;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.mount        main content container
 * @param {HTMLElement} [options.sidebarNav] sidebar nav container
 * @param {HTMLElement} [options.bottomNav]  bottom nav container
 * @param {object} options.views             { [routeId]: (root, ctx) => void }
 * @param {object} [options.ctx]             shared context handed to every view
 * @param {(id:string)=>number|Promise<number>} [options.getBadge]
 */
export function createRouter(options = {}) {
  const mount = options.mount;
  const sidebarNav = options.sidebarNav || null;
  const bottomNav = options.bottomNav || null;
  const views = options.views || {};
  const ctx = options.ctx || {};
  const getBadge = options.getBadge || null;

  let current = null;
  let currentFullHash = '';
  let started = false;
  let renderToken = 0;
  /* Shared one-shot preset store: `navigate(id, { preset })` hands a preset
     to the next render of that route (the old shallow-copy `ctx.nextPreset`
     bug never survived the copy made in renderRoute). */
  let pendingPreset = null;

  function navItem(route) {
    const a = document.createElement('a');
    a.className = 'nav-item';
    a.href = route.hash;
    a.dataset.route = route.id;
    a.innerHTML =
      `<span class="nav-item__icon" aria-hidden="true">${route.icon}</span>` +
      `<span class="nav-item__label">${route.title || route.ko}</span>` +
      (route.badge ? '<span class="nav-item__badge u-hidden" data-badge></span>' : '');
    a.setAttribute('aria-label', `${route.ko} (${route.en})`);
    return a;
  }

  function renderNav() {
    if (sidebarNav) {
      /* Nav items slot in above the shortcut section / footer when present,
         so the drawer's "과목 바로가기" section always stays below the routes. */
      const anchor =
        sidebarNav.querySelector('.sidebar__shortcuts') ||
        sidebarNav.querySelector('.sidebar__footer') ||
        null;
      sidebarNav.querySelectorAll('.nav-item').forEach((el) => el.remove());
      for (const route of ROUTES) {
        if (anchor) sidebarNav.insertBefore(navItem(route), anchor);
        else sidebarNav.appendChild(navItem(route));
      }
    }
    if (bottomNav) {
      bottomNav.innerHTML = '';
      for (const route of ROUTES) bottomNav.appendChild(navItem(route));
    }
  }

  function setActive(id) {
    /* On `#/chapters?subject=X` the matching drawer shortcut takes over the
       active highlight from the ATA 챕터 nav item — the user sees four
       completely distinct sections instead of one shared page. */
    const subjectShortcut = id === 'chapters' ? subjectFromHash() : null;
    document.querySelectorAll('.nav-item').forEach((el) => {
      const active =
        el.dataset.route === id && !(subjectShortcut && el.dataset.route === 'chapters');
      el.classList.toggle('is-active', active);
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    document.querySelectorAll('.sidebar__shortcut').forEach((btn) => {
      const active = subjectShortcut !== null && btn.dataset.subject === subjectShortcut;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  async function refreshBadges() {
    if (!getBadge) return;
    for (const route of ROUTES) {
      if (!route.badge) continue;
      document.querySelectorAll(`.nav-item[data-route="${route.id}"] [data-badge]`).forEach((el) => {
        let value = 0;
        try {
          value = Number(getBadge(route.id)) || 0;
        } catch (_) {
          value = 0;
        }
        el.textContent = value > 99 ? '99+' : String(value);
        el.classList.toggle('u-hidden', !(value > 0));
      });
    }
  }

  async function renderRoute(id, options = {}) {
    const route = getRoute(id);
    if (!route) return;

    const token = ++renderToken;
    current = route.id;
    setActive(route.id);
    document.title = `${route.title} · A&P Vocab`;

    if (typeof options.scroll !== 'boolean' || options.scroll) {
      window.scrollTo(0, 0);
    }
    mount.focus({ preventScroll: true });

    const render = views[route.id];
    if (typeof render !== 'function') {
      mount.innerHTML =
        '<div class="view"><div class="banner banner--warn">이 화면은 아직 준비되지 않았습니다.</div></div>';
      return;
    }

    mount.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'view';
    root.dataset.route = route.id;
    mount.appendChild(root);

    try {
      await render(root, { ...ctx, route, router: api });
    } catch (err) {
      console.error('[router] view render failed:', err);
      root.innerHTML =
        `<div class="banner banner--danger">화면을 불러오는 중 오류가 발생했습니다.<br>` +
        `<code>${String(err && err.message ? err.message : err)}</code></div>`;
    }

    if (token === renderToken) refreshBadges();
  }

  function onHashChange() {
    const hash = normaliseHash(window.location.hash);
    if (window.location.hash !== hash) {
      history.replaceState(null, '', hash);
    }
    currentFullHash = hash;
    /* Query params are preserved — route lookup strips them (see getRoute). */
    renderRoute(hash.replace(/^#\//, '').split('?')[0]);
  }

  const api = {
    get current() {
      return current;
    },
    get currentHash() {
      return currentFullHash;
    },
    routes: ROUTES,
    start() {
      if (started) return api;
      started = true;
      renderNav();
      window.addEventListener('hashchange', onHashChange);
      if (!window.location.hash) {
        history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
      }
      onHashChange();
      return api;
    },
    stop() {
      window.removeEventListener('hashchange', onHashChange);
      started = false;
    },
    /**
     * Navigate to a route with an optional one-shot preset and/or URL params.
     *
     * @param {string} idOrHash route id (`search`) or hash (`#/search?ata=ATA%2029`)
     * @param {object} [options]
     * @param {object} [options.preset] preset for the target view (also encoded
     *   into the hash query when the keys are URL-friendly, e.g. `ataChapter`)
     * @param {object} [options.params] explicit query params (overrides preset encoding)
     * @param {boolean} [options.replace]
     * @param {boolean} [options.scroll]
     */
    navigate(idOrHash, options = {}) {
      const raw = String(idOrHash || '');
      const target = raw.startsWith('#') ? raw : `#/${raw}`;
      const qIndex = target.indexOf('?');
      const base = qIndex >= 0 ? target.slice(0, qIndex) : target;
      const inlineQuery = qIndex >= 0 ? target.slice(qIndex + 1) : '';
      const route = getRoute(base);

      const { preset = null, params = null } = options;
      const paramSource = params || preset;
      let query = inlineQuery;
      if (paramSource) {
        /* Presets travel both ways: a one-shot in-memory preset for the target
           view AND clean query params in the hash so filters survive reloads. */
        query = presetToQuery(paramSource).replace(/^\?/, '');
        pendingPreset = {
          routeId: route ? route.id : base.replace(/^#\/?/, ''),
          preset: params ? queryToPreset(query) : { ...preset },
        };
      } else {
        /* A plain navigation carries no preset — drop any stale one. */
        pendingPreset = null;
      }

      const hash = normaliseHash(`${base}${query ? `?${query}` : ''}`);
      const routeId = hash.replace(/^#\//, '').split('?')[0];

      if (window.location.hash === hash) {
        currentFullHash = hash;
        renderRoute(routeId, options);
        return api;
      }
      currentFullHash = hash;
      if (options.replace) {
        history.replaceState(null, '', hash);
        renderRoute(routeId, options);
      } else {
        window.location.hash = hash;
      }
      return api;
    },
    /**
     * Return the merged preset for `routeId`: the shared one-shot store (if it
     * matches, consuming it) overlaid with the current hash query params.
     * Returns null when nothing is pending and the URL carries no params.
     *
     * @param {string} routeId
     * @returns {object|null}
     */
    consumePreset(routeId) {
      const out = {};
      if (pendingPreset && pendingPreset.routeId === routeId) {
        Object.assign(out, pendingPreset.preset);
        pendingPreset = null;
      }
      const hash = window.location.hash || '';
      const qIndex = hash.indexOf('?');
      if (qIndex >= 0) {
        const route = getRoute(hash.replace(/^#\//, '').split('?')[0]);
        if (route && route.id === routeId) {
          Object.assign(out, queryToPreset(hash.slice(qIndex + 1)));
        }
      }
      return Object.keys(out).length ? out : null;
    },
    refresh: refreshBadges,
    rerender: () => renderRoute(current || DEFAULT_ROUTE, { scroll: false }),
  };

  return api;
}