package sqlite

import (
	"strings"
	"testing"
)

func TestTaskMigrationAndCallRetention(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	s, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:16]})
	if err != nil {
		t.Fatal(err)
	}
	ok := func(q string, args ...any) {
		t.Helper()
		if _, e := s.db.ExecContext(ctx, q, args...); e != nil {
			t.Fatal(q, e)
		}
	}
	bad := func(q string, args ...any) {
		t.Helper()
		if _, e := s.db.ExecContext(ctx, q, args...); e == nil || !strings.Contains(e.Error(), "constraint") {
			t.Fatal("expected constraint violation", q, e)
		}
	}
	count := func(q string, n int) {
		t.Helper()
		var m int
		if e := s.db.QueryRowContext(ctx, q).Scan(&m); e != nil || n != m {
			t.Fatal(q, m, n, e)
		}
	}
	count("PRAGMA user_version", 16)
	ok("INSERT INTO conversations(id,bot_id,last_activity_at,created_at) VALUES ('c',?,'t','t')", DefaultBotID)
	ok("INSERT INTO messages(id,conversation_id,role,position,completion_state,created_at) VALUES ('u','c','user',1,'complete','t'),('u2','c','user',2,'complete','t'),('m','c','assistant',3,'complete','t')")
	ok("INSERT INTO task_plans(conversation_id,anchor,revision,goal,steps) VALUES('c','',1,'fixture','[]')")
	for _, id := range []string{"r1", "r2"} {
		ok("INSERT INTO runs(id,conversation_id,input_message_id,client_request_id,request_fingerprint,bot_id,bot_revision,trigger,provider_id,model_id,status,created_at) VALUES(?,'c','u',?,'f',?,1,'interactive','p','mod','completed','t')", id, id, DefaultBotID)
	}
	ok("INSERT INTO model_calls(id,conversation_id,run_id,status,metadata) VALUES('mc','c','r1','completed','{}')")
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	count("PRAGMA user_version", CurrentSchemaVersion)
	count("SELECT count(*) FROM tasks", 0)
	ok("INSERT INTO tasks VALUES('task','c','u',20000,'t'),('other','c','u2',1,'t')")
	ok("INSERT INTO task_runs VALUES('r1','task','c',1,'start','',1,2,1,'[]','[]'),('r2','task','c',2,'resume','',1,3,1,'[]','[]')")
	h := strings.Repeat("a", 64)
	ok("INSERT INTO task_artifacts VALUES('a','task','r1','A','ok',NULL,?),('report','task','r2','',NULL,'m',?)", h, h)
	ok("INSERT INTO task_checkpoints VALUES('task','r1','A',1,'succeeded','work_1','mc',?,'a',300,80,NULL),('task','r2','A',1,'reused',NULL,NULL,?,'a',0,0,NULL)", h, h)
	count("SELECT sum(charged_tokens) FROM task_checkpoints", 80)
	count("SELECT count(*) FROM model_calls", 1)
	bad("UPDATE task_checkpoints SET charged_tokens=1 WHERE state='reused'")
	bad("UPDATE task_checkpoints SET step_id='B' WHERE state='reused'")
	bad("UPDATE task_checkpoints SET task_id='other' WHERE state='reused'")
	bad("UPDATE task_checkpoints SET artifact_id=NULL WHERE state='succeeded'")
	bad("INSERT INTO task_artifacts VALUES('invalid','task','r1','B',zeroblob(131073),NULL,?)", h)
	bad("UPDATE task_runs SET attempt_no=1 WHERE run_id='r2'")
	bad("UPDATE task_runs SET plan_revision=42 WHERE run_id='r2'")
	bad("DELETE FROM task_artifacts WHERE id='a'")
	ok("BEGIN")
	ok("INSERT INTO task_artifacts VALUES('b','task','r2','B','fixture',NULL,?)", h)
	ok("ROLLBACK")
	count("SELECT count(*) FROM task_artifacts WHERE id='b'", 0)
	count("PRAGMA foreign_keys", 1)
	bad("DELETE FROM model_calls WHERE id='mc'")
	count("SELECT count(*) FROM model_calls", 1)
	count("SELECT count(*) FROM task_checkpoints", 2)
	count("SELECT sum(charged_tokens) FROM task_checkpoints", 80)
	count("SELECT count(*) FROM pragma_foreign_key_check", 0)
	if err := s.Conversations().Delete(ctx, "c"); err != nil {
		t.Fatal(err)
	}
	for _, tbl := range []string{"tasks", "task_runs", "task_artifacts", "task_checkpoints", "messages", "model_calls", "task_plans", "runs", "pragma_foreign_key_check"} {
		count("SELECT count(*) FROM "+tbl, 0)
	}
}

func TestTaskReplayMigrationV17ThroughTaskCenter(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	s, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:17]})
	if err != nil {
		t.Fatal(err)
	}
	ok := func(q string, args ...any) {
		t.Helper()
		if _, e := s.db.ExecContext(ctx, q, args...); e != nil {
			t.Fatal(q, e)
		}
	}
	count := func(q string, n int) {
		t.Helper()
		var m int
		if e := s.db.QueryRowContext(ctx, q).Scan(&m); e != nil || n != m {
			t.Fatal(q, m, n, e)
		}
	}
	count("PRAGMA user_version", 17)
	ok("INSERT INTO conversations(id,bot_id,last_activity_at,created_at) VALUES ('c',?,'t','t')", DefaultBotID)
	ok("INSERT INTO messages(id,conversation_id,role,position,completion_state,created_at) VALUES ('u','c','user',1,'complete','t'),('m','c','assistant',2,'complete','t')")
	ok("INSERT INTO task_plans(conversation_id,anchor,revision,goal,steps) VALUES('c','',1,'fixture','[]'),('c','u',1,'fixture','[]')")
	for _, id := range []string{"r1", "r2"} {
		ok("INSERT INTO runs(id,conversation_id,input_message_id,client_request_id,request_fingerprint,bot_id,bot_revision,trigger,provider_id,model_id,status,created_at) VALUES(?,'c','u',?,'f',?,1,'interactive','p','mod','completed','t')", id, id, DefaultBotID)
	}
	ok("INSERT INTO model_calls(id,conversation_id,run_id,status,metadata) VALUES('mc','c','r1','completed','{}')")
	ok("INSERT INTO tasks VALUES('task','c','u',20000,'t')")
	ok("INSERT INTO task_runs VALUES('r1','task','c',1,'start','',1,2,1,'[]','[]')")
	h := strings.Repeat("b", 64)
	ok("INSERT INTO task_artifacts VALUES('a','task','r1','A','ok',NULL,?)", h)
	ok("INSERT INTO task_checkpoints VALUES('task','r1','A',1,'succeeded','work_1','mc',?,'a',300,80,NULL)", h)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}

	s, err = openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:18]})
	if err != nil {
		t.Fatal(err)
	}
	count("PRAGMA user_version", 18)
	count("PRAGMA foreign_keys", 1)
	count("SELECT count(*) FROM task_runs", 1)
	count("SELECT count(*) FROM task_artifacts", 1)
	count("SELECT count(*) FROM task_checkpoints", 1)
	count("SELECT count(*) FROM pragma_foreign_key_check", 0)

	// New 'replay' kind must be accepted after v18 migration.
	ok("INSERT INTO task_runs VALUES('r2','task','c',2,'replay','u',1,2,1,'[]','[]')")
	count("SELECT count(*) FROM task_runs WHERE kind='replay'", 1)
	count("SELECT count(*) FROM pragma_foreign_key_check", 0)

	// A v18 profile may already have replay history and unresolved spending.
	ok("INSERT INTO model_calls(id,conversation_id,run_id,status,metadata) VALUES('mc2','c','r2','interrupted','{}')")
	ok("INSERT INTO task_checkpoints VALUES('task','r2','A',1,'uncertain','work_2','mc2',?,NULL,300,300,'RUN_INTERRUPTED')", h)
	ok("INSERT INTO run_events VALUES ('r2',1,'run.usage','{}','t')")
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	count("PRAGMA user_version", CurrentSchemaVersion)
	count("SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_snapshot_event','idx_workspace_tasks')", 2)
	count("SELECT count(*) FROM task_unknown_calls WHERE task_id='task' AND model_call_id='mc2'", 1)
	count("SELECT count(*) FROM run_events WHERE kind='run.usage'", 1)
	count("SELECT sum(charged_tokens) FROM task_checkpoints", 380)
	ok("INSERT INTO task_plan_restores VALUES('task','c','u',1,'r1')")
	ok("INSERT INTO task_step_origins VALUES('task','copy','A')")
	count("SELECT count(*) FROM pragma_foreign_key_check", 0)
	ok("DELETE FROM conversations WHERE id='c'")
	for _, table := range []string{"task_step_origins", "task_plan_restores", "task_unknown_calls", "tasks", "task_checkpoints", "task_runs", "task_artifacts", "model_calls", "run_events"} {
		count("SELECT count(*) FROM "+table, 0)
	}
	count("SELECT count(*) FROM pragma_foreign_key_check", 0)
}
