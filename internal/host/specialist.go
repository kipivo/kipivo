package host

import (
	"context"
	"strings"
	"time"
)

// Typed Rust reads have no executable, argv, stdin or caller-set limit.
type coreRead struct {
	Operation string `json:"operation"`
	Target    string `json:"target,omitempty"`
}

// The client checks diff page membership immediately before viewing a blob.
// Keep this proof and the file contents at the reviewing client.
func (q coreRead) shareable() bool {
	return q.Operation != "git-inspect" && q.limit() != 0
}

const (
	statusLimit    = maxChanges*(maxReviewPath+4) + 1
	summaryLimit   = 512
	structureLimit = 64 << 10
)

func (q coreRead) limit() int {
	if isAnalysis(q.Operation) {
		if q.validAnalysis() {
			return toolLimit
		}
		return 0
	}
	if q.Target == "" {
		switch q.Operation {
		case "git-view":
			return statusLimit + summaryLimit
		case "git-summary":
			return summaryLimit
		case "git-status":
			return statusLimit
		case "git-log":
			return maxCommits*512 + 1
		case "map":
			return structureLimit
		}
	} else {
		switch q.Operation {
		case "git-inspect":
			if reviewable(q.Target) {
				return len("worktree\x00") + maxView
			}
		case "git-commit":
			if validShortOID(q.Target) {
				return maxCommitFiles*(maxReviewPath+8) + 1024
			}
		case "outline", "map":
			if !strings.HasPrefix(q.Target, "-") && reviewable(q.Target) {
				return structureLimit
			}
		}
	}
	return 0
}

func (r Runtime) verifySpecialist(ctx context.Context) error {
	if !executable(r.Core) {
		return errRuntime
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, large, err := output(command(ctx, r.Profile, []string{}, r.Core, "capabilities"), nil, 160)
	expected := "kipivo-core/5 git-read batch-inspect task-review tree-sitter read-stdio index batch-lookup search search-many browse context "
	if sandboxAvailable {
		expected += "seatbelt\n"
	} else {
		expected += "none\n"
	}
	if err != nil || large || string(out) != expected {
		return errRuntime
	}
	return nil
}

func (r Runtime) readCore(ctx context.Context, dir identity, q coreRead) ([]byte, bool, error) {
	if !dir.valid() || q.limit() == 0 {
		return nil, false, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return r.localRead(ctx, dir, q)
}

func (r Runtime) localRead(ctx context.Context, dir identity, q coreRead) ([]byte, bool, error) {
	limit := q.limit()
	if limit == 0 || !dir.valid() {
		return nil, false, errInvalid
	}
	if !executable(r.Core) {
		return nil, false, errRuntime
	}
	if r.ws != nil && q.shareable() {
		raw, large, err := r.ws.Read(ctx, dir.path, q.Operation, q.Target)
		if !dir.valid() {
			return nil, false, errProject
		}
		if err != nil {
			return nil, false, errFile
		}
		if large || len(raw) > limit {
			if len(raw) > limit {
				raw = raw[:limit]
			}
			return raw, true, nil
		}
		return raw, false, nil
	}
	if r.reader != nil && q.shareable() {
		return r.reader.read(ctx, r.Core, dir, q)
	}
	// Do not put patterns, code queries or question terms on a command line.
	if isAnalysis(q.Operation) {
		reader := newReader()
		defer reader.close()
		return reader.read(ctx, r.Core, dir, q)
	}
	args := []string{q.Operation, "--root", dir.path}
	if q.Target != "" {
		if q.Operation == "map" {
			args = append(args, "--path")
		}
		args = append(args, q.Target)
	}
	raw, large, err := output(command(ctx, dir.path, []string{}, r.Core, args...), nil, limit)
	if !dir.valid() {
		return nil, false, errProject
	}
	if large {
		return raw, true, nil
	}
	if err != nil {
		return nil, false, errFile
	}
	return raw, false, nil
}

// Checkout-specific proofs are local to the task owner. Never allow a
// service request to choose a second root or to submit a list of paths.
func (r Runtime) readTaskGit(ctx context.Context, root identity, input []byte, limit int, args ...string) ([]byte, bool, error) {
	if !root.valid() || !executable(r.Core) {
		return nil, false, errRuntime
	}
	return output(command(ctx, root.path, []string{}, r.Core, append([]string{"git-task", "--root", root.path}, args...)...), input, limit)
}

func (r Runtime) queryGit(ctx context.Context, folder identity, q coreRead) ([]byte, error) {
	raw, large, err := r.readCore(ctx, folder, q)
	if err == errRuntime || err == errService {
		return nil, err
	}
	if err != nil || large {
		if q.Operation == "git-commit" || q.Operation == "git-inspect" {
			return nil, errFile
		}
		return nil, errGit
	}
	return raw, nil
}
