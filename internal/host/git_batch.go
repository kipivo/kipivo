package host

import (
	"bytes"
	"context"
	"slices"
	"strings"
	"time"
)

// The caller has authorized a single workspace or task page. Hashes, current
// working files, diff generation and version stamps stay with the local host.
func (r Runtime) inspectFiles(ctx context.Context, dir identity, names []string) (map[string]Comparison, error) {
	views := make(map[string]Comparison, len(names))
	if len(names) == 0 {
		return views, nil
	}
	var baselines [][]byte
	var err error
	if len(names) == 1 {
		var data []byte
		data, err = r.gitRead(ctx, dir, names[0])
		baselines = [][]byte{data}
	} else {
		baselines, err = r.gitBaselines(ctx, dir, names)
	}
	if err != nil {
		return nil, err
	}
	for i, name := range names {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		view, err := r.inspectBaseline(ctx, dir, name, baselines[i])
		views[name], err = versionComparison(dir, view, err)
		if err != nil {
			return nil, err
		}
	}
	return views, nil
}

// Never route baseline text through the shared core or pass selected paths
// on the command line. A failed group yields no usable partial results.
func (r Runtime) gitBaselines(ctx context.Context, dir identity, names []string) ([][]byte, error) {
	if !dir.valid() || len(names) == 0 || len(names) > maxReferences {
		return nil, errFile
	}
	if !executable(r.Core) {
		return nil, errRuntime
	}
	for i, name := range names {
		if !reviewable(name) || slices.Contains(names[:i], name) {
			return nil, errFile
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	input := []byte(strings.Join(names, "\x00") + "\x00")
	limit := len(input) + len(names)*(len("worktree\x00")+maxView+1)
	cmd := command(ctx, dir.path, []string{}, r.Core, "git-inspect-batch", "--root", dir.path)
	raw, large, err := output(cmd, input, limit)
	if err != nil || large || !dir.valid() {
		return nil, errFile
	}
	return parseBaselines(raw, names)
}

func parseBaselines(raw []byte, names []string) ([][]byte, error) {
	result := make([][]byte, 0, len(names))
	for _, name := range names {
		path, data, ok := bytes.Cut(raw, []byte{0})
		if !ok || string(path) != name {
			return nil, errFile
		}
		kind, body, ok := bytes.Cut(data, []byte{0})
		if !ok || (string(kind) != "worktree" && string(kind) != "deleted") {
			return nil, errFile
		}
		text, rest, ok := bytes.Cut(body, []byte{0})
		if !ok || !readable(text) {
			return nil, errFile
		}
		result = append(result, data[:len(kind)+1+len(text)])
		raw = rest
	}
	if len(raw) != 0 {
		return nil, errFile
	}
	return result, nil
}
