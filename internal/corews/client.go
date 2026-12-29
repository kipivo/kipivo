package corews

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const maxReadLimit = 8 * 1024 * 1024
const maxRequestBytes = 4 * 1024 * 1024

// HelloResult is returned by the `hello` method on `kipivo-core serve`.
type HelloResult struct {
	Version  string `json:"version"`
	Protocol int    `json:"protocol"`
	Sandbox  string `json:"sandbox"`
}

// RPCError represents a structured error returned by `kipivo-core serve`.
type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string {
	if e.Code == "" {
		return e.Message
	}
	return e.Code + ": " + e.Message
}

type rpcRequest struct {
	ID     int64  `json:"id"`
	Method string `json:"method"`
	Params any    `json:"params,omitempty"`
}

type brokerCallPayload struct {
	RunID     string          `json:"run_id,omitempty"`
	CallID    string          `json:"call_id"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
}

type brokerReplyPayload struct {
	CallID string `json:"call_id"`
	Result string `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

type rpcFrame struct {
	ID         int64              `json:"id,omitempty"`
	Result     json.RawMessage    `json:"result,omitempty"`
	Error      *RPCError          `json:"error,omitempty"`
	Event      string             `json:"event,omitempty"`
	Data       json.RawMessage    `json:"data,omitempty"`
	BrokerCall *brokerCallPayload `json:"broker_call,omitempty"`
}

type reply struct {
	result json.RawMessage
	err    error
}

// Client manages an authenticated localhost WebSocket connection to `kipivo-core serve`.
type Client struct {
	launcher *Launcher

	mu              sync.Mutex
	closed          bool
	conn            *websocket.Conn
	nextID          int64
	pending         map[int64]chan reply
	turns           map[string]*activeTurn
	taskChanges     chan TaskChange
	writeGate       chan struct{}
	desktopPresence bool
	desktopOwner    string
}

// NewClient constructs a WebSocket client backed by the given Launcher.
func NewClient(launcher *Launcher) *Client {
	return &Client{
		launcher:    launcher,
		nextID:      1,
		taskChanges: make(chan TaskChange, 1),
		writeGate:   make(chan struct{}, 1),
		pending:     make(map[int64]chan reply),
		turns:       make(map[string]*activeTurn),
	}
}

// TaskChange is a refresh hint. A listener should request a snapshot because
// a slow consumer can miss intermediate revisions. No task contents travel here.
type TaskChange struct {
	Revision uint64 `json:"revision"`
	TaskID   string `json:"taskId,omitempty"`
	Cleared  int    `json:"cleared,omitempty"`
}

// TaskChanges returns a single coalescing channel for this client.
// Consumers can issue RPCs without stalling the WebSocket reader.
func (c *Client) TaskChanges() <-chan TaskChange {
	return c.taskChanges
}

func (c *Client) notifyTasks(conn *websocket.Conn, change TaskChange) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.conn != conn || change.Revision == 0 {
		return
	}
	select {
	case prior := <-c.taskChanges:
		if prior.Revision > change.Revision {
			change = prior
		}
	default:
	}
	c.taskChanges <- change
}

// Hello verifies connectivity and protocol metadata.
func (c *Client) Hello(ctx context.Context) (HelloResult, error) {
	var out HelloResult
	err := c.Call(ctx, "hello", map[string]any{}, &out)
	return out, err
}

// HelloAsDesktop verifies connectivity and registers this connection as an
// active desktop window for owner (automatically restored on reconnect).
func (c *Client) HelloAsDesktop(ctx context.Context, owner string) (HelloResult, error) {
	c.mu.Lock()
	c.desktopPresence = true
	c.desktopOwner = owner
	c.mu.Unlock()
	var out HelloResult
	err := c.Call(ctx, "hello", map[string]any{
		"clientKind": "desktop",
		"owner":      owner,
	}, &out)
	return out, err
}

// SetDesktopOwner updates the active desktop owner on this connection and
// persists it for automatic reconnects.
func (c *Client) SetDesktopOwner(ctx context.Context, owner string) error {
	c.mu.Lock()
	c.desktopPresence = true
	c.desktopOwner = owner
	c.mu.Unlock()
	return c.Call(ctx, "client.set_owner", map[string]any{"owner": owner}, nil)
}

// ClearDesktopOwner marks this connection as no longer hosting an active
// desktop window, cancelling any in-flight run_after_quit=false tasks for its
// previous owner when no other windows remain.
func (c *Client) ClearDesktopOwner(ctx context.Context) error {
	c.mu.Lock()
	c.desktopPresence = false
	c.desktopOwner = ""
	conn := c.conn
	c.mu.Unlock()
	if conn == nil {
		return nil
	}
	_, err := c.callOn(ctx, conn, "client.clear_owner", map[string]any{})
	return err
}

// WakeScheduler notifies the background scheduler to re-check deadlines immediately.
func (c *Client) WakeScheduler(ctx context.Context) error {
	return c.Call(ctx, "scheduler.wake", map[string]any{}, nil)
}

// ShutdownServer requests a graceful shutdown of the connected `kipivo-core serve`.
func (c *Client) ShutdownServer(ctx context.Context) error {
	return c.Call(ctx, "server.shutdown", map[string]any{}, nil)
}

// Read executes a bounded read operation (`git-summary`, `git-status`, `files`, `search`, etc.).
func (c *Client) Read(ctx context.Context, root, operation, target string) ([]byte, bool, error) {
	var out struct {
		Data      string `json:"data"`
		Truncated bool   `json:"truncated"`
	}
	err := c.Call(ctx, "read", map[string]string{
		"root":      root,
		"operation": operation,
		"target":    target,
	}, &out)
	if err != nil {
		return nil, false, err
	}
	raw, err := base64.StdEncoding.DecodeString(out.Data)
	if err != nil {
		return nil, false, fmt.Errorf("decode read data: %w", err)
	}
	return raw, out.Truncated, nil
}

// DiffUnified computes a unified diff in Rust over `kipivo-core serve`.
func (c *Client) DiffUnified(ctx context.Context, name, before, after string) (string, error) {
	var out struct {
		Diff string `json:"diff"`
	}
	err := c.Call(ctx, "diff.unified", map[string]string{
		"name":   name,
		"before": before,
		"after":  after,
	}, &out)
	return out.Diff, err
}

// DiffCount computes added and removed line counts in Rust over `kipivo-core serve`.
func (c *Client) DiffCount(ctx context.Context, left, right []uint32) (int, int, error) {
	var out struct {
		Added   int `json:"added"`
		Removed int `json:"removed"`
	}
	err := c.Call(ctx, "diff.count", map[string][]uint32{
		"left":  left,
		"right": right,
	}, &out)
	return out.Added, out.Removed, err
}

// FileSnapshot is returned by `fs.read` on `kipivo-core serve`.
type FileSnapshot struct {
	Path   string `json:"path"`
	Text   string `json:"text"`
	SHA256 string `json:"sha256"`
	Bytes  int    `json:"bytes"`
}

// WriteResult is returned by `fs.write` on `kipivo-core serve`.
type WriteResult struct {
	UndoID string `json:"undoId"`
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Bytes  int    `json:"bytes"`
}

// ReadFile reads a project-scoped UTF-8 text file via `kipivo-core serve`.
func (c *Client) ReadFile(ctx context.Context, root, relPath string) (FileSnapshot, error) {
	var out FileSnapshot
	err := c.Call(ctx, "fs.read", map[string]string{"root": root, "path": relPath}, &out)
	return out, err
}

// WriteFile atomically writes a project-scoped UTF-8 file with optional SHA-256 optimistic locking.
func (c *Client) WriteFile(ctx context.Context, root, relPath, text, expectedSHA256 string) (WriteResult, error) {
	params := map[string]any{"root": root, "path": relPath, "text": text}
	if expectedSHA256 != "" {
		params["expected_sha256"] = expectedSHA256
	}
	var out WriteResult
	err := c.Call(ctx, "fs.write", params, &out)
	return out, err
}

// GetSettings reads validated profile settings from `kipivo-core serve`.
func (c *Client) GetSettings(ctx context.Context, out any) error {
	return c.Call(ctx, "settings.get", map[string]any{}, out)
}

// SetSettings validates and atomically persists profile settings via `kipivo-core serve`.
func (c *Client) SetSettings(ctx context.Context, settings any, out any) error {
	return c.Call(ctx, "settings.set", settings, out)
}

// TaskRecord mirrors a durable task stored in `kipivo-core serve`.
type TaskRecord struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	Prompt       string `json:"prompt"`
	Project      string `json:"project,omitempty"`
	Status       string `json:"status"`
	Revision     uint64 `json:"revision"`
	CreatedAt    uint64 `json:"createdAt"`
	UpdatedAt    uint64 `json:"updatedAt"`
	Schedule     string `json:"schedule,omitempty"`
	RoutineID    string `json:"routineId,omitempty"`
	Owner        string `json:"owner,omitempty"`
	Provider     string `json:"provider,omitempty"`
	Priority     int    `json:"priority,omitempty"`
	RunAfterQuit bool   `json:"runAfterQuit,omitempty"`
	ScheduledFor uint64 `json:"scheduledFor,omitempty"`
	StartedAt    uint64 `json:"startedAt,omitempty"`
	FinishedAt   uint64 `json:"finishedAt,omitempty"`
	MissedCount  uint32 `json:"missedCount,omitempty"`
	FailureKind  string `json:"failureKind,omitempty"`
	Result       string `json:"result,omitempty"`
	Error        string `json:"error,omitempty"`
}

// TaskSnapshot is returned by `tasks.list`.
type TaskSnapshot struct {
	Revision uint64       `json:"revision"`
	Tasks    []TaskRecord `json:"tasks"`
}

// ListTasks returns all durable tasks and the current queue revision.
func (c *Client) ListTasks(ctx context.Context) (TaskSnapshot, error) {
	var out TaskSnapshot
	err := c.Call(ctx, "tasks.list", map[string]any{}, &out)
	return out, err
}

// CreateTask creates a durable task with optional idempotency `request_id`.
func (c *Client) CreateTask(ctx context.Context, title, prompt, project, requestID string) (TaskRecord, uint64, error) {
	params := map[string]any{
		"title":   title,
		"prompt":  prompt,
		"project": project,
	}
	if requestID != "" {
		params["request_id"] = requestID
	}
	var out struct {
		Revision uint64     `json:"revision"`
		Task     TaskRecord `json:"task"`
	}
	err := c.Call(ctx, "tasks.create", params, &out)
	return out.Task, out.Revision, err
}

// UpdateTask transitions a task's status with optional optimistic `expected_revision`.
func (c *Client) UpdateTask(ctx context.Context, id, status string, expectedRevision *uint64) (TaskRecord, uint64, error) {
	params := map[string]any{
		"id":     id,
		"status": status,
	}
	if expectedRevision != nil {
		params["expected_revision"] = *expectedRevision
	}
	var out struct {
		Revision uint64     `json:"revision"`
		Task     TaskRecord `json:"task"`
	}
	err := c.Call(ctx, "tasks.update", params, &out)
	return out.Task, out.Revision, err
}

// CancelTask atomically cancels a queued or running task and interrupts any
// active execution in `kipivo-core serve`.
func (c *Client) CancelTask(ctx context.Context, id string, expectedRevision *uint64) (TaskRecord, uint64, bool, error) {
	params := map[string]any{"id": id}
	if expectedRevision != nil {
		params["expected_revision"] = *expectedRevision
	}
	var out struct {
		Revision    uint64     `json:"revision"`
		Task        TaskRecord `json:"task"`
		Interrupted bool       `json:"interrupted"`
	}
	err := c.Call(ctx, "tasks.cancel", params, &out)
	return out.Task, out.Revision, out.Interrupted, err
}

// ClearCompletedTasks removes completed, failed, cancelled, and skipped tasks.
func (c *Client) ClearCompletedTasks(ctx context.Context) (int, uint64, error) {
	var out struct {
		Cleared  int    `json:"cleared"`
		Revision uint64 `json:"revision"`
	}
	err := c.Call(ctx, "tasks.clear_completed", map[string]any{}, &out)
	return out.Cleared, out.Revision, err
}

// UndoWrites restores files recorded in an undo batch by ID.
func (c *Client) UndoWrites(ctx context.Context, undoID string) (int, error) {
	var out struct {
		Restored int `json:"restored"`
	}
	err := c.Call(ctx, "fs.undo", map[string]string{"id": undoID}, &out)
	return out.Restored, err
}

// RoutineRecord mirrors a scheduled routine stored in `kipivo.sqlite3`.
type RoutineRecord struct {
	ID              string `json:"id"`
	Title           string `json:"title"`
	Prompt          string `json:"prompt"`
	Project         string `json:"project,omitempty"`
	Owner           string `json:"owner,omitempty"`
	Schedule        string `json:"schedule"`
	Timezone        string `json:"timezone"`
	MissedRunPolicy string `json:"missedRunPolicy"`
	Provider        string `json:"provider,omitempty"`
	RunAfterQuit    bool   `json:"runAfterQuit"`
	Enabled         bool   `json:"enabled"`
	NextRunAt       uint64 `json:"nextRunAt,omitempty"`
	LastRunAt       uint64 `json:"lastRunAt,omitempty"`
	CreatedAt       uint64 `json:"createdAt"`
}

// RoutinePreviewResult is returned by `routines.preview`.
type RoutinePreviewResult struct {
	NextRuns []int64 `json:"nextRuns"`
}

// ListRoutines lists all persisted routines.
func (c *Client) ListRoutines(ctx context.Context) ([]RoutineRecord, error) {
	var out struct {
		Routines []RoutineRecord `json:"routines"`
	}
	err := c.Call(ctx, "routines.list", map[string]any{}, &out)
	return out.Routines, err
}

// ListRoutineRuns returns recent runs for a specific routine.
func (c *Client) ListRoutineRuns(ctx context.Context, id string, limit int) ([]TaskRecord, error) {
	params := map[string]any{"id": id}
	if limit > 0 {
		params["limit"] = limit
	}
	var out struct {
		Runs []TaskRecord `json:"runs"`
	}
	err := c.Call(ctx, "routines.runs", params, &out)
	return out.Runs, err
}

// CreateRoutine creates a new scheduled routine.
func (c *Client) CreateRoutine(ctx context.Context, title, prompt, project, schedule, timezone, policy string) (RoutineRecord, error) {
	var out RoutineRecord
	err := c.Call(ctx, "routines.create", map[string]any{
		"title":             title,
		"prompt":            prompt,
		"project":           project,
		"schedule":          schedule,
		"timezone":          timezone,
		"missed_run_policy": policy,
	}, &out)
	return out, err
}

// PauseRoutine disables a routine, cancels its queued runs, and optionally
// interrupts any active run.
func (c *Client) PauseRoutine(ctx context.Context, id string, cancelActive bool) (RoutineRecord, error) {
	var out RoutineRecord
	err := c.Call(ctx, "routines.pause", map[string]any{
		"id":           id,
		"cancelActive": cancelActive,
	}, &out)
	return out, err
}

// ResumeRoutine re-enables a routine and computes its next scheduled deadline.
func (c *Client) ResumeRoutine(ctx context.Context, id string) (RoutineRecord, error) {
	var out RoutineRecord
	err := c.Call(ctx, "routines.resume", map[string]any{"id": id}, &out)
	return out, err
}

// RunRoutine immediately enqueues a high-priority run for a routine.
func (c *Client) RunRoutine(ctx context.Context, id string) (TaskRecord, uint64, error) {
	var out struct {
		Revision uint64     `json:"revision"`
		Task     TaskRecord `json:"task"`
	}
	err := c.Call(ctx, "routines.run", map[string]any{"id": id}, &out)
	return out.Task, out.Revision, err
}

// PreviewRoutine computes the next count upcoming deadlines for a schedule expression.
func (c *Client) PreviewRoutine(ctx context.Context, schedule, timezone, policy string, count int) ([]int64, error) {
	var out RoutinePreviewResult
	err := c.Call(ctx, "routines.preview", map[string]any{
		"schedule":          schedule,
		"timezone":          timezone,
		"missed_run_policy": policy,
		"count":             count,
	}, &out)
	return out.NextRuns, err
}

// DeleteRoutine removes a scheduled routine by ID.
func (c *Client) DeleteRoutine(ctx context.Context, id string) (bool, error) {
	return c.DeleteRoutineWithOptions(ctx, id, false)
}

// DeleteRoutineWithOptions removes a routine and optionally interrupts any active run.
func (c *Client) DeleteRoutineWithOptions(ctx context.Context, id string, cancelActive bool) (bool, error) {
	var out struct {
		Deleted bool `json:"deleted"`
	}
	err := c.Call(ctx, "routines.delete", map[string]any{
		"id":           id,
		"cancelActive": cancelActive,
	}, &out)
	return out.Deleted, err
}

// ChatHit is returned by FTS5 `history.search`.
type ChatHit struct {
	ChatID  string `json:"chatId"`
	Title   string `json:"title"`
	Excerpt string `json:"excerpt"`
}

// SaveChatMessage persists and FTS5-indexes a chat message in `kipivo.sqlite3`.
func (c *Client) SaveChatMessage(ctx context.Context, chatID, project, title, role, body string) error {
	return c.Call(ctx, "history.save", map[string]string{
		"chat_id": chatID,
		"project": project,
		"title":   title,
		"role":    role,
		"body":    body,
	}, nil)
}

// SearchChats runs an FTS5 search over persisted chat history.
func (c *Client) SearchChats(ctx context.Context, query string, limit int) ([]ChatHit, error) {
	var out struct {
		Hits []ChatHit `json:"hits"`
	}
	err := c.Call(ctx, "history.search", map[string]any{"query": query, "limit": limit}, &out)
	return out.Hits, err
}

// ProbeProvider verifies a provider configuration via `kipivo-core serve`.
func (c *Client) ProbeProvider(ctx context.Context, provider ProviderConfig) (int, error) {
	var out struct {
		OK        bool `json:"ok"`
		LatencyMs int  `json:"latency_ms"`
	}
	if err := c.Call(ctx, "provider.probe", provider, &out); err != nil {
		return 0, err
	}
	if !out.OK {
		return 0, errors.New("provider probe failed")
	}
	return out.LatencyMs, nil
}

// A lost reply does not tell us whether a write or a paid turn was accepted.
// Only known reads may be repeated on a fresh connection.
func replayable(method string) bool {
	switch method {
	case "hello", "read", "diff.unified", "diff.count", "fs.read", "settings.get",
		"tasks.list", "routines.list", "routines.runs", "routines.preview",
		"scheduler.wake", "history.list", "history.search", "providers.list":
		return true
	}
	return false
}

// Call invokes a JSON-RPC method and reconnects once for a dropped read.
func (c *Client) Call(ctx context.Context, method string, params any, out any) error {
	raw, err := c.callOnce(ctx, method, params)
	if errors.Is(err, errDisconnected) && ctx.Err() == nil && replayable(method) {
		raw, err = c.callOnce(ctx, method, params)
	}
	if err != nil {
		return err
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("decode %s result: %w", method, err)
		}
	}
	return nil
}

// Close shuts down the WebSocket connection and the underlying launcher.
func (c *Client) Close() error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	close(c.taskChanges)
	conn := c.conn
	c.conn = nil
	c.failPendingLocked(errors.New("core client closed"))
	c.mu.Unlock()

	if conn != nil {
		_ = conn.Close(websocket.StatusNormalClosure, "closing")
	}
	return c.launcher.Close()
}

var errDisconnected = errors.New("core websocket disconnected")

func (c *Client) callOnce(ctx context.Context, method string, params any) (json.RawMessage, error) {
	conn, err := c.ensureConnected(ctx)
	if err != nil {
		return nil, err
	}

	return c.callOn(ctx, conn, method, params)
}

// Cancelling a coder/websocket Write also closes the underlying connection.
// Cancel queued writes freely. Once a frame starts, finish it under the shared
// transport timeout so one stopped turn cannot disconnect unrelated turns.
func (c *Client) writeFrame(ctx context.Context, conn *websocket.Conn, data []byte) error {
	select {
	case c.writeGate <- struct{}{}:
		defer func() { <-c.writeGate }()
	case <-ctx.Done():
		return context.Cause(ctx)
	}
	if err := context.Cause(ctx); err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := conn.Write(writeCtx, websocket.MessageText, data); err != nil {
		c.dropConn(conn, errDisconnected)
		return errDisconnected
	}
	return nil
}

func (c *Client) callOn(ctx context.Context, conn *websocket.Conn, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	if c.closed || c.conn != conn {
		c.mu.Unlock()
		return nil, errDisconnected
	}
	id := c.nextID
	c.nextID++
	ch := make(chan reply, 1)
	c.pending[id] = ch
	c.mu.Unlock()

	payload, err := json.Marshal(rpcRequest{ID: id, Method: method, Params: params})
	if err != nil {
		c.removePending(id)
		return nil, err
	}

	if len(payload) > maxRequestBytes {
		c.removePending(id)
		return nil, errors.New("core request exceeds 4 MiB limit")
	}
	if err := c.writeFrame(ctx, conn, payload); err != nil {
		c.removePending(id)
		return nil, err
	}

	select {
	case res := <-ch:
		return res.result, res.err
	case <-ctx.Done():
		c.removePending(id)
		return nil, context.Cause(ctx)
	}
}

func (c *Client) ensureConnected(ctx context.Context) (*websocket.Conn, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, errors.New("core client closed")
	}
	if c.conn != nil {
		conn := c.conn
		c.mu.Unlock()
		return conn, nil
	}
	c.mu.Unlock()

	port, err := c.launcher.EnsureRunning(ctx)
	if err != nil {
		return nil, err
	}
	token, err := c.launcher.Token()
	if err != nil {
		return nil, err
	}

	dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	url := fmt.Sprintf("ws://127.0.0.1:%d/ws", port)
	headers := http.Header{}
	headers.Set("Authorization", "Bearer "+token)
	conn, _, err := websocket.Dial(dialCtx, url, &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		return nil, fmt.Errorf("dial core ws: %w", err)
	}
	conn.SetReadLimit(maxReadLimit)

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		_ = conn.CloseNow()
		return nil, errors.New("core client closed")
	}
	if c.conn != nil {
		existing := c.conn
		c.mu.Unlock()
		_ = conn.CloseNow()
		return existing, nil
	}
	c.conn = conn
	restoreDesktop := c.desktopPresence
	restoreOwner := c.desktopOwner
	c.mu.Unlock()

	go c.readLoop(conn)
	if restoreDesktop {
		_, _ = c.callOn(ctx, conn, "hello", map[string]any{
			"clientKind": "desktop",
			"owner":      restoreOwner,
		})
	}
	return conn, nil
}

func (c *Client) readLoop(conn *websocket.Conn) {
	for {
		_, data, err := conn.Read(context.Background())
		if err != nil {
			c.dropConn(conn, errDisconnected)
			return
		}
		var frame rpcFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			continue
		}
		if frame.BrokerCall != nil {
			c.routeTurn(conn, frame.BrokerCall.RunID, turnFrame{call: frame.BrokerCall})
			continue
		}
		if frame.Event == "turn.event" {
			var event TurnEvent
			if json.Unmarshal(frame.Data, &event) == nil {
				c.routeTurn(conn, event.RunID, turnFrame{event: &event})
			}
			continue
		}
		if frame.Event != "" {
			var change TaskChange
			if frame.Event == "tasks.changed" && json.Unmarshal(frame.Data, &change) == nil {
				c.notifyTasks(conn, change)
			}
			continue
		}
		if frame.ID != 0 {
			c.mu.Lock()
			ch := c.pending[frame.ID]
			delete(c.pending, frame.ID)
			c.mu.Unlock()
			if ch != nil {
				if frame.Error != nil {
					ch <- reply{err: frame.Error}
				} else {
					ch <- reply{result: frame.Result}
				}
			}
		}
	}
}

func (c *Client) removePending(id int64) {
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
}

func (c *Client) dropConn(conn *websocket.Conn, cause error) {
	c.mu.Lock()
	if c.conn == conn {
		c.conn = nil
		c.failPendingLocked(cause)
	}
	c.mu.Unlock()
	_ = conn.CloseNow()
}

func (c *Client) failPendingLocked(cause error) {
	for _, turn := range c.turns {
		turn.cancel(cause)
	}
	for id, ch := range c.pending {
		ch <- reply{err: cause}
		delete(c.pending, id)
	}
}
