package host

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	maxSkillFileBytes = 16 << 10
	maxSkillsListed   = 64
)

type skillSummary struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"` // project | profile
}

func parseSkillFrontmatter(raw string) (name, desc string) {
	if !strings.HasPrefix(raw, "---") {
		return "", ""
	}
	rest := raw[3:]
	end := strings.Index(rest, "\n---")
	if end < 0 {
		return "", ""
	}
	for _, line := range strings.Split(rest[:end], "\n") {
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch k {
		case "name":
			name = v
		case "description":
			desc = v
		}
	}
	return name, desc
}

func (j job) discoverSkills() ([]skillSummary, map[string]string) {
	var list []skillSummary
	paths := map[string]string{}
	scan := func(root, source string) {
		if root == "" {
			return
		}
		entries, err := os.ReadDir(root)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(list) >= maxSkillsListed {
				break
			}
			if strings.HasPrefix(e.Name(), ".") {
				continue
			}
			skillPath := filepath.Join(root, e.Name(), "SKILL.md")
			raw, err := os.ReadFile(skillPath)
			if err != nil || len(raw) == 0 {
				continue
			}
			if len(raw) > maxSkillFileBytes {
				raw = raw[:maxSkillFileBytes]
			}
			name, desc := parseSkillFrontmatter(string(raw))
			if name == "" {
				name = e.Name()
			}
			if _, dup := paths[name]; dup {
				continue
			}
			paths[name] = skillPath
			list = append(list, skillSummary{Name: name, Description: desc, Source: source})
		}
	}
	if j.folder.path != "" {
		scan(filepath.Join(j.folder.path, ".agents", "skills"), "project")
		scan(filepath.Join(j.folder.path, "skills"), "project")
	}
	if j.runtime.Profile != "" {
		scan(filepath.Join(j.runtime.Profile, "skills"), "profile")
	}
	slices.SortFunc(list, func(a, b skillSummary) int { return strings.Compare(a.Name, b.Name) })
	return list, paths
}

func (t *tools) runSkillTool(raw json.RawMessage) (string, error) {
	var in struct {
		Action string `json:"action"` // list | load
		Name   string `json:"name"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", errInvalid
	}
	list, paths := t.job.discoverSkills()
	switch in.Action {
	case "", "list":
		out, _ := json.Marshal(list)
		return string(out), nil
	case "load":
		name := strings.TrimSpace(in.Name)
		p, ok := paths[name]
		if !ok {
			return "", errInvalid
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return "", errFile
		}
		if len(data) > maxSkillFileBytes {
			data = append(data[:maxSkillFileBytes], []byte("\n[truncated]")...)
		}
		return string(data), nil
	default:
		return "", errInvalid
	}
}
