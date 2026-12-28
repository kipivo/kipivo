package host

import (
	"context"
	jsonv2 "encoding/json/v2"
	"os"
	"path"
	"strings"
)

// The file browser receives metadata only. Text, version stamps and excerpts
// can only be supplied by a separate, local, verified file read.
type listingEntry struct {
	Path      string `json:"path"`
	Directory *bool  `json:"directory"`
	Modified  *int64 `json:"modified"`
}

func (e listingEntry) valid(q FileQuery) bool {
	if e.Directory == nil || e.Modified == nil || !visibleFileName(e.Path) {
		return false
	}
	if q.Mode == "recent" {
		return !*e.Directory
	}
	parent, _ := path.Split(e.Path)
	return strings.TrimSuffix(parent, "/") == q.Directory
}

func (e listingEntry) precedes(next listingEntry, recent bool) bool {
	if *e.Directory != *next.Directory {
		return *e.Directory
	}
	if recent && *e.Modified != *next.Modified {
		return *e.Modified > *next.Modified
	}
	return e.Path < next.Path
}

func (j job) listFiles(ctx context.Context, q FileQuery) (FilePage, error) {
	op := listDirectory
	if q.Mode == "recent" {
		op = recentFiles
	}
	raw, err := j.analysisData(ctx, op, analysisQuery{Path: q.Directory, Offset: q.Offset, Cursor: q.Cursor})
	if err != nil {
		return FilePage{}, err
	}
	return j.checkedListing(ctx, q, raw)
}

type directoryListing struct {
	Entries []listingEntry `json:"entries"`
	Limited *bool          `json:"limited"`
	More    *bool          `json:"more"`
	Cursor  string         `json:"cursor,omitempty"`
	Reset   bool           `json:"reset"`
}

func listingCursor(value string) bool {
	return len(value) == 64 && isHex(value) && strings.ToLower(value) == value
}

// Listing offsets count raw candidates and are never sufficient on their own.
// Other project queries retain their independent offset semantics.
func validPageCursor(listing bool, offset int, cursor string) bool {
	if !listing || offset == 0 {
		return cursor == ""
	}
	return listingCursor(cursor)
}

func (l directoryListing) valid(q FileQuery) bool {
	if l.Entries == nil || l.Limited == nil || l.More == nil {
		return false
	}
	if l.Reset && (q.Cursor == "" || q.Offset == 0) {
		return false
	}
	if *l.More != (l.Cursor != "") || *l.More && !listingCursor(l.Cursor) {
		return false
	}
	n := len(l.Entries)
	end := l.end(q.Offset)
	if n > filePageSize || end > maxListing || *l.More && (n != filePageSize || end >= maxListing) {
		return false
	}
	seen := make(map[string]bool, n)
	for i, e := range l.Entries {
		if !e.valid(q) || seen[e.Path] || i > 0 && !l.Entries[i-1].precedes(e, q.Mode == "recent") {
			return false
		}
		seen[e.Path] = true
	}
	return true
}

func (l directoryListing) end(offset int) int {
	if l.Reset {
		offset = 0
	}
	return offset + len(l.Entries)
}

func (j job) checkedListing(ctx context.Context, q FileQuery, data []byte) (FilePage, error) {
	var response directoryListing
	if jsonv2.Unmarshal(data, &response, jsonv2.RejectUnknownMembers(true)) != nil || !response.valid(q) {
		return FilePage{}, errWorker
	}
	items := response.Entries
	page := FilePage{Entries: []FileEntry{}, Limited: *response.Limited, More: *response.More, Cursor: response.Cursor, Reset: response.Reset}
	if page.More {
		page.Next = response.end(q.Offset)
	}
	paths := make([]string, len(items))
	for i, item := range items {
		paths[i] = item.Path
	}
	checked, err := j.checkedPaths(ctx, paths)
	if err != nil {
		return FilePage{}, err
	}
	for _, e := range items {
		item, ok := checked[e.Path]
		if !ok || item.Directory != *e.Directory || item.Modified != *e.Modified {
			page.Limited = true
			continue
		}
		page.Entries = append(page.Entries, item)
	}
	return page, nil
}

// Pin the project once per page and each parent once per group. Only
// release a group's metadata if the same parent is still reachable.
func (j job) checkedPaths(ctx context.Context, names []string) (map[string]FileEntry, error) {
	groups := make(map[string][]string)
	for _, name := range names {
		if !visibleFileName(name) {
			return nil, errWorker
		}
		dir, _ := path.Split(name)
		dir = strings.TrimSuffix(dir, "/")
		groups[dir] = append(groups[dir], name)
	}
	root, err := openDirectory(j.folder, "", false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	checked := make(map[string]FileEntry, len(names))
	for dir, paths := range groups {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		for _, entry := range checkedSiblings(ctx, root, dir, paths) {
			checked[entry.Path] = entry
		}
	}
	if !j.folder.valid() {
		return nil, errProject
	}
	return checked, ctx.Err()
}

func listingParent(root *os.Root, dir string) (*os.Root, error) {
	dup, err := root.OpenRoot(".")
	if err != nil {
		return nil, err
	}
	return descendDirectory(dup, dir, false)
}

func checkedSiblings(ctx context.Context, root *os.Root, dir string, paths []string) []FileEntry {
	parent, err := listingParent(root, dir)
	if err != nil {
		return nil
	}
	defer parent.Close()
	entries := make([]FileEntry, 0, len(paths))
	for _, name := range paths {
		if ctx.Err() != nil {
			return nil
		}
		base := path.Base(name)
		info, err := parent.Lstat(base)
		if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() && !isSingleFile(parent, base, info) {
			continue
		}
		entries = append(entries, FileEntry{Path: name, Directory: info.IsDir(), Modified: info.ModTime().UnixMilli()})
	}
	current, err := listingParent(root, dir)
	if err != nil {
		return nil
	}
	defer current.Close()
	if !sameDirectory(current, parent) {
		return nil
	}
	return entries
}
