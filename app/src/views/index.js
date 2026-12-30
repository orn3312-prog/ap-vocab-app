/* ==========================================================================
   A&P Vocab — View Registry
   ---------------------------------------------------------------------------
   Maps route ids (router.js ROUTES) to their view renderers. main.js imports
   `views` from here instead of the Phase 1 placeholders.
   ========================================================================== */

import { renderDashboard } from './dashboard.js';
import { renderFlashcards } from './flashcards.js';
import { renderSrs } from './srs.js';
import { renderQuiz } from './quiz.js';
import { renderChapters } from './chapters.js';
import { renderSearch } from './search.js';
import { renderSettings } from './settings.js';

export const views = {
  dashboard: renderDashboard,
  flashcards: renderFlashcards,
  srs: renderSrs,
  quiz: renderQuiz,
  chapters: renderChapters,
  search: renderSearch,
  settings: renderSettings,
};

export default views;