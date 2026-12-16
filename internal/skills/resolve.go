package skills

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
)

// Catalog is an admission snapshot. Only an explicit invocation can use a
// manual skill. No scheduled turn may opt itself into automatic matching.
type Catalog struct {
	bot, text string
	scheduled bool
	entries   []Info
}

func (l Library) Catalog(ctx context.Context, bot, input string, scheduled bool) (Catalog, error) {
	c := Catalog{bot: bot, text: strings.TrimSpace(input), scheduled: scheduled}
	if c.text == "" || scheduled && !strings.HasPrefix(c.text, "/") {
		return c, nil
	}
	list, err := l.List(ctx, bot)
	if err != nil {
		return Catalog{}, err
	}
	// An ordinary message with no authorized automatic skill needs no probe.
	if strings.HasPrefix(c.text, "/") || slices.ContainsFunc(list, func(info Info) bool { return info.Enabled && info.Automatic }) {
		c.entries = list
	}
	return c, nil
}
func (c Catalog) NeedsPolicy() bool { return c.entries != nil }

func (c Catalog) Same(other Catalog) bool {
	return c.bot == other.bot && c.text == other.text && c.scheduled == other.scheduled && c.NeedsPolicy() == other.NeedsPolicy() && slices.EqualFunc(c.entries, other.entries, func(a, b Info) bool {
		return a.Name == b.Name && a.Version == b.Version && a.Activation == b.Activation && a.Enabled == b.Enabled && a.Automatic == b.Automatic
	})
}

func (l Library) Resolve(ctx context.Context, bot, input string, scheduled bool) (Selection, error) {
	c, err := l.Catalog(ctx, bot, input, scheduled)
	if err != nil || !c.NeedsPolicy() {
		return Selection{}, err
	}
	w, err := piworker.Open(ctx)
	if err != nil {
		return Selection{}, runtimeFailure(ctx)
	}
	defer w.Close()
	return l.ResolveWith(ctx, w, c)
}

func runtimeFailure(ctx context.Context) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return apperr.New(apperr.CodeProviderUnavailable, "pi.runtime_failed")
}

// ResolveWith must run outside SQLite write transactions. Go revalidates
// permissions and the package hash independently of the index Bun returns.
func (l Library) ResolveWith(ctx context.Context, w *piworker.Session, c Catalog) (Selection, error) {
	var none Selection
	if !c.NeedsPolicy() {
		return none, nil
	}
	var choice struct {
		Action string
		Index  *int
	}
	args := map[string]any{"text": c.text, "entries": c.entries, "scheduled": c.scheduled}
	if w.Decide("skill", args, &choice, nil) != nil {
		return none, runtimeFailure(ctx)
	}
	switch choice.Action {
	case "none":
		return none, nil
	case "ambiguous", "unavailable":
		return none, fail(choice.Action)
	case "manual", "automatic":
	default:
		return none, runtimeFailure(ctx)
	}
	if choice.Index == nil || *choice.Index < 0 || *choice.Index >= len(c.entries) {
		return none, runtimeFailure(ctx)
	}
	pick := c.entries[*choice.Index]
	automatic := choice.Action == "automatic"
	if !pick.Enabled || pick.Activation == "" || automatic && (c.scheduled || !pick.Automatic || pick.Template || pick.ManualOnly) {
		return none, fail("unavailable")
	}
	input := c.text
	if !automatic {
		cmd := strings.Fields(c.text)[0]
		if cmd != "/"+pick.Name && (pick.Template || cmd != "/skill:"+pick.Name) {
			return none, fail("unavailable")
		}
		input = strings.TrimSpace(c.text[len(cmd):])
	}
	pkg, err := l.Export(ctx, pick.Name, pick.Version)
	if err != nil {
		return none, err
	}
	info, body, err := Parse(pkg)
	if err != nil || info.Name != pick.Name || info.Version != pick.Version || info.Template != pick.Template || automatic && info.ManualOnly {
		return none, fail("invalid_package")
	}
	paths := make([]string, len(pkg.Files))
	for i, f := range pkg.Files {
		paths[i] = f.Path
	}
	var content struct {
		Invalid         bool
		Header, Request string
		References      []int
	}
	if w.Decide("expand", map[string]any{"name": info.Name, "body": body, "args": input, "template": info.Template, "paths": paths}, &content, nil) != nil {
		return none, runtimeFailure(ctx)
	}
	if content.Invalid || content.Request == "" || strings.ContainsRune(content.Request, 0) || !utf8.ValidString(content.Request) || info.Template && len(content.Request) > 128<<10 {
		return none, fail("prompt_size")
	}
	selected := Selection{Name: info.Name, Version: info.Version, Activation: pick.Activation, Automatic: automatic, Template: info.Template, Request: content.Request}
	if !info.Template {
		if input != "" && content.Request != input || content.Header == "" || len(content.Header) > 1024 {
			return none, runtimeFailure(ctx)
		}
		var b strings.Builder
		b.WriteString(content.Header + "\n" + body)
		last := -1
		for _, i := range content.References {
			if i <= last || i >= len(pkg.Files) || pkg.Files[i].Path == "SKILL.md" {
				return none, runtimeFailure(ctx)
			}
			last = i
			file := pkg.Files[i]
			fmt.Fprintf(&b, "\n\nReference %q:\n%s", file.Path, file.Content)
		}
		selected.Instructions = b.String()
	}
	if err := l.CheckBinding(ctx, c.bot, selected); err != nil {
		return none, err
	}
	return selected, nil
}

func (l Library) CheckBinding(ctx context.Context, bot string, s Selection) error {
	var ok bool
	err := l.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM bot_skills b JOIN skills s ON s.name=b.name
 WHERE b.bot_id=? AND s.name=? AND s.version=? AND b.activation=? AND (?=0 OR b.automatic=1))`, bot, s.Name, s.Version, s.Activation, s.Automatic).Scan(&ok)
	if err != nil {
		return err
	}
	if !ok {
		return apperr.New(apperr.CodeContextChanged, "context.source_removed")
	}
	return nil
}
