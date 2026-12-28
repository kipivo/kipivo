package host

import (
	"context"
	"os"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	listDirectory = "list_directory"
	recentFiles   = "recent_files"
	filePageSize  = 100
	maxListing    = 25000
)

type FileQuery struct {
	Mode          string `json:"mode"`
	Directory     string `json:"directory,omitempty"`
	Query         string `json:"query,omitempty"`
	Offset        int    `json:"offset,omitempty"`
	Cursor        string `json:"cursor,omitempty"`
	RespectIgnore bool   `json:"respectIgnore,omitempty"`
}

type FileEntry struct {
	Path      string `json:"path"`
	Directory bool   `json:"directory,omitempty"`
	Modified  int64  `json:"modified,omitempty"`
	Line      int    `json:"line,omitempty"`
	Excerpt   string `json:"excerpt,omitempty"`
	Version   string `json:"version,omitempty"`
}

type FilePage struct {
	Entries []FileEntry `json:"entries"`
	More    bool        `json:"more"`
	Next    int         `json:"next,omitempty"`
	Cursor  string      `json:"cursor,omitempty"`
	Reset   bool        `json:"reset,omitempty"`
	Limited bool        `json:"limited"`
}

type ProjectFile struct {
	Path    string `json:"path"`
	Text    string `json:"text"`
	Version string `json:"version"`
}

func visibleFileName(name string) bool {
	return reviewable(name) && strings.IndexFunc(name, unicode.IsControl) < 0
}

func readProjectFile(folder identity, name string) (ProjectFile, os.FileInfo, error) {
	if !visibleFileName(name) {
		return ProjectFile{}, nil, errFile
	}
	parent, err := openParent(folder, name)
	if err != nil {
		return ProjectFile{}, nil, err
	}
	defer parent.Close()
	data, info, err := readLocal(parent, name)
	if err != nil || !sameParent(folder, name, parent) {
		return ProjectFile{}, nil, errFile
	}
	text := string(data)
	return ProjectFile{Path: name, Text: text, Version: fileVersion(folder, name, text)}, info, nil
}

func fileVersion(folder identity, name, text string) string {
	return fingerprint([]byte(folder.key() + "\x00" + name + "\x00" + text))
}

func (h *Host) ProjectFile(rev int, name string) (ProjectFile, error) {
	return readProject(h, rev, func(folder identity) (ProjectFile, error) {
		file, _, err := readProjectFile(folder, name)
		return file, err
	})
}

func (h *Host) ProjectFiles(ctx context.Context, rev int, q FileQuery) (FilePage, error) {
	if !validPageCursor(q.Mode == "directory" || q.Mode == "recent", q.Offset, q.Cursor) {
		return FilePage{}, errInvalid
	}
	if q.Offset < 0 || q.Offset >= maxListing || len(q.Query) > 512 || !utf8.ValidString(q.Query) || strings.IndexFunc(q.Query, unicode.IsControl) >= 0 || (q.Directory != "" && (q.Mode != "directory" || !visibleFileName(q.Directory))) {
		return FilePage{}, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return readProject(h, rev, func(folder identity) (FilePage, error) {
		j := job{runtime: h.runtime, folder: folder}
		switch q.Mode {
		case "directory", "recent":
			return j.listFiles(ctx, q)
		case "name", "content", "symbol":
			if q.Mode != "name" && strings.TrimSpace(q.Query) == "" {
				return FilePage{}, errInvalid
			}
			page := FilePage{Entries: []FileEntry{}}
			err := page.find(ctx, j, q)
			return page, err
		default:
			return FilePage{}, errInvalid
		}
	})
}

func (p *FilePage) find(ctx context.Context, j job, q FileQuery) error {
	a := analysisQuery{Query: q.Query, Offset: q.Offset, Scope: "project"}
	if !q.RespectIgnore {
		a.Scope = "visible"
	}
	op := "search"
	switch q.Mode {
	case "name":
		op = "files"
	case "symbol":
		op = "find_symbol"
		a.Scope = ""
	default:
		a.Mode = "literal-i"
	}
	page, err := j.analyze(ctx, op, a)
	if ctx.Err() != nil {
		p.Limited = true
		return nil
	}
	if err != nil {
		return err
	}
	p.Limited, p.More = page.Limited, page.More
	if page.More {
		p.Next = q.Offset + len(page.Hits)
	}
	if op == "files" {
		files, err := j.checkedFiles(ctx, page.Hits)
		if err != nil {
			return err
		}
		for _, hit := range page.Hits {
			if entry, ok := files[hit.Path]; ok && !entry.Directory {
				p.Entries = append(p.Entries, entry)
			} else {
				p.Limited = true
			}
		}
		return nil
	}
	pattern := literalSearch(q.Query)
	width := max(180, utf8.RuneCountInString(q.Query)+48)
	var source sourceLines
	for _, hit := range page.Hits {
		if ctx.Err() != nil {
			p.Limited = true
			break
		}
		if !source.verified(j.folder, hit, maxView) {
			p.Limited = true
			continue
		}
		line := strings.TrimSuffix(source.lines[hit.Line-1], "\r")
		match := pattern.FindStringIndex(line)
		if match == nil {
			p.Limited = true
			continue
		}
		p.Entries = append(p.Entries, FileEntry{Path: hit.Path, Line: hit.Line, Version: source.version, Excerpt: searchExcerpt(line, match[0], 48, width)})
	}
	return nil
}
