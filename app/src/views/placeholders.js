/* ==========================================================================
   A&P Vocab — Phase 1 View Shells
   ---------------------------------------------------------------------------
   Clean, dependency-free shells for the six routes. Phase 2 replaces the
   learning views (Flashcards / SRS / Quiz / Search) with full interactive
   screens; the Dashboard and Settings shells are already wired to the real
   stores so the app is usable and verifiable today.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import { ROUTES } from '../router.js';
import { QUIZ_MODES, MODE_LABELS } from '../engine/quiz.js';

/* --------------------------------------------------------------------------
   Tiny DOM helpers
   -------------------------------------------------------------------------- */

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

const fmt = (n) => new Intl.NumberFormat('ko-KR').format(Number(n) || 0);

function head(title, description, actions = []) {
  return el('div', { class: 'view__head' }, [
    el('div', {}, [
      el('h1', { class: 'view__title', text: title }),
      el('p', { class: 'view__desc', text: description }),
    ]),
    actions.length ? el('div', { class: 'u-row' }, actions) : null,
  ]);
}

function statCard(label, value, hint, modifier = '') {
  return el('div', { class: `stat ${modifier}`.trim() }, [
    el('span', { class: 'stat__label', text: label }),
    el('span', { class: 'stat__value', text: value }),
    hint ? el('span', { class: 'stat__hint', text: hint }) : null,
  ]);
}

function dataBanner(ctx) {
  const state = loader.getState();
  if (state.status === loader.STATUS.LOADING || state.status === loader.STATUS.IDLE) {
    return el('div', { class: 'banner banner--info' }, [
      el('span', { class: 'spinner' }),
      el('span', { text: '단어 데이터를 불러오는 중…' }),
    ]);
  }
  if (state.status === loader.STATUS.ERROR) {
    return el('div', { class: 'banner banner--danger' }, [
      el('div', {}, [
        el('strong', { text: '데이터를 불러오지 못했습니다.' }),
        el('div', { class: 'u-subtle', text: state.errors.join(' / ') || '알 수 없는 오류' }),
      ]),
      el('button', {
        class: 'btn btn--sm',
        type: 'button',
        text: '다시 시도',
        onclick: async () => {
          await loader.loadData({ force: true });
          ctx.router.rerender();
        },
      }),
    ]);
  }
  if (!state.available) {
    return el('div', { class: 'banner banner--warn' }, [
      el('div', { class: 'u-grow' }, [
        el('strong', { text: '단어 데이터가 아직 없습니다 (Phase 1 셸)' }),
        el('div', {
          class: 'u-subtle',
          text:
            state.warnings[0] ||
            './data/ 폴더가 비어 있습니다. 데이터 파이프라인이 병합되면 이 안내는 사라집니다.',
        }),
      ]),
      el('button', {
        class: 'btn btn--sm',
        type: 'button',
        text: '새로고침',
        onclick: async () => {
          await loader.loadData({ force: true });
          ctx.router.rerender();
        },
      }),
    ]);
  }
  return null;
}

/* --------------------------------------------------------------------------
   Dashboard
   -------------------------------------------------------------------------- */

async function renderDashboard(root, ctx) {
  root.appendChild(head('대시보드', '학습 현황과 오늘 할 일을 한눈에 확인하세요.'));

  const state = loader.getState();
  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  const grid = el('div', { class: 'stat-grid' });
  root.appendChild(grid);

  try {
    const total = state.totalWords || 0;
    const summary = await store.getSummaryStats({ now: Date.now(), totalWords: total });

    grid.append(
      statCard('전체 단어', fmt(total), `${fmt(summary.totalWords - summary.studied)}개 미학습`),
      statCard(
        '오늘 복습',
        fmt(summary.due),
        summary.due > 0 ? '지금 바로 복습 가능' : '복습 대기 없음',
        summary.due > 0 ? 'stat--amber' : ''
      ),
      statCard(
        '학습 진행',
        `${summary.progressPercent}%`,
        `${fmt(summary.studied)} / ${fmt(total)} 단어`,
        'stat--accent'
      ),
      statCard('연속 학습', `${summary.streak}일`, '매일 학습하면 유지됩니다', 'stat--success'),
      statCard('북마크', fmt(summary.bookmarked), '즐겨찾기 단어'),
      statCard('오답', fmt(summary.wrong), '집중 학습 대상')
    );

    const today = summary.today;
    const card = el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '오늘의 기록' }),
        el('span', { class: 'badge badge--outline', text: today.date }),
      ]),
      el('div', { class: 'card__body' }, [
        el('dl', { class: 'kv-list' }, [
          el('dt', { text: '복습한 카드' }),
          el('dd', { text: `${fmt(today.reviewed)}장` }),
          el('dt', { text: '새로 배운 단어' }),
          el('dd', { text: `${fmt(today.learned)}개` }),
          el('dt', { text: '퀴즈 정답' }),
          el('dd', {
            text: `${fmt(today.quizCorrect)} / ${fmt(today.quizTotal)}`,
          }),
        ]),
      ]),
    ]);
    root.appendChild(card);
  } catch (err) {
    grid.replaceChildren(
      el('div', { class: 'banner banner--danger', text: `통계를 불러오지 못했습니다: ${err.message}` })
    );
  }

  const actions = el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('span', { class: 'card__title', text: '빠른 시작' }),
    ]),
    el('div', { class: 'card__body u-row' }, [
      el('button', {
        class: 'btn btn--primary',
        type: 'button',
        text: 'SRS 복습 시작',
        onclick: () => ctx.router.navigate('srs'),
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: '퀴즈 풀기',
        onclick: () => ctx.router.navigate('quiz'),
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: '단어 검색',
        onclick: () => ctx.router.navigate('search'),
      }),
      el('button', {
        class: 'btn btn--ghost',
        type: 'button',
        text: '설정 · 백업',
        onclick: () => ctx.router.navigate('settings'),
      }),
    ]),
  ]);
  root.appendChild(actions);
}

/* --------------------------------------------------------------------------
   Learning view placeholders (Phase 2)
   -------------------------------------------------------------------------- */

function learningPlaceholder(routeId) {
  return (root, ctx) => {
    const meta = {
      flashcards: {
        title: '플래시카드',
        desc: '영한 양면 카드를 넘기며 익히는 화면입니다.',
        features: [
          '정/면 토글 (영단어 ⇄ 우리말 뜻·예문)',
          '과목·ATA 챕터·유형 필터',
          '북마크 / 오답 표시',
          '키보드 단축키 (Space 뒤집기, ← → 이동)',
        ],
      },
      srs: {
        title: 'SRS 복습',
        desc: 'SM-2 알고리즘 기반 복습 세션입니다.',
        features: [
          '오늘 복습 + 신규 카드 큐',
          '4단계 평가 (다시 / 어려움 / 알맞음 / 쉬움)',
          '버튼별 다음 복습 시점 미리보기',
          '일일 신규·복습 한도 설정 연동',
        ],
      },
      quiz: {
        title: '퀴즈',
        desc: '4지선다 객관식 문제 생성기입니다.',
        features: [
          ...Object.values(QUIZ_MODES).map((m) => `${MODE_LABELS[m].ko} (${m})`),
          '같은 과목·ATA에서 보기 추출',
          '세션 종료 후 오답 단어 목록',
        ],
      },
      search: {
        title: '검색 · 사전',
        desc: '10,000 단어 즉시 검색 화면입니다.',
        features: [
          '영단어 / 약어 전체표현 / 우리말 뜻 검색',
          '과목·ATA·유형·tier 다중 필터',
          '학습상태(새 단어/복습/북마크/오답) 필터',
          '무한 스크롤 결과 목록',
        ],
      },
    }[routeId];

    root.appendChild(head(meta.title, meta.desc));

    const state = loader.getState();
    root.appendChild(
      el('div', { class: 'card' }, [
        el('div', { class: 'card__head' }, [
          el('span', { class: 'card__title', text: '엔진 준비 상태' }),
          el('span', {
            class: `badge ${state.available ? 'badge--success' : 'badge--warn'}`,
            text: state.available ? '데이터 준비됨' : '데이터 없음',
          }),
        ]),
        el('div', { class: 'card__body' }, [
          el('dl', { class: 'kv-list' }, [
            el('dt', { text: '로컬 인덱스' }),
            el('dd', { text: `${fmt(state.totalWords)} 항목` }),
            el('dt', { text: '데이터 버전' }),
            el('dd', { text: state.manifest?.version || '—' }),
            el('dt', { text: '청크' }),
            el('dd', { text: `${fmt(state.chunkCount)}개 / 캐시 ${fmt(state.cachedChunks)}개` }),
          ]),
        ]),
      ])
    );

    root.appendChild(
      el('div', { class: 'card' }, [
        el('div', { class: 'card__head' }, [
          el('span', { class: 'card__title', text: '구현 예정 (Phase 2)' }),
          el('span', { class: 'badge badge--outline', text: 'placeholder' }),
        ]),
        el('div', { class: 'card__body' }, [
          el(
            'ul',
            { style: 'margin:0; padding-left:1.1rem; display:flex; flex-direction:column; gap:.4rem;' },
            meta.features.map((f) => el('li', { text: f }))
          ),
        ]),
      ])
    );

    root.appendChild(
      el('div', { class: 'banner banner--info' }, [
        el('div', {}, [
          el('strong', { text: '코어 엔진은 이미 준비되었습니다.' }),
          el('div', {
            class: 'u-subtle',
            text:
              'srs.js · search.js · quiz.js · store.js 가 완성되어 있으므로 Phase 2는 이 화면들의 UI만 채우면 됩니다.',
          }),
        ]),
      ])
    );
  };
}

/* --------------------------------------------------------------------------
   Settings · Backup
   -------------------------------------------------------------------------- */

async function renderSettings(root, ctx) {
  root.appendChild(head('설정 · 백업', '테마, 학습 한도, 데이터 백업/복원을 관리합니다.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  /* --- Theme ----------------------------------------------------------- */
  const settings = await store.getAllSettings();

  const themeSelect = el('select', { class: 'select', id: 'set-theme' }, [
    el('option', { value: 'system', text: '시스템 설정 따르기' }),
    el('option', { value: 'light', text: '라이트' }),
    el('option', { value: 'dark', text: '다크' }),
  ]);
  themeSelect.value = settings.theme || 'system';
  themeSelect.addEventListener('change', async () => {
    await store.setSetting('theme', themeSelect.value);
    ctx.setTheme(themeSelect.value);
    ctx.toast(`테마: ${themeSelect.value}`, 'success');
  });

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '화면' }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('div', { class: 'field' }, [
          el('label', { for: 'set-theme', text: '테마' }),
          themeSelect,
        ]),
      ]),
    ])
  );

  /* --- Study limits ------------------------------------------------------ */
  const newLimit = el('input', {
    class: 'input',
    type: 'number',
    min: '0',
    max: '500',
    value: String(settings.dailyNewLimit ?? 20),
    id: 'set-new-limit',
  });
  const reviewLimit = el('input', {
    class: 'input',
    type: 'number',
    min: '0',
    max: '2000',
    value: String(settings.dailyReviewLimit ?? 200),
    id: 'set-review-limit',
  });

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '학습 한도' }),
      ]),
      el('div', { class: 'card__body u-row' }, [
        el('div', { class: 'field u-grow' }, [
          el('label', { for: 'set-new-limit', text: ' 하루 신규 단어' }),
          newLimit,
        ]),
        el('div', { class: 'field u-grow' }, [
          el('label', { for: 'set-review-limit', text: ' 하루 복습 카드' }),
          reviewLimit,
        ]),
        el('button', {
          class: 'btn btn--primary',
          type: 'button',
          text: '저장',
          onclick: async () => {
            await store.setSettings({
              dailyNewLimit: Math.max(0, parseInt(newLimit.value, 10) || 0),
              dailyReviewLimit: Math.max(0, parseInt(reviewLimit.value, 10) || 0),
            });
            ctx.toast('학습 한도를 저장했습니다.', 'success');
            ctx.router.refresh();
          },
        }),
      ]),
    ])
  );

  /* --- Backup / restore --------------------------------------------------- */
  const fileInput = el('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'u-hidden',
    id: 'backup-file',
  });
  let importMode = 'merge';

  const modeMerge = el('input', { type: 'radio', name: 'import-mode', value: 'merge' });
  const modeReplace = el('input', { type: 'radio', name: 'import-mode', value: 'replace' });
  modeMerge.checked = true;
  const replaceWarning = el('div', {
    class: 'banner banner--warn u-hidden',
    text: '전체 교체를 선택하면 이 기기의 현재 학습 기록이 모두 삭제됩니다.',
  });
  const onModeChange = () => {
    importMode = modeReplace.checked ? 'replace' : 'merge';
    replaceWarning.classList.toggle('u-hidden', importMode !== 'replace');
  };
  modeMerge.addEventListener('change', onModeChange);
  modeReplace.addEventListener('change', onModeChange);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const summary = await store.importBackup(payload, { mode: importMode });
      await store.setSetting('lastBackupAt', new Date().toISOString());
      ctx.toast(
        `복원 완료 — SRS ${summary.imported.srs}건, 북마크 ${summary.imported.bookmarks}건, 오답 ${summary.imported.wrongNotes}건`,
        'success'
      );
      ctx.router.rerender();
    } catch (err) {
      ctx.toast(`복원 실패: ${err.message}`, 'danger');
    } finally {
      fileInput.value = '';
    }
  });

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '백업 · 복원' }),
        el('span', { class: 'badge badge--outline', text: 'JSON' }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('p', {
          class: 'u-muted',
          text:
            '모든 학습 기록(SRS, 북마크, 오답, Daily Stats, 설정)을 JSON 파일로 내보내고 다시 가져올 수 있습니다.',
        }),
        el('div', { class: 'u-row' }, [
          el('button', {
            class: 'btn btn--primary',
            type: 'button',
            text: '백업 파일 내려받기',
            onclick: async () => {
              try {
                const payload = await store.exportBackup();
                const blob = new Blob([JSON.stringify(payload, null, 2)], {
                  type: 'application/json',
                });
                const url = URL.createObjectURL(blob);
                const a = el('a', {
                  href: url,
                  download: `ap-vocab-backup-${payload.exportedAt.slice(0, 10)}.json`,
                });
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                await store.setSetting('lastBackupAt', payload.exportedAt);
                ctx.toast('백업 파일을 내려받았습니다.', 'success');
              } catch (err) {
                ctx.toast(`백업 실패: ${err.message}`, 'danger');
              }
            },
          }),
          el('button', {
            class: 'btn',
            type: 'button',
            text: '백업 파일 불러오기',
            onclick: () => fileInput.click(),
          }),
          fileInput,
        ]),
        el('div', { class: 'u-row' }, [
          el('label', { class: 'switch' }, [modeMerge, el('span', { text: '병합 (최신 기록 유지)' })]),
          el('label', { class: 'switch' }, [modeReplace, el('span', { text: '전체 교체' })]),
        ]),
        replaceWarning,
      ]),
    ])
  );

  /* --- Offline ------------------------------------------------------------ */
  const offlineCard = el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('span', { class: 'card__title', text: '오프라인 데이터' }),
      el('span', { class: 'badge badge--outline', id: 'offline-badge', text: '확인 중' }),
    ]),
    el('div', { class: 'card__body u-stack' }, [
      el('p', {
        class: 'u-muted',
        text: '모든 단어 청크를 기기에 저장하면 네트워크 없이 100% 학습할 수 있습니다.',
      }),
      el('div', { class: 'progress' }, [el('div', { class: 'progress__bar', id: 'offline-bar' })]),
      el('div', { class: 'u-row' }, [
        el('button', {
          class: 'btn btn--amber',
          type: 'button',
          id: 'btn-download-all',
          text: '전체 청크 다운로드',
        }),
        el('button', {
          class: 'btn btn--ghost',
          type: 'button',
          id: 'btn-clear-cache',
          text: '청크 캐시 지우기',
        }),
      ]),
      el('div', { class: 'u-subtle', id: 'offline-status', text: '' }),
    ]),
  ]);
  root.appendChild(offlineCard);

  /* --- Database info ------------------------------------------------------ */
  let dbInfo = null;
  try {
    dbInfo = await store.databaseInfo();
  } catch (_) {
    /* ignore */
  }

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '데이터베이스' }),
        el('span', { class: 'badge badge--outline', text: store.DB_NAME }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        dbInfo
          ? el('dl', { class: 'kv-list' }, [
              el('dt', { text: '버전' }),
              el('dd', { text: `v${dbInfo.version} (스키마 v${dbInfo.schemaVersion})` }),
              el('dt', { text: 'SRS 레코드' }),
              el('dd', { text: fmt(dbInfo.stores.srs) }),
              el('dt', { text: '북마크' }),
              el('dd', { text: fmt(dbInfo.stores.bookmarks) }),
              el('dt', { text: '오답 노트' }),
              el('dd', { text: fmt(dbInfo.stores.wrongNotes) }),
              el('dt', { text: '일별 기록' }),
              el('dd', { text: fmt(dbInfo.stores.dailyStats) }),
              el('dt', { text: '캐시된 청크' }),
              el('dd', { text: fmt(dbInfo.stores.chunks) }),
            ])
          : el('div', { class: 'banner banner--danger', text: 'IndexedDB 를 사용할 수 없습니다.' }),
        el('div', { class: 'u-row' }, [
          el('button', {
            class: 'btn btn--danger btn--sm',
            type: 'button',
            text: '학습 기록 초기화',
            onclick: async () => {
              if (!window.confirm('SRS·북마크·오답·일별 기록을 모두 삭제합니다. 계속할까요?')) return;
              await store.resetAll({ keepChunks: true });
              ctx.toast('학습 기록을 초기화했습니다.', 'success');
              ctx.router.rerender();
            },
          }),
        ]),
      ]),
    ])
  );

  /* --- About --------------------------------------------------------------- */
  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '앱 정보' }),
      ]),
      el('div', { class: 'card__body' }, [
        el('dl', { class: 'kv-list' }, [
          el('dt', { text: '이름' }),
          el('dd', { text: 'A&P Vocab — FAA 항공정비사 단어장' }),
          el('dt', { text: '데이터 버전' }),
          el('dd', { text: loader.getState().manifest?.version || '—' }),
          el('dt', { text: '마지막 백업' }),
          el('dd', { text: settings.lastBackupAt || '없음' }),
          el('dt', { text: '오프라인' }),
          el('dd', { text: navigator.onLine ? '네트워크 연결됨' : '오프라인' }),
        ]),
      ]),
    ])
  );

  /* Wire the offline card now that it is in the DOM. */
  const badge = offlineCard.querySelector('#offline-badge');
  const bar = offlineCard.querySelector('#offline-bar');
  const statusText = offlineCard.querySelector('#offline-status');
  const downloadBtn = offlineCard.querySelector('#btn-download-all');
  const clearBtn = offlineCard.querySelector('#btn-clear-cache');

  async function refreshOffline() {
    try {
      const status = await loader.getOfflineStatus();
      badge.textContent = `${status.cachedCount} / ${status.total} 청크`;
      badge.className = `badge ${
        status.total > 0 && status.cachedCount === status.total ? 'badge--success' : 'badge--outline'
      }`;
      bar.style.width = `${status.percent}%`;
      statusText.textContent =
        status.total === 0
          ? '다운로드할 청크 목록이 없습니다.'
          : `저장됨 ${fmt(status.cachedCount)}개 · 미저장 ${fmt(status.missingCount)}개 (${status.percent}%)`;
      downloadBtn.disabled = status.total === 0;
    } catch (err) {
      statusText.textContent = err.message;
    }
  }

  downloadBtn.addEventListener('click', async () => {
    downloadBtn.disabled = true;
    downloadBtn.textContent = '다운로드 중…';
    try {
      await loader.downloadAllChunksForOffline((p) => {
        if (p.percent !== undefined) bar.style.width = `${p.percent}%`;
        if (p.state === 'progress') {
          statusText.textContent = `${fmt(p.loaded)} / ${fmt(p.total)} 청크 (${p.percent}%)`;
        }
      });
      ctx.toast('모든 청크를 저장했습니다. 오프라인 학습 가능!', 'success');
    } catch (err) {
      ctx.toast(`다운로드 실패: ${err.message}`, 'danger');
    } finally {
      downloadBtn.disabled = false;
      downloadBtn.textContent = '전체 청크 다운로드';
      await refreshOffline();
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (!window.confirm('저장된 단어 청크 캐시를 모두 지울까요? (학습 기록은 유지됩니다)')) return;
    try {
      await store.clear(store.STORE.CHUNKS);
      loader.clearChunkCache();
      ctx.toast('청크 캐시를 지웠습니다.', 'success');
    } catch (err) {
      ctx.toast(`삭제 실패: ${err.message}`, 'danger');
    }
    await refreshOffline();
  });

  await refreshOffline();
}

/* --------------------------------------------------------------------------
   Exported view map
   -------------------------------------------------------------------------- */

export const views = {
  dashboard: renderDashboard,
  flashcards: learningPlaceholder('flashcards'),
  srs: learningPlaceholder('srs'),
  quiz: learningPlaceholder('quiz'),
  search: learningPlaceholder('search'),
  settings: renderSettings,
};

/** Convenience for main.js: the placeholder factory, exposed for tests. */
export { learningPlaceholder };

export const ROUTE_IDS = ROUTES.map((r) => r.id);