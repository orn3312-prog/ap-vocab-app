/* ==========================================================================
   A&P Vocab — Hash Router
   ---------------------------------------------------------------------------
   Routes
     #/dashboard  대시보드
     #/flashcards 플래시카드
     #/srs        SRS 복습
     #/quiz       퀴즈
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
    ko: '대시보드',
    en: 'Dashboard',
    title: '대시보드',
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
    id: 'search',
    hash: '#/search',
    ko: '검색',
    en: 'Search',
    title: '검색 · 사전',
    icon: ICONS.search,
    order: 5,
  },
  {
    id: 'settings',
    hash: '#/settings',
    ko: '설정',
    en: 'Settings',
    title: '설정 · 백업',
    icon: ICONS.settings,
    order: 6,
  },
]);

export const DEFAULT_ROUTE = 'dashboard';

export function getRoute(idOrHash) {
  const key = String(idOrHash || '').replace(/^#/, '');
  return (
    ROUTES.find((r) => r.id === key) ||
    ROUTES.find((r) => r.hash === `#/${key}`) ||
    null
  );
}

export function normaliseHash(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '').split('?')[0];
  return getRoute(raw) ? `#/${raw}` : `#/${DEFAULT_ROUTE}`;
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
  let started = false;
  let renderToken = 0;

  function navItem(route) {
    const a = document.createElement('a');
    a.className = 'nav-item';
    a.href = route.hash;
    a.dataset.route = route.id;
    a.innerHTML =
      `<span class="nav-item__icon" aria-hidden="true">${route.icon}</span>` +
      `<span class="nav-item__label">${route.ko}</span>` +
      (route.badge ? '<span class="nav-item__badge u-hidden" data-badge></span>' : '');
    a.setAttribute('aria-label', `${route.ko} (${route.en})`);
    return a;
  }

  function renderNav() {
    if (sidebarNav) {
      const existingFooter = sidebarNav.querySelector('.sidebar__footer');
      sidebarNav.querySelectorAll('.nav-item').forEach((el) => el.remove());
      const anchor = existingFooter || null;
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
    document.querySelectorAll('.nav-item').forEach((el) => {
      const active = el.dataset.route === id;
      el.classList.toggle('is-active', active);
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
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
    renderRoute(hash.replace(/^#\//, ''));
  }

  const api = {
    get current() {
      return current;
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
    navigate(idOrHash, options = {}) {
      const hash = normaliseHash(
        String(idOrHash).startsWith('#') ? idOrHash : `#/${idOrHash}`
      );
      if (window.location.hash === hash) {
        renderRoute(hash.replace(/^#\//, ''), options);
        return api;
      }
      if (options.replace) {
        history.replaceState(null, '', hash);
        renderRoute(hash.replace(/^#\//, ''), options);
      } else {
        window.location.hash = hash;
      }
      return api;
    },
    refresh: refreshBadges,
    rerender: () => renderRoute(current || DEFAULT_ROUTE, { scroll: false }),
  };

  return api;
}