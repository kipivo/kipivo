package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"strings"

	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

func daemonCommand(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "Expected status, stop, bots, tasks, skills, plugins, run-now or run.")
		return 2
	}
	fs := flag.NewFlagSet("daemon", flag.ContinueOnError)
	fs.SetOutput(stderr)
	path := fs.String("data-dir", "", "Desktop data root")
	bot := fs.String("bot", "", "Bot ID")
	schedule := fs.String("schedule", "", "Schedule ID")
	model := fs.String("model", "", "Model ID")
	provider := fs.String("provider", "", "Provider ID")
	if fs.Parse(args[1:]) != nil || fs.NArg() != 0 {
		return 2
	}
	if *path == "" {
		root, err := storage.ResolveDataDir()
		if err != nil {
			return 1
		}
		*path = root
	}
	status, err := localrpc.Inspect(ctx, *path)
	if err != nil {
		fmt.Fprintln(stderr, "Kipivo daemon unavailable.")
		return 1
	}
	var method string
	var params []any
	switch args[0] {
	case "status":
		if json.NewEncoder(out).Encode(status) != nil {
			return 1
		}
		return 0
	case "stop":
		method = "stop"
	case "bots":
		method = "Bots.ListBots"
	case "tasks":
		method = "Automations.Inbox"
		params = []any{"", "", 0}
	case "plugins":
		method = "Automations.ListPlugins"
		params = []any{*bot}
	case "skills":
		method = "Automations.ListSkills"
		params = []any{*bot}
	case "run-now":
		if *schedule == "" {
			fmt.Fprintln(stderr, "-schedule is required.")
			return 2
		}
		method = "Schedules.RunNow"
		params = []any{*schedule}
	case "run":
		if *model == "" || *provider == "" || *bot == "" {
			fmt.Fprintln(stderr, "Pass -bot, -provider, -model and a prompt on stdin.")
			return 2
		}
		data, err := io.ReadAll(io.LimitReader(in, 65537))
		if err != nil || len(data) > 65536 || strings.TrimSpace(string(data)) == "" {
			fmt.Fprintln(stderr, "Expected a prompt up to 64 KiB.")
			return 2
		}
		method = "run"
		params = []any{localrpc.Run{Bot: *bot, Provider: *provider, Model: *model, Prompt: string(data)}}
	default:
		fmt.Fprintln(stderr, "Unsupported daemon command.")
		return 2
	}
	result, err := localrpc.Call(ctx, *path, status.Owner, method, params...)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	fmt.Fprintln(out, string(result))
	return 0
}
