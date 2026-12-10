'use strict';

// The only tables the language-data export may ever read. Hard-coded on
// purpose: never build this from SHOW TABLES or from content_versions, so a
// stray row or a new table can never publish private data.
//
// Each group has one row in `content_versions`; the admin adds 1 to a group's
// version to publish that group's changed tables.

const GROUPS = {
  shared: [
    'articles', 'engayarange', 'malayarange', 'pagerange',
    // The shared copy leaves out the two Malayalam audio columns.
    { name: 'quranayas', table: 'quranayas', omit: ['AudioText', 'AudioIntrerptn'] },
    'suratable', 'thajweed',
  ],
  english: [
    'eng_footnotes', 'eng_translations', 'engappendix', 'enginterpretation',
    'engjesusandmuhammed_library', 'engparisamapthi', 'engparisamapthi_footnotes',
    'engpreface', 'engqurhanpadanammukavara', 'qurengtranslation', 'qwmenglish',
  ],
  malayalam: [
    'audiotranslation', 'mal_appendix', 'malinterpretation',
    'maljesusandmuhammed_library', 'malparisamapthi', 'malqurhanpadanammukavara',
    'medias', 'notes', 'preface', 'qurmaltranslation', 'qwmmalayalam',
    // The full table, including the Malayalam audio columns.
    { name: 'quranayas_full', table: 'quranayas' },
  ],
  urdu: [
    'urdu_appendix', 'urdu_footnotes', 'urdu_interpretation_audio', 'urdu_intro',
    'urdu_intro_audio', 'urdu_jesus_muhammed', 'urdu_parisamapthi',
    'urdu_parisamapthi_footnotes', 'urdu_side_menu', 'urdu_surah_names',
    'urdu_translation_audio', 'urdu_translations', 'urdu_wordmeanings',
  ],
  hindi: [
    'hindi_appendix', 'hindi_explanation', 'hindi_jesus_muhammed', 'hindi_parisamapthi',
    'hindi_quran_mukavura', 'hindi_side_menu', 'hindi_surah_intro', 'hindi_surah_names',
    'hindi_translation', 'hindi_wordmeanings',
  ],
  tamil: [
    'tamil_appendix', 'tamil_intro', 'tamil_jesus_muhammed', 'tamil_parisamapthi',
    'tamil_side_menu', 'tamil_surah_names', 'tamil_translations', 'tamil_wordsmeanings',
  ],
  bangla: [
    'bangla_appendix', 'bangla_explanations', 'bangla_intro', 'bangla_jesus_muhammed',
    'bangla_parisamapthi', 'bangla_quran_mukavura', 'bangla_side_menu',
    'bangla_surah_names', 'bangla_translations', 'bangla_wordmeanings',
  ],
};

// Tables holding personal or server-only data. Listing one in GROUPS by
// mistake stops the script before it reads anything.
const FORBIDDEN_TABLES = new Set([
  'users', 'user_lastread', 'bookmarks', 'favorites', 'feedback', 'feature_requests',
  'sync_log', 'db_versions', 'content_versions',
]);

// { group: [{ name, table, omit }] }
const EXPORTS = Object.fromEntries(
  Object.entries(GROUPS).map(([group, list]) => [
    group,
    list.map((e) => (typeof e === 'string' ? { name: e, table: e, omit: [] } : { omit: [], ...e })),
  ]),
);

for (const exports of Object.values(EXPORTS)) {
  for (const e of exports) {
    if (FORBIDDEN_TABLES.has(e.table)) {
      throw new Error(`Refusing to export forbidden table "${e.table}"`);
    }
  }
}

module.exports = { EXPORTS, FORBIDDEN_TABLES };
