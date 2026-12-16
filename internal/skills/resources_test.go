package skills_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func TestDefaultResourcesAndPromptExpansion(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Bots().Create(ctx, storage.Bot{ID: "other", Name: "Other"}); err != nil {
		t.Fatal(err)
	}
	lib := db.Skills()
	for _, bot := range []string{sqlite.DefaultBotID, "other"} {
		rows, err := lib.List(ctx, bot)
		if err != nil || len(rows) != 8 {
			t.Fatal("missing built-in commands", err)
		}
		for _, row := range rows {
			if !row.Builtin || !row.Enabled || row.Automatic || row.Activation == "" {
				t.Fatal("invalid defaults")
			}
		}
		for name, tools := range map[string][]string{"search": {"web_search"}, "research": {"web_search", "fetch_content"}, "read": {"fetch_content"}} {
			sel, err := lib.Resolve(ctx, bot, "/"+name+" example", false)
			if err != nil || sel.Request != "example" {
				t.Fatal(name, err)
			}
			for _, tool := range tools {
				if !strings.Contains(sel.Instructions, tool) {
					t.Fatal("missing tool", name, tool)
				}
			}
		}
		sel, err := lib.Resolve(ctx, bot, "/skill:summarize example", false)
		if err != nil || sel.Request != "example" || sel.Template || sel.Instructions == "" {
			t.Fatal("explicit command", err)
		}
		if _, err := lib.Resolve(ctx, bot, "/skill:translate example", false); err == nil {
			t.Fatal("template accepted as a skill")
		}
		prompt, err := lib.Resolve(ctx, bot, `/translate "British English" test case`, false)
		if err != nil || !prompt.Template || prompt.Instructions != "" || !strings.Contains(prompt.Request, "British English") || !strings.HasSuffix(prompt.Request, "test case") {
			t.Fatal("template substitution", err)
		}
		if err := lib.Bind(ctx, bot, prompt.Name, prompt.Version, true, true); err == nil {
			t.Fatal("automatic template allowed")
		}
	}
	if err := lib.SeedDefaults(ctx, skills.Defaults()); err != nil {
		t.Fatal(err)
	}
	pkg := skills.Package{Files: []skills.File{{Path: "prompts/demo.md", Content: "---\r\nargument-hint: '[text]'\r\n---\r\n$1|$2|$@|$ARGUMENTS|${1:-first}|${@:-all}|${@:2}|${@:2:1}"}}}
	info, err := lib.Install(ctx, pkg, "")
	if err != nil || !info.Template || info.Hint != "[text]" || info.Description == "" {
		t.Fatal("prompt header", err)
	}
	if err := lib.Bind(ctx, sqlite.DefaultBotID, info.Name, info.Version, true, false); err != nil {
		t.Fatal(err)
	}
	if _, err := lib.Resolve(ctx, "other", "/demo five", false); err == nil {
		t.Fatal("cross-bot prompt")
	}
	for input, want := range map[string]string{
		"/demo":              "||||first|all||",
		`/demo "a b" c d`:    "a b|c|a b c d|a b c d|a b|a b c d|c d|c",
		`/demo doesn't '$1'`: "doesn't|$1|doesn't $1|doesn't $1|doesn't|doesn't $1|$1|$1",
		`/demo "a \"b\"" x`:  `a "b"|x|a "b" x|a "b" x|a "b"|a "b" x|x|x`,
		`/demo "open text`:   `"open|text|"open text|"open text|"open|"open text|text|text`,
	} {
		s, err := lib.Resolve(ctx, sqlite.DefaultBotID, input, false)
		if err != nil || s.Request != want {
			t.Fatal("wrong prompt expansion", err)
		}
	}
	if _, err := lib.Resolve(ctx, sqlite.DefaultBotID, "/demo "+strings.Repeat("x", 65536), false); err == nil {
		t.Fatal("prompt amplification accepted")
	}
}

func TestLocalPiDiscoveryAndPackageBoundaries(t *testing.T) {
	home, project := t.TempDir(), t.TempDir()
	write := func(base, rel, data string) string {
		filename := filepath.Join(base, rel)
		if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filename, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		return filename
	}
	src := "---\nname: testing\ndescription: Test text\n---\nprivate-body"
	entry := write(home, ".pi/agent/skills/topic/demo/SKILL.md", src)
	dir := filepath.Dir(entry)
	write(dir, "references/a.md", "reference-private")
	write(dir, "scripts/skip.js", "ignored")
	write(dir, "assets/b.png", "ignored")
	write(home, ".pi/agent/prompts/edit.md", "Edit $@")
	write(home, ".pi/agent/prompts/nested/edit.md", "ignored")
	write(home, ".agents/skills/item/SKILL.md", strings.Replace(src, "testing", "agent", 1))
	write(project, ".pi/skills/project/SKILL.md", src)
	write(project, ".agents/skills/team/SKILL.md", src)
	other := write(home, "unrelated/SKILL.md", src)
	if err := os.Symlink(other, filepath.Join(dir, "references", "other.md")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Dir(other), filepath.Join(home, ".agents", "skills", "link")); err != nil {
		t.Fatal(err)
	}
	local := skills.Discover(home, "")
	if len(local) != 3 || len(skills.Discover(home, project)) != 5 {
		t.Fatal("discovery scope")
	}
	data, _ := json.Marshal(local)
	if strings.Contains(string(data), "private") || strings.Contains(string(data), home) {
		t.Fatal("discovery leaked file contents or host paths")
	}
	var selected skills.Candidate
	for _, candidate := range local {
		pkg, err := candidate.Package()
		if err != nil {
			t.Fatal(err)
		}
		if candidate.Info.Name == "testing" {
			selected = candidate
			if len(pkg.Files) != 2 || pkg.Files[1].Path != "references/a.md" {
				t.Fatal("included an unexpected file")
			}
		}
	}
	pkg, err := skills.LoadPath(dir, false)
	if err != nil || len(pkg.Files) != 2 {
		t.Fatal("directory import", err)
	}
	write(dir, "SKILL.md", src+" changed")
	if _, err := selected.Package(); err == nil {
		t.Fatal("stale preview accepted")
	}
	if err := os.Remove(entry); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, entry); err != nil {
		t.Fatal(err)
	}
	if _, err := skills.LoadPath(dir, false); err == nil {
		t.Fatal("symlink entry accepted")
	}
}

func TestSkillDisclosureAndActivation(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bot := sqlite.DefaultBotID
	lib := db.Skills()
	pkg := example("report")
	pkg.Files = append(pkg.Files, skills.File{Path: "references/detail.md", Content: "OMIT"})
	meta, err := lib.Install(ctx, pkg, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := lib.Bind(ctx, bot, meta.Name, meta.Version, true, true); err != nil {
		t.Fatal(err)
	}
	sel, err := lib.Resolve(ctx, bot, "/skill:report templates/extra.md", false)
	if err != nil || strings.Contains(sel.Instructions, "OMIT") || !strings.Contains(sel.Instructions, "INCLUDE") {
		t.Fatal("unreferenced file disclosure", err)
	}
	var activated skills.Info
	list, err := lib.List(ctx, bot)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range list {
		if s.Name == meta.Name {
			activated = s
		}
	}
	text, err := lib.ReadForModel(ctx, bot, activated, "SKILL.md")
	if err != nil || !strings.Contains(text, "templates/extra.md") || strings.Contains(text, "OMIT") {
		t.Fatal("expected file names only", err)
	}
	if _, err := lib.ReadForModel(ctx, bot, activated, "../other"); err == nil {
		t.Fatal("unlisted file")
	}
	if text, err := lib.ReadForModel(ctx, bot, activated, "references/details.md"); err != nil || text != "INCLUDE" {
		t.Fatal("read reference", err)
	}
	for _, on := range []bool{false, true} {
		if err := lib.Bind(ctx, bot, meta.Name, meta.Version, on, on); err != nil {
			t.Fatal(err)
		}
		if _, err := lib.ReadForModel(ctx, bot, activated, "SKILL.md"); err == nil {
			t.Fatal("revoked file access")
		}
	}
}
