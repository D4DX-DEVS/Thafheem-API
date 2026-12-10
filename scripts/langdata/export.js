#!/usr/bin/env node
'use strict';

/**
 * Language-data export for the Thafheem mobile app.
 *
 * The admin edits content in the database, then adds 1 to a language's
 * `version` in `content_versions`. This script (run by cron every 15 minutes)
 * notices the bump, re-exports that language's tables, and publishes only the
 * tables whose data actually changed, as gzipped JSON files plus one
 * index.json the app reads.
 *
 *   node scripts/langdata/export.js           publish run
 *   node scripts/langdata/export.js --check   nightly "unpublished changes" check
 *
 * See README.md in this folder.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Transform, Writable } = require('stream');
const { pipeline } = require('stream/promises');
const mysql = require('mysql2');
const { EXPORTS } = require('./groups');

const APP_DIR = path.resolve(__dirname, '..', '..');
require('dotenv').config({ path: path.join(APP_DIR, '.env') });

// Both folders live outside the app folder: each deploy runs `git clean` there.
const PUBLIC_DIR = path.resolve(process.env.LANGDATA_PUBLIC_DIR || path.join(APP_DIR, '..', 'langdata'));
const STATE_DIR = path.resolve(process.env.LANGDATA_STATE_DIR || path.join(APP_DIR, '..', '..', 'langdata-state'));
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.json');
const STATE_PATH = path.join(STATE_DIR, 'state.json');
const LOCK_PATH = path.join(STATE_DIR, 'export.lock');

const KEEP_REPLACED_MS = 24 * 60 * 60 * 1000; // apps may still be downloading them
const KEEP_TEMP_MS = 60 * 60 * 1000; // leftovers of a killed run

// Rules for the public folder. Missing files must 404 (the site otherwise
// answers every unknown path with its home page), .gz files are served as-is,
// and hidden temp files are refused.
const HTACCESS = `# Written by Thafheem-API/scripts/langdata/export.js on every run. Do not edit.
ErrorDocument 404 default
RewriteEngine On
RewriteRule (^|/)\\. - [F,L]
<IfModule mod_mime.c>
  RemoveEncoding .gz
  AddType application/gzip .gz
  AddType application/json .json
</IfModule>
<IfModule mod_headers.c>
  <Files "index.json">
    Header set Cache-Control "public, max-age=60"
  </Files>
  <FilesMatch "\\.json\\.gz$">
    Header set Cache-Control "public, max-age=31536000, immutable"
    Header unset Content-Encoding
  </FilesMatch>
</IfModule>
`;

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

// ---------------------------------------------------------------- pure helpers

/** Hash of an export's columns and rows. Leaves out the version, so a bump
 *  with no real change gives the same hash. */
function createDataHasher(columns) {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify(columns));
  return {
    addRow(json) {
      hash.update('\n');
      hash.update(json);
    },
    digest: () => hash.digest('hex'),
  };
}

function fileNameFor(exportName, version, fileSha) {
  return `${exportName}_${version}_${fileSha.slice(0, 8)}.json.gz`;
}

/** Turns row arrays into the table file's JSON text, hashing as it goes. */
function jsonWriter(tableName, version, columns, hasher, counter) {
  const head = `{"table":${JSON.stringify(tableName)},"version":${version},` +
    `"columns":${JSON.stringify(columns)},"rows":[`;
  let first = true;
  return new Transform({
    writableObjectMode: true,
    transform(row, _encoding, done) {
      const json = JSON.stringify(row);
      hasher.addRow(json);
      counter.rows += 1;
      done(null, (first ? head : ',') + json);
      first = false;
    },
    flush(done) {
      done(null, `${first ? head : ''}]}`);
    },
  });
}

// ------------------------------------------------------------------ file state

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`${file} is unreadable: ${error.message}`);
  }
}

function writeJsonAtomic(file, value) {
  const temp = path.join(path.dirname(file), `.tmp-${path.basename(file)}-${process.pid}`);
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 1)}\n`);
  fs.renameSync(temp, file);
}

function loadIndexAndState() {
  const index = readJson(INDEX_PATH, null);
  const state = readJson(STATE_PATH, null);
  // Without a usable index there is nothing published to compare against:
  // start over and publish everything.
  if (!index || !index.tables || !state || !state.groups || !state.exports) {
    return { index: { tables: {} }, state: { groups: {}, exports: {} } };
  }
  return { index, state };
}

function unlinkQuietly(file) {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function acquireLock() {
  try {
    const fd = fs.openSync(LOCK_PATH, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const pid = Number(fs.readFileSync(LOCK_PATH, 'utf8'));
  try {
    if (pid) {
      process.kill(pid, 0);
      return false; // another run is still going
    }
  } catch (error) {
    if (error.code === 'EPERM') return false;
  }
  fs.unlinkSync(LOCK_PATH); // left by a run that was killed
  return acquireLock();
}

function prepareFolders() {
  const inside = (child, parent) => !path.relative(parent, child).startsWith('..');
  if (inside(PUBLIC_DIR, APP_DIR) || inside(STATE_DIR, APP_DIR)) {
    throw new Error('LANGDATA_PUBLIC_DIR and LANGDATA_STATE_DIR must be outside the app folder');
  }
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const htaccess = path.join(PUBLIC_DIR, '.htaccess');
  if (readText(htaccess) !== HTACCESS) fs.writeFileSync(htaccess, HTACCESS);
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Deletes replaced files after a day, and temp files of killed runs. */
function cleanUp(index) {
  const live = new Set(Object.values(index.tables).map((entry) => entry.file));
  const now = Date.now();
  for (const name of fs.readdirSync(PUBLIC_DIR)) {
    const full = path.join(PUBLIC_DIR, name);
    const age = now - fs.statSync(full).mtimeMs;
    if (name.startsWith('.tmp-')) {
      if (age > KEEP_TEMP_MS) unlinkQuietly(full);
    } else if (name.endsWith('.json.gz') && !live.has(name) && age > KEEP_REPLACED_MS) {
      unlinkQuietly(full);
      log(`deleted replaced file ${name}`);
    }
  }
}

// -------------------------------------------------------------------- database

function connect() {
  const connection = mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || process.env.MYSQL_PORT || process.env.MYSQL_TCP_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    charset: 'utf8mb4',
    decimalNumbers: true, // decimal columns -> JSON numbers
    dateStrings: true, // date columns -> strings, never shifted by time zone
    supportBigNumbers: true,
  });
  return { stream: connection, db: connection.promise() };
}

/** null when the table does not exist. */
async function readVersions(db) {
  try {
    const [rows] = await db.query('SELECT group_name, version FROM content_versions');
    return new Map(rows.map((row) => [row.group_name, Number(row.version)]));
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return null;
    throw error;
  }
}

async function hasFlagColumn(db) {
  const [rows] = await db.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'content_versions'
       AND column_name = 'unpublished_changes'`,
  );
  return rows.length > 0;
}

/** Sets the flag without touching the admin's updated_at date. */
async function setFlag(db, group, value) {
  await db.query(
    `UPDATE content_versions SET unpublished_changes = ?, updated_at = updated_at
     WHERE group_name = ? AND unpublished_changes <> ?`,
    [value, group, value],
  );
}

/** Column names in table order, and the ORDER BY that makes output stable.
 *  null when the table does not exist. */
async function describe(db, entry) {
  const [columns] = await db.query(
    `SELECT column_name AS name FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position`,
    [entry.table],
  );
  if (columns.length === 0) return null;
  const [keys] = await db.query(
    `SELECT column_name AS name FROM information_schema.key_column_usage
     WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = 'PRIMARY'
     ORDER BY ordinal_position`,
    [entry.table],
  );
  const names = columns.map((c) => c.name).filter((name) => !entry.omit.includes(name));
  // Tables without a primary key are ordered by every column.
  const order = (keys.length ? keys.map((k) => k.name) : columns.map((c) => c.name));
  return { columns: names, order };
}

/** Streams one export. With `file`, writes the gzipped table file there. */
async function runExport(stream, entry, shape, version, file) {
  const sql = `SELECT ${shape.columns.map((c) => mysql.escapeId(c)).join(', ')}
               FROM ${mysql.escapeId(entry.table)}
               ORDER BY ${shape.order.map((c) => mysql.escapeId(c)).join(', ')}`;
  const rows = stream.query({ sql, rowsAsArray: true }).stream({ highWaterMark: 256 });
  const hasher = createDataHasher(shape.columns);
  const counter = { rows: 0 };
  const writer = jsonWriter(entry.table, version, shape.columns, hasher, counter);

  if (!file) {
    const discard = new Writable({ write: (_chunk, _encoding, done) => done() });
    await pipeline(rows, writer, discard);
    return { rows: counter.rows, dataHash: hasher.digest() };
  }

  const fileHash = crypto.createHash('sha256');
  let size = 0;
  const measure = new Transform({
    transform(chunk, _encoding, done) {
      fileHash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(rows, writer, zlib.createGzip({ level: 9 }), measure, fs.createWriteStream(file, { flags: 'wx' }));
  return { rows: counter.rows, dataHash: hasher.digest(), fileSha: fileHash.digest('hex'), size };
}

// ------------------------------------------------------------------------ runs

/** Publishes one export if its data changed. Returns true when it did. */
async function publishExport(conn, entry, version, index, state) {
  const shape = await describe(conn.db, entry);
  if (!shape) {
    log(`WARNING ${entry.name}: table ${entry.table} not found, skipped`);
    return false;
  }
  const temp = path.join(PUBLIC_DIR, `.tmp-${entry.name}-${process.pid}.json.gz`);
  unlinkQuietly(temp);
  let result;
  try {
    result = await runExport(conn.stream, entry, shape, version, temp);
  } catch (error) {
    unlinkQuietly(temp);
    throw error;
  }
  const published = state.exports[entry.name];
  if (published && published.dataHash === result.dataHash && index.tables[entry.name]) {
    unlinkQuietly(temp);
    return false;
  }
  const file = fileNameFor(entry.name, version, result.fileSha);
  fs.renameSync(temp, path.join(PUBLIC_DIR, file));
  // Clean-up deletes replaced files a day after their last change, so mark
  // the moment this one was replaced.
  const previous = index.tables[entry.name]?.file;
  if (previous && previous !== file && fs.existsSync(path.join(PUBLIC_DIR, previous))) {
    const now = new Date();
    fs.utimesSync(path.join(PUBLIC_DIR, previous), now, now);
  }
  index.tables[entry.name] = {
    version, rows: result.rows, file, size: result.size, sha256: result.fileSha,
  };
  state.exports[entry.name] = { dataHash: result.dataHash };
  log(`published ${file} (${result.rows} rows, ${result.size} bytes)`);
  return true;
}

async function publish(conn) {
  const versions = await readVersions(conn.db);
  if (!versions) {
    log('content_versions table not found; nothing to do');
    return true;
  }
  const flag = await hasFlagColumn(conn.db);
  const { index, state } = loadIndexAndState();
  let allOk = true;

  for (const [group, entries] of Object.entries(EXPORTS)) {
    if (!versions.has(group)) {
      log(`WARNING no content_versions row for "${group}"`);
      continue;
    }
    const version = versions.get(group);
    if (state.groups[group] === version) continue;

    log(`${group}: version ${state.groups[group] ?? 'none'} -> ${version}`);
    let groupOk = true;
    let changed = 0;
    for (const entry of entries) {
      try {
        if (await publishExport(conn, entry, version, index, state)) changed += 1;
      } catch (error) {
        groupOk = false;
        log(`ERROR ${entry.name}: ${error.message}`);
      }
    }
    if (changed > 0) {
      index.generated_at = new Date().toISOString();
      writeJsonAtomic(INDEX_PATH, index);
    }
    if (groupOk) {
      state.groups[group] = version;
      if (flag) await setFlag(conn.db, group, 0);
    } else {
      allOk = false; // retried on the next run
    }
    writeJsonAtomic(STATE_PATH, state);
    log(`${group}: ${changed} table(s) changed${groupOk ? '' : ', some failed'}`);
  }

  cleanUp(index);
  return allOk;
}

/** Nightly: flags groups whose data changed without a version bump. */
async function check(conn) {
  const versions = await readVersions(conn.db);
  if (!versions || !(await hasFlagColumn(conn.db))) {
    log('check: content_versions or its unpublished_changes column not found; nothing to do');
    return true;
  }
  const { state } = loadIndexAndState();
  for (const [group, entries] of Object.entries(EXPORTS)) {
    // A group waiting to be published is handled by the next publish run.
    if (!versions.has(group) || state.groups[group] !== versions.get(group)) continue;
    const changedTables = [];
    for (const entry of entries) {
      const shape = await describe(conn.db, entry);
      if (!shape) continue;
      const result = await runExport(conn.stream, entry, shape, 0, null);
      if (result.dataHash !== state.exports[entry.name]?.dataHash) changedTables.push(entry.name);
    }
    await setFlag(conn.db, group, changedTables.length ? 1 : 0);
    if (changedTables.length) log(`check: ${group} has unpublished changes in ${changedTables.join(', ')}`);
  }
  return true;
}

async function main() {
  const mode = process.argv.includes('--check') ? 'check' : 'publish';
  prepareFolders();
  if (!acquireLock()) {
    log('another export is still running; skipped');
    return 0;
  }
  const conn = connect();
  try {
    const ok = mode === 'check' ? await check(conn) : await publish(conn);
    return ok ? 0 : 1;
  } catch (error) {
    log(`ERROR ${error.message}`);
    return 1;
  } finally {
    conn.stream.end();
    unlinkQuietly(LOCK_PATH);
  }
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

module.exports = { createDataHasher, fileNameFor, jsonWriter, HTACCESS };
