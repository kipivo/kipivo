package host

import (
	"context"
	"encoding/json"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	cmdresolve "kipivo/internal/command"
)

const maxCommandLookups = 8

var commandName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_+.-]{0,127}$`)

type commandResult struct {
	Name     string `json:"name"`
	Found    bool   `json:"found"`
	Location string `json:"location,omitempty"`
}

type commandBatchResult struct {
	Results []commandResult `json:"results"`
}

func validCommandName(name string) bool {
	return commandName.MatchString(name) && filepath.IsLocal(name) && !strings.Contains(name, "..") &&
		!strings.HasSuffix(name, ".") && !strings.HasPrefix(name, "__KIPIVO_SECRET_")
}

func (t *tools) allowsCommand(name string) bool {
	return slices.ContainsFunc(t.commandTerms, func(term string) bool { return strings.EqualFold(name, term) })
}

func (t *tools) lookupCommand(ctx context.Context, name string, names []string) (string, []byte) {
	if (name == "") == (len(names) == 0) {
		return "invalid", nil
	}
	if name != "" {
		if !validCommandName(name) {
			return "invalid", nil
		}
		if !t.allowsCommand(name) {
			return "denied", nil
		}
		match, err := cmdresolve.DefaultResolver.Lookup(ctx, name, cmdresolve.ScopeLookup, t.commandSearchDirs)
		if err != nil || ctx.Err() != nil {
			return "cancelled", nil
		}
		data, _ := json.Marshal(commandResult{Name: match.Name, Found: match.Found, Location: match.Label})
		return "ok", data
	}
	if len(names) > maxCommandLookups {
		return "invalid", nil
	}
	for _, n := range names {
		if !validCommandName(n) {
			return "invalid", nil
		}
	}
	for _, n := range names {
		if !t.allowsCommand(n) {
			return "denied", nil
		}
	}
	matches, err := cmdresolve.DefaultResolver.LookupBatch(ctx, names, cmdresolve.ScopeLookup, t.commandSearchDirs)
	if err != nil || ctx.Err() != nil {
		return "cancelled", nil
	}
	results := make([]commandResult, 0, len(matches))
	for _, m := range matches {
		results = append(results, commandResult{Name: m.Name, Found: m.Found, Location: m.Label})
	}
	data, _ := json.Marshal(commandBatchResult{Results: results})
	return "ok", data
}
