/* ==========================================================================
   A&P Vocab — Shared View Components
   ---------------------------------------------------------------------------
   DOM helpers, badges, the full word-detail renderer, filter bars, empty
   states and the word-detail modal. Every view module builds on these so the
   six screens stay visually consistent.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import { TYPES, TIERS, STUDY_STATUSES } from '../engine/search.js';
import { STATE_LABELS } from '../engine/srs.js';

/* --------------------------------------------------------------------------
   Tiny DOM helper
   -------------------------------------------------------------------------- */

export function el(tag, attrs = {}, children = []) {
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

export const fmt = (n) => new Intl.NumberFormat('ko-KR').format(Number(n) || 0);

/* --------------------------------------------------------------------------
   Page furniture
   -------------------------------------------------------------------------- */

export function head(title, description, actions = []) {
  return el('div', { class: 'view__head' }, [
    el('div', {}, [
      el('h1', { class: 'view__title', text: title }),
      el('p', { class: 'view__desc', text: description }),
    ]),
    actions.length ? el('div', { class: 'u-row' }, actions) : null,
  ]);
}

export function statCard(label, value, hint, modifier = '', attrs = {}) {
  return el(
    'div',
    { class: `stat ${modifier}`.trim(), ...attrs },
    [
      el('span', { class: 'stat__label', text: label }),
      el('span', { class: 'stat__value', text: value }),
      hint ? el('span', { class: 'stat__hint', text: hint }) : null,
    ]
  );
}

export function dataBanner(ctx) {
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
        el('strong', { text: '단어 데이터가 아직 없습니다.' }),
        el('div', {
          class: 'u-subtle',
          text:
            state.warnings[0] ||
            './data/ 폴더가 비어 있습니다. 데이터가 준비되면 이 안내는 사라집니다.',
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

export function emptyState(icon, title, hint, actionNode = null) {
  return el('div', { class: 'empty-state' }, [
    icon ? el('div', { class: 'empty-state__icon', text: icon }) : null,
    el('div', { class: 'empty-state__title', text: title }),
    hint ? el('div', { class: 'u-subtle', text: hint }) : null,
    actionNode,
  ]);
}

/* --------------------------------------------------------------------------
   Labels + badges
   -------------------------------------------------------------------------- */

export const SUBJECT_LABELS = Object.freeze({
  General: '일반',
  Airframe: '기체',
  Powerplant: '기관',
});

export const TYPE_LABELS = Object.freeze({
  term: '용어',
  acronym: '약어',
  tool: '공구',
  regulation: '법규',
  phrase: '표현',
});

export const TYPE_BADGE_CLASS = Object.freeze({
  term: 'badge--outline',
  acronym: 'badge--accent',
  tool: 'badge--violet',
  regulation: 'badge--danger',
  phrase: 'badge--success',
});

export const TIER_LABELS = Object.freeze({
  core: '코어',
  standard: '표준',
  advanced: '고급',
});

export const TIER_BADGE_CLASS = Object.freeze({
  core: 'badge--amber',
  standard: 'badge--accent',
  advanced: 'badge--violet',
});

export const STUDY_STATUS_LABELS = Object.freeze({
  ALL: '전체',
  new: '새 단어',
  learning: '학습 중',
  review: '복습',
  bookmarked: '북마크',
  wrong: '오답',
});

export function badge(text, cls = '') {
  return el('span', { class: `badge ${cls}`.trim(), text });
}

export function subjectBadge(subject) {
  const label = SUBJECT_LABELS[subject] || subject;
  return badge(label, 'badge--outline');
}

export function ataBadge(ata) {
  return ata ? badge(ata, 'badge--outline u-mono') : null;
}

export function typeBadge(type) {
  if (!type) return null;
  return badge(TYPE_LABELS[type] || type, TYPE_BADGE_CLASS[type] || 'badge--outline');
}

export function tierBadge(tier) {
  if (!tier) return null;
  return badge(TIER_LABELS[tier] || tier, TIER_BADGE_CLASS[tier] || 'badge--outline');
}

/** Subject + ATA + Type + Tier badge row for an index entry or word record. */
export function wordBadges(entry) {
  if (!entry) return null;
  const subjects = Array.isArray(entry.subjects)
    ? entry.subjects
    : Array.isArray(entry.s)
      ? entry.s
      : [];
  const ata = entry.ataChapter || entry.a || '';
  const type = entry.type || entry.y || '';
  const tier = entry.tier || entry.r || '';
  return el('div', { class: 'badge-row' }, [
    ...subjects.map((s) => subjectBadge(s)),
    ataBadge(ata),
    typeBadge(type),
    tierBadge(tier),
  ]);
}

/** Small badge describing the study status of one word (null when untouched). */
export function studyStatusBadge({ srsRecord = null, bookmarked = false, wrong = false } = {}) {
  const parts = [];
  if (wrong) parts.push(badge('오답', 'badge--danger'));
  if (bookmarked) parts.push(badge('★ 북마크', 'badge--amber'));
  if (srsRecord && srsRecord.state && srsRecord.state !== 'new') {
    parts.push(badge(`SRS · ${STATE_LABELS[srsRecord.state] || srsRecord.state}`, 'badge--accent'));
  }
  if (!parts.length) return badge('미학습', 'badge--outline');
  return el('div', { class: 'badge-row' }, parts);
}

/* --------------------------------------------------------------------------
   Full word-detail renderer (flashcard back / quiz explanation / modal)
   -------------------------------------------------------------------------- */

export function wordDetailBody(record) {
  const wrap = el('div', { class: 'word-detail' });
  if (!record) {
    wrap.appendChild(el('div', { class: 'u-subtle', text: '단어 정보를 불러올 수 없습니다.' }));
    return wrap;
  }

  if (record.type === 'acronym' && record.expansion) {
    wrap.appendChild(
      el('div', { class: 'expansion-callout' }, [
        el('span', { class: 'expansion-callout__label', text: '전체표현' }),
        el('strong', { class: 'expansion-callout__text', text: record.expansion }),
      ])
    );
  }

  if (record.koMeaning) {
    wrap.appendChild(
      el('div', { class: 'word-detail__section' }, [
        el('span', { class: 'word-detail__label', text: '한국어 뜻' }),
        el('div', { class: 'word-detail__meaning', text: record.koMeaning }),
      ])
    );
  }

  if (record.enDefinition) {
    wrap.appendChild(
      el('div', { class: 'word-detail__section' }, [
        el('span', { class: 'word-detail__label', text: 'FAA 영어 정의' }),
        el('p', { class: 'word-detail__definition', text: record.enDefinition }),
      ])
    );
  }

  if (record.exampleEn || record.exampleKo) {
    wrap.appendChild(
      el('div', { class: 'word-detail__section example-block' }, [
        el('span', { class: 'word-detail__label', text: '정비·시험 예문' }),
        record.exampleEn
          ? el('p', { class: 'example-block__en', text: record.exampleEn })
          : null,
        record.exampleKo
          ? el('p', { class: 'example-block__ko', text: record.exampleKo })
          : null,
      ])
    );
  }

  const meta = [];
  if (record.topic) meta.push(el('span', { class: 'u-subtle', text: `주제: ${record.topic}` }));
  if (record.source) meta.push(badge(record.source, 'badge--outline'));
  if (meta.length) {
    wrap.appendChild(el('div', { class: 'u-row word-detail__meta' }, meta));
  }
  return wrap;
}

/* --------------------------------------------------------------------------
   Keyboard helper (root-scoped so it dies with the view)
   -------------------------------------------------------------------------- */

export function onKey(root, handler) {
  const listener = (event) => {
    const target = event.target;
    const tag = target && target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (target && target.isContentEditable) return;
    /* Neighbor cards own their own Enter/Space activation — never double-fire
       view shortcuts (flip / reveal / rate) while one of them has focus. */
    if (target && target.closest && target.closest('.neighbor-card')) return;
    handler(event);
  };
  root.addEventListener('keydown', listener);
  return () => root.removeEventListener('keydown', listener);
}

/** Wires a click that also blurs the button so Space/Enter shortcuts stay clean. */
export function tap(button, fn) {
  button.addEventListener('click', (event) => {
    button.blur();
    fn(event);
  });
}

/* --------------------------------------------------------------------------
   Neighbor context bar (직전 / 다음 단어 strip)
   -------------------------------------------------------------------------- */

function neighborSlot(side, labelText, item, emptyText) {
  const isPrev = side === 'prev';
  const arrow = el('span', {
    class: 'neighbor-card__arrow',
    'aria-hidden': 'true',
    text: isPrev ? '←' : '→',
  });
  const labelRow = (extra) =>
    el('div', { class: 'neighbor-card__label' }, isPrev ? [arrow, ...extra] : [...extra, arrow]);

  /* Muted empty state — no previous item / no next item. */
  if (!item) {
    return el(
      'div',
      {
        class: `neighbor-card neighbor-card--${side} is-empty`,
        'aria-disabled': 'true',
      },
      [
        labelRow([el('span', { class: 'neighbor-card__label-text', text: labelText })]),
        el('div', { class: 'neighbor-card__term u-subtle', text: emptyText }),
      ]
    );
  }

  const card = el('div', {
    class: `neighbor-card neighbor-card--${side}`,
    role: 'button',
    tabindex: '0',
    'aria-label': `${labelText}: ${item.term || ''}`.trim(),
  });

  card.appendChild(
    labelRow([
      el('span', { class: 'neighbor-card__label-text', text: labelText }),
      item.badge || null,
    ])
  );
  card.appendChild(el('div', { class: 'neighbor-card__term', text: item.term || '—' }));
  if (item.sub) {
    card.appendChild(el('div', { class: 'neighbor-card__sub u-subtle', text: item.sub }));
  }

  const actionBtn =
    item.actionLabel && typeof item.onAction === 'function'
      ? el('button', {
          class: 'btn btn--sm btn--ghost neighbor-card__action',
          type: 'button',
          text: item.actionLabel,
          onclick: (event) => {
            event.stopPropagation();
            item.onAction();
          },
        })
      : null;

  if (item.hint || actionBtn) {
    card.appendChild(
      el('div', { class: 'neighbor-card__foot' }, [
        item.hint
          ? el('span', { class: 'neighbor-card__hint u-subtle', text: item.hint })
          : null,
        actionBtn,
      ])
    );
  }

  const activate = () => {
    if (typeof item.onClick === 'function') item.onClick();
  };
  card.addEventListener('click', activate);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      activate();
    }
  });

  return card;
}

/**
 * Reusable 2-column previous/next context strip used by SRS, Flashcards,
 * Quiz and the word-detail modal.
 *
 * @param {object} options
 * @param {string} [options.prevLabel='직전 단어']
 * @param {string} [options.nextLabel='다음 단어']
 * @param {string} [options.className] extra class for the strip root
 * @param {object|null} [options.prev] left slot:
 *   `{ term, sub, badge, hint, actionLabel, onAction, onClick }`
 * @param {object|null} [options.next] right slot (same shape as `prev`)
 * @param {string} [options.prevEmpty='직전 단어 없음']
 * @param {string} [options.nextEmpty='마지막 단어입니다']
 * @returns {HTMLElement} `.neighbor-bar`
 */
export function createNeighborBar(options = {}) {
  return el(
    'div',
    {
      class: `neighbor-bar ${options.className || ''}`.trim(),
      role: 'group',
      'aria-label': '이전 / 다음 단어',
    },
    [
      neighborSlot(
        'prev',
        options.prevLabel || '직전 단어',
        options.prev || null,
        options.prevEmpty || '직전 단어 없음'
      ),
      neighborSlot(
        'next',
        options.nextLabel || '다음 단어',
        options.next || null,
        options.nextEmpty || '마지막 단어입니다'
      ),
    ]
  );
}

/* --------------------------------------------------------------------------
   Filter bar (subject / ATA / type / tier / study status)
   -------------------------------------------------------------------------- */

function ataOptions() {
  const chapters = loader.getTaxonomy().chapters || [];
  return chapters.map((c) => ({
    value: c.code,
    label: `${c.code} ${c.nameKo || c.nameEn || ''}`.trim(),
  }));
}

function subjectOptions() {
  const subjects = loader.getTaxonomy().subjects || [];
  if (!subjects.length) {
    return ['General', 'Airframe', 'Powerplant'].map((id) => ({
      value: id,
      label: `${SUBJECT_LABELS[id] || id} (${id})`,
    }));
  }
  return subjects.map((s) => ({
    value: s.id,
    label: `${s.koName || s.id}`,
  }));
}

function selectField(labelText, options, value, onChange, attrs = {}) {
  const select = el(
    'select',
    { class: 'select', ...attrs },
    options.map((opt) =>
      typeof opt === 'string'
        ? el('option', { value: opt, text: opt })
        : el('option', { value: opt.value, text: opt.label })
    )
  );
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  return el('div', { class: 'field' }, [
    el('label', { text: labelText }),
    select,
  ]);
}

/**
 * Builds the standard filter bar used by Flashcards / SRS / Quiz / Search.
 * @param {object} options
 * @param {object} [options.initial] starting values
 * @param {(values:object)=>void} [options.onChange]
 * @param {boolean} [options.showSubject]
 * @param {boolean} [options.showAta]
 * @param {boolean} [options.showType]
 * @param {boolean} [options.showTier]
 * @param {boolean} [options.showStudyStatus]
 * @param {Array<{label:string,node:HTMLElement}>} [options.extra] extra controls
 * @returns {{root:HTMLElement, getValues:()=>object, setValues:(v:object)=>void}}
 */
export function createFilterBar(options = {}) {
  const values = {
    subject: 'ALL',
    ataChapter: 'ALL',
    type: 'ALL',
    tier: 'ALL',
    studyStatus: 'ALL',
    ...(options.initial || {}),
  };

  const show = {
    subject: options.showSubject !== false,
    ata: options.showAta !== false,
    type: options.showType !== false,
    tier: options.showTier !== false,
    studyStatus: options.showStudyStatus !== false,
  };

  const emit = () => {
    if (typeof options.onChange === 'function') options.onChange({ ...values });
  };

  const fields = [];
  if (show.subject) {
    fields.push(
      selectField(
        '과목',
        [{ value: 'ALL', label: '전체 과목' }, ...subjectOptions()],
        values.subject,
        (v) => {
          values.subject = v;
          emit();
        }
      )
    );
  }
  if (show.ata) {
    fields.push(
      selectField(
        'ATA 챕터',
        [{ value: 'ALL', label: '전체 챕터' }, ...ataOptions()],
        values.ataChapter,
        (v) => {
          values.ataChapter = v;
          emit();
        }
      )
    );
  }
  if (show.type) {
    fields.push(
      selectField(
        '유형',
        TYPES.map((t) => ({
          value: t,
          label: t === 'ALL' ? '전체 유형' : TYPE_LABELS[t] || t,
        })),
        values.type,
        (v) => {
          values.type = v;
          emit();
        }
      )
    );
  }
  if (show.tier) {
    fields.push(
      selectField(
        'Tier',
        TIERS.map((t) => ({
          value: t,
          label: t === 'ALL' ? '전체 Tier' : TIER_LABELS[t] || t,
        })),
        values.tier,
        (v) => {
          values.tier = v;
          emit();
        }
      )
    );
  }
  if (show.studyStatus) {
    fields.push(
      selectField(
        '학습 상태',
        STUDY_STATUSES.map((s) => ({
          value: s,
          label: STUDY_STATUS_LABELS[s] || s,
        })),
        values.studyStatus,
        (v) => {
          values.studyStatus = v;
          emit();
        }
      )
    );
  }
  for (const extra of options.extra || []) {
    fields.push(extra.node);
  }

  const root = el('div', { class: 'filter-bar' }, fields);

  return {
    root,
    getValues: () => ({ ...values }),
    setValues(next = {}) {
      Object.assign(values, next);
      // Re-sync the visible selects.
      const selects = root.querySelectorAll('select');
      const order = [
        show.subject && 'subject',
        show.ata && 'ataChapter',
        show.type && 'type',
        show.tier && 'tier',
        show.studyStatus && 'studyStatus',
      ].filter(Boolean);
      order.forEach((key, i) => {
        if (selects[i]) selects[i].value = values[key];
      });
    },
  };
}

/* --------------------------------------------------------------------------
   Modal
   -------------------------------------------------------------------------- */

export function openModal({ title, content, onClose } = {}) {
  const scrim = el('div', { class: 'modal-scrim' });
  const dialog = el('div', {
    class: 'modal',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title || '단어 상세',
  });

  const closeBtn = el('button', {
    class: 'btn btn--ghost btn--icon modal__close',
    type: 'button',
    'aria-label': '닫기',
    html: '&#10005;',
  });

  const body = el('div', { class: 'modal__body' });
  if (content) body.appendChild(content);

  dialog.appendChild(
    el('div', { class: 'modal__head' }, [
      el('h2', { class: 'modal__title', text: title || '' }),
      closeBtn,
    ])
  );
  dialog.appendChild(body);
  scrim.appendChild(dialog);
  document.body.appendChild(scrim);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    scrim.remove();
    if (typeof onClose === 'function') onClose();
  };

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  }
  document.addEventListener('keydown', onKeydown, true);

  closeBtn.addEventListener('click', close);
  scrim.addEventListener('click', (event) => {
    if (event.target === scrim) close();
  });
  closeBtn.focus({ preventScroll: true });

  return { close, scrim, dialog, body };
}

/* --------------------------------------------------------------------------
   Word-detail modal (Search rows / wrong-note lists)
   -------------------------------------------------------------------------- */

/**
 * Loads the full record for `id` and shows the detail modal with SRS status,
 * a bookmark toggle and a wrong-note release button.
 *
 * When `options.entries` (+ `options.index`) is supplied, the modal grows a
 * neighbor bar (← 이전 단어 / 다음 단어 →) and ArrowLeft / ArrowRight switch
 * the modal to the adjacent entry. Calling without options stays exactly as
 * before (backwards compatible).
 *
 * @param {object} ctx app context (for toasts)
 * @param {string} id word id
 * @param {{onChanged?:Function, entries?:Array<object>, index?:number}} [options]
 */
export async function showWordDetail(ctx, id, options = {}) {
  const entries = Array.isArray(options.entries) ? options.entries : null;
  let index = -1;
  if (entries) {
    const requested = Number(options.index);
    if (Number.isInteger(requested) && requested >= 0 && requested < entries.length) {
      index = requested;
    }
  }

  const initialId =
    entries && index >= 0 && entries[index] && entries[index].i
      ? entries[index].i
      : id;

  let record = null;
  try {
    record = await loader.getWordById(initialId);
  } catch (err) {
    record = null;
  }
  if (!record) {
    if (ctx && ctx.toast) ctx.toast('단어 레코드를 불러오지 못했습니다.', 'danger');
    return null;
  }

  const content = el('div', { class: 'u-stack' });
  const modal = openModal({
    title: record.term || String(initialId),
    content,
    onClose: () => detachArrowNav(),
  });
  const titleEl = modal.dialog.querySelector('.modal__title');

  /** (Re)paints the whole modal body for one loaded record. */
  async function renderRecord(rec) {
    const wordId = String(rec.id || '');
    const [srsRecord, bookmarked, wrongNotes] = await Promise.all([
      store.getSrs(wordId).catch(() => null),
      store.isBookmarked(wordId).catch(() => false),
      store.getAllWrongNotes().catch(() => new Map()),
    ]);
    const wrong = wrongNotes.get(wordId) || null;

    const next = el('div', { class: 'u-stack' });

    next.appendChild(wordBadges(rec));
    next.appendChild(wordDetailBody(rec));

    /* Status row --------------------------------------------------------- */
    const statusRow = el('div', { class: 'u-row word-detail__status' });
    statusRow.appendChild(studyStatusBadge({ srsRecord, bookmarked, wrong: Boolean(wrong) }));
    if (srsRecord && srsRecord.dueDate && srsRecord.state !== 'new') {
      const due = new Date(srsRecord.dueDate);
      const dueText =
        due.getTime() <= Date.now()
          ? '복습 가능'
          : `다음 복습 ${due.toLocaleDateString('ko-KR')} ${due.toLocaleTimeString('ko-KR', {
              hour: '2-digit',
              minute: '2-digit',
            })}`;
      statusRow.appendChild(badge(dueText, 'badge--outline'));
    }
    next.appendChild(statusRow);

    /* Actions ------------------------------------------------------------ */
    const actions = el('div', { class: 'u-row' });

    let isBookmarked = bookmarked;
    const bookmarkBtn = el('button', {
      class: `btn btn--sm ${isBookmarked ? 'btn--amber' : ''}`,
      type: 'button',
      text: isBookmarked ? '★ 북마크 해제' : '☆ 북마크',
    });
    bookmarkBtn.addEventListener('click', async () => {
      try {
        isBookmarked = await store.toggleBookmark(wordId);
        bookmarkBtn.textContent = isBookmarked ? '★ 북마크 해제' : '☆ 북마크';
        bookmarkBtn.classList.toggle('btn--amber', isBookmarked);
      } catch (err) {
        if (ctx && ctx.toast) ctx.toast(`북마크 실패: ${err.message}`, 'danger');
      }
    });
    actions.appendChild(bookmarkBtn);

    if (wrong) {
      const wrongBtn = el('button', {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        text: `오답 노트 해제 (${wrong.wrongCount}회)`,
      });
      wrongBtn.addEventListener('click', async () => {
        try {
          await store.clearWrong(wordId);
          if (ctx && ctx.toast) ctx.toast('오답 노트에서 해제했습니다.', 'success');
          wrongBtn.remove();
          if (typeof options.onChanged === 'function') options.onChanged();
        } catch (err) {
          if (ctx && ctx.toast) ctx.toast(`해제 실패: ${err.message}`, 'danger');
        }
      });
      actions.appendChild(wrongBtn);
    }

    next.appendChild(actions);

    /* Neighbor bar (only when the caller handed us a list to walk). ------- */
    if (entries && index >= 0) {
      const fromEntry = (entry) =>
        entry
          ? {
              term: entry.t || '',
              sub: entry.k || entry.a || '',
              onClick: () => {
                if (entry.i) void loadInto(entry.i);
              },
            }
          : null;
      next.appendChild(
        createNeighborBar({
          prevLabel: '이전 단어',
          nextLabel: '다음 단어',
          prev: index > 0 ? fromEntry(entries[index - 1]) : null,
          next: index < entries.length - 1 ? fromEntry(entries[index + 1]) : null,
          prevEmpty: '이전 단어 없음',
          nextEmpty: '마지막 단어입니다',
        })
      );
    }

    content.replaceChildren(next);
    titleEl.textContent = rec.term || wordId;
    return rec;
  }

  /** Loads a word by id and swaps the modal over to it. */
  async function loadInto(wordId) {
    let rec = null;
    try {
      rec = await loader.getWordById(wordId);
    } catch (err) {
      rec = null;
    }
    if (!rec) {
      if (ctx && ctx.toast) ctx.toast('단어 레코드를 불러오지 못했습니다.', 'danger');
      return;
    }
    if (entries) {
      const at = entries.findIndex((e) => String(e && e.i) === String(rec.id));
      if (at >= 0) index = at;
    }
    await renderRecord(rec);
  }

  /* Arrow-key navigation while the modal is open (entries mode only). ----- */
  function onArrowNav(event) {
    if (!entries || index < 0) return;
    if (event.key === 'ArrowLeft') {
      if (index > 0) {
        event.preventDefault();
        void loadInto(entries[index - 1].i);
      }
    } else if (event.key === 'ArrowRight') {
      if (index < entries.length - 1) {
        event.preventDefault();
        void loadInto(entries[index + 1].i);
      }
    }
  }
  function attachArrowNav() {
    document.addEventListener('keydown', onArrowNav, true);
  }
  function detachArrowNav() {
    document.removeEventListener('keydown', onArrowNav, true);
  }
  if (entries && index >= 0) attachArrowNav();

  await renderRecord(record);
  return modal;
}