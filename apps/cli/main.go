package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"syscall"

	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Set with -X main.version during release builds.
var version = "dev"

func main() {
	piworker.UseEmbedded()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		printUsage(stdout)
		return 0
	}

	switch args[0] {
	case "version", "-v", "--version":
		fmt.Fprintf(stdout, "kipivo %s (%s/%s, %s)\n", version, runtime.GOOS, runtime.GOARCH, runtime.Version())
		return 0
	case "help", "-h", "--help":
		printUsage(stdout)
		return 0
	case "daemon":
		return daemonCommand(ctx, args[1:], os.Stdin, stdout, stderr)
	case "plugin":
		return pluginCommand(ctx, args[1:], os.Stdin, stdout, stderr)
	case "pi":
		return runPi(ctx, args[1:], os.Stdin, stdout, stderr)
	case "status":
		return runStatus(ctx, args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "unknown command %q\n\n", args[0])
		printUsage(stderr)
		return 2
	}
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, "Kipivo CLI (headless)")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Usage:")
	fmt.Fprintln(w, "  kipivo <command> [flags]")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Commands:")
	fmt.Fprintln(w, "  daemon     Connect to the desktop daemon (status, stop, bots, tasks, skills, plugins, run-now, run)")
	fmt.Fprintln(w, "  plugin     Inspect or test a local Pi tool plugin offline (inspect, test)")
	fmt.Fprintln(w, "  pi         Run Pi from stdin without a desktop account (-model or -fixture)")
	fmt.Fprintln(w, "  status     Inspect local Kipivo data directory and profiles")
	fmt.Fprintln(w, "  version    Show build and runtime version")
	fmt.Fprintln(w, "  help       Show this help message")
}

func runStatus(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDirFlag := fs.String("data-dir", "", "Override local Kipivo data directory")
	profileFlag := fs.String("profile", "", "Inspect conversation count for one profile ID")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "unexpected arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}

	dataDir := strings.TrimSpace(*dataDirFlag)
	if dataDir == "" {
		resolved, err := storage.ResolveDataDir()
		if err != nil {
			fmt.Fprintf(stderr, "resolve data dir: %v\n", err)
			return 1
		}
		dataDir = resolved
	}

	profiles, err := listProfiles(dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "list profiles: %v\n", err)
		return 1
	}

	fmt.Fprintf(stdout, "Data dir: %s\n", dataDir)
	fmt.Fprintf(stdout, "Profiles: %d\n", len(profiles))
	for _, id := range profiles {
		fmt.Fprintf(stdout, "  - %s\n", id)
	}

	profileID := strings.TrimSpace(*profileFlag)
	if profileID == "" {
		return 0
	}
	if !isValidProfileID(profileID) {
		fmt.Fprintf(stderr, "invalid profile id %q\n", profileID)
		return 2
	}

	count, err := countProfileConversations(ctx, dataDir, profileID)
	if err != nil {
		fmt.Fprintf(stderr, "inspect profile %q: %v\n", profileID, err)
		return 1
	}
	fmt.Fprintf(stdout, "Profile %s conversations: %d\n", profileID, count)
	return 0
}

func isValidProfileID(id string) bool {
	if id == "" || id == "." || id == ".." || strings.HasPrefix(id, ".") {
		return false
	}
	return !strings.ContainsAny(id, `/\`)
}

func countProfileConversations(ctx context.Context, dataDir, profileID string) (int, error) {
	profileDir := filepath.Join(dataDir, "profiles", profileID)
	for _, dir := range []string{filepath.Dir(profileDir), profileDir} {
		info, err := os.Lstat(dir)
		if err != nil {
			return 0, fmt.Errorf("stat profile directory: %w", err)
		}
		if !info.IsDir() {
			return 0, errors.New("invalid profile directory")
		}
	}
	return sqlite.CountConversationsReadOnly(ctx, profileDir)
}

func listProfiles(dataDir string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(dataDir, "profiles"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read profiles dir: %w", err)
	}
	out := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
			out = append(out, entry.Name())
		}
	}
	sort.Strings(out)
	return out, nil
}
