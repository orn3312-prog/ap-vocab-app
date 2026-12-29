/* ==========================================================================
   A&P Vocab — Quiz Engine (pure)
   ---------------------------------------------------------------------------
   Modes
     en-to-ko    영단어(과목/ATA 표시)  →  우리말 뜻 선택
     ko-to-en    우리말 뜻              →  영단어 선택
     def-to-term FAA 영어 정의          →  영단어 선택 (전체 레코드 필요)
     acronym     약어                   →  영문 전체표현(expansion) 선택

   Distractors are chosen from the same subject / ATA chapter / type first so
   the quiz feels like a real exam paper, and never duplicate the correct
   answer or an identical option text.
   ========================================================================== */

export const QUIZ_MODES = Object.freeze({
  EN_TO_KO: 'en-to-ko',
  KO_TO_EN: 'ko-to-en',
  DEF_TO_TERM: 'def-to-term',
  ACRONYM: 'acronym',
});

export const MODE_LIST = Object.freeze([
  QUIZ_MODES.EN_TO_KO,
  QUIZ_MODES.KO_TO_EN,
  QUIZ_MODES.DEF_TO_TERM,
  QUIZ_MODES.ACRONYM,
]);

export const MODE_LABELS = Object.freeze({
  'en-to-ko': { ko: '영단어 → 우리말', en: 'English → Korean', prompt: 'English' },
  'ko-to-en': { ko: '우리말 → 영단어', en: 'Korean → English', prompt: '한국어' },
  'def-to-term': { ko: '영어 정의 → 영단어', en: 'Definition → Term', prompt: 'FAA Definition' },
  acronym: { ko: '약어 → 전체표현', en: 'Acronym → Expansion', prompt: '약어' },
});

export const OPTION_COUNT = 4;

/* --------------------------------------------------------------------------
   Deterministic randomness
   -------------------------------------------------------------------------- */

/** Small, fast, seedable PRNG (mulberry32). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle driven by the supplied RNG (does not mutate input). */
export function shuffle(list, rng = Math.random) {
  const out = Array.isArray(list) ? list.slice() : [];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/* --------------------------------------------------------------------------
   Entry helpers
   -------------------------------------------------------------------------- */

const subjectsOf = (entry) => (Array.isArray(entry?.s) ? entry.s : []).map(String);

function entryMatches(entry, filters) {
  if (filters.subject && filters.subject !== 'ALL') {
    if (!subjectsOf(entry).includes(filters.subject)) return false;
  }
  if (filters.ataChapter && filters.ataChapter !== 'ALL') {
    if ((entry.a || '') !== filters.ataChapter) return false;
  }
  if (filters.tier && filters.tier !== 'ALL') {
    if ((entry.r || '') !== filters.tier) return false;
  }
  return true;
}

/** Entries eligible to be the *stem* of a question in the given mode. */
function eligibleStems(entries, mode, filters) {
  return entries.filter((entry) => {
    if (!entry || !entry.i || !entry.t) return false;
    if (!entryMatches(entry, filters)) return false;
    switch (mode) {
      case QUIZ_MODES.EN_TO_KO:
        return Boolean(entry.k);
      case QUIZ_MODES.KO_TO_EN:
        return Boolean(entry.k);
      case QUIZ_MODES.DEF_TO_TERM:
        return true; // definitions are verified after the full records load
      case QUIZ_MODES.ACRONYM:
        return entry.y === 'acronym' && Boolean(entry.x);
      default:
        return false;
    }
  });
}

/** Entries usable as distractors for `mode` (they need a usable answer text). */
function eligibleDistractorPool(entries, mode, filters) {
  return entries.filter((entry) => {
    if (!entry || !entry.i || !entry.t) return false;
    switch (mode) {
      case QUIZ_MODES.EN_TO_KO:
      case QUIZ_MODES.KO_TO_EN:
        return Boolean(entry.k) && entryMatches(entry, filters);
      case QUIZ_MODES.DEF_TO_TERM:
        return entryMatches(entry, filters);
      case QUIZ_MODES.ACRONYM:
        return entry.y === 'acronym' && Boolean(entry.x);
      default:
        return false;
    }
  });
}

/** The text a distractor must not collide with. */
function answerTextOf(entry, mode) {
  switch (mode) {
    case QUIZ_MODES.EN_TO_KO:
      return String(entry.k || '').trim().toLowerCase();
    case QUIZ_MODES.KO_TO_EN:
    case QUIZ_MODES.DEF_TO_TERM:
      return String(entry.t || '').trim().toLowerCase();
    case QUIZ_MODES.ACRONYM:
      return String(entry.x || '').trim().toLowerCase();
    default:
      return '';
  }
}

/** How closely a distractor matches the correct card's context (higher = better). */
function affinity(correct, candidate, mode) {
  let score = 0;
  const correctSubjects = new Set(subjectsOf(correct));
  const candidateSubjects = subjectsOf(candidate);

  const sharedSubject = candidateSubjects.some((s) => correctSubjects.has(s));
  if (sharedSubject) score += 4;
  if (correct.a && candidate.a === correct.a) score += 3;
  if (correct.y && candidate.y === correct.y) score += 2;
  if (correct.r && candidate.r === correct.r) score += 1;

  // Acronym quizzes are much more convincing with other acronyms.
  if (mode === QUIZ_MODES.ACRONYM && candidate.y === 'acronym') score += 2;
  // Never offer a term whose visible text is trivially similar.
  if (String(candidate.t || '').toLowerCase() === String(correct.t || '').toLowerCase()) {
    score -= 10;
  }
  return score;
}

/**
 * Picks `count` distractors around the correct card, preferring the same
 * subject / ATA chapter / type and never reusing the answer text.
 */
export function pickDistractors(pool, correct, mode, count = OPTION_COUNT - 1, rng = Math.random) {
  const answerText = answerTextOf(correct, mode);
  const used = new Set([answerText]);
  const scored = [];

  for (const candidate of pool) {
    if (!candidate || candidate.i === correct.i) continue;
    const text = answerTextOf(candidate, mode);
    if (!text || used.has(text)) continue;
    scored.push({ candidate, text, weight: affinity(correct, candidate, mode) });
    used.add(text);
  }

  // Bucket by affinity so we always try the closest matches first.
  scored.sort((a, b) => b.weight - a.weight);
  const buckets = new Map();
  for (const item of scored) {
    const list = buckets.get(item.weight);
    if (list) list.push(item);
    else buckets.set(item.weight, [item]);
  }
  const weights = shuffle([...buckets.keys()], rng).sort((a, b) => b - a);

  const picked = [];
  for (const weight of weights) {
    if (picked.length >= count) break;
    const list = shuffle(buckets.get(weight), rng);
    for (const item of list) {
      if (picked.length >= count) break;
      picked.push(item);
    }
  }

  // Top up with anything left so short pools still fill the quiz.
  if (picked.length < count) {
    for (const item of scored) {
      if (picked.length >= count) break;
      if (!picked.includes(item)) picked.push(item);
    }
  }

  return picked.map((p) => p.candidate);
}

/* --------------------------------------------------------------------------
   Question building
   -------------------------------------------------------------------------- */

function buildPrompt(entry, mode, extra = {}) {
  switch (mode) {
    case QUIZ_MODES.EN_TO_KO:
      return {
        kind: 'term',
        label: MODE_LABELS[mode].prompt,
        primary: entry.t,
        secondary: [
          ...(Array.isArray(entry.s) ? entry.s : []),
          entry.a,
          entry.y === 'acronym' && entry.x ? entry.x : null,
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case QUIZ_MODES.KO_TO_EN:
      return {
        kind: 'meaning',
        label: MODE_LABELS[mode].prompt,
        primary: entry.k,
        secondary: [entry.a, entry.r].filter(Boolean).join(' · '),
      };
    case QUIZ_MODES.DEF_TO_TERM:
      return {
        kind: 'definition',
        label: MODE_LABELS[mode].prompt,
        primary: extra.definition || entry.p || '',
        secondary: [entry.a, entry.r].filter(Boolean).join(' · '),
      };
    case QUIZ_MODES.ACRONYM:
      return {
        kind: 'acronym',
        label: MODE_LABELS[mode].prompt,
        primary: entry.t,
        secondary: [entry.a, ...(Array.isArray(entry.s) ? entry.s : [])]
          .filter(Boolean)
          .join(' · '),
      };
    default:
      return { kind: 'unknown', label: '', primary: '', secondary: '' };
  }
}

function optionText(entry, mode) {
  switch (mode) {
    case QUIZ_MODES.EN_TO_KO:
      return entry.k;
    case QUIZ_MODES.KO_TO_EN:
    case QUIZ_MODES.DEF_TO_TERM:
      return entry.t;
    case QUIZ_MODES.ACRONYM:
      return entry.x;
    default:
      return '';
  }
}

function optionSub(entry, mode) {
  if (mode === QUIZ_MODES.EN_TO_KO) {
    return [entry.a, ...(Array.isArray(entry.s) ? entry.s : [])].filter(Boolean).join(' · ');
  }
  if (mode === QUIZ_MODES.KO_TO_EN || mode === QUIZ_MODES.DEF_TO_TERM) {
    return [entry.y === 'acronym' && entry.x ? entry.x : null, entry.a]
      .filter(Boolean)
      .join(' · ');
  }
  if (mode === QUIZ_MODES.ACRONYM) {
    return [entry.a, entry.k].filter(Boolean).join(' · ');
  }
  return '';
}

/**
 * Builds a quiz session.
 *
 * @param {object} options
 * @param {Array<object>} options.indexEntries compact index rows
 * @param {'en-to-ko'|'ko-to-en'|'def-to-term'|'acronym'} [options.mode]
 * @param {number} [options.count=10]
 * @param {'ALL'|string} [options.subject]
 * @param {'ALL'|string} [options.ataChapter]
 * @param {'ALL'|string} [options.tier]
 * @param {Set<string>|string[]} [options.excludeIds] words to skip
 * @param {Map<string,object>} [options.srsMap] used by `preferDue`
 * @param {boolean} [options.preferDue=false] put due cards at the front
 * @param {(ids:string[])=>Promise<Array<object>>} [options.loadWords]
 *        required for `def-to-term`; resolves full records by id
 * @param {number} [options.seed] deterministic RNG seed
 * @param {Function} [options.rng] custom RNG (overrides seed)
 * @returns {Promise<object>} quiz session
 */
export async function generateQuiz(options = {}) {
  const mode = options.mode || QUIZ_MODES.EN_TO_KO;
  if (!MODE_LIST.includes(mode)) {
    throw new Error(`generateQuiz: 모르는 모드 ${mode}`);
  }

  const entries = Array.isArray(options.indexEntries) ? options.indexEntries : [];
  const count = Math.max(1, Math.trunc(Number(options.count ?? 10)) || 10);
  const rng =
    typeof options.rng === 'function'
      ? options.rng
      : mulberry32(Number.isFinite(+options.seed) ? +options.seed : Date.now());

  const filters = {
    subject: options.subject || 'ALL',
    ataChapter: options.ataChapter || 'ALL',
    tier: options.tier || 'ALL',
  };
  const excludeIds =
    options.excludeIds instanceof Set
      ? options.excludeIds
      : new Set(Array.isArray(options.excludeIds) ? options.excludeIds : []);

  let pool = eligibleDistractorPool(entries, mode, filters).filter(
    (e) => !excludeIds.has(String(e.i))
  );
  const stems = eligibleStems(entries, mode, filters).filter(
    (e) => !excludeIds.has(String(e.i))
  );

  if (stems.length === 0) {
    return emptySession(mode, options, '문제를 만들 수 있는 단어가 없습니다.');
  }

  /* Optionally put due cards first, then shuffle. -------------------------- */
  const srsMap = options.srsMap instanceof Map ? options.srsMap : null;
  let ordered = shuffle(stems, rng);
  if (options.preferDue && srsMap) {
    const nowMs = Date.now();
    const isDueCard = (entry) => {
      const rec = srsMap.get(String(entry.i));
      return Boolean(
        rec && rec.state && rec.state !== 'new' && rec.dueDate && Date.parse(rec.dueDate) <= nowMs
      );
    };
    ordered = [...ordered.filter(isDueCard), ...ordered.filter((e) => !isDueCard(e))];
  }

  /* def-to-term needs the FAA definition from the full record. ------------- */
  let definitionById = new Map();
  if (mode === QUIZ_MODES.DEF_TO_TERM) {
    if (typeof options.loadWords !== 'function') {
      throw new Error('def-to-term 모드에는 loadWords(ids) 함수가 필요합니다.');
    }
    // Only resolve the batch we might actually use, not all 10,000 words.
    const batch = ordered.slice(0, Math.min(ordered.length, count + 12));
    const wanted = batch.map((e) => String(e.i));
    const records = await options.loadWords(wanted);
    for (const record of records || []) {
      if (record && record.id) {
        definitionById.set(String(record.id), record);
      }
    }
    ordered = batch.filter((e) => {
      const record = definitionById.get(String(e.i));
      return Boolean(record && (record.enDefinition || record.definition));
    });
  }

  const maxDistractors = Math.max(0, pool.length - 1);
  if (maxDistractors < 1) {
    return emptySession(mode, options, '보기를 채울 후보 단어가 없습니다.');
  }
  const targetDistractors = Math.min(OPTION_COUNT - 1, maxDistractors);

  const wanted = Math.min(count, ordered.length);
  const questions = [];
  const usedStemIds = new Set();

  for (const stem of ordered) {
    if (questions.length >= wanted) break;
    if (usedStemIds.has(String(stem.i))) continue;
    usedStemIds.add(String(stem.i));

    const distractors = pickDistractors(pool, stem, mode, targetDistractors, rng);
    if (distractors.length < targetDistractors) continue; // not enough distinct options

    const record = definitionById.get(String(stem.i));
    const optionsList = shuffle(
      [
        {
          id: String(stem.i),
          wordId: String(stem.i),
          text: optionText(stem, mode),
          sub: optionSub(stem, mode),
          correct: true,
        },
        ...distractors.map((d) => ({
          id: String(d.i),
          wordId: String(d.i),
          text: optionText(d, mode),
          sub: optionSub(d, mode),
          correct: false,
        })),
      ],
      rng
    );

    questions.push({
      index: questions.length,
      id: String(stem.i),
      wordId: String(stem.i),
      mode,
      prompt: buildPrompt(stem, mode, {
        definition: record ? record.enDefinition || record.definition : '',
      }),
      options: optionsList,
      answerIndex: optionsList.findIndex((o) => o.correct),
      meta: {
        term: stem.t,
        expansion: stem.x || null,
        koMeaning: stem.k || null,
        subjects: subjectsOf(stem),
        ataChapter: stem.a || null,
        type: stem.y || null,
        tier: stem.r || null,
        definition: record ? record.enDefinition || record.definition || null : null,
      },
    });
  }

  if (questions.length === 0) {
    return emptySession(mode, options, '보기를 채울 만큼의 후보 단어가 없습니다.');
  }

  return {
    id: `quiz_${Date.now().toString(36)}_${Math.floor(rng() * 1e6).toString(36)}`,
    mode,
    createdAt: new Date().toISOString(),
    count: questions.length,
    requestedCount: count,
    filters: { ...filters },
    questions,
    answered: {},
    wrongWordIds: [],
    correctWordIds: [],
    finished: false,
    notice: null,
  };
}

function emptySession(mode, options, notice) {
  return {
    id: `quiz_${Date.now().toString(36)}_empty`,
    mode,
    createdAt: new Date().toISOString(),
    count: 0,
    requestedCount: Math.max(1, Number(options?.count ?? 10) || 10),
    filters: {
      subject: options?.subject || 'ALL',
      ataChapter: options?.ataChapter || 'ALL',
      tier: options?.tier || 'ALL',
    },
    questions: [],
    answered: {},
    wrongWordIds: [],
    correctWordIds: [],
    finished: true,
    notice,
  };
}

/* --------------------------------------------------------------------------
   Answering
   -------------------------------------------------------------------------- */

/**
 * Records an answer. Safe to call repeatedly for the same question — the
 * first answer wins.
 * @returns {{correct:boolean, correctIndex:number, chosenIndex:number, wordId:string}}
 */
export function checkAnswer(session, questionIndex, chosenIndex) {
  if (!session || !Array.isArray(session.questions)) {
    throw new Error('checkAnswer: 유효한 퀴즈 세션이 아닙니다.');
  }
  const question = session.questions[questionIndex];
  if (!question) throw new Error('checkAnswer: 없는 문제 인덱스입니다.');

  const existing = session.answered[questionIndex];
  if (existing) return { ...existing, repeated: true };

  const correctIndex = question.answerIndex;
  const chosen = Number(chosenIndex);
  const correct = chosen === correctIndex;
  const record = {
    questionIndex,
    wordId: question.wordId,
    chosenIndex: chosen,
    correctIndex,
    correct,
    answeredAt: new Date().toISOString(),
  };

  session.answered[questionIndex] = record;
  if (correct) session.correctWordIds.push(question.wordId);
  else {
    session.wrongWordIds.push(question.wordId);
    // Keep the wrong list free of duplicates.
    session.wrongWordIds = [...new Set(session.wrongWordIds)];
  }

  if (Object.keys(session.answered).length >= session.questions.length) {
    session.finished = true;
  }
  return { ...record, repeated: false };
}

/** Progress + score for the session so far. */
export function summarize(session) {
  const total = session?.questions?.length || 0;
  const answeredCount = Object.keys(session?.answered || {}).length;
  const correct = Object.values(session?.answered || {}).filter((a) => a.correct).length;
  const wrongIds = [...new Set(session?.wrongWordIds || [])];
  return {
    total,
    answered: answeredCount,
    remaining: Math.max(0, total - answeredCount),
    correct,
    incorrect: answeredCount - correct,
    accuracy: answeredCount > 0 ? Math.round((correct / answeredCount) * 100) : 0,
    wrongWordIds: wrongIds,
    correctWordIds: [...new Set(session?.correctWordIds || [])],
    finished: Boolean(session?.finished),
    mode: session?.mode || null,
    notice: session?.notice || null,
  };
}

/** Plain JSON snapshot (used by the test harness and future analytics). */
export function sessionToJSON(session) {
  return JSON.parse(
    JSON.stringify({
      id: session.id,
      mode: session.mode,
      createdAt: session.createdAt,
      count: session.count,
      questions: session.questions.map((q) => ({
        index: q.index,
        id: q.id,
        mode: q.mode,
        prompt: q.prompt,
        options: q.options.map((o) => ({ id: o.id, text: o.text, correct: o.correct })),
        answerIndex: q.answerIndex,
      })),
      answered: session.answered,
      wrongWordIds: session.wrongWordIds,
      finished: session.finished,
      notice: session.notice,
    })
  );
}