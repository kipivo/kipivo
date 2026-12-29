package host

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"kipivo/internal/browser"
)

const toolLimit = 512 << 10
const prefix = "\x1e"

var domainLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

func validDomain(domain string) bool {
	if domain == "" || len(domain) > 253 {
		return false
	}
	for _, s := range strings.Split(domain, ".") {
		if !domainLabel.MatchString(s) {
			return false
		}
	}
	return true
}

// Preserve the Pi match frame while using the same Rust matcher as Go.
// Pi independently verifies each matching line against its project reader.
func (j job) search(ctx context.Context, mode, pattern string) (string, []byte) {
	page, err := j.analyze(ctx, "search", analysisQuery{Mode: mode, Query: pattern, Scope: "agent"})
	if err == errInvalid {
		return "invalid", nil
	}
	if err != nil {
		return "failed", nil
	}
	var data bytes.Buffer
	var source sourceLines
	for _, hit := range page.Hits {
		if ctx.Err() != nil {
			return "cancelled", nil
		}
		if !source.verified(j.folder, hit, maxAgentSource) {
			page.Limited = true
			continue
		}
		// Pi independently reopens the file. Never relay a complete source
		// line through the control channel, even for a one-line document.
		raw, err := json.Marshal(hit)
		if err != nil || data.Len()+len(raw)+1 > toolLimit {
			page.Limited = true
			break
		}
		data.Write(raw)
		data.WriteByte('\n')
	}
	if page.More || page.Limited {
		return "truncated", data.Bytes()
	}
	return "ok", data.Bytes()
}

func (j job) outline(ctx context.Context, rel string) (string, []byte) {
	if rel == "" {
		return "invalid", nil
	}
	return j.structure(ctx, "outline", rel)
}

func (j job) repoMap(ctx context.Context, subdir string) (string, []byte) {
	return j.structure(ctx, "map", subdir)
}

// The two Tree-sitter operations share the same root, deadline and output cap.
func (j job) structure(ctx context.Context, operation, path string) (string, []byte) {
	if operation == "map" && path == "." {
		path = ""
	}
	if (operation != "map" && operation != "outline") || len(path) > maxReviewPath || strings.HasPrefix(path, "-") || strings.ContainsAny(path, "\x00\r\n") {
		return "invalid", nil
	}
	if path != "" && !reviewable(path) {
		return "failed", nil
	}
	data, overflow, err := j.runtime.readCore(ctx, j.folder, coreRead{Operation: operation, Target: path})
	if err == errInvalid || err == errRuntime {
		return "invalid", nil
	}
	if overflow {
		return "truncated", data
	}
	if err != nil {
		return "failed", nil
	}
	return "ok", data
}

type tools struct {
	job
	session        *browser.Session
	directSearch   *deepSeekSearch
	searchDisabled bool
	emit           func(Event) error
	proposed       bool
	mcpTools       map[string]mcpToolRef
}

// The grant, the parsed action and the page's own refs bound what the model
// can do. One session serves a turn and closes with it.
func (t *tools) browser(ctx context.Context, host, body string) (string, []byte) {
	if host != t.rights.browser || !validDomain(host) || !browser.Available() {
		return "denied", nil
	}
	if t.session == nil {
		t.session = &browser.Session{}
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	page, err := t.session.Run(ctx, host, body)
	if errors.Is(err, browser.ErrDenied) {
		return "denied", nil
	}
	if err != nil {
		return "failed", nil
	}
	return "ok", []byte(page)
}

func (t *tools) close() {
	if t.session == nil {
		return
	}
	t.session.Close()
	t.session = nil
}

func (t *tools) change(raw string) (string, []byte) {
	if !t.rights.write || len(raw) > 32768 {
		return "invalid", nil
	}
	var v struct {
		Path        string
		Left, Right []uint32
	}
	if json.Unmarshal([]byte(raw), &v) != nil || !filepath.IsLocal(v.Path) || len(v.Path) > 4096 || strings.ContainsAny(v.Path, "\r\n\t\x00") {
		return "invalid", nil
	}
	added, removed, counted := t.diff.Changes(v.Left, v.Right)
	if t.emit(Event{Type: "change", Text: v.Path, Added: added, Removed: removed, Counted: counted}) != nil {
		return "cancelled", nil
	}
	return "ok", nil
}

// Requests and responses use a record separator to keep tool output separate
// from chat messages and the renderer. Only one request may be outstanding.
func (t *tools) handle(ctx context.Context, line string) (string, error) {
	id, body, ok := strings.Cut(strings.TrimPrefix(line, prefix), "\t")
	n, err := strconv.ParseUint(id, 10, 32)
	if !ok || err != nil || n == 0 {
		return "", errWorker
	}
	if body == "cancel" {
		return "", nil
	}
	args := strings.SplitN(body, "\t", 3)
	if len(args) != 3 {
		return "", errWorker
	}
	status := "invalid"
	var data []byte
	if ctx.Err() != nil {
		status = "cancelled"
	} else {
		switch args[0] {
		case "native":
			if err := t.checkTaskCheckout(ctx); err != nil {
				return "", err
			}
			status, data = t.native(ctx, args[1], args[2])
			switch status {
			case "changed":
				return "", errWorktreeChanged
			case "unrecorded":
				return "", errStore
			}
			if len(data) > toolLimit {
				return "", errLimit
			}
			return prefix + id + "\t" + status + "\t" + base64.StdEncoding.EncodeToString(data) + "\n", nil
		case "propose_task":
			if args[1] == "" {
				status = t.proposeTask(args[2])
			}
		case "check_checkout":
			if t.task == nil || !t.background || !t.rights.write || args[1] != "" || args[2] != "" {
				return "", errWorker
			}
			if err := t.checkTaskCheckout(ctx); err != nil {
				return "", err
			}
			status = "ok"
		case batchSearch:
			if args[1] == "" {
				if err := t.checkTaskCheckout(ctx); err != nil {
					return "", err
				}
				status, data = t.runSearchBatch(ctx, args[2], searchCoordinates)
			}
		case "search":
			status, data = t.search(ctx, args[1], args[2])
		case "code":
			if isLookup(args[1]) || args[1] == batchLookup || args[1] == "project_context" {
				if err := t.checkTaskCheckout(ctx); err != nil {
					return "", err
				}
				status, data = t.native(ctx, args[1], args[2])
			}
		case "outline":
			status, data = t.outline(ctx, args[2])
		case "map":
			status, data = t.repoMap(ctx, args[2])
		case "browser":
			status, data = t.browser(ctx, args[1], args[2])
		case "web_search":
			status, data = t.webSearch(ctx, args[2])
		case "change":
			status, data = t.change(args[2])
		case "write":
			status, data = t.write(ctx, args[2])
			switch status {
			case "changed":
				return "", errWorktreeChanged
			case "unrecorded":
				return "", errStore
			}
		case "close":
			t.close()
			status = "ok"
		}
	}
	raw := strings.ReplaceAll(strings.ReplaceAll(string(data), "\r", ""), "\n", prefix)
	return prefix + id + "\t" + status + "\t" + raw + "\n", nil
}
