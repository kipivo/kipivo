package skills

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Discovery returns metadata only. The desktop can request a preview by
// fingerprint, never by supplying a filesystem path.
type Candidate struct {
	ID       string `json:"id"`
	Origin   string `json:"origin"`
	Info     Info   `json:"info"`
	root     string
	relative string
}

func Discover(home, project string) []Candidate {
	out := []Candidate{}
	scan := func(base, prefix, dir string, template bool) {
		if !filepath.IsAbs(base) || len(out) >= 128 {
			return
		}
		parent, err := os.OpenRoot(base)
		if err != nil {
			return
		}
		defer parent.Close()
		current := ""
		for _, part := range strings.Split(dir, "/") {
			current = path.Join(current, part)
			st, err := parent.Lstat(current)
			if err != nil || !st.IsDir() {
				return
			}
		}
		root, err := parent.OpenRoot(dir)
		if err != nil {
			return
		}
		defer root.Close()
		remaining := 2048
		_ = fs.WalkDir(root.FS(), ".", func(rel string, d fs.DirEntry, err error) error {
			remaining--
			if remaining < 0 || len(out) >= 128 {
				return fs.SkipAll
			}
			if err != nil || d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if rel != "." && strings.HasPrefix(d.Name(), ".") {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				if rel != "." && (template || strings.Count(rel, "/") >= 8 || d.Name() == "node_modules") {
					return fs.SkipDir
				}
				if rel != "." {
					if st, e := root.Lstat(path.Join(rel, "SKILL.md")); e == nil && st.Mode().IsRegular() {
						if c, ok := candidate(root, base, prefix, dir, path.Join(rel, "SKILL.md"), false); ok {
							out = append(out, c)
						}
						return fs.SkipDir
					}
				}
				return nil
			}
			if path.Dir(rel) == "." && strings.HasSuffix(rel, ".md") {
				if c, ok := candidate(root, base, prefix, dir, rel, template); ok {
					out = append(out, c)
				}
			}
			return nil
		})
	}
	scan(home, "~/", ".pi/agent/skills", false)
	scan(home, "~/", ".agents/skills", false)
	scan(home, "~/", ".pi/agent/prompts", true)
	if project != "" {
		scan(project, "./", ".pi/skills", false)
		scan(project, "./", ".agents/skills", false)
		scan(project, "./", ".pi/prompts", true)
	}
	return out
}

func candidate(root *os.Root, base, prefix, dir, rel string, template bool) (Candidate, bool) {
	text, err := readRegular(root, rel, 64<<10)
	if err != nil {
		return Candidate{}, false
	}
	key := "SKILL.md"
	if template {
		key = "prompts/" + path.Base(rel)
	}
	info, _, err := Parse(Package{Files: []File{{Path: key, Content: text}}})
	if err != nil {
		return Candidate{}, false
	}
	origin := prefix + dir + "/" + rel
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(origin+"\x00"+info.Version)))
	return Candidate{ID: id, Origin: origin, Info: info, root: base, relative: path.Join(dir, rel)}, true
}

func readRegular(root *os.Root, rel string, limit int64) (string, error) {
	invalid := fail("invalid_package")
	st, err := root.Lstat(rel)
	if err != nil || !st.Mode().IsRegular() || st.Size() > limit {
		return "", invalid
	}
	file, err := root.Open(rel)
	if err != nil {
		return "", invalid
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(st, opened) || !opened.Mode().IsRegular() {
		return "", invalid
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(data)) > limit {
		return "", invalid
	}
	return string(data), nil
}

func (c Candidate) Package() (Package, error) {
	if c.root == "" || c.relative == "" {
		return Package{}, fail("unavailable")
	}
	root, err := os.OpenRoot(c.root)
	if err != nil {
		return Package{}, fail("unavailable")
	}
	defer root.Close()
	current := ""
	for _, part := range strings.Split(path.Dir(c.relative), "/") {
		current = path.Join(current, part)
		st, err := root.Lstat(current)
		if err != nil || !st.IsDir() {
			return Package{}, fail("unavailable")
		}
	}
	parent, err := root.OpenRoot(path.Dir(c.relative))
	if err != nil {
		return Package{}, fail("unavailable")
	}
	defer parent.Close()
	name := path.Base(c.relative)
	pkg, err := loadPackage(parent, name, c.Info.Template, name == "SKILL.md")
	if err != nil {
		return Package{}, err
	}
	// The entry file must still match the chosen discovery result.
	info, _, err := Parse(Package{Files: pkg.Files[:1]})
	if err != nil || info.Version != c.Info.Version {
		return Package{}, fail("conflict")
	}
	return pkg, nil
}

// LoadPath is restricted to CLI arguments. The desktop bridge exposes only
// Candidate.Package after matching a freshly discovered fingerprint.
func LoadPath(filename string, template bool) (Package, error) {
	st, err := os.Lstat(filename)
	if err != nil || st.Mode()&fs.ModeSymlink != 0 {
		return Package{}, fail("invalid_package")
	}
	dir, name := filepath.Dir(filename), filepath.Base(filename)
	if st.IsDir() {
		if template {
			return Package{}, fail("invalid_package")
		}
		dir, name = filename, "SKILL.md"
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Package{}, fail("invalid_package")
	}
	defer root.Close()
	return loadPackage(root, name, template, !template && name == "SKILL.md")
}

func loadPackage(root *os.Root, name string, template, withFiles bool) (Package, error) {
	var pkg Package
	if !template && strings.HasSuffix(name, ".json") {
		raw, err := readRegular(root, name, 1<<20)
		if err != nil || json.Unmarshal([]byte(raw), &pkg) != nil {
			return Package{}, fail("invalid_package")
		}
	} else {
		text, err := readRegular(root, name, 64<<10)
		if err != nil {
			return Package{}, err
		}
		key := "SKILL.md"
		if template {
			key = "prompts/" + name
		}
		pkg.Files = []File{{Path: key, Content: text}}
		if withFiles {
			remaining := 2048
			size := len(text)
			for _, folder := range []string{"references", "templates", "assets"} {
				if st, err := root.Lstat(folder); err != nil || !st.IsDir() {
					continue
				}
				err := fs.WalkDir(root.FS(), folder, func(rel string, d fs.DirEntry, err error) error {
					remaining--
					if err != nil || remaining < 0 || len(rel) > 200 {
						return fail("invalid_package")
					}
					if d.IsDir() {
						if strings.HasPrefix(d.Name(), ".") {
							return fs.SkipDir
						}
						return nil
					}
					if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".") || !supportingFile(rel) {
						return nil
					}
					if len(pkg.Files) >= 25 {
						return fail("invalid_package")
					}
					body, err := readRegular(root, rel, 64<<10)
					size += len(body)
					if err != nil || size > 256<<10 {
						return fail("invalid_package")
					}
					pkg.Files = append(pkg.Files, File{Path: rel, Content: body})
					return nil
				})
				if err != nil {
					return Package{}, err
				}
			}
		}
	}
	_, _, err := Parse(pkg)
	return pkg, err
}
