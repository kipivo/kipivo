package host

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	errGit      = errors.New("GIT_UNAVAILABLE")
	errFile     = errors.New("FILE_UNAVAILABLE")
	errPatch    = errors.New("PATCH_INVALID")
	errConflict = errors.New("PATCH_CHANGED")
)

const (
	maxView        = 256 << 10
	maxViewLines   = 3500
	maxChanges     = 300
	maxCommits     = 40
	maxCommitFiles = 200
	maxReviewPath  = 1024
)

type GitSummary struct {
	Branch   string `json:"branch,omitempty"`
	Head     string `json:"head,omitempty"`
	Detached bool   `json:"detached,omitempty"`
	Unborn   bool   `json:"unborn,omitempty"`
	Worktree bool   `json:"worktree,omitempty"`
	Ahead    int    `json:"ahead,omitempty"`
	Behind   int    `json:"behind,omitempty"`
}
type GitCommit struct {
	ID      string `json:"id"`
	Time    int64  `json:"time"`
	Author  string `json:"author"`
	Subject string `json:"subject"`
}
type GitFile struct {
	Status string `json:"status"`
	Path   string `json:"path"`
}
type GitCommitDetail struct {
	Commit GitCommit `json:"commit"`
	Files  []GitFile `json:"files"`
	More   bool      `json:"more"`
}
type Change struct {
	Path          string `json:"path"`
	Index         string `json:"index"`
	Work          string `json:"work"`
	IgnoredOutput bool   `json:"ignoredOutput,omitempty"`
}
type Changes struct {
	CurrentProject bool        `json:"currentProject,omitempty"`
	Summary        *GitSummary `json:"summary,omitempty"`
	Files          []Change    `json:"files"`
	More           bool        `json:"more"`
	Writes         *WriteBatch `json:"writes,omitempty"`
}
type Comparison struct {
	Patch  string `json:"patch"`
	Path   string `json:"path"`
	Before string `json:"before"`
	After  string `json:"after"`
	Diff   string `json:"diff"`
	Stamp  string `json:"stamp"`
}

func reviewable(name string) bool {
	if !utf8.ValidString(name) || len(name) > maxReviewPath || !filepath.IsLocal(name) || filepath.ToSlash(filepath.Clean(name)) != name || strings.ContainsAny(name, "\\:\r\n\t\x00") {
		return false
	}
	for _, part := range strings.Split(strings.ToLower(name), "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, " ") || strings.HasSuffix(part, ".") {
			return false
		}
		switch part {
		case "node_modules", "target", "dist", "vendor", "id_rsa", "id_ecdsa", "id_dsa", "id_ed25519":
			return false
		}
		switch filepath.Ext(part) {
		case ".pem", ".key", ".pfx", ".p12", ".kdbx":
			return false
		}
	}
	return true
}
func readable(data []byte) bool {
	return len(data) <= maxView && utf8.Valid(data) && !bytes.ContainsRune(data, 0) && bytes.Count(data, []byte("\n")) <= maxViewLines
}

// Walk each path component under a pinned directory and reject links before
// opening the regular file. Keep the parent handle for the final rename.
func openParent(folder identity, name string) (*os.Root, error) {
	return openParentWith(folder, name, false)
}

func openParentWith(folder identity, name string, createParents bool) (*os.Root, error) {
	if !reviewable(name) {
		return nil, errFile
	}
	dir, _ := filepath.Split(filepath.FromSlash(name))
	return openDirectory(folder, strings.TrimSuffix(filepath.ToSlash(dir), "/"), createParents)
}

func openDirectory(folder identity, dir string, createParents bool) (*os.Root, error) {
	if !folder.valid() || (dir != "" && !reviewable(dir)) {
		return nil, errFile
	}
	r, err := os.OpenRoot(folder.path)
	if err != nil {
		return nil, errFile
	}
	info, err := r.Stat(".")
	if err != nil || !os.SameFile(info, folder.info) {
		r.Close()
		return nil, errProject
	}
	return descendDirectory(r, dir, createParents)
}

// Takes ownership of r. Each step checks that the opened directory still
// matches its non-link entry in the pinned parent.
func descendDirectory(r *os.Root, dir string, createParents bool) (*os.Root, error) {
	if dir == "" {
		return r, nil
	}
	for part := range strings.SplitSeq(dir, "/") {
		info, err := r.Lstat(part)
		if err != nil && createParents && os.IsNotExist(err) {
			mk := r.Mkdir(part, 0700)
			if mk == nil {
				info, err = r.Lstat(part)
			}
		}
		if err != nil || !info.IsDir() {
			r.Close()
			return nil, errFile
		}
		next, err := r.OpenRoot(part)
		r.Close()
		if err != nil {
			return nil, errFile
		}
		inside, err := next.Stat(".")
		if err != nil || !os.SameFile(inside, info) {
			next.Close()
			return nil, errFile
		}
		r = next
	}
	return r, nil
}
func readLocal(root *os.Root, name string) ([]byte, os.FileInfo, error) {
	return readBounded(root, name, maxView)
}

func readBounded(root *os.Root, name string, limit int64) ([]byte, os.FileInfo, error) {
	f, err := openProjectFile(root, filepath.Base(name))
	if err != nil {
		return nil, nil, errFile
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || !singleLink(f, info) || info.Size() > limit {
		return nil, nil, errFile
	}
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(b)) > limit || !utf8.Valid(b) || bytes.ContainsRune(b, 0) ||
		limit == maxView && bytes.Count(b, []byte("\n")) > maxViewLines {
		return nil, nil, errFile
	}
	return b, info, nil
}

func compare(name string, old, new []byte) (Comparison, error) {
	if !reviewable(name) || !readable(old) || !readable(new) {
		return Comparison{}, errFile
	}
	a, b := string(old), string(new)
	return Comparison{Path: name, Before: a, After: b, Diff: diffUnified(name, a, b)}, nil
}

func (r Runtime) compareText(ctx context.Context, name string, old, new []byte) (Comparison, error) {
	if !reviewable(name) || !readable(old) || !readable(new) {
		return Comparison{}, errFile
	}
	a, b := string(old), string(new)
	if r.ws != nil {
		unified, err := r.ws.DiffUnified(ctx, name, a, b)
		if err == nil {
			return Comparison{Path: name, Before: a, After: b, Diff: unified}, nil
		}
	}
	return Comparison{Path: name, Before: a, After: b, Diff: diffUnified(name, a, b)}, nil
}

// Only status reads can use the shared project reader.
func (r Runtime) gitRead(ctx context.Context, folder identity, name string) ([]byte, error) {
	if name == "" {
		return r.queryGit(ctx, folder, coreRead{Operation: "git-status"})
	}
	return r.queryGit(ctx, folder, coreRead{Operation: "git-inspect", Target: name})
}

func (r Runtime) gitSummary(ctx context.Context, folder identity) (*GitSummary, error) {
	data, err := r.queryGit(ctx, folder, coreRead{Operation: "git-summary"})
	if err != nil {
		return nil, err
	}
	return parseGitSummary(data)
}

func (r Runtime) gitLog(ctx context.Context, folder identity) ([]GitCommit, error) {
	data, err := r.queryGit(ctx, folder, coreRead{Operation: "git-log"})
	if err != nil {
		return nil, err
	}
	return parseGitLog(data)
}

func (r Runtime) gitCommit(ctx context.Context, folder identity, id string) (GitCommitDetail, error) {
	data, err := r.queryGit(ctx, folder, coreRead{Operation: "git-commit", Target: id})
	if err != nil {
		return GitCommitDetail{}, err
	}
	return parseGitCommit(data)
}

func validBranchLabel(name string) bool {
	if !utf8.ValidString(name) || len(name) > 255 {
		return false
	}
	for i := 0; i < len(name); i++ {
		if name[i] < 0x20 || name[i] == 0x7f {
			return false
		}
	}
	return true
}

func validShortOID(oid string) bool {
	if oid == "" {
		return true
	}
	if len(oid) != 12 {
		return false
	}
	for i := 0; i < len(oid); i++ {
		c := oid[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// git-summary emits six NUL-terminated fields: state, worktree, branch, head, ahead, behind.
func parseGitSummary(data []byte) (*GitSummary, error) {
	var fields [6]string
	for i := range fields {
		part, rest, ok := bytes.Cut(data, []byte{0})
		if !ok {
			return nil, errGit
		}
		fields[i] = string(part)
		data = rest
	}
	if len(data) != 0 {
		return nil, errGit
	}
	state, wt, branch, head, aheadRaw, behindRaw := fields[0], fields[1], fields[2], fields[3], fields[4], fields[5]
	if (wt != "0" && wt != "1") || !validBranchLabel(branch) || !validShortOID(head) {
		return nil, errGit
	}
	ahead, errA := strconv.Atoi(aheadRaw)
	behind, errB := strconv.Atoi(behindRaw)
	if errA != nil || errB != nil || ahead < 0 || behind < 0 || ahead > 1_000_000 || behind > 1_000_000 {
		return nil, errGit
	}
	out := &GitSummary{
		Branch:   branch,
		Head:     head,
		Worktree: wt == "1",
		Ahead:    ahead,
		Behind:   behind,
	}
	switch state {
	case "branch":
		if head == "" {
			return nil, errGit
		}
	case "detached":
		if branch != "" || head == "" || ahead != 0 || behind != 0 {
			return nil, errGit
		}
		out.Detached = true
	case "unborn":
		if head != "" || ahead != 0 || behind != 0 {
			return nil, errGit
		}
		out.Unborn = true
	default:
		return nil, errGit
	}
	return out, nil
}

func parseGitLog(data []byte) ([]GitCommit, error) {
	if len(data) == 0 {
		return []GitCommit{}, nil
	}
	lines := bytes.Split(data, []byte{'\n'})
	if len(lines) == 0 || len(lines[len(lines)-1]) != 0 {
		return nil, errGit
	}
	lines = lines[:len(lines)-1]
	if len(lines) > maxCommits {
		return nil, errGit
	}
	commits := make([]GitCommit, 0, len(lines))
	for _, line := range lines {
		fields := bytes.Split(line, []byte{'\t'})
		if len(fields) != 4 || !validOID(string(fields[0])) {
			return nil, errGit
		}
		when, err := strconv.ParseInt(string(fields[1]), 10, 64)
		if err != nil || when < -62135596800 || when > 253402300799 {
			return nil, errGit
		}
		if !validCommitText(fields[2]) || !validCommitText(fields[3]) {
			return nil, errGit
		}
		commits = append(commits, GitCommit{
			ID: string(fields[0]), Time: when, Author: string(fields[2]), Subject: string(fields[3]),
		})
	}
	return commits, nil
}

func parseGitCommit(data []byte) (GitCommitDetail, error) {
	lines := bytes.Split(data, []byte{'\n'})
	if len(lines) < 2 || len(lines[len(lines)-1]) != 0 {
		return GitCommitDetail{}, errGit
	}
	header := bytes.Split(lines[0], []byte{'\t'})
	if len(header) != 6 || string(header[0]) != "C" || !validOID(string(header[1])) {
		return GitCommitDetail{}, errGit
	}
	when, err := strconv.ParseInt(string(header[2]), 10, 64)
	if err != nil || when < -62135596800 || when > 253402300799 || !validCommitText(header[3]) || !validCommitText(header[4]) {
		return GitCommitDetail{}, errGit
	}
	more := string(header[5])
	if more != "0" && more != "1" {
		return GitCommitDetail{}, errGit
	}
	detail := GitCommitDetail{
		Commit: GitCommit{ID: string(header[1]), Time: when, Author: string(header[3]), Subject: string(header[4])},
		Files:  []GitFile{},
		More:   more == "1",
	}
	for _, line := range lines[1 : len(lines)-1] {
		fields := bytes.Split(line, []byte{'\t'})
		if len(fields) != 3 || len(detail.Files) == maxCommitFiles || len(fields[1]) != 1 ||
			!strings.ContainsRune("ADMR", rune(fields[1][0])) || !reviewable(string(fields[2])) {
			return GitCommitDetail{}, errGit
		}
		detail.Files = append(detail.Files, GitFile{Status: string(fields[1]), Path: string(fields[2])})
	}
	return detail, nil
}

func validOID(value string) bool {
	if len(value) != 12 {
		return false
	}
	for i := 0; i < len(value); i++ {
		if !strings.ContainsRune("0123456789abcdef", rune(value[i])) {
			return false
		}
	}
	return true
}

func validCommitText(value []byte) bool {
	return len(value) <= 256 && utf8.Valid(value) && !bytes.ContainsAny(value, "\x00\r\n\t")
}

// Each record is XY, a space, the UTF-8 path and a NUL. A final empty
// record after a full page indicates at least one more eligible change.
func parseChanges(data []byte) (Changes, error) {
	list := Changes{Files: []Change{}}
	for len(data) != 0 {
		entry, rest, ok := bytes.Cut(data, []byte{0})
		if len(list.Files) == maxChanges && ok && len(entry) == 0 && len(rest) == 0 {
			list.More = true
			break
		}
		if !ok || len(list.Files) == maxChanges || len(entry) < 4 || entry[2] != ' ' ||
			!validStatus(entry[0], entry[1]) || !reviewable(string(entry[3:])) {
			return Changes{}, errGit
		}
		list.Files = append(list.Files, Change{Path: string(entry[3:]), Index: string(entry[0]), Work: string(entry[1])})
		data = rest
	}
	return list, nil
}

func validStatus(index, work byte) bool {
	switch string([]byte{index, work}) {
	case "??", "D?", " A", "DD", "AU", "UD", "UA", "DU", "AA", "UU":
		return true
	}
	return (index != ' ' || work != ' ') &&
		strings.ContainsRune(" AMDT", rune(index)) && strings.ContainsRune(" MDT", rune(work))
}

// Git and diff generation may outlive a project switch. Discard the result
// if either the directory on disk or the workspace revision changed.
func readProject[T any](h *Host, rev int, read func(identity) (T, error)) (T, error) {
	var zero T
	folder, err := h.projectAt(rev)
	if err != nil {
		return zero, err
	}
	if !folder.valid() {
		return zero, errProject
	}
	result, err := read(folder)
	if err != nil {
		return zero, err
	}
	if !folder.valid() {
		return zero, errProject
	}
	if _, err := h.projectAt(rev); err != nil {
		return zero, err
	}
	return result, nil
}

func (h *Host) GitSummary(ctx context.Context, rev int) (GitSummary, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return readProject(h, rev, func(folder identity) (GitSummary, error) {
		summary, err := h.runtime.gitSummary(ctx, folder)
		if err != nil {
			return GitSummary{}, err
		}
		return *summary, nil
	})
}

func (h *Host) GitLog(ctx context.Context, rev int) ([]GitCommit, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return readProject(h, rev, func(folder identity) ([]GitCommit, error) {
		return h.runtime.gitLog(ctx, folder)
	})
}

func (h *Host) GitCommit(ctx context.Context, rev int, id string) (GitCommitDetail, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if !validShortOID(id) {
		return GitCommitDetail{}, errFile
	}
	return readProject(h, rev, func(folder identity) (GitCommitDetail, error) {
		return h.runtime.gitCommit(ctx, folder, id)
	})
}

func (r Runtime) changes(ctx context.Context, folder identity) (Changes, error) {
	data, err := r.queryGit(ctx, folder, coreRead{Operation: "git-view"})
	if err != nil {
		return Changes{}, err
	}
	return parseGitView(data)
}

func parseGitView(data []byte) (Changes, error) {
	records := bytes.SplitN(data, []byte{0}, 7)
	if len(records) != 7 {
		return Changes{}, errGit
	}
	page := records[6]
	n := len(data) - len(page)
	if n > summaryLimit || len(page) > statusLimit {
		return Changes{}, errGit
	}
	summary, err := parseGitSummary(data[:n])
	if err != nil {
		return Changes{}, err
	}
	parsed, err := parseChanges(page)
	if err != nil {
		return Changes{}, err
	}
	parsed.Summary = summary
	return parsed, nil
}

func (h *Host) Changes(ctx context.Context, rev int) (Changes, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	list, err := readProject(h, rev, func(folder identity) (Changes, error) {
		return h.runtime.changes(ctx, folder)
	})
	if err != nil {
		return Changes{}, err
	}
	paths := make([]string, len(list.Files))
	for i, file := range list.Files {
		paths[i] = file.Path
	}
	if err := h.lockRevision(rev); err != nil {
		return Changes{}, err
	}
	h.gitPaths = paths
	list.Writes = h.lastWrite.public()
	h.mu.Unlock()
	return list, nil
}

// A preview must belong to the last bounded page for this workspace. A
// direct request before the panel opens must pass the same listing check.
func (h *Host) inspectProjectFiles(ctx context.Context, rev int, names []string) (map[string]Comparison, error) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	paths := h.gitPaths
	h.mu.RUnlock()
	if paths == nil {
		list, err := h.Changes(ctx, rev)
		if err != nil {
			return nil, err
		}
		for _, file := range list.Files {
			paths = append(paths, file.Path)
		}
	}
	for _, name := range names {
		if !slices.Contains(paths, name) {
			return nil, errFile
		}
	}
	return readProject(h, rev, func(folder identity) (map[string]Comparison, error) {
		return h.runtime.inspectFiles(ctx, folder, names)
	})
}

func (h *Host) Inspect(ctx context.Context, rev int, name string) (Comparison, error) {
	if !reviewable(name) {
		return Comparison{}, errFile
	}
	views, err := h.inspectProjectFiles(ctx, rev, []string{name})
	return views[name], err
}

func (r Runtime) inspectBaseline(ctx context.Context, folder identity, name string, data []byte) (Comparison, error) {
	source, old, ok := bytes.Cut(data, []byte{0})
	if !ok {
		return Comparison{}, errFile
	}
	switch string(source) {
	case "deleted":
		return r.compareText(ctx, name, old, nil)
	case "worktree":
		root, err := openParent(folder, name)
		if err != nil {
			return Comparison{}, err
		}
		defer root.Close()
		current, _, err := readLocal(root, name)
		if err != nil {
			return Comparison{}, err
		}
		return r.compareText(ctx, name, old, current)
	default:
		return Comparison{}, errFile
	}
}
