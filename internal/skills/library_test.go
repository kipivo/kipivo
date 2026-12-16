package skills_test

import (
	"slices"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func example(name string) skills.Package {
	return skills.Package{Files: []skills.File{
		{Path: "references/details.md", Content: "INCLUDE"},
		{Path: "SKILL.md", Content: "---\nname: " + name + "\ndescription: Summarize changes\ntriggers: [周报]\n---\nRead references/details.md"},
		{Path: "templates/extra.md", Content: "OMIT"},
	}}
}
func TestVersionedBindings(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatal(err)
	}
	lib := store.Skills()
	pkg := example("report")
	info, err := lib.Install(ctx, pkg, "")
	if err != nil {
		t.Fatal(err)
	}
	slices.Reverse(pkg.Files)
	parsed, _, err := skills.Parse(pkg)
	if err != nil || parsed.Version != info.Version {
		t.Fatal("unstable package hash")
	}
	if _, err := lib.Resolve(ctx, bot.ID, "/skill:report test", false); err == nil {
		t.Fatal("installed skill enabled itself")
	}
	if err := lib.Bind(ctx, bot.ID, info.Name, info.Version, true, true); err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"/report", "/skill:report summarize", "生成周报"} {
		match, err := lib.Resolve(ctx, bot.ID, input, false)
		if err != nil || match.Automatic == strings.HasPrefix(input, "/") || !strings.Contains(match.Instructions, "INCLUDE") || strings.Contains(match.Instructions, "OMIT") {
			t.Fatal("bad selection", err)
		}
	}
	if match, err := lib.Resolve(ctx, bot.ID, "生成周报", true); err != nil || match.Name != "" {
		t.Fatal("automatic schedule selection")
	}
	if _, err := lib.Resolve(ctx, "other", "/skill:report", false); err == nil {
		t.Fatal("cross-bot access")
	}
	other, err := lib.Install(ctx, example("second"), "")
	if err != nil {
		t.Fatal(err)
	}
	if err := lib.Bind(ctx, bot.ID, other.Name, other.Version, true, true); err != nil {
		t.Fatal(err)
	}
	if _, err := lib.Resolve(ctx, bot.ID, "周报", false); err == nil {
		t.Fatal("ambiguous match")
	}
	pkg.Files[1].Content = strings.Replace(pkg.Files[1].Content, "description:", "disable-model-invocation: true\ndescription:", 1)
	next, err := lib.Install(ctx, pkg, info.Version)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lib.Resolve(ctx, bot.ID, "/skill:report", true); err == nil {
		t.Fatal("update preserved prior consent")
	}
	if err := lib.Bind(ctx, bot.ID, next.Name, next.Version, true, true); err == nil {
		t.Fatal("manual skill enabled automatically")
	}
	if err := lib.Bind(ctx, bot.ID, next.Name, next.Version, true, false); err != nil {
		t.Fatal(err)
	}
	if err := lib.Bind(ctx, bot.ID, info.Name, info.Version, false, false); err == nil {
		t.Fatal("stale disable")
	}
	if err := lib.Remove(ctx, info.Name, info.Version); err == nil {
		t.Fatal("stale removal")
	}
	if err := lib.Remove(ctx, next.Name, next.Version); err != nil {
		t.Fatal(err)
	}
}
func TestRejectUnsafePackages(t *testing.T) {
	for _, name := range []string{"../foo", "references/../../leak.md", "/templates/test.md", "SKILL.md", "scripts/a.js", "assets/a.sh", "references/a\\b.txt"} {
		pkg := example("test")
		pkg.Files[0].Path = name
		if _, _, err := skills.Parse(pkg); err == nil {
			t.Errorf("accepted path %q", name)
		}
	}
	for _, name := range []string{"Bad name", "--", "../x", strings.Repeat("a", 65)} {
		if _, _, err := skills.Parse(example(name)); err == nil {
			t.Error("accepted invalid name")
		}
	}
}
