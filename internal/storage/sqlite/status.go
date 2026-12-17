package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// CountConversationsReadOnly reads the latest committed snapshot, including WAL
// frames from a live desktop. Never acquire the application writer lock or run
// migrations from a status request.
func CountConversationsReadOnly(ctx context.Context, dir string) (count int, err error) {
	path, err := filepath.Abs(filepath.Join(dir, dbFileName))
	if err != nil {
		return 0, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, errors.New("invalid profile database")
	}
	name := filepath.ToSlash(path)
	if !strings.HasPrefix(name, "/") {
		name = "/" + name
	}
	uri := url.URL{Scheme: "file", Path: name, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return 0, err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	version, err := readUserVersion(ctx, db)
	if err != nil {
		return 0, err
	}
	if version < 1 || version > CurrentSchemaVersion {
		return 0, fmt.Errorf("unsupported schema version %d", version)
	}
	query := "SELECT COUNT(*) FROM conversations"
	if version >= 22 {
		query += " WHERE scheduled_occurrence_id IS NULL"
	}
	err = db.QueryRowContext(ctx, query).Scan(&count)
	return count, err
}

// WorkCounts takes one snapshot for the quit prompt and tray, without loading
// scheduled prompts or run contents into the UI process.
func (s *Store) WorkCounts(ctx context.Context) (active, enabled int, err error) {
	err = s.db.QueryRowContext(ctx, `
        SELECT (SELECT COUNT(*) FROM runs WHERE status IN ('queued','running','waiting_approval')),
               (SELECT COUNT(*) FROM schedules WHERE enabled = 1)
    `).Scan(&active, &enabled)
	return
}
