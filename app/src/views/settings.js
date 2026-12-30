/* ==========================================================================
   A&P Vocab — Settings & Backup View (#/settings)
   ---------------------------------------------------------------------------
   Theme, daily SRS limits, offline chunk download with live progress,
   JSON backup export / import (merge + replace), and a double-confirmed
   danger zone (clear wrong notes / reset all learning progress).
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as dailyPlan from '../engine/dailyPlan.js';
import { el, fmt, head, dataBanner, badge, SUBJECT_LABELS } from './shared.js';

export async function renderSettings(root, ctx) {
  root.appendChild(head('설정 · 백업', '테마, 학습 한도, 오프라인 데이터, 백업/복원을 관리합니다.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  /* --- PWA app install ------------------------------------------------------ */
  const pwaInstall = ctx.pwaInstall || null;

  const installCardBody = el('div', { class: 'card__body u-stack' });
  const installCard = el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('span', { class: 'card__title', text: '앱 설치 (안드로이드 · 아이폰 · PC)' }),
    ]),
    installCardBody,
  ]);

  function renderInstallCard() {
    installCardBody.innerHTML = '';

    /* Already running as an installed standalone app. */
    if (pwaInstall && pwaInstall.isStandalone()) {
      installCardBody.appendChild(
        el('div', { class: 'u-row' }, [badge('앱으로 설치됨', 'badge--success')])
      );
      installCardBody.appendChild(
        el('p', {
          class: 'u-muted',
          text:
            '현재 설치된 앱으로 실행 중입니다. 아래 "오프라인 PWA 데이터"에서 ' +
            '"전체 오프라인 데이터 다운로드"를 실행하면 네트워크 없이 사용할 수 있습니다.',
        })
      );
      return;
    }

    /* Browser is ready to offer its native install dialog. */
    if (pwaInstall && pwaInstall.canInstall()) {
      installCardBody.appendChild(
        el('p', {
          class: 'u-muted',
          text:
            '브라우저의 설치 안내에서 "설치"를 누르면 홈 화면·바탕화면에 ' +
            '앱 아이콘이 추가됩니다.',
        })
      );
      installCardBody.appendChild(
        el('button', {
          class: 'btn btn--primary',
          type: 'button',
          text: '📲 지금 앱 설치하기',
          onclick: async () => {
            try {
              await pwaInstall.promptInstall();
            } catch (_) {
              /* the native dialog reports its own outcome via appinstalled */
            }
          },
        })
      );
      return;
    }

    /* No prompt yet (or unsupported): manual instructions per platform. */
    installCardBody.appendChild(
      el('div', { class: 'banner banner--info u-stack' }, [
        el('div', {}, [
          el('strong', { text: 'Android Chrome' }),
          el('div', {
            class: 'u-subtle',
            text: '우상단 ⋮ 메뉴 → 앱 설치 (또는 "홈 화면에 추가")',
          }),
        ]),
        el('div', {}, [
          el('strong', { text: 'iPhone / iPad Safari' }),
          el('div', { class: 'u-subtle', text: '공유 버튼 → "홈 화면에 추가"' }),
        ]),
        el('div', {
          class: 'u-subtle',
          text:
            '설치 후 아래 "오프라인 PWA 데이터"에서 "전체 오프라인 데이터 다운로드"를 ' +
            '한 번 실행하면 네트워크 없이 100% 학습할 수 있습니다.',
        }),
      ])
    );
  }

  renderInstallCard();

  /* beforeinstallprompt usually arrives seconds after load — refresh the card
     in place when the install state changes (self-unsubscribes once the view
     is gone, since views have no unmount hook). */
  if (pwaInstall) {
    const unsubscribe = pwaInstall.subscribe(() => {
      if (!installCard.isConnected) {
        unsubscribe();
        return;
      }
      renderInstallCard();
    });
  }

  root.appendChild(installCard);

  const settings = await store.getAllSettings().catch(() => store.DEFAULT_SETTINGS);

  /* --- Theme ----------------------------------------------------------------- */
  const themeSelect = el('select', { class: 'select', id: 'set-theme' }, [
    el('option', { value: 'system', text: '시스템 설정 따르기' }),
    el('option', { value: 'light', text: '라이트' }),
    el('option', { value: 'dark', text: '다크' }),
  ]);
  themeSelect.value = settings.theme || 'system';
  themeSelect.addEventListener('change', async () => {
    try {
      await store.setSetting('theme', themeSelect.value);
    } catch (_) {
      /* storage may be unavailable */
    }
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

  /* --- Daily Study Plan (v2) -------------------------------------------------- */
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

  const planModeSelect = el('select', { class: 'select', id: 'set-plan-mode' }, [
    el('option', { value: 'shuffle', text: '전체 셔플 (랜덤)' }),
    el('option', { value: 'section', text: '과목 / ATA 챕터 순서' }),
  ]);
  planModeSelect.value = settings.flashcardPlanMode === 'section' ? 'section' : 'shuffle';

  const subjectSelect = el('select', { class: 'select', id: 'set-plan-subject' }, [
    el('option', { value: 'ALL', text: '전체 과목' }),
    ...['General', 'Airframe', 'Powerplant'].map((id) =>
      el('option', { value: id, text: `${SUBJECT_LABELS[id] || id} (${id})` })
    ),
  ]);
  subjectSelect.value = settings.flashcardPlanSubject || 'ALL';

  const taxonomyChapters = loader.getTaxonomy().chapters || [];
  const ataChapterOptions = taxonomyChapters.length
    ? taxonomyChapters.map((c) => ({
        value: c.code,
        label: `${c.code} ${c.nameKo || c.nameEn || ''}`.trim(),
      }))
    : Array.from({ length: 17 }, (_, i) => {
        const code = `ATA ${String(i * 5).padStart(2, '0')}`;
        return { value: code, label: code };
      });
  const ataSelect = el('select', { class: 'select', id: 'set-plan-ata' }, [
    el('option', { value: 'ALL', text: '전체 챕터' }),
    ...ataChapterOptions.map((c) => el('option', { value: c.value, text: c.label })),
  ]);
  ataSelect.value = settings.flashcardPlanAta || 'ALL';

  const sectionFields = el('div', { class: 'u-stack plan-section-fields' }, [
    el('div', { class: 'field' }, [el('label', { for: 'set-plan-subject', text: '과목' }), subjectSelect]),
    el('div', { class: 'field' }, [el('label', { for: 'set-plan-ata', text: 'ATA 챕터' }), ataSelect]),
    el('p', {
      class: 'u-subtle plan-section-hint',
      text:
        '선택한 챕터의 남은 단어가 하루 목표보다 적으면 다른 챕터를 섞지 않고 ' +
        '해당 챕터 분량으로 깔끔하게 오늘 학습을 마칩니다.',
    }),
  ]);
  const syncSectionFields = () => {
    sectionFields.classList.toggle('u-hidden', planModeSelect.value !== 'section');
  };
  planModeSelect.addEventListener('change', syncSectionFields);
  syncSectionFields();

  /** Quick preset chips (20/30/50/100 …) that fill a number input. */
  function presetChips(input, values) {
    const sync = () => {
      for (const chip of row.querySelectorAll('.preset-chip')) {
        chip.classList.toggle('is-active', chip.dataset.value === String(input.value));
      }
    };
    const row = el('div', { class: 'preset-chips' }, values.map((value) => {
      const chip = el('button', {
        class: 'preset-chip',
        type: 'button',
        dataset: { value: String(value) },
        text: String(value),
        onclick: () => {
          input.value = String(value);
          sync();
        },
      });
      return chip;
    }));
    input.addEventListener('input', sync);
    input.addEventListener('change', sync);
    sync();
    return row;
  }

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '일일 학습 플랜 설정' }),
        el('span', { class: 'u-subtle', text: 'Day별 플래시카드 · SRS 큐에 반영됩니다' }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('div', { class: 'field' }, [
          el('label', { for: 'set-new-limit', text: '하루 새 단어 (플래시카드 · SRS 신규)' }),
          newLimit,
          presetChips(newLimit, [10, 20, 30, 50, 100]),
        ]),
        el('div', { class: 'field' }, [
          el('label', { for: 'set-review-limit', text: '하루 복습 카드 (SRS 복습 한도)' }),
          reviewLimit,
          presetChips(reviewLimit, [10, 20, 30, 50, 100]),
        ]),
        el('div', { class: 'field' }, [
          el('label', { for: 'set-plan-mode', text: '플래시카드 출제 방식' }),
          planModeSelect,
        ]),
        sectionFields,
        el('div', { class: 'u-row' }, [
          el('button', {
            class: 'btn btn--primary',
            type: 'button',
            id: 'set-plan-save',
            text: '저장',
            onclick: async () => {
              try {
                const nextSettings = {
                  dailyNewLimit: Math.max(0, parseInt(newLimit.value, 10) || 0),
                  dailyReviewLimit: Math.max(0, parseInt(reviewLimit.value, 10) || 0),
                  flashcardPlanMode: planModeSelect.value === 'section' ? 'section' : 'shuffle',
                  flashcardPlanSubject: subjectSelect.value || 'ALL',
                  flashcardPlanAta: ataSelect.value || 'ALL',
                };
                await store.setSettings(nextSettings);

                /* Apply the change to TODAY's study day immediately so Home /
                   Flashcards / SRS / the drawer summary reflect the new goal
                   right away (even mid-day) — past days are never touched. */
                let message = '일일 학습 플랜 설정을 저장했습니다.';
                try {
                  if (loader.isAvailable()) {
                    const allDays = await store.getAllStudyDays();
                    const todayDay = allDays.find((day) => day && day.date === store.todayKey());
                    if (todayDay) {
                      const updated = dailyPlan.applySettingsToTodayPlan(
                        todayDay,
                        allDays,
                        loader.getIndexEntries(),
                        await store.getAllSrs(),
                        nextSettings
                      );
                      await store.saveStudyDay(updated);
                      message =
                        `일일 학습 플랜 저장 완료 · 오늘(Day ${updated.dayNumber}) ` +
                        `목표가 ${updated.flashcardWordIds.length}단어로 바로 반영되었습니다.`;
                    }
                  }
                } catch (planErr) {
                  /* Settings are already saved — a plan-refresh failure must
                     never block the save confirmation. */
                  console.warn('[settings] 오늘 플랜 반영 실패:', planErr);
                }

                ctx.toast(message, 'success');
                /* Sidebar badge + drawer "Day N · x/y" summary refresh now. */
                if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();
                if (typeof ctx.refreshDrawerSummary === 'function') ctx.refreshDrawerSummary();
              } catch (err) {
                ctx.toast(`저장 실패: ${err.message}`, 'danger');
              }
            },
          }),
          el('button', {
            class: 'btn btn--ghost',
            type: 'button',
            id: 'set-plan-regenerate',
            text: '오늘 플랜 새로 만들기',
            onclick: async () => {
              try {
                const todayDate = store.todayKey();
                const day = await store.getStudyDayByDate(todayDate);
                if (!day) {
                  ctx.toast('아직 오늘 플랜이 없습니다 — 플래시카드를 열면 새로 만들어집니다.', 'info');
                  return;
                }
                const started = (day.viewedWordIds || []).length > 0;
                if (
                  started &&
                  !window.confirm(
                    '오늘 학습 진행 기록(본 단어·복습 기록)이 삭제되고 새 플랜이 생성됩니다. 계속할까요?'
                  )
                ) {
                  return;
                }
                await store.deleteStudyDay(day.dayNumber);
                ctx.toast('오늘 플랜을 삭제했습니다 — 플래시카드에서 새 플랜이 생성됩니다.', 'success');
              } catch (err) {
                ctx.toast(`삭제 실패: ${err.message}`, 'danger');
              }
            },
          }),
        ]),
      ]),
    ])
  );

  /* --- Offline PWA cache ---------------------------------------------------------- */
  const offlineBadge = el('span', { class: 'badge badge--outline', text: '확인 중' });
  const offlineBar = el('div', { class: 'progress__bar' });
  const offlineStatus = el('div', { class: 'u-subtle', text: '' });
  const downloadBtn = el('button', {
    class: 'btn btn--amber',
    type: 'button',
    text: '전체 오프라인 데이터 다운로드',
  });
  const clearCacheBtn = el('button', {
    class: 'btn btn--ghost',
    type: 'button',
    text: '청크 캐시 지우기',
  });

  const offlineCard = el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('span', { class: 'card__title', text: '오프라인 PWA 데이터' }),
      offlineBadge,
    ]),
    el('div', { class: 'card__body u-stack' }, [
      el('p', {
        class: 'u-muted',
        text: '모든 단어 청크를 기기에 저장하면 네트워크 없이 100% 학습할 수 있습니다.',
      }),
      el('div', { class: 'progress' }, [offlineBar]),
      offlineStatus,
      el('div', { class: 'u-row' }, [downloadBtn, clearCacheBtn]),
    ]),
  ]);
  root.appendChild(offlineCard);

  async function refreshOffline() {
    try {
      const status = await loader.getOfflineStatus();
      offlineBadge.textContent = `${fmt(status.cachedCount)} / ${fmt(status.total)} 청크`;
      offlineBadge.className = `badge ${
        status.total > 0 && status.cachedCount === status.total ? 'badge--success' : 'badge--outline'
      }`;
      offlineBar.style.width = `${status.percent}%`;
      offlineStatus.textContent =
        status.total === 0
          ? '다운로드할 청크 목록이 없습니다.'
          : `저장됨 ${fmt(status.cachedCount)}개 · 미저장 ${fmt(status.missingCount)}개 (${status.percent}%)`;
      downloadBtn.disabled = status.total === 0;
    } catch (err) {
      offlineStatus.textContent = err.message;
    }
  }

  downloadBtn.addEventListener('click', async () => {
    downloadBtn.disabled = true;
    downloadBtn.textContent = '다운로드 중…';
    try {
      await loader.downloadAllChunksForOffline((p) => {
        if (p.percent !== undefined) offlineBar.style.width = `${p.percent}%`;
        if (p.state === 'progress') {
          offlineStatus.textContent = `${fmt(p.loaded)} / ${fmt(p.total)} 청크 (${p.percent}%)`;
        }
      });
      ctx.toast('모든 청크를 저장했습니다. 오프라인 학습 가능!', 'success');
    } catch (err) {
      ctx.toast(`다운로드 실패: ${err.message}`, 'danger');
    } finally {
      downloadBtn.disabled = false;
      downloadBtn.textContent = '전체 오프라인 데이터 다운로드';
      await refreshOffline();
    }
  });

  clearCacheBtn.addEventListener('click', async () => {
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

  /* --- JSON backup & restore -------------------------------------------------------- */
  const fileInput = el('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'u-hidden',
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
        `복원 완료 — SRS ${fmt(summary.imported.srs)}건, 북마크 ${fmt(summary.imported.bookmarks)}건, 오답 ${fmt(summary.imported.wrongNotes)}건, 일별 ${fmt(summary.imported.dailyStats)}건, 학습 플랜 ${fmt(summary.imported.studyDays)}일`,
        'success',
        5000
      );
      ctx.router.rerender();
    } catch (err) {
      ctx.toast(`복원 실패: ${err.message}`, 'danger', 6000);
    } finally {
      fileInput.value = '';
    }
  });

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: 'JSON 백업 · 복원' }),
        badge('JSON', 'badge--outline'),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('p', {
          class: 'u-muted',
          text:
            '모든 학습 기록(SRS, 북마크, 오답, 일별 기록, 설정)을 JSON 파일로 내보내고 다시 가져올 수 있습니다.',
        }),
        el('div', { class: 'u-row' }, [
          el('button', {
            class: 'btn btn--primary',
            type: 'button',
            text: '학습 기록 JSON 백업 다운로드',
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
            text: 'JSON 백업 복원',
            onclick: () => fileInput.click(),
          }),
          fileInput,
        ]),
        el('div', { class: 'u-row' }, [
          el('label', { class: 'switch' }, [modeMerge, el('span', { text: '병합 (최신 기록 유지)' })]),
          el('label', { class: 'switch' }, [modeReplace, el('span', { text: '덮어쓰기 (전체 교체)' })]),
        ]),
        replaceWarning,
      ]),
    ])
  );

  /* --- Danger zone ------------------------------------------------------------------- */
  const clearWrongBtn = el('button', {
    class: 'btn btn--danger btn--sm',
    type: 'button',
    text: '오답 노트 비우기',
  });
  clearWrongBtn.addEventListener('click', async () => {
    if (!window.confirm('오답 노트의 모든 단어를 삭제할까요?')) return;
    if (!window.confirm('정말 삭제하시겠습니까? 되돌릴 수 없습니다.')) return;
    try {
      await store.clear(store.STORE.WRONG_NOTES);
      ctx.toast('오답 노트를 비웠습니다.', 'success');
      if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();
    } catch (err) {
      ctx.toast(`삭제 실패: ${err.message}`, 'danger');
    }
  });

  const resetBtn = el('button', {
    class: 'btn btn--danger',
    type: 'button',
    text: '학습 기록 전체 초기화',
  });
  resetBtn.addEventListener('click', async () => {
    if (!window.confirm('SRS·북마크·오답·일별 기록·설정을 모두 삭제합니다. 계속할까요?')) return;
    if (!window.confirm('마지막 확인입니다. 모든 학습 기록이 삭제됩니다. 진행할까요?')) return;
    try {
      await store.resetAll({ keepChunks: true });
      ctx.toast('학습 기록을 초기화했습니다.', 'success');
      if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();
      ctx.router.rerender();
    } catch (err) {
      ctx.toast(`초기화 실패: ${err.message}`, 'danger');
    }
  });

  root.appendChild(
    el('div', { class: 'card card--danger-zone' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '위험 구역' }),
        badge('주의', 'badge--danger'),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('p', {
          class: 'u-muted',
          text: '삭제한 데이터는 복구할 수 없습니다. 필요한 백업이 있다면 먼저 내려받하세요.',
        }),
        el('div', { class: 'u-row' }, [clearWrongBtn, resetBtn]),
      ]),
    ])
  );

  /* --- Database info ------------------------------------------------------------------ */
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
              el('dt', { text: '학습 일차 (Day)' }),
              el('dd', { text: fmt(dbInfo.stores.studyDays) }),
              el('dt', { text: '캐시된 청크' }),
              el('dd', { text: fmt(dbInfo.stores.chunks) }),
            ])
          : el('div', { class: 'banner banner--danger', text: 'IndexedDB 를 사용할 수 없습니다.' }),
      ]),
    ])
  );

  /* --- About ----------------------------------------------------------------------------- */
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
}