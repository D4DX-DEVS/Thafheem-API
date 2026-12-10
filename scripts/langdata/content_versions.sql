-- Run once on the live database (thafheem_thafnewdb), for example in DBeaver.
-- The admin later only changes `version`: add 1 to a language's row after
-- finishing a batch of edits. MySQL fills `updated_at` by itself.
-- `unpublished_changes` is set by the nightly check (1 = data changed but the
-- version was not bumped) and cleared after the next publish.

CREATE TABLE IF NOT EXISTS content_versions (
  group_name VARCHAR(20) NOT NULL PRIMARY KEY,
  version INT NOT NULL DEFAULT 1,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  unpublished_changes TINYINT NOT NULL DEFAULT 0
);

INSERT IGNORE INTO content_versions (group_name) VALUES
  ('shared'), ('english'), ('malayalam'), ('urdu'), ('hindi'), ('tamil'), ('bangla');
