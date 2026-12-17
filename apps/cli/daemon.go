package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

func daemonCommand(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "Expected status, stop, bots, tasks, skills, plugins, run-now, run or receipt.")
		return 2
	}
	fs := flag.NewFlagSet("daemon", flag.ContinueOnError)
	fs.SetOutput(stderr)
	path := fs.String("data-dir", "", "Desktop data root")
	requestID := fs.String("request-id", "", "Recover a previous detached request without starting another run")
	limit := fs.Int("token-limit", 0, "Token budget for a detached run (0 for no explicit limit)")
	bot := fs.String("bot", "", "Bot ID")
	schedule := fs.String("schedule", "", "Schedule ID")
	model := fs.String("model", "", "Model ID")
	provider := fs.String("provider", "", "Provider ID")
	if fs.Parse(args[1:]) != nil || fs.NArg() != 0 {
		return 2
	}
	var suppliedID bool
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "request-id" {
			suppliedID = true
		}
	})
	if suppliedID {
		id, err := uuid.Parse(*requestID)
		if err != nil || id == uuid.Nil || id.String() != *requestID {
			fmt.Fprintln(stderr, "Expected a valid previous request ID.")
			return 2
		}
	}
	if suppliedID && args[0] != "run" && args[0] != "receipt" {
		fmt.Fprintln(stderr, "-request-id is only valid for run and receipt.")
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
	if errors.Is(err, localrpc.ErrIncompatible) {
		fmt.Fprintln(stderr, "Incompatible Kipivo daemon. Stop it with the matching CLI before upgrading.")
		return 1
	}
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
		method = "Automations.InboxPage"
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
		method = "Schedules.Invoke"
		params = []any{map[string]string{"cron.run": *schedule}}
	case "receipt":
		if *requestID == "" {
			fmt.Fprintln(stderr, "-request-id is required.")
			return 2
		}
		method = "receipt"
		params = []any{*requestID}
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
		method = "retry"
		if !suppliedID {
			method = "run"
			*requestID = uuid.NewString()
			if _, err := fmt.Fprintln(stderr, "Request ID:", *requestID); err != nil {
				return 1
			}
		}
		params = []any{localrpc.Run{RequestID: *requestID, TokenLimit: *limit, Bot: *bot, Provider: *provider, Model: *model, Prompt: string(data)}}
	default:
		fmt.Fprintln(stderr, "Unsupported daemon command.")
		return 2
	}
	result, err := localrpc.Call(ctx, *path, status.Owner, method, params...)
	if err != nil {
		fmt.Fprintln(stderr, err)
		if failure, ok := errors.AsType[*apperr.Error](err); ok {
			switch {
			case failure.DisplayKey == "daemon.unknown_receipt":
				fmt.Fprintln(stderr, "Outcome unknown. No retained receipt in this account. A new submission may incur another charge.")
			case method == "retry" && failure.Code == apperr.CodeRequestConflict:
				fmt.Fprintln(stderr, "The submitted inputs differ from the accepted request. No new run was started.")
			case method == "run" && failure.DisplayKey == "daemon.unavailable":
				fmt.Fprintf(stderr, "Check acceptance in the same account with kipivo daemon receipt -request-id %s before submitting again.\n", *requestID)
			}
		}
		return 1
	}
	if args[0] == "tasks" {
		// Keep the CLI's array output independent of the desktop pagination metadata.
		var page struct {
			Items json.RawMessage `json:"items"`
		}
		if json.Unmarshal(result, &page) != nil || len(page.Items) == 0 || page.Items[0] != '[' {
			fmt.Fprintln(stderr, "Invalid task list from daemon.")
			return 1
		}
		result = page.Items
	}
	fmt.Fprintln(out, string(result))
	return 0
}
