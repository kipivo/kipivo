// Package sqlite implements storage.Store using pure-Go modernc.org/sqlite.
package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/mcp"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
)

const dbFileName = "kipivo.db"

type querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// Store implements storage.Store over a single-writer local SQLite database.
type Store struct {
	dir  string
	db   *sql.DB
	lock *fileLock
}

var _ storage.Store = (*Store)(nil)

type openOptions struct {
	migrations []migration
}

// Open initializes or opens the local SQLite store in dir with exclusive writer ownership.
func Open(ctx context.Context, dir string) (*Store, error) {
	s, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations})
	if err != nil {
		return nil, err
	}
	// No request survives reacquiring the exclusive profile lock.
	if _, err = s.db.ExecContext(ctx, "UPDATE model_calls SET status='interrupted' WHERE status='running'"); err != nil {
		_ = s.Close()
		return nil, wrapStorageErr("storage.call_recovery_failed", err)
	}
	if _, err = s.db.ExecContext(ctx, `UPDATE task_checkpoints SET state='uncertain',error_code='RUN_INTERRUPTED'
 WHERE state='dispatched' AND run_id IN (SELECT id FROM runs WHERE status NOT IN ('queued','running','waiting_approval'))`); err != nil {
		_ = s.Close()
		return nil, wrapStorageErr("storage.task_recovery_failed", err)
	}
	return s, nil
}

func openWithOptions(ctx context.Context, dir string, opts openOptions) (*Store, error) {
	if dir == "" {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "storage.invalid_data_dir")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.mkdir_failed")
		e.Cause = err
		return nil, e
	}

	lock, err := acquireLock(dir)
	if err != nil {
		return nil, err
	}

	dbPath := filepath.Join(dir, dbFileName)
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		_ = lock.Release()
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.open_failed")
		e.Cause = err
		return nil, e
	}
	// Single connection keeps foreign_keys enabled on every statement and avoids in-process lock contention.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	cleanup := func(err error) (*Store, error) {
		_ = db.Close()
		_ = lock.Release()
		return nil, err
	}

	if err := configurePragmas(ctx, db); err != nil {
		return cleanup(err)
	}
	if err := applyMigrations(ctx, db, opts.migrations); err != nil {
		return cleanup(err)
	}

	s := &Store{dir: dir, db: db, lock: lock}
	if err := (&botRepo{q: db}).ensureDefaultRow(ctx); err != nil {
		return cleanup(err)
	}
	return s, nil
}

func configurePragmas(ctx context.Context, db *sql.DB) error {
	for _, stmt := range []string{
		"PRAGMA foreign_keys = ON;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA journal_mode = WAL;",
		"PRAGMA synchronous = NORMAL;",
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.pragma_failed")
			e.Cause = err
			return e
		}
	}
	return nil
}

func readUserVersion(ctx context.Context, q querier) (int, error) {
	var version int
	if err := q.QueryRowContext(ctx, "PRAGMA user_version;").Scan(&version); err != nil {
		return 0, err
	}
	return version, nil
}

func applyMigrations(ctx context.Context, db *sql.DB, migrations []migration) error {
	maxVersion := 0
	for _, m := range migrations {
		if m.version > maxVersion {
			maxVersion = m.version
		}
	}

	current, err := readUserVersion(ctx, db)
	if err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.schema_version_read_failed")
		e.Cause = err
		return e
	}
	if current > maxVersion {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.unsupported_schema_version")
		e.Details = map[string]any{"found": current, "supported": maxVersion}
		return e
	}

	for _, m := range migrations {
		if m.version <= current {
			continue
		}
		if m.disableForeignKeys {
			if _, err := db.ExecContext(ctx, "PRAGMA foreign_keys = OFF;"); err != nil {
				e := apperr.New(apperr.CodeStorageUnavailable, "storage.pragma_failed")
				e.Cause = err
				return e
			}
		}
		restoreFK := func() error {
			if !m.disableForeignKeys {
				return nil
			}
			_, err := db.ExecContext(ctx, "PRAGMA foreign_keys = ON;")
			return err
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			_ = restoreFK()
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.migration_begin_failed")
			e.Cause = err
			return e
		}
		_, err = tx.ExecContext(ctx, m.sql)
		if err == nil && m.after != nil {
			err = m.after(ctx, tx)
		}
		if err == nil && m.disableForeignKeys {
			var table, parent string
			var rowid, fkid sql.NullInt64
			checkErr := tx.QueryRowContext(ctx, "PRAGMA foreign_key_check;").Scan(&table, &rowid, &parent, &fkid)
			if checkErr == nil {
				err = fmt.Errorf("foreign key violation on %s -> %s", table, parent)
			} else if !errors.Is(checkErr, sql.ErrNoRows) {
				err = checkErr
			}
		}
		if err != nil {
			_ = tx.Rollback()
			_ = restoreFK()
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.migration_failed")
			e.Details = map[string]any{"targetVersion": m.version}
			e.Cause = err
			return e
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d;", m.version)); err != nil {
			_ = tx.Rollback()
			_ = restoreFK()
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.migration_version_update_failed")
			e.Cause = err
			return e
		}
		if err := tx.Commit(); err != nil {
			_ = tx.Rollback()
			_ = restoreFK()
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.migration_commit_failed")
			e.Cause = err
			return e
		}
		if err := restoreFK(); err != nil {
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.pragma_failed")
			e.Cause = err
			return e
		}
		current = m.version
	}
	return nil
}

func (s *Store) Plugins() extensions.PluginLibrary { return extensions.PluginLibrary{DB: s.db} }
func (s *Store) MCP() mcp.Hub                      { return mcp.Hub{DB: s.db} }
func (s *Store) Skills() skills.Library            { return skills.Library{DB: s.db} }
func (t *sqliteTx) Skills() skills.Library         { return skills.Library{DB: t.tx} }

// Bots returns the Bot repository.
func (s *Store) Bots() storage.BotRepository { return &botRepo{q: s.db} }

// Conversations returns the Conversation repository.
func (s *Store) Conversations() storage.ConversationRepository { return &conversationRepo{q: s.db} }

// Messages returns the Message repository.
func (s *Store) Messages() storage.MessageRepository { return &messageRepo{q: s.db} }

// Runs returns the Run repository.
func (s *Store) Runs() storage.RunRepository { return &runRepo{q: s.db} }

// Providers returns the Provider repository.
func (s *Store) Providers() storage.ProviderRepository { return &providerRepo{q: s.db} }

// Memories returns the Bot-scoped memory repository.
func (s *Store) Memories() storage.MemoryRepository { return &memoryRepo{q: s.db} }

// Attachments returns the managed attachment repository.
func (s *Store) Attachments() storage.AttachmentRepository { return &attachmentRepo{q: s.db} }

// Schedules returns the local schedule repository.
func (s *Store) Schedules() storage.ScheduleRepository { return &scheduleRepo{q: s.db} }

// WithinTx runs fn inside a single atomic SQLite transaction.
func (s *Store) WithinTx(ctx context.Context, fn func(ctx context.Context, tx storage.Tx) error) error {
	return withinTx(ctx, s.db, fn)
}

// Multi-statement repositories also use this boundary when called directly
// on a database. A repository scoped to an existing transaction joins it.
func withinTx(ctx context.Context, db *sql.DB, fn func(context.Context, storage.Tx) error) error {
	sqlTx, err := db.BeginTx(ctx, nil)
	if err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.tx_begin_failed")
		e.Cause = err
		return e
	}
	defer func() {
		if p := recover(); p != nil {
			_ = sqlTx.Rollback()
			panic(p)
		}
	}()

	if err := fn(ctx, &sqliteTx{tx: sqlTx}); err != nil {
		_ = sqlTx.Rollback()
		return err
	}
	if err := sqlTx.Commit(); err != nil {
		_ = sqlTx.Rollback()
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.tx_commit_failed")
		e.Cause = err
		return e
	}
	return nil
}

// Close closes the database handle and releases the exclusive writer lock.
func (s *Store) Close() error {
	var dbErr, lockErr error
	if s.db != nil {
		dbErr = s.db.Close()
		s.db = nil
	}
	if s.lock != nil {
		lockErr = s.lock.Release()
		s.lock = nil
	}
	return errors.Join(dbErr, lockErr)
}

type sqliteTx struct {
	tx *sql.Tx
}

func (t *sqliteTx) Bots() storage.BotRepository                   { return &botRepo{q: t.tx} }
func (t *sqliteTx) Conversations() storage.ConversationRepository { return &conversationRepo{q: t.tx} }
func (t *sqliteTx) Messages() storage.MessageRepository           { return &messageRepo{q: t.tx} }
func (t *sqliteTx) Runs() storage.RunRepository                   { return &runRepo{q: t.tx} }
func (t *sqliteTx) Providers() storage.ProviderRepository         { return &providerRepo{q: t.tx} }
func (t *sqliteTx) Memories() storage.MemoryRepository            { return &memoryRepo{q: t.tx} }
func (t *sqliteTx) Attachments() storage.AttachmentRepository     { return &attachmentRepo{q: t.tx} }
func (t *sqliteTx) Schedules() storage.ScheduleRepository         { return &scheduleRepo{q: t.tx} }

func formatTime(t time.Time) string {
	if t.IsZero() {
		t = time.Now().UTC()
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func parseTime(raw string) (time.Time, error) {
	return time.Parse(time.RFC3339Nano, raw)
}

func formatNullTime(t *time.Time) sql.NullString {
	if t == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: formatTime(*t), Valid: true}
}

func parseNullTime(ns sql.NullString) (*time.Time, error) {
	if !ns.Valid || ns.String == "" {
		return nil, nil
	}
	t, err := parseTime(ns.String)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func nullString(s *string) sql.NullString {
	if s == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: *s, Valid: true}
}

func stringPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func wrapStorageErr(displayKey string, err error) error {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return err
	}
	e := apperr.New(apperr.CodeStorageUnavailable, displayKey)
	e.Cause = err
	return e
}
