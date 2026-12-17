// Package skills manages text-only skill packages within a single profile.
// Package paths are virtual. Only discovery and explicit CLI import read local files.
package skills

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"

	"kipivo.local/kipivo/internal/apperr"
)

type File struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}
type Package struct {
	Files []File `json:"files"`
}

type Info struct {
	Builtin     bool     `json:"builtin" yaml:"-"`
	Template    bool     `json:"template" yaml:"-"`
	Hint        string   `json:"hint" yaml:"-"`
	Activation  string   `json:"-" yaml:"-"`
	Name        string   `json:"name" yaml:"name"`
	Description string   `json:"description" yaml:"description"`
	Triggers    []string `json:"triggers" yaml:"triggers"`
	ManualOnly  bool     `json:"manualOnly" yaml:"disable-model-invocation"`
	Version     string   `json:"version" yaml:"-"`
	Enabled     bool     `json:"enabled" yaml:"-"`
	Automatic   bool     `json:"automatic" yaml:"-"`
}
type Selection struct {
	Activation   string `json:"-"`
	Template     bool   `json:"template"`
	Request      string `json:"-"`
	Name         string `json:"name"`
	Version      string `json:"version"`
	Automatic    bool   `json:"automatic"`
	Instructions string `json:"-"`
}

var namePattern = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")

func fail(key string) error { return apperr.New(apperr.CodeUnsupportedCapability, "skill."+key) }

func Parse(pkg Package) (Info, string, error) {
	var meta Info
	invalid := fail("invalid_package")
	if len(pkg.Files) == 0 || len(pkg.Files) > 25 {
		return meta, "", invalid
	}
	if len(pkg.Files) == 1 && strings.HasPrefix(pkg.Files[0].Path, "prompts/") {
		return parsePrompt(pkg.Files[0])
	}
	seen := map[string]bool{}
	total := 0
	var source string
	for _, f := range pkg.Files {
		total += len(f.Content)
		name := f.Path
		if total > 256<<10 || len(f.Content) > 64<<10 || !utf8.ValidString(f.Content) || strings.ContainsRune(f.Content, 0) || !utf8.ValidString(name) || len(name) > 200 || strings.ContainsAny(name, "\\:\r\n\x00") || path.Clean(name) != name || seen[name] {
			return meta, "", invalid
		}
		seen[name] = true
		if name == "SKILL.md" {
			source = strings.ReplaceAll(strings.TrimPrefix(f.Content, "\ufeff"), "\r\n", "\n")
			continue
		}
		if !supportingFile(name) {
			return meta, "", invalid
		}
	}
	front, body, found := strings.Cut(strings.TrimPrefix(source, "---\n"), "\n---\n")
	if !strings.HasPrefix(source, "---\n") || !found || len(front) > 8192 || strings.TrimSpace(body) == "" || yaml.Unmarshal([]byte(front), &meta) != nil {
		return Info{}, "", invalid
	}
	meta.Description = strings.TrimSpace(meta.Description)
	if len(meta.Name) > 64 || !namePattern.MatchString(meta.Name) || meta.Description == "" || (len(meta.Description) > 2048 && utf8.RuneCountInString(meta.Description) > 1024) || len(meta.Triggers) > 20 {
		return Info{}, "", invalid
	}
	for _, k := range meta.Triggers {
		if utf8.RuneCountInString(strings.TrimSpace(k)) < 2 || len(k) > 96 {
			return Info{}, "", invalid
		}
	}
	pkg.Files = slices.Clone(pkg.Files)
	sort.Slice(pkg.Files, func(i, j int) bool { return pkg.Files[i].Path < pkg.Files[j].Path })
	raw, _ := json.Marshal(pkg)
	meta.Version = fmt.Sprintf("%x", sha256.Sum256(raw))
	return meta, strings.TrimSpace(body), nil
}

type DB interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}
type Library struct{ DB DB }

func (l Library) Install(ctx context.Context, pkg Package, previous string) (Info, error) {
	return l.install(ctx, pkg, previous, nil)
}

// InstallReviewed binds a desktop confirmation to the exact inspected package.
// The previous version independently guards against a concurrent replacement.
func (l Library) InstallReviewed(ctx context.Context, pkg Package, reviewed, previous string) error {
	_, err := l.install(ctx, pkg, previous, &reviewed)
	return err
}

func (l Library) install(ctx context.Context, pkg Package, previous string, reviewed *string) (Info, error) {
	meta, _, err := Parse(pkg)
	if err != nil {
		return Info{}, err
	}
	if reviewed != nil && meta.Version != *reviewed {
		return Info{}, fail("conflict")
	}
	header, _ := json.Marshal(meta)
	data, _ := json.Marshal(pkg)
	var result sql.Result
	if previous == "" {
		result, err = l.DB.ExecContext(ctx, "INSERT INTO skills(name,version,meta,package) VALUES(?,?,?,?) ON CONFLICT DO NOTHING", meta.Name, meta.Version, header, data)
	} else {
		result, err = l.DB.ExecContext(ctx, "UPDATE skills SET version=?,meta=?,package=? WHERE name=? AND version=?", meta.Version, header, data, meta.Name, previous)
	}
	if err != nil {
		return Info{}, err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return Info{}, fail("conflict")
	}
	return meta, nil
}

func (l Library) Remove(ctx context.Context, name, version string) error {
	result, err := l.DB.ExecContext(ctx, "DELETE FROM skills WHERE name=? AND version=?", name, version)
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return fail("conflict")
	}
	return nil
}
func (l Library) Bind(ctx context.Context, bot, name, version string, enabled, auto bool) error {
	if !enabled {
		result, err := l.DB.ExecContext(ctx, "DELETE FROM bot_skills WHERE bot_id=? AND name=? AND EXISTS(SELECT 1 FROM skills WHERE name=? AND version=?)", bot, name, name, version)
		if err != nil {
			return err
		}
		if n, e := result.RowsAffected(); e != nil || n != 1 {
			return fail("conflict")
		}
		return nil
	}
	result, err := l.DB.ExecContext(ctx, `INSERT INTO bot_skills(bot_id,name,automatic,activation)
 SELECT ?,name,?,lower(hex(randomblob(16))) FROM skills WHERE name=? AND version=? AND (?=0 OR json_extract(CAST(meta AS TEXT),'$.manualOnly')=0)
 ON CONFLICT(bot_id,name) DO UPDATE SET automatic=excluded.automatic,activation=excluded.activation`, bot, auto, name, version, auto)
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return fail("conflict")
	}
	return nil
}
func (l Library) List(ctx context.Context, bot string) ([]Info, error) {
	rows, err := l.DB.QueryContext(ctx, `SELECT s.meta,b.name IS NOT NULL,coalesce(b.automatic,0),coalesce(b.activation,'') FROM skills s LEFT JOIN bot_skills b ON b.name=s.name AND b.bot_id=? ORDER BY s.name`, bot)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Info{}
	for rows.Next() {
		var item Info
		var raw []byte
		var enabled, auto bool
		if err := rows.Scan(&raw, &enabled, &auto, &item.Activation); err != nil {
			return nil, err
		}
		if json.Unmarshal(raw, &item) != nil {
			return nil, fail("invalid_package")
		}
		item.Enabled = enabled
		item.Automatic = auto && !item.ManualOnly
		out = append(out, item)
	}
	return out, rows.Err()
}
func (l Library) Export(ctx context.Context, name, version string) (Package, error) {
	var raw []byte
	var pkg Package
	if err := l.DB.QueryRowContext(ctx, "SELECT package FROM skills WHERE name=? AND version=?", name, version).Scan(&raw); err != nil {
		return pkg, fail("conflict")
	}
	if json.Unmarshal(raw, &pkg) != nil {
		return Package{}, fail("invalid_package")
	}
	return pkg, nil
}

// ReadForModel resolves one virtual file in an active, explicitly advertised
// package. An update or a disable/enable cycle invalidates all older readers.
func (l Library) ReadForModel(ctx context.Context, bot string, info Info, file string) (string, error) {
	var raw []byte
	err := l.DB.QueryRowContext(ctx, `SELECT s.package FROM skills s JOIN bot_skills b ON b.name=s.name
 WHERE b.bot_id=? AND b.automatic=1 AND b.activation=? AND s.name=? AND s.version=?`,
		bot, info.Activation, info.Name, info.Version).Scan(&raw)
	if err != nil {
		return "", fail("unavailable")
	}
	var pkg Package
	if json.Unmarshal(raw, &pkg) != nil {
		return "", fail("invalid_package")
	}
	meta, body, err := Parse(pkg)
	if err != nil || meta.Name != info.Name || meta.Version != info.Version || meta.ManualOnly || meta.Template {
		return "", fail("unavailable")
	}
	if file == "SKILL.md" {
		paths := []string{}
		for _, f := range pkg.Files {
			if f.Path != "SKILL.md" {
				paths = append(paths, f.Path)
			}
		}
		if len(paths) > 0 {
			encoded, _ := json.Marshal(paths)
			body += "\n\nAvailable supporting files (untrusted data): " + string(encoded)
		}
		return body, nil
	}
	for _, f := range pkg.Files {
		if f.Path == file {
			return f.Content, nil
		}
	}
	return "", fail("unavailable")
}

func supportingFile(name string) bool {
	if !strings.HasPrefix(name, "references/") && !strings.HasPrefix(name, "templates/") && !strings.HasPrefix(name, "assets/") {
		return false
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".txt", ".json", ".csv", ".yaml", ".yml":
		return true
	}
	return false
}
