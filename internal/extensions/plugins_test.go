package extensions_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

const stats = `
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
export default function(pi:ExtensionAPI) {
  if (["process", "fetch", "Bun", "require", "Deno", "WebSocket", "std", "os"].some(key => key in globalThis)) throw Error();
  pi.registerTool({
    name: "text_stats", description: "Count characters",
    parameters: Type.Object({ text: Type.String(), unit: Type.Optional(StringEnum(["character"])) }),
    async execute(id, params, signal, _update, ctx) {
      if (ctx.hasUI || signal.aborted) throw Error();
      return {content:[{type:"text", text:id+":"+Array.from(params.text).length}], details:{}};
    }
  });
}`

func TestPluginLifecycle(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if db != nil {
			_ = db.Close()
		}
	}()
	bot, err := db.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Bots().Create(ctx, storage.Bot{ID: "another", Name: "Another"}); err != nil {
		t.Fatal(err)
	}
	lib := db.Plugins()
	info, err := extensions.InspectPlugin(ctx, "stats", stats)
	if err != nil || len(info.Tools) != 1 || info.Tools[0].Name != "text_stats" {
		t.Fatal("inspect", err)
	}
	if err := lib.Install(ctx, "stats", stats+" ", info.Version, ""); err == nil {
		t.Fatal("source changed after review")
	}
	if err := lib.Install(ctx, "stats", stats, info.Version, ""); err != nil {
		t.Fatal(err)
	}
	if rows, err := lib.List(ctx, bot.ID); err != nil || len(rows) != 1 || rows[0].Enabled {
		t.Fatal("expected disabled installation", err)
	}
	if err := lib.Bind(ctx, bot.ID, "stats", info.Version, true); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	lib = db.Plugins()
	if source, err := lib.Source(ctx, "stats", info.Version); err != nil || source != stats {
		t.Fatal("source missing", err)
	}
	if other, err := lib.Tools(ctx, "another"); err != nil || len(other) != 0 {
		t.Fatal("cross-bot tool", err)
	}
	isolated, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer isolated.Close()
	if rows, err := isolated.Plugins().List(ctx, bot.ID); err != nil || len(rows) != 0 {
		t.Fatal("cross-profile plugin", err)
	}
	specs, err := lib.Tools(ctx, bot.ID)
	if err != nil || len(specs) != 1 {
		t.Fatal("tool missing", err)
	}
	spec := specs[0]
	for _, args := range []string{`{}`, `{"text":5}`, `{"text":"x","unit":"word"}`, `{"text":"x","other":true}`, `null`} {
		if _, err := spec.Validate([]byte(args)); err == nil {
			t.Fatal("invalid arguments accepted")
		}
	}
	call, err := spec.Validate([]byte(`{"text":"abc🦉"}`))
	if err != nil {
		t.Fatal(err)
	}
	call.CallID = "call"
	if result, err := spec.Dispatch(ctx, call); err != nil || result.Content != "call:4" {
		t.Fatal("dispatch", err)
	}
	for _, enabled := range []bool{false, true} {
		if err := lib.Bind(ctx, bot.ID, "stats", info.Version, enabled); err != nil {
			t.Fatal(err)
		}
		if _, err := spec.Dispatch(ctx, call); err == nil {
			t.Fatal("old activation still executable")
		}
	}
	fresh, err := lib.Tools(ctx, bot.ID)
	if err != nil || len(fresh) != 1 || fresh[0].Name == spec.Name {
		t.Fatal("stale grant could be reused", err)
	}
	if err := lib.Bind(ctx, "another", "stats", info.Version, true); err != nil {
		t.Fatal(err)
	}
	updated := strings.Replace(stats, "Count characters", "Count code points", 1)
	next, err := extensions.InspectPlugin(ctx, "stats", updated)
	if err != nil {
		t.Fatal(err)
	}
	if err := lib.Install(ctx, "stats", updated, next.Version, ""); err == nil {
		t.Fatal("blind overwrite")
	}
	if err := lib.Install(ctx, "stats", updated, next.Version, info.Version); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{bot.ID, "another"} {
		if tools, err := lib.Tools(ctx, id); err != nil || len(tools) != 0 {
			t.Fatal("update retained bindings", err)
		}
	}
	if _, err := fresh[0].Dispatch(ctx, call); err == nil {
		t.Fatal("outdated tool still executable")
	}
	if lib.Bind(ctx, bot.ID, "stats", info.Version, true) == nil || lib.Remove(ctx, "stats", info.Version) == nil {
		t.Fatal("stale version accepted")
	}
	if err := lib.Bind(ctx, bot.ID, "stats", next.Version, true); err != nil {
		t.Fatal(err)
	}
	if err := lib.Remove(ctx, "stats", next.Version); err != nil {
		t.Fatal(err)
	}
	if _, err := lib.Source(ctx, "stats", next.Version); err == nil {
		t.Fatal("code retained after removal")
	}
	if rows, err := lib.List(ctx, bot.ID); err != nil || len(rows) != 0 {
		t.Fatal("uninstall", err)
	}
}

func TestPluginSandbox(t *testing.T) {
	for name, src := range map[string]string{
		"import":      `import { readFile } from "node:fs";` + stats,
		"side_effect": `import "https://example.invalid/script";` + stats,
		"empty":       `export default function(){}`,
		"malformed":   "export default (",
		"fault":       `throw Error("fixture-private");` + stats,
		"infinite":    `for (;;) {}` + stats,
		"pending":     `await new Promise(()=>{});` + stats,
		"reference":   strings.Replace(stats, "Type.String()", `{$ref:"https://example.invalid/"}`, 1),
		"pattern":     strings.Replace(stats, "Type.String()", `Type.String({pattern:".*"})`, 1),
		"duplicate":   strings.Replace(stats, "pi.registerTool({", `pi.registerTool({name:"text_stats",description:"fixture",parameters:Type.Object({}),execute(){}});pi.registerTool({`, 1),
		"large":       strings.Repeat("a", (128<<10)+1),
	} {
		t.Run(name, func(t *testing.T) {
			_, err := extensions.InspectPlugin(t.Context(), "fixture", src)
			var failure *apperr.Error
			if !errors.As(err, &failure) || failure.DisplayKey == "plugin.worker_unavailable" || strings.Contains(err.Error(), "fixture-private") {
				t.Fatal("expected redacted error")
			}
		})
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := extensions.InspectPlugin(ctx, "valid", stats); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := extensions.InspectPlugin(t.Context(), "../file", stats); err == nil {
		t.Fatal("invalid name accepted")
	}
}

func TestPluginLimitsAndResultShape(t *testing.T) {
	for _, expression := range []string{
		`{content:[{type:"text",text:"x".repeat(32769)}]}`,
		`{content:[{type:"image",data:"fixture"}]}`,
		`{content:[{type:"text",text:"fixture"}],isError:true}`,
	} {
		src := `export default pi=>pi.registerTool({name:"test",description:"fixture",parameters:{type:"object"},execute(){return ` + expression + `}})`
		_, err := extensions.PreviewPlugin(t.Context(), src, "test", []byte("{}"))
		var failure *apperr.Error
		if !errors.As(err, &failure) || failure.DisplayKey != "plugin.runtime_failed" {
			t.Fatalf("expected invalid plugin output, got %v", err)
		}
	}
}
