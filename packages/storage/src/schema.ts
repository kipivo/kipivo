import { ASSISTANT_SQL } from "./assistant/assistant.js";
import { BOT_MCP_SQL } from "./bot/bot-mcp.js";
import { BOT_AUTOMATIONS_SQL } from "./bot/bot-automations.js";
import { BOT_KNOWLEDGE_SQL } from "./bot/bot-knowledge.js";
import { BOT_STUDIO_SQL } from "./bot/bot-studio.js";
import { BOT_LIBRARY_SQL } from "./bot/bot-library.js";
import { BOT_JOBS_SQL } from "./bot/bot-jobs.js";
import { BOT_PLANS_SQL } from "./bot/bot-plans.js";
import { createHash } from "node:crypto";

export const SCHEMA_EPOCH = "canary-v1";

export const BASELINE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('git', 'directory')),
  root_path TEXT NOT NULL,
  default_branch TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  skills_json TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('local','container','remote')),
  instructions TEXT NOT NULL,
  model_profile TEXT NOT NULL,
  memory TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id),
  UNIQUE(workspace_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_scope ON projects(workspace_id,id);
CREATE TABLE IF NOT EXISTS bot_folders (
  workspace_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  project_id TEXT PRIMARY KEY,
  access TEXT NOT NULL CHECK(access IN ('read','write')),
  FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE CASCADE
);
${BOT_PLANS_SQL}
CREATE TABLE IF NOT EXISTS bot_turns (
smart_search INTEGER NOT NULL DEFAULT 0,
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_digest TEXT CHECK(request_digest IS NULL OR length(request_digest) = 64),
  attachment_digest TEXT, answered_by TEXT, auto_route INTEGER,
  initiated_by TEXT CHECK(initiated_by IN ('automation','job')),
  question TEXT NOT NULL,
  search TEXT,
  answer TEXT NOT NULL,
  project_ids_json TEXT NOT NULL,
  references_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  run_id TEXT UNIQUE REFERENCES runs(id),
  FOREIGN KEY (workspace_id, bot_id) REFERENCES bots(workspace_id, id) ON DELETE CASCADE,
  UNIQUE(bot_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_history ON bot_turns(bot_id,thread_id,seq);
${BOT_LIBRARY_SQL}
${ASSISTANT_SQL}
${BOT_STUDIO_SQL}
${BOT_JOBS_SQL}
${BOT_MCP_SQL}
${BOT_AUTOMATIONS_SQL}
${BOT_KNOWLEDGE_SQL}

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  model_profile TEXT,
  model_selection_mode TEXT CHECK (model_selection_mode IN ('auto', 'pinned', 'fallback')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace_id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL UNIQUE,
  environment TEXT CHECK(environment IN ('local','container','remote')),
  status TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('agent','worktree_only')),
  harness_state TEXT NOT NULL CHECK(harness_state IN ('idle','claimed','running','finished')),
  retry_blocked INTEGER NOT NULL DEFAULT 0,
  last_check_json TEXT,
  head_sha TEXT,
  summary TEXT,
  executor_mode TEXT NOT NULL CHECK (executor_mode IN ('api', 'cli')),
  model_profile TEXT,
  model_selection_mode TEXT CHECK (model_selection_mode IN ('auto', 'pinned', 'fallback')),
  resolved_profile_name TEXT,
  resolved_provider TEXT,
  resolved_model_id TEXT,
  parent_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  fork_from_checkpoint_id TEXT,
  base_sha TEXT,
  worktree_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_runs_workspace ON runs(workspace_id);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL,
  action_kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_approvals_workspace_status ON approvals(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_approvals_run ON approvals(run_id);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  commit_sha TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_run ON checkpoints(run_id);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_workspace ON artifacts(workspace_id);

CREATE TABLE IF NOT EXISTS pty_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  owner TEXT NOT NULL CHECK (owner IN ('agent', 'human')),
  cols INTEGER NOT NULL,
  rows INTEGER NOT NULL,
  cwd TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pty_workspace ON pty_sessions(workspace_id);

CREATE TABLE IF NOT EXISTS command_receipts (
  command_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  command_type TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_device_nonce ON command_receipts(device_id, nonce);

CREATE TABLE IF NOT EXISTS workspace_seq_counters (
  workspace_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS workspace_events (
  event_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  workspace_seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE(workspace_id, workspace_seq)
);
CREATE INDEX IF NOT EXISTS idx_workspace_events_cursor ON workspace_events(workspace_id, workspace_seq);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'acked', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, id);

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  workspace_id UNINDEXED,
  title,
  body
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('outcome', 'ongoing')),
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'completed', 'archived')),
  domain TEXT,
  description TEXT,
  rules_json TEXT NOT NULL DEFAULT '[]',
  done_when_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_goals_workspace ON goals(workspace_id, state);

CREATE TABLE IF NOT EXISTS goal_tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  worker TEXT NOT NULL CHECK (worker IN ('human', 'agent')),
  state TEXT NOT NULL CHECK (state IN ('open', 'in_progress', 'awaiting_confirmation', 'done', 'cancelled')),
  title TEXT NOT NULL,
  description TEXT,
  done_when_json TEXT NOT NULL DEFAULT '[]',
  blocked_by_json TEXT NOT NULL DEFAULT '[]',
  check_at TEXT,
  due_at TEXT,
  confirmation_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_goal_tasks_goal ON goal_tasks(goal_id);

CREATE TABLE IF NOT EXISTS goal_progress (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  recorded_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT
);
CREATE INDEX IF NOT EXISTS idx_goal_progress_goal ON goal_progress(goal_id, recorded_at);

CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  goal_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  interval_seconds INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routines_due ON routines(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  mem_key TEXT NOT NULL,
  value TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  conflict INTEGER NOT NULL DEFAULT 0,
  conflicting_values_json TEXT NOT NULL DEFAULT '[]',
  UNIQUE(workspace_id, mem_key)
);
CREATE INDEX IF NOT EXISTS idx_memory_workspace ON memory_entries(workspace_id);

CREATE TABLE IF NOT EXISTS review_comments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  hunk_hash TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  author_device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_review_comments_run ON review_comments(run_id, status);
`;

export const BASELINE_SCHEMA_HASH = createHash("sha256")
  .update(`${SCHEMA_EPOCH}\n${BASELINE_SCHEMA_SQL}`)
  .digest("hex");
