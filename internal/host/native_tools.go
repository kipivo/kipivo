package host

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"

	"kipivo/internal/corews"
)

// Calls from a shared loop are requests to this client, not instructions to
// the core. Validate the live scope even if a service advertises more tools.
func (t *tools) native(ctx context.Context, name, raw string) (string, []byte) {
	if !t.folder.valid() || len(raw) > 512<<10 {
		return "invalid", nil
	}
	defs, _ := nativeTools(t.job)
	i := slices.IndexFunc(defs, func(d corews.ToolSpec) bool { return d.Name == name })
	if i < 0 {
		return "denied", nil
	}
	schema := defs[i].Parameters
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil || fields == nil {
		return "invalid", nil
	}
	for k, v := range fields {
		if _, ok := schema.Properties[k]; !ok || string(v) == "null" {
			return "invalid", nil
		}
	}
	for _, k := range schema.Required {
		if fields[k] == nil {
			return "invalid", nil
		}
	}
	if name == batchSearch {
		return t.runSearchBatch(ctx, raw, searchExcerpts)
	}
	if name == batchLookup {
		return t.runCodeBatch(ctx, raw)
	}
	var a struct {
		Path, Pattern, Text, Before, After, Action string
		Query, Name                                string
		Names                                      []string
		StartLine, Offset, MaxBytes                int
		Regex                                      bool
		IgnoreCase                                 *bool
	}
	if json.Unmarshal([]byte(raw), &a) != nil {
		return "invalid", nil
	}
	var page FilePage
	switch name {
	case "list":
		if a.Path == "." {
			a.Path = ""
		}
		if a.Path != "" && !visibleFileName(a.Path) {
			return "invalid", nil
		}
		var err error
		page, err = t.listFiles(ctx, FileQuery{Mode: "directory", Directory: a.Path})
		if err != nil {
			return "failed", nil
		}
	case "search":
		return t.runCode(ctx, CodeQuery{Operation: name, Query: a.Pattern, Offset: a.Offset, Regex: a.Regex, IgnoreCase: a.IgnoreCase == nil || *a.IgnoreCase})
	case "find_symbol", "find_definition", "find_references", "find_callers", "find_imports", "project_context":
		if a.MaxBytes == 0 && fields["maxBytes"] != nil {
			return "invalid", nil
		}
		return t.runCode(ctx, CodeQuery{Operation: name, Query: a.Query, Path: a.Path, Offset: a.Offset, MaxBytes: a.MaxBytes})
	case "read":
		f, _, err := readProjectFile(t.folder, a.Path)
		if err != nil {
			return "failed", nil
		}
		lines := strings.Split(f.Text, "\n")
		if a.StartLine < 0 || a.StartLine > len(lines) {
			return "invalid", nil
		}
		return "ok", []byte(strings.Join(lines[max(1, a.StartLine)-1:], "\n"))
	case "outline":
		return t.outline(ctx, a.Path)
	case "repo_map":
		return t.repoMap(ctx, a.Path)
	case "propose_task":
		return t.proposeTask(raw), nil
	case "browser":
		if a.Action == "close" {
			t.close()
			return "ok", nil
		}
		return t.browser(ctx, t.rights.browser, raw)
	case "web_search":
		return t.webSearch(ctx, raw)
	case "web_fetch":
		return t.webFetch(ctx, raw)
	case "lookup_command":
		return t.lookupCommand(ctx, a.Name, a.Names)
	case "write_file", "edit":
		if !visibleFileName(a.Path) {
			return "invalid", nil
		}
		req := writeRequest{Path: a.Path}
		var original string
		if f, _, err := readProjectFile(t.folder, a.Path); err == nil {
			original = f.Text
			req.Exists, req.Hash = true, fingerprint([]byte(original))
		}
		content := a.Text
		if name == "edit" {
			if !req.Exists || a.Before == "" || !strings.Contains(original, a.Before) || strings.Index(original, a.Before) != strings.LastIndex(original, a.Before) {
				return "conflict", nil
			}
			content = strings.Replace(original, a.Before, a.After, 1)
		}
		if strings.Contains(content, "__KIPIVO_SECRET_") {
			return "denied", nil
		}
		req.Content = base64.StdEncoding.EncodeToString([]byte(content))
		ids := map[string]uint32{}
		req.Left, req.Right = diffIDs(ids, original), diffIDs(ids, content)
		payload, err := json.Marshal(req)
		if err != nil {
			return "invalid", nil
		}
		return t.write(ctx, string(payload))
	default:
		return "invalid", nil
	}
	var result strings.Builder
	for _, e := range page.Entries {
		e.Version, e.Modified = "", 0
		data, _ := json.Marshal(e)
		result.Write(data)
		result.WriteByte('\n')
	}
	if page.Limited || page.More {
		result.WriteString("[truncated]")
	}
	return "ok", []byte(result.String())
}

func diffIDs(ids map[string]uint32, text string) []uint32 {
	result := []uint32{}
	if text == "" {
		return result
	}
	for line := range strings.SplitSeq(strings.TrimSuffix(text, "\n"), "\n") {
		if len(result) == maxDiffCountLines {
			return nil
		}
		if ids[line] == 0 {
			ids[line] = uint32(len(ids) + 1)
		}
		result = append(result, ids[line])
	}
	return result
}
