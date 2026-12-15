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

	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

const (
	profileDBFileName = "kipivo.db"
	listPageSize      = 100
)

// Set with -X main.version during release builds.
var version = "dev"

func main() {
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

func countProfileConversations(ctx context.Context, dataDir, profileID string) (count int, retErr error) {
	profileDir := filepath.Join(dataDir, "profiles", profileID)
	info, err := os.Stat(profileDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, fmt.Errorf("profile %q does not exist", profileID)
		}
		return 0, fmt.Errorf("stat profile dir: %w", err)
	}
	if !info.IsDir() {
		return 0, fmt.Errorf("profile %q is not a directory", profileID)
	}
	if _, err := os.Stat(filepath.Join(profileDir, profileDBFileName)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, fmt.Errorf("profile %q has no local database", profileID)
		}
		return 0, fmt.Errorf("stat profile database: %w", err)
	}

	store, err := sqlite.Open(ctx, profileDir)
	if err != nil {
		return 0, fmt.Errorf("open store: %w", err)
	}
	defer func() {
		if closeErr := store.Close(); closeErr != nil && retErr == nil {
			retErr = fmt.Errorf("close store: %w", closeErr)
		}
	}()

	return countConversations(ctx, store.Conversations(), listPageSize)
}

func countConversations(ctx context.Context, repo storage.ConversationRepository, pageSize int) (int, error) {
	var (
		total  int
		cursor string
	)
	for {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		items, nextCursor, err := repo.List(ctx, cursor, pageSize)
		if err != nil {
			return 0, fmt.Errorf("list conversations: %w", err)
		}
		total += len(items)
		if nextCursor == "" {
			return total, nil
		}
		cursor = nextCursor
	}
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
