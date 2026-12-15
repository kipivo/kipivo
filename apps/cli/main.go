package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Set with -X main.version during release builds.
var version = "dev"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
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
		return runStatus(args[1:], stdout, stderr)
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

func runStatus(args []string, stdout, stderr io.Writer) int {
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
	if strings.Contains(profileID, "/") || strings.Contains(profileID, "\\") || profileID == "." || profileID == ".." {
		fmt.Fprintf(stderr, "invalid profile id %q\n", profileID)
		return 2
	}

	profileDir := filepath.Join(dataDir, "profiles", profileID)
	store, err := sqlite.Open(context.Background(), profileDir)
	if err != nil {
		fmt.Fprintf(stderr, "open profile %q: %v\n", profileID, err)
		return 1
	}
	defer store.Close()

	convs, _, err := store.Conversations().List(context.Background(), "", 100)
	if err != nil {
		fmt.Fprintf(stderr, "list conversations: %v\n", err)
		return 1
	}
	fmt.Fprintf(stdout, "Profile %s conversations: %d\n", profileID, len(convs))
	return 0
}

func listProfiles(dataDir string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(dataDir, "profiles"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []string
	for _, entry := range entries {
		if entry.IsDir() {
			out = append(out, entry.Name())
		}
	}
	sort.Strings(out)
	return out, nil
}
