# Language-data export

Publishes the content tables the Thafheem app downloads, as static files at
`https://thafheem.net/langdata/`.

## For the admin

1. Edit content in the database as usual.
2. When a batch of edits for a language is finished, open `content_versions`
   and add 1 to that language's `version`.
3. Within about 15 minutes the changed tables are published; users get them on
   their next app launch.

Which row to bump: `shared` for surah names, page/verse ranges, tajweed rules
and articles; `malayalam` for the Malayalam audio columns of `quranayas`;
otherwise the language you edited. Any other edit to `quranayas` (for example
the Arabic text): bump both `shared` and `malayalam`, because the Malayalam
copy holds the whole table. An edit touching two languages: bump both.

`unpublished_changes = 1` means the nightly check found edits that were never
published: bump that language's version.

## How it works

- `groups.js`: the hard-coded list of tables per language. Nothing else is
  ever read.
- `export.js`: for each language whose version changed, exports every table,
  compares a hash of the data with what was last published, and publishes
  only the tables that changed (`<table>_<version>_<checksum>.json.gz`), then
  rewrites `index.json`. Replaced files are deleted a day later.
- `run.sh`: cron wrapper. The deploy workflow installs two cron lines:
  every 15 minutes `run.sh`, and nightly `run.sh --check`.

Folders (both outside the app folder, which each deploy cleans):

- `public_html/langdata/`: the published files, `index.json` and an
  `.htaccess` the script writes.
- `~/langdata-state/`: `state.json`, the lock file and `export.log`.

The database login comes from the API's `.env`. One-time setup:
`content_versions.sql`.

## Running it by hand

```bash
bash scripts/langdata/run.sh            # publish
bash scripts/langdata/run.sh --check    # nightly check
tail -n 50 ~/langdata-state/export.log
```
