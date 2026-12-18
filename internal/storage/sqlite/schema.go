package sqlite

import (
	"context"
	"database/sql"

	"kipivo.local/kipivo/internal/skills"
)

const (
	// CurrentSchemaVersion is the highest SQLite user_version understood by this build.
	CurrentSchemaVersion = 24
	// DefaultBotID is the stable profile-scoped ID for the default Bot.
	DefaultBotID = "bot_default"
	// DefaultBotName is the initial display name for the profile's default Bot.
	DefaultBotName = "Kipivo"
)

type migration struct {
	version            int
	disableForeignKeys bool
	sql                string
	after              func(context.Context, *sql.Tx) error
}

var defaultMigrations = []migration{
	{
		version: 1,
		sql: `
CREATE TABLE bots (
	id                TEXT PRIMARY KEY,
	revision          INTEGER NOT NULL DEFAULT 1,
	name              TEXT NOT NULL,
	instructions      TEXT NOT NULL DEFAULT '',
	default_model_ref TEXT NOT NULL DEFAULT '',
	is_default        INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
	created_at        TEXT NOT NULL,
	updated_at        TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_bots_single_default ON bots(is_default) WHERE is_default = 1;

CREATE TABLE conversations (
	id                     TEXT PRIMARY KEY,
	bot_id                 TEXT NOT NULL REFERENCES bots(id),
	title                  TEXT NOT NULL DEFAULT '',
	active_leaf_message_id TEXT,
	selection_revision     INTEGER NOT NULL DEFAULT 1,
	next_position          INTEGER NOT NULL DEFAULT 1,
	last_activity_at       TEXT NOT NULL,
	created_at             TEXT NOT NULL
);

CREATE INDEX idx_conversations_activity ON conversations(last_activity_at DESC, id DESC);

CREATE TABLE messages (
	id                     TEXT PRIMARY KEY,
	conversation_id        TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	parent_message_id      TEXT,
	role                   TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
	position               INTEGER NOT NULL,
	producing_run_id       TEXT,
	completion_state       TEXT NOT NULL CHECK (completion_state IN ('pending', 'complete', 'cancelled', 'failed', 'interrupted')),
	last_selected_child_id TEXT,
	local_edit             TEXT,
	created_at             TEXT NOT NULL,
	UNIQUE (conversation_id, id),
	FOREIGN KEY (conversation_id, parent_message_id) REFERENCES messages(conversation_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_messages_conversation_pos ON messages(conversation_id, position ASC, id ASC);

CREATE TABLE message_parts (
	message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	ordinal    INTEGER NOT NULL CHECK (ordinal >= 0),
	kind       TEXT NOT NULL,
	content    TEXT NOT NULL,
	PRIMARY KEY (message_id, ordinal)
);

CREATE TABLE providers (
	id             TEXT PRIMARY KEY,
	display_name   TEXT NOT NULL,
	endpoint       TEXT NOT NULL,
	credential_ref TEXT NOT NULL,
	created_at     TEXT NOT NULL,
	updated_at     TEXT NOT NULL
);

CREATE TABLE runs (
	id                  TEXT PRIMARY KEY,
	conversation_id     TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	input_message_id    TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	client_request_id   TEXT NOT NULL UNIQUE,
	request_fingerprint TEXT NOT NULL,
	bot_id              TEXT NOT NULL REFERENCES bots(id),
	bot_revision        INTEGER NOT NULL,
	trigger             TEXT NOT NULL CHECK (trigger IN ('interactive', 'scheduled')),
	provider_id         TEXT NOT NULL,
	model_id            TEXT NOT NULL,
	capability_revision TEXT NOT NULL DEFAULT '',
	status              TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting_approval', 'blocked', 'completed', 'failed', 'cancelled', 'interrupted')),
	error_code          TEXT,
	last_seq            INTEGER NOT NULL DEFAULT 0,
	previous_run_id     TEXT,
	created_at          TEXT NOT NULL,
	started_at          TEXT,
	finished_at         TEXT
);

CREATE UNIQUE INDEX idx_runs_one_active_per_conversation
	ON runs(conversation_id)
	WHERE status IN ('queued', 'running', 'waiting_approval');

CREATE INDEX idx_runs_input_message ON runs(input_message_id, created_at ASC, id ASC);

CREATE TABLE run_events (
	run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
	seq        INTEGER NOT NULL CHECK (seq > 0),
	kind       TEXT NOT NULL,
	payload    BLOB NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (run_id, seq)
);
`,
	},
	{
		version: 2,
		sql: `
CREATE TABLE grants (
	id              TEXT PRIMARY KEY,
	bot_id          TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
	trigger         TEXT NOT NULL CHECK (trigger IN ('interactive', 'scheduled')),
	capability      TEXT NOT NULL,
	scope           TEXT NOT NULL CHECK (scope IN ('call', 'run', 'conversation', 'bot')),
	scope_id        TEXT NOT NULL,
	argument_digest TEXT NOT NULL DEFAULT '',
	policy_version  INTEGER NOT NULL DEFAULT 1,
	consumed_at     TEXT,
	expires_at      TEXT,
	revoked_at      TEXT,
	created_at      TEXT NOT NULL
);

CREATE INDEX idx_grants_lookup ON grants(bot_id, trigger, capability);
CREATE INDEX idx_grants_scope ON grants(scope, scope_id);
`,
	},
	{
		version: 3,
		sql: `
CREATE VIRTUAL TABLE messages_fts USING fts5(
	message_id UNINDEXED,
	conversation_id UNINDEXED,
	bot_id UNINDEXED,
	content,
	tokenize = 'unicode61'
);

CREATE TRIGGER trg_message_parts_ai AFTER INSERT ON message_parts
WHEN NEW.kind = 'text'
BEGIN
	INSERT INTO messages_fts (message_id, conversation_id, bot_id, content)
	SELECT m.id, m.conversation_id, c.bot_id, NEW.content
	FROM messages m
	JOIN conversations c ON c.id = m.conversation_id
	WHERE m.id = NEW.message_id;
END;

CREATE TRIGGER trg_messages_ad AFTER DELETE ON messages
BEGIN
	DELETE FROM messages_fts WHERE message_id = OLD.id;
END;

INSERT INTO messages_fts (message_id, conversation_id, bot_id, content)
SELECT mp.message_id, m.conversation_id, c.bot_id, mp.content
FROM message_parts mp
JOIN messages m ON m.id = mp.message_id
JOIN conversations c ON c.id = m.conversation_id
WHERE mp.kind = 'text';

CREATE TABLE bot_memories (
	id         TEXT PRIMARY KEY,
	bot_id     TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
	content    TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX idx_bot_memories_bot ON bot_memories(bot_id, created_at DESC, id DESC);

CREATE TABLE attachments (
	id              TEXT PRIMARY KEY,
	bot_id          TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
	conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	name            TEXT NOT NULL,
	mime_type       TEXT NOT NULL,
	size_bytes      INTEGER NOT NULL CHECK (size_bytes >= 0),
	sha256          TEXT NOT NULL,
	storage_path    TEXT NOT NULL,
	excerpt         TEXT NOT NULL DEFAULT '',
	created_at      TEXT NOT NULL
);

CREATE INDEX idx_attachments_conversation ON attachments(conversation_id, created_at ASC, id ASC);
CREATE INDEX idx_attachments_bot ON attachments(bot_id, created_at DESC, id DESC);
`,
	},
	{
		version: 4,
		sql: `
CREATE TABLE schedules (
	id              TEXT PRIMARY KEY,
	bot_id          TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
	conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
	name            TEXT NOT NULL,
	cron_expr       TEXT NOT NULL,
	timezone        TEXT NOT NULL DEFAULT 'UTC',
	prompt          TEXT NOT NULL,
	provider_id     TEXT NOT NULL,
	model_id        TEXT NOT NULL,
	missed_policy   TEXT NOT NULL DEFAULT 'skip' CHECK (missed_policy IN ('skip', 'run_once')),
	enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	next_run_at     TEXT NOT NULL,
	last_run_at     TEXT,
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL
);

CREATE INDEX idx_schedules_due ON schedules(enabled, next_run_at ASC);

CREATE TABLE schedule_occurrences (
	id            TEXT PRIMARY KEY,
	schedule_id   TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
	scheduled_for TEXT NOT NULL,
	status        TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'blocked', 'failed', 'skipped', 'cancelled')),
	run_id        TEXT,
	error_code    TEXT,
	reason        TEXT NOT NULL DEFAULT '',
	created_at    TEXT NOT NULL,
	updated_at    TEXT NOT NULL,
	UNIQUE (schedule_id, scheduled_for)
);

CREATE INDEX idx_schedule_occurrences_history ON schedule_occurrences(schedule_id, scheduled_for DESC, id DESC);
`,
	},
	{
		version: 5,
		sql: `
CREATE TABLE pending_file_cleanups (
	id           TEXT PRIMARY KEY,
	storage_path TEXT NOT NULL UNIQUE,
	attempts     INTEGER NOT NULL DEFAULT 0,
	last_error   TEXT NOT NULL DEFAULT '',
	created_at   TEXT NOT NULL,
	updated_at   TEXT NOT NULL
);

CREATE TRIGGER trg_attachments_ad AFTER DELETE ON attachments
WHEN OLD.storage_path != ''
BEGIN
	INSERT OR IGNORE INTO pending_file_cleanups (id, storage_path, attempts, last_error, created_at, updated_at)
	VALUES ('cleanup_' || OLD.id, OLD.storage_path, 0, '', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
`,
	},
	{version: 6, sql: `
CREATE TABLE model_settings (
 provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
 model_id TEXT NOT NULL,
 context_window INTEGER NOT NULL CHECK(context_window > 0),
 max_output_tokens INTEGER NOT NULL CHECK(max_output_tokens > 0 AND max_output_tokens < context_window),
 tool_calls INTEGER NOT NULL CHECK(tool_calls IN (0,1)),
 PRIMARY KEY(provider_id,model_id)
);
CREATE TRIGGER clear_model_settings_on_endpoint_change AFTER UPDATE OF endpoint ON providers
WHEN OLD.endpoint != NEW.endpoint
BEGIN
 DELETE FROM model_settings WHERE provider_id = NEW.id;
END;
`},
	{version: 7, sql: `
CREATE TABLE conversation_drafts (
 conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
 content TEXT NOT NULL
);
CREATE TABLE schedule_retries (
 original_id TEXT PRIMARY KEY REFERENCES schedule_occurrences(id) ON DELETE CASCADE,
 attempt_id TEXT NOT NULL UNIQUE REFERENCES schedule_occurrences(id) ON DELETE CASCADE
);
`},
	{version: 8, sql: `
ALTER TABLE conversations ADD COLUMN pinned_at TEXT;
CREATE INDEX idx_conversations_pinned_activity
	ON conversations(pinned_at DESC, last_activity_at DESC, id DESC);
`},
	{version: 9, sql: `
CREATE TABLE skills(name TEXT PRIMARY KEY, version TEXT NOT NULL, meta BLOB NOT NULL, package BLOB NOT NULL);
CREATE TABLE bot_skills(
 bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 name TEXT NOT NULL REFERENCES skills(name) ON DELETE CASCADE,
 automatic INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(bot_id,name)
);
CREATE TRIGGER disable_changed_skills AFTER UPDATE OF version ON skills
WHEN OLD.version != NEW.version BEGIN DELETE FROM bot_skills WHERE name=OLD.name; END;
CREATE TABLE mcp_servers(
 id TEXT PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 label TEXT NOT NULL, endpoint TEXT NOT NULL, tools BLOB NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
 UNIQUE(bot_id,endpoint)
);
CREATE TABLE automation_settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
ALTER TABLE schedule_occurrences ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
UPDATE schedule_occurrences SET seen=1 WHERE status NOT IN ('running','pending');
CREATE INDEX idx_inbox ON schedule_occurrences(seen,updated_at DESC);
`},
	{version: 10, sql: `
CREATE TABLE plugins (
 name TEXT PRIMARY KEY, version TEXT NOT NULL, source TEXT NOT NULL, tools BLOB NOT NULL,
 UNIQUE(name,version)
);
CREATE TABLE bot_plugins (
 bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 name TEXT NOT NULL, version TEXT NOT NULL, activation TEXT NOT NULL UNIQUE,
 PRIMARY KEY(bot_id,name),
 FOREIGN KEY(name,version) REFERENCES plugins(name,version) ON DELETE CASCADE
);
CREATE TRIGGER disable_changed_plugins BEFORE UPDATE OF version ON plugins
WHEN OLD.version != NEW.version BEGIN DELETE FROM bot_plugins WHERE name=OLD.name; END;
`},
	{version: 11, sql: `
ALTER TABLE bot_skills ADD COLUMN activation TEXT NOT NULL DEFAULT '';
UPDATE bot_skills SET activation=lower(hex(randomblob(16)));
ALTER TABLE mcp_servers ADD COLUMN activation TEXT NOT NULL DEFAULT '';
UPDATE mcp_servers SET activation=lower(hex(randomblob(16)));
CREATE TRIGGER bind_default_commands AFTER INSERT ON bots BEGIN
 INSERT INTO bot_skills(bot_id,name,automatic,activation)
 SELECT NEW.id,name,0,lower(hex(randomblob(16))) FROM skills WHERE json_extract(CAST(meta AS TEXT),'$.builtin')=1;
END;
`, after: func(ctx context.Context, tx *sql.Tx) error {
		return (skills.Library{DB: tx}).SeedDefaults(ctx, skills.InitialDefaults())
	}},
	{version: 12, sql: `
ALTER TABLE providers ADD COLUMN tool_models TEXT NOT NULL DEFAULT '[]';
CREATE TRIGGER clear_tool_models AFTER UPDATE OF endpoint,credential_ref ON providers
WHEN NEW.endpoint != OLD.endpoint OR NEW.credential_ref != OLD.credential_ref BEGIN
 UPDATE providers SET tool_models='[]' WHERE id=NEW.id;
END;
CREATE TABLE search_settings (
 id INTEGER PRIMARY KEY CHECK (id=1),
 primary_engine TEXT NOT NULL,
 fallback_engine TEXT NOT NULL,
 searx_url TEXT NOT NULL,
 brave_ref TEXT NOT NULL,
 tavily_ref TEXT NOT NULL
);
-- Backfill only where the user has never made a grant (even a revoked or temporary one).
INSERT INTO grants(id,bot_id,trigger,capability,scope,scope_id,policy_version,created_at)
 SELECT 'grant_'||lower(hex(randomblob(16))),b.id,'interactive',c.cap,'bot',b.id,1,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM bots b CROSS JOIN (SELECT 'web_search' cap UNION ALL SELECT 'fetch_content') c
 WHERE NOT EXISTS (SELECT 1 FROM grants g WHERE g.bot_id=b.id AND g.trigger='interactive' AND g.capability=c.cap);
CREATE TRIGGER grant_interactive_web AFTER INSERT ON bots BEGIN
 INSERT INTO grants(id,bot_id,trigger,capability,scope,scope_id,policy_version,created_at) VALUES
 ('grant_'||lower(hex(randomblob(16))),NEW.id,'interactive','web_search','bot',NEW.id,1,NEW.created_at),
 ('grant_'||lower(hex(randomblob(16))),NEW.id,'interactive','fetch_content','bot',NEW.id,1,NEW.created_at);
END;
`, after: func(ctx context.Context, tx *sql.Tx) error {
		return (skills.Library{DB: tx}).SeedDefaults(ctx, skills.WebDefaults())
	}},
	{version: 13, sql: `
ALTER TABLE bots ADD COLUMN specialty TEXT NOT NULL DEFAULT '';
CREATE TABLE bot_partners (
 first_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 second_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 activation TEXT NOT NULL UNIQUE,
 PRIMARY KEY(first_id,second_id),
 CHECK(first_id<second_id)
);
CREATE INDEX idx_partners_second ON bot_partners(second_id);
CREATE INDEX idx_runs_conversation ON runs(conversation_id);
CREATE TABLE bot_delegations (
 parent_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 call_id TEXT NOT NULL,
 child_run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
 PRIMARY KEY(parent_run_id,call_id)
);
`},
	{version: 14, sql: `
CREATE TABLE conversation_summaries (
 conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
 end_message_id TEXT NOT NULL,
 message_count INTEGER NOT NULL CHECK(message_count>0),
 bot_revision INTEGER NOT NULL,
 provider_id TEXT NOT NULL,
 model_id TEXT NOT NULL,
 version INTEGER NOT NULL,
 fingerprint TEXT NOT NULL,
 content TEXT NOT NULL,
 FOREIGN KEY(conversation_id,end_message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE
);
CREATE TRIGGER invalidate_provider_summaries AFTER UPDATE OF endpoint,credential_ref ON providers
WHEN OLD.endpoint!=NEW.endpoint OR OLD.credential_ref!=NEW.credential_ref
BEGIN DELETE FROM conversation_summaries WHERE provider_id=OLD.id; END;
CREATE TRIGGER remove_provider_summaries AFTER DELETE ON providers
BEGIN DELETE FROM conversation_summaries WHERE provider_id=OLD.id; END;
`},
	{version: 15, sql: `
CREATE TABLE model_calls (
 id TEXT PRIMARY KEY,
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
 status TEXT NOT NULL,
 metadata BLOB NOT NULL
);
CREATE INDEX idx_model_calls_conversation ON model_calls(conversation_id);
CREATE INDEX idx_model_calls_run ON model_calls(run_id);
CREATE INDEX idx_messages_producing_run ON messages(producing_run_id);
CREATE TABLE task_plans (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 anchor TEXT NOT NULL,
 revision INTEGER NOT NULL,
 goal TEXT NOT NULL,
 steps BLOB NOT NULL,
 PRIMARY KEY(conversation_id,anchor)
);
CREATE TABLE memory_decisions (
 conversation_id TEXT NOT NULL,
 message_id TEXT PRIMARY KEY,
 FOREIGN KEY(conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE
);
`},
	{version: 16, sql: `
ALTER TABLE task_plans RENAME TO task_plans_v15;
CREATE TABLE task_plans (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 anchor TEXT NOT NULL,
 revision INTEGER NOT NULL,
 parent_anchor TEXT NOT NULL DEFAULT '',
 parent_revision INTEGER NOT NULL DEFAULT 0,
 goal TEXT NOT NULL,
 steps BLOB NOT NULL,
 PRIMARY KEY(conversation_id,anchor,revision)
);
INSERT INTO task_plans(conversation_id,anchor,revision,goal,steps)
 SELECT conversation_id,anchor,revision,goal,steps FROM task_plans_v15;
DROP TABLE task_plans_v15;
ALTER TABLE bot_memories ADD COLUMN source_message_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_memories ADD COLUMN replaces_id TEXT NOT NULL DEFAULT '';
ALTER TABLE model_settings ADD COLUMN token_counter TEXT NOT NULL DEFAULT '' CHECK(token_counter IN ('','estimate','cl100k_base','o200k_base'));
`},
	{version: 17, sql: `
CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  input_message_id TEXT NOT NULL UNIQUE,
  token_limit INTEGER NOT NULL CHECK (token_limit BETWEEN 0 AND 100000000),
  created_at TEXT NOT NULL,
  UNIQUE (id, conversation_id),
  FOREIGN KEY (conversation_id, input_message_id)
    REFERENCES messages(conversation_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_tasks_history ON tasks(conversation_id, created_at DESC, id DESC);

CREATE TABLE task_runs (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('start', 'resume')),
  plan_anchor TEXT NOT NULL,
  plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
  selection_revision INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  targets BLOB NOT NULL,
  graph BLOB,
  UNIQUE (task_id, run_id),
  UNIQUE (task_id, attempt_no),
  CHECK ((kind = 'start') = (attempt_no = 1)),
  FOREIGN KEY (task_id, conversation_id)
    REFERENCES tasks(id, conversation_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, plan_anchor, plan_revision)
    REFERENCES task_plans(conversation_id, anchor, revision)
);
CREATE INDEX idx_task_runs_plan
  ON task_runs(conversation_id, plan_anchor, plan_revision);

CREATE TABLE task_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  producer_run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  body TEXT,
  message_id TEXT UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  UNIQUE (producer_run_id, step_id),
  UNIQUE (task_id, step_id, id),
  FOREIGN KEY (task_id, producer_run_id)
    REFERENCES task_runs(task_id, run_id) ON DELETE CASCADE,
  CHECK (
    (step_id <> '' AND message_id IS NULL AND body IS NOT NULL
     AND length(CAST(body AS BLOB)) BETWEEN 1 AND 131072)
    OR (step_id = '' AND body IS NULL AND message_id IS NOT NULL)
  )
);

CREATE TABLE task_checkpoints (
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL CHECK (step_id <> ''),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 16),
  state TEXT NOT NULL CHECK (state IN (
    'pending', 'dispatched', 'succeeded', 'reused',
    'failed', 'blocked', 'cancelled', 'uncertain'
  )),
  branch_id TEXT UNIQUE,
  model_call_id TEXT UNIQUE REFERENCES model_calls(id) ON DELETE NO ACTION,
  input_hash TEXT CHECK (input_hash IS NULL OR length(input_hash) = 64),
  artifact_id TEXT,
  reserved_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  charged_tokens INTEGER NOT NULL DEFAULT 0 CHECK (charged_tokens >= 0),
  error_code TEXT,
  PRIMARY KEY (run_id, step_id),
  UNIQUE (run_id, position),
  FOREIGN KEY (task_id, run_id)
    REFERENCES task_runs(task_id, run_id) ON DELETE CASCADE,
  FOREIGN KEY (task_id, step_id, artifact_id)
    REFERENCES task_artifacts(task_id, step_id, id),
  CHECK ((state IN ('succeeded', 'reused')) = (artifact_id IS NOT NULL)),
  CHECK (state NOT IN ('succeeded', 'reused') OR input_hash IS NOT NULL),
  CHECK (state NOT IN ('dispatched', 'succeeded', 'uncertain')
         OR (model_call_id IS NOT NULL AND input_hash IS NOT NULL)),
  CHECK (state NOT IN ('pending', 'blocked', 'reused') OR model_call_id IS NULL),
  CHECK (model_call_id IS NOT NULL OR (reserved_tokens = 0 AND charged_tokens = 0))
);
CREATE INDEX idx_task_checkpoints_budget ON task_checkpoints(task_id, run_id);
CREATE INDEX idx_task_checkpoints_artifact
  ON task_checkpoints(task_id, step_id, artifact_id);
`},
	{
		version:            18,
		disableForeignKeys: true,
		sql: `
CREATE TABLE task_runs_v18 (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('start', 'resume', 'replay')),
  plan_anchor TEXT NOT NULL,
  plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
  selection_revision INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  targets BLOB NOT NULL,
  graph BLOB,
  UNIQUE (task_id, run_id),
  UNIQUE (task_id, attempt_no),
  CHECK ((kind = 'start') = (attempt_no = 1)),
  FOREIGN KEY (task_id, conversation_id)
    REFERENCES tasks(id, conversation_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, plan_anchor, plan_revision)
    REFERENCES task_plans(conversation_id, anchor, revision)
);
INSERT INTO task_runs_v18(run_id,task_id,conversation_id,attempt_no,kind,plan_anchor,plan_revision,selection_revision,policy_version,targets,graph)
SELECT run_id,task_id,conversation_id,attempt_no,kind,plan_anchor,plan_revision,selection_revision,policy_version,targets,graph FROM task_runs;
DROP TABLE task_runs;
ALTER TABLE task_runs_v18 RENAME TO task_runs;
CREATE INDEX idx_task_runs_plan
  ON task_runs(conversation_id, plan_anchor, plan_revision);
`},
	{version: 19, sql: `
CREATE INDEX idx_snapshot_event ON run_events(run_id,seq) WHERE ` + snapshotPredicate + `;
`},
	{version: 20, sql: `
CREATE INDEX idx_workspace_tasks ON tasks(rtrim(created_at,'Z') DESC,id DESC);
CREATE TABLE task_plan_restores(
 task_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 anchor TEXT NOT NULL,
 revision INTEGER NOT NULL,
 source_run_id TEXT NOT NULL,
 PRIMARY KEY(conversation_id,anchor,revision),
 FOREIGN KEY(task_id,conversation_id) REFERENCES tasks(id,conversation_id) ON DELETE CASCADE,
 FOREIGN KEY(task_id,source_run_id) REFERENCES task_runs(task_id,run_id) ON DELETE CASCADE,
 FOREIGN KEY(conversation_id,anchor,revision) REFERENCES task_plans(conversation_id,anchor,revision) ON DELETE CASCADE
);
CREATE TABLE task_step_origins(
 task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 step_id TEXT NOT NULL,
 original_id TEXT NOT NULL CHECK(step_id<>original_id),
 PRIMARY KEY(task_id,step_id)
);
CREATE VIEW task_saved_steps AS
 SELECT c.run_id,c.step_id,origin.run_id AS producer_run_id
 FROM task_checkpoints c
 JOIN task_artifacts a ON a.id=c.artifact_id AND a.step_id=c.step_id AND a.task_id=c.task_id
 JOIN task_checkpoints origin ON origin.run_id=a.producer_run_id AND origin.step_id=a.step_id
  AND origin.artifact_id=a.id AND origin.state='succeeded' AND origin.input_hash=c.input_hash
 JOIN model_calls receipt ON receipt.id=origin.model_call_id AND receipt.run_id=origin.run_id AND receipt.status='completed'
 WHERE (c.state='succeeded' AND c.run_id=origin.run_id) OR (c.state='reused' AND c.run_id<>origin.run_id);
CREATE VIEW task_step_history AS SELECT c.*,r.attempt_no,coalesce(o.original_id,c.step_id) AS origin
 FROM task_checkpoints c JOIN task_runs r ON r.run_id=c.run_id
 LEFT JOIN task_step_origins o ON o.task_id=c.task_id AND o.step_id=c.step_id;
CREATE VIEW task_unknown_calls AS SELECT c.task_id,c.model_call_id FROM task_step_history c
 WHERE c.state='uncertain' AND NOT EXISTS(
 SELECT 1 FROM task_step_history later WHERE later.task_id=c.task_id AND later.attempt_no>c.attempt_no
 AND later.origin=c.origin AND later.model_call_id IS NOT NULL);
`},
	// Zero means automatic output. Preserve every explicit limit, including
	// 4096, and retain the endpoint-change invalidation from version 6.
	{version: 21, sql: `
CREATE TABLE model_settings_v21 (
 provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
 model_id TEXT NOT NULL,
 context_window INTEGER NOT NULL CHECK(context_window > 0),
 max_output_tokens INTEGER NOT NULL CHECK(max_output_tokens >= 0 AND max_output_tokens < context_window),
 tool_calls INTEGER NOT NULL CHECK(tool_calls IN (0,1)),
 token_counter TEXT NOT NULL DEFAULT '' CHECK(token_counter IN ('','estimate','cl100k_base','o200k_base')),
 PRIMARY KEY(provider_id,model_id)
);
INSERT INTO model_settings_v21(provider_id,model_id,context_window,max_output_tokens,tool_calls,token_counter)
 SELECT provider_id,model_id,context_window,max_output_tokens,tool_calls,token_counter FROM model_settings;
DROP TRIGGER clear_model_settings_on_endpoint_change;
DROP TABLE model_settings;
ALTER TABLE model_settings_v21 RENAME TO model_settings;
CREATE TRIGGER clear_model_settings_on_endpoint_change AFTER UPDATE OF endpoint ON providers
WHEN OLD.endpoint != NEW.endpoint
BEGIN
 DELETE FROM model_settings WHERE provider_id = NEW.id;
END;
`},
	{version: 22, disableForeignKeys: true, sql: scheduleSchema, after: migrateSchedules},
	{version: 23, disableForeignKeys: true, sql: optionalScheduleBudget},
	{version: 24, sql: `
CREATE TABLE model_catalog (
 provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
 model_id TEXT NOT NULL,
 display_name TEXT NOT NULL,
 context_window INTEGER NOT NULL DEFAULT 32768 CHECK(context_window > 0),
 max_output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(max_output_tokens >= 0 AND max_output_tokens < context_window),
 tool_calls INTEGER NOT NULL DEFAULT 0 CHECK(tool_calls IN (0,1)),
 streaming INTEGER NOT NULL DEFAULT 1 CHECK(streaming IN (0,1)),
 vision INTEGER NOT NULL DEFAULT 0 CHECK(vision IN (0,1)),
 reasoning INTEGER NOT NULL DEFAULT 0 CHECK(reasoning IN (0,1)),
 structured_output INTEGER NOT NULL DEFAULT 0 CHECK(structured_output IN (0,1)),
 token_counter TEXT NOT NULL DEFAULT '',
 source TEXT NOT NULL CHECK(source IN ('remote','preset','manual')),
 fetched_at TEXT NOT NULL,
 PRIMARY KEY(provider_id,model_id)
);
CREATE INDEX idx_model_catalog_provider ON model_catalog(provider_id, display_name, model_id);
CREATE TRIGGER clear_model_catalog AFTER UPDATE OF endpoint,credential_ref ON providers
WHEN NEW.endpoint != OLD.endpoint OR NEW.credential_ref != OLD.credential_ref BEGIN
 DELETE FROM model_catalog WHERE provider_id=NEW.id;
END;
`},
}
