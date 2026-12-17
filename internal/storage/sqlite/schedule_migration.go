package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Rebuild the two v4 tables in one migration. The deferred back reference
// prevents a live schedule from ever pointing at a missing definition.
const scheduleSchema = `
CREATE UNIQUE INDEX idx_conversation_owner ON conversations(id,bot_id);
CREATE TABLE schedules_v22 (
 id TEXT PRIMARY KEY NOT NULL,
 bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
 origin_conversation_id TEXT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 state TEXT NOT NULL CHECK(state IN ('active','paused','consumed','cancelled')),
 enabled INTEGER GENERATED ALWAYS AS (state='active') STORED,
 slots INTEGER NOT NULL DEFAULT 0 CHECK(slots>=0),
 next_run_at TEXT,
 next_due_ms INTEGER,
 last_run_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 CHECK((state='active')=(next_due_ms IS NOT NULL)),
 CHECK(state='paused' OR ((state='active')=(next_run_at IS NOT NULL))),
 CHECK(origin_conversation_id IS NULL OR conversation_id IS NULL),
 FOREIGN KEY(origin_conversation_id,bot_id) REFERENCES conversations(id,bot_id) ON DELETE CASCADE,
 FOREIGN KEY(id,revision) REFERENCES schedule_definitions(schedule_id,revision) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE schedule_definitions (
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL CHECK(revision>0),
 name TEXT NOT NULL,
 cron_expr TEXT NOT NULL DEFAULT '',
 timezone TEXT NOT NULL,
 prompt TEXT NOT NULL,
 provider_id TEXT NOT NULL DEFAULT '',
 model_id TEXT NOT NULL DEFAULT '',
 missed_policy TEXT NOT NULL CHECK(missed_policy IN ('skip','run_once')),
 action TEXT NOT NULL CHECK(action IN ('legacy','local.clock','local.reminder','agent.prompt')),
 rule TEXT NOT NULL CHECK(json_valid(rule)),
 token_limit INTEGER NOT NULL DEFAULT 0 CHECK(token_limit>=0),
 require_search INTEGER NOT NULL DEFAULT 0 CHECK(require_search IN (0,1)),
 config_hash TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(schedule_id,revision),
 CHECK(action!='agent.prompt' OR (provider_id<>'' AND model_id<>'' AND token_limit>0 AND config_hash<>'')),
 CHECK(action NOT IN ('local.clock','local.reminder') OR
       (provider_id='' AND model_id='' AND token_limit=0 AND require_search=0 AND config_hash=''))
);
INSERT INTO schedules_v22(id,bot_id,conversation_id,state,next_run_at,next_due_ms,last_run_at,created_at,updated_at)
 SELECT id,bot_id,conversation_id,CASE enabled WHEN 1 THEN 'active' ELSE 'paused' END,
 next_run_at,CASE enabled WHEN 1 THEN 0 END,last_run_at,created_at,updated_at FROM schedules;
INSERT INTO schedule_definitions(schedule_id,revision,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,action,rule)
 SELECT id,1,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,'legacy','{"kind":"cron"}' FROM schedules;

CREATE TABLE schedule_occurrences_v22 (
 id TEXT PRIMARY KEY NOT NULL,
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('auto','manual','retry')),
 scheduled_for TEXT NOT NULL,
 due_ms INTEGER NOT NULL,
 coalesced INTEGER NOT NULL DEFAULT 0 CHECK(coalesced>=0),
 status TEXT NOT NULL CHECK(status IN ('pending','running','completed','blocked','failed','skipped','cancelled')),
 run_id TEXT,
 error_code TEXT,
 reason TEXT NOT NULL DEFAULT '',
 result TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 started_at TEXT,
 finished_at TEXT,
 seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)),
 FOREIGN KEY(schedule_id,revision) REFERENCES schedule_definitions(schedule_id,revision) ON DELETE CASCADE
);
INSERT INTO schedule_occurrences_v22(id,schedule_id,revision,kind,scheduled_for,due_ms,status,run_id,error_code,reason,
 created_at,updated_at,started_at,finished_at,seen)
 SELECT o.id,o.schedule_id,1,
 CASE WHEN retry.attempt_id IS NOT NULL THEN 'retry'
 WHEN r.client_request_id='retry:'||o.id THEN 'manual' ELSE 'auto' END,
 o.scheduled_for,0,o.status,o.run_id,o.error_code,o.reason,o.created_at,o.updated_at,r.started_at,
 CASE WHEN o.status NOT IN ('pending','running') THEN coalesce(r.finished_at,o.updated_at) END,o.seen
 FROM schedule_occurrences o LEFT JOIN schedule_retries retry ON retry.attempt_id=o.id LEFT JOIN runs r ON r.id=o.run_id;

CREATE TABLE schedule_receipts (
 request_id TEXT PRIMARY KEY NOT NULL,
 review_id TEXT UNIQUE,
 operation TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 occurrence_id TEXT REFERENCES schedule_occurrences(id) ON DELETE CASCADE,
 due_ms INTEGER,
 FOREIGN KEY(schedule_id,revision) REFERENCES schedule_definitions(schedule_id,revision) ON DELETE CASCADE
);
`

const finalizeSchedules = `
DROP TABLE schedule_occurrences;
DROP TABLE schedules;
ALTER TABLE schedules_v22 RENAME TO schedules;
ALTER TABLE schedule_occurrences_v22 RENAME TO schedule_occurrences;
CREATE INDEX idx_schedules_due ON schedules(next_due_ms,id) WHERE enabled=1;
CREATE INDEX idx_schedules_origin ON schedules(origin_conversation_id,created_at DESC,id DESC);
CREATE UNIQUE INDEX idx_automatic_slot ON schedule_occurrences(schedule_id,due_ms) WHERE kind='auto';
CREATE INDEX idx_schedule_occurrences_history ON schedule_occurrences(schedule_id,due_ms DESC,id DESC);
CREATE INDEX idx_schedule_open ON schedule_occurrences(schedule_id,id) WHERE status IN ('pending','running');
CREATE INDEX idx_inbox ON schedule_occurrences(seen,updated_at DESC);
ALTER TABLE conversations ADD COLUMN scheduled_occurrence_id TEXT REFERENCES schedule_occurrences(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX idx_isolated_occurrence ON conversations(scheduled_occurrence_id) WHERE scheduled_occurrence_id IS NOT NULL;
`

// Zero follows the model. v22 did not record whether a positive budget was
// typed or prefilled, so preserve every reviewed revision and its references.
const optionalScheduleBudget = `
CREATE TABLE schedule_definitions_v23 (
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL CHECK(revision>0),
 name TEXT NOT NULL,
 cron_expr TEXT NOT NULL DEFAULT '',
 timezone TEXT NOT NULL,
 prompt TEXT NOT NULL,
 provider_id TEXT NOT NULL DEFAULT '',
 model_id TEXT NOT NULL DEFAULT '',
 missed_policy TEXT NOT NULL CHECK(missed_policy IN ('skip','run_once')),
 action TEXT NOT NULL CHECK(action IN ('legacy','local.clock','local.reminder','agent.prompt')),
 rule TEXT NOT NULL CHECK(json_valid(rule)),
 token_limit INTEGER NOT NULL DEFAULT 0 CHECK(token_limit>=0),
 require_search INTEGER NOT NULL DEFAULT 0 CHECK(require_search IN (0,1)),
 config_hash TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(schedule_id,revision),
 CHECK(action!='agent.prompt' OR (provider_id<>'' AND model_id<>'' AND config_hash<>'')),
 CHECK(action NOT IN ('local.clock','local.reminder') OR
       (provider_id='' AND model_id='' AND token_limit=0 AND require_search=0 AND config_hash=''))
);
INSERT INTO schedule_definitions_v23(schedule_id,revision,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,action,rule,token_limit,require_search,config_hash)
 SELECT schedule_id,revision,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,action,rule,token_limit,require_search,config_hash
 FROM schedule_definitions;
DROP TABLE schedule_definitions;
ALTER TABLE schedule_definitions_v23 RENAME TO schedule_definitions;
`

// Keep original timestamps for display and compatibility. Round a fractional
// millisecond up at the eligibility boundary so an old row never fires early.
func dueMillis(t time.Time) int64 {
	ms := t.UnixMilli()
	if t.Nanosecond()%int(time.Millisecond) != 0 {
		ms++
	}
	return ms
}

func migrateSchedules(ctx context.Context, tx *sql.Tx) error {
	var intact bool
	if err := tx.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM schedules)=(SELECT count(*) FROM schedules_v22) AND
 (SELECT count(*) FROM schedules WHERE enabled=1)=(SELECT count(*) FROM schedules_v22 WHERE enabled=1) AND
 (SELECT count(*) FROM schedule_occurrences)=(SELECT count(*) FROM schedule_occurrences_v22)`).Scan(&intact); err != nil {
		return err
	}
	if !intact {
		return errors.New("schedule migration count mismatch")
	}
	// Parse in Go, with the exact same precision and timezone rules as live
	// writes. Page by rowid to bound memory even on large historical logs.
	for _, step := range []struct{ read, write string }{
		{`SELECT rowid,next_run_at FROM schedules_v22 WHERE rowid>? ORDER BY rowid LIMIT 256`,
			`UPDATE schedules_v22 SET next_due_ms=CASE WHEN enabled THEN ? END WHERE rowid=?`},
		{`SELECT rowid,scheduled_for FROM schedule_occurrences_v22 WHERE rowid>? ORDER BY rowid LIMIT 256`,
			`UPDATE schedule_occurrences_v22 SET due_ms=? WHERE rowid=?`},
	} {
		var cursor int64
		for {
			rows, err := tx.QueryContext(ctx, step.read, cursor)
			if err != nil {
				return err
			}
			type item struct{ row, ms int64 }
			var batch []item
			for rows.Next() {
				var value string
				if err := rows.Scan(&cursor, &value); err != nil {
					rows.Close()
					return err
				}
				dt, err := parseTime(value)
				if err != nil {
					rows.Close()
					return errors.New("invalid legacy schedule time")
				}
				batch = append(batch, item{cursor, dueMillis(dt)})
			}
			if err := rows.Err(); err != nil {
				return err
			}
			if len(batch) == 0 {
				break
			}
			for _, entry := range batch {
				if _, err := tx.ExecContext(ctx, step.write, entry.ms, entry.row); err != nil {
					return err
				}
			}
		}
	}
	_, err := tx.ExecContext(ctx, finalizeSchedules)
	return err
}
