package host

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	maxMemoryEntries  = 64
	maxMemoryTextLen  = 512
	maxMemoryFileSize = 128 << 10
)

type memoryEntry struct {
	ID      string `json:"id"`
	Note    string `json:"note"`
	Updated int64  `json:"updated"`
}

func (r Runtime) memoryFile(owner, projectKey string) (string, error) {
	dir, err := r.privateDir("memory")
	if err != nil {
		return "", err
	}
	key := fingerprint([]byte(owner + "\x00" + projectKey))
	return filepath.Join(dir, key+".json"), nil
}

func (r Runtime) loadMemories(owner, projectKey string) ([]memoryEntry, error) {
	path, err := r.memoryFile(owner, projectKey)
	if err != nil {
		return nil, err
	}
	raw, err := loadPrivate(path, maxMemoryFileSize)
	if err != nil || len(raw) == 0 {
		return nil, err
	}
	var items []memoryEntry
	if json.Unmarshal(raw, &items) != nil {
		return nil, errStore
	}
	return items, nil
}

func (r Runtime) saveMemories(owner, projectKey string, items []memoryEntry) error {
	path, err := r.memoryFile(owner, projectKey)
	if err != nil {
		return err
	}
	if len(items) > maxMemoryEntries {
		items = items[len(items)-maxMemoryEntries:]
	}
	raw, err := json.MarshalIndent(items, "", "  ")
	if err != nil {
		return errStore
	}
	return atomicFile(path, raw)
}

func looksLikeSecret(s string) bool {
	low := strings.ToLower(s)
	for _, marker := range []string{"sk-", "ghp_", "gho_", "xoxb-", "akia", "-----begin ", "bearer ", "__kipivo_secret_"} {
		if strings.Contains(low, marker) {
			return true
		}
	}
	return false
}

func (t *tools) runMemoryTool(raw json.RawMessage) (string, error) {
	var in struct {
		Action string `json:"action"` // list | search | save | delete
		Note   string `json:"note"`
		Query  string `json:"query"`
		ID     string `json:"id"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", errInvalid
	}
	owner := t.job.owner
	if owner == "" {
		owner = accountLocal
	}
	projKey := t.job.folder.key()
	items, err := t.job.runtime.loadMemories(owner, projKey)
	if err != nil {
		items = nil
	}
	switch in.Action {
	case "", "list":
		out, _ := json.Marshal(items)
		return string(out), nil
	case "search":
		q := strings.ToLower(strings.TrimSpace(in.Query))
		var hits []memoryEntry
		for _, it := range items {
			if q == "" || strings.Contains(strings.ToLower(it.Note), q) {
				hits = append(hits, it)
			}
		}
		out, _ := json.Marshal(hits)
		return string(out), nil
	case "save":
		note := strings.TrimSpace(in.Note)
		if note == "" || len(note) > maxMemoryTextLen || looksLikeSecret(note) {
			return "", errInvalid
		}
		now := time.Now().UnixMilli()
		entry := memoryEntry{ID: randomID()[:12], Note: note, Updated: now}
		items = append(items, entry)
		if err := t.job.runtime.saveMemories(owner, projKey, items); err != nil {
			return "", err
		}
		out, _ := json.Marshal(entry)
		return string(out), nil
	case "delete":
		id := strings.TrimSpace(in.ID)
		if id == "" {
			return "", errInvalid
		}
		before := len(items)
		items = slices.DeleteFunc(items, func(e memoryEntry) bool { return e.ID == id })
		if len(items) == before {
			return `{"deleted":false}`, nil
		}
		if err := t.job.runtime.saveMemories(owner, projKey, items); err != nil {
			return "", err
		}
		return `{"deleted":true}`, nil
	default:
		return "", errInvalid
	}
}

// memoryPromptSummary returns a concise block of recent project memories to
// include in the dynamic turn tail (never in the static system prompt).
func (j job) memoryPromptSummary() string {
	if j.background || j.runtime.Profile == "" || j.folder.key() == "" {
		return ""
	}
	owner := j.owner
	if owner == "" {
		owner = accountLocal
	}
	items, err := j.runtime.loadMemories(owner, j.folder.key())
	if err != nil || len(items) == 0 {
		return ""
	}
	if len(items) > 8 {
		items = items[len(items)-8:]
	}
	var b strings.Builder
	b.WriteString("\n\n[Project memories:\n")
	for _, it := range items {
		b.WriteString("- ")
		b.WriteString(it.Note)
		b.WriteByte('\n')
	}
	b.WriteString("]")
	return b.String()
}

var _ = os.ErrNotExist
