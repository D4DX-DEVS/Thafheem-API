'use strict';

// Checks the export's pure logic. No database needed: `node scripts/langdata/export.test.js`.

const assert = require('assert');
const { Readable, Writable } = require('stream');
const { pipeline } = require('stream/promises');
const { EXPORTS, FORBIDDEN_TABLES } = require('./groups');
const { createDataHasher, fileNameFor, jsonWriter, HTACCESS } = require('./export');

async function writeTable(version, columns, rows) {
  const hasher = createDataHasher(columns);
  const counter = { rows: 0 };
  let text = '';
  await pipeline(
    Readable.from(rows),
    jsonWriter('t', version, columns, hasher, counter),
    new Writable({ write(chunk, _e, done) { text += chunk; done(); } }),
  );
  return { text, hash: hasher.digest(), rows: counter.rows };
}

(async () => {
  // 1. The allow-list: 7 groups, 71 exports from 70 tables, nothing private.
  const all = Object.values(EXPORTS).flat();
  assert.deepStrictEqual(Object.keys(EXPORTS), ['shared', 'english', 'malayalam', 'urdu', 'hindi', 'tamil', 'bangla']);
  assert.strictEqual(all.length, 71);
  assert.strictEqual(new Set(all.map((e) => e.name)).size, 71, 'export names must be unique');
  assert.strictEqual(new Set(all.map((e) => e.table)).size, 70);
  assert.ok(all.every((e) => !FORBIDDEN_TABLES.has(e.table)));
  const shared = EXPORTS.shared.find((e) => e.name === 'quranayas');
  assert.deepStrictEqual(shared.omit, ['AudioText', 'AudioIntrerptn']);
  const full = EXPORTS.malayalam.find((e) => e.name === 'quranayas_full');
  assert.strictEqual(full.table, 'quranayas');
  assert.deepStrictEqual(full.omit, []);

  // 2. Table file JSON and the data hash.
  const columns = ['id', 'text'];
  const rows = [[1, 'ബിസ്മി'], [2, null]];
  const v1 = await writeTable(1, columns, rows);
  assert.deepStrictEqual(JSON.parse(v1.text), { table: 't', version: 1, columns, rows });
  assert.ok(v1.text.includes('ബിസ്മി'), 'unicode must not be escaped');
  assert.strictEqual(v1.rows, 2);

  const v2 = await writeTable(2, columns, rows);
  assert.strictEqual(v1.hash, v2.hash, 'a version bump alone must not look like a change');

  const edited = await writeTable(1, columns, [[1, 'ബിസ്മി'], [2, 'x']]);
  assert.notStrictEqual(v1.hash, edited.hash, 'an edited row must change the hash');

  const empty = await writeTable(3, columns, []);
  assert.deepStrictEqual(JSON.parse(empty.text), { table: 't', version: 3, columns, rows: [] });

  // 3. File names and the public folder rules.
  assert.strictEqual(fileNameFor('qurmaltranslation', 8, 'a1b2c3d4e5f6'), 'qurmaltranslation_8_a1b2c3d4.json.gz');
  assert.ok(HTACCESS.includes('RewriteRule (^|/)\\. - [F,L]'));
  assert.ok(HTACCESS.includes('RemoveEncoding .gz'));

  console.log('langdata export tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
