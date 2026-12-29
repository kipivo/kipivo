package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kipivo/internal/host"
)

func TestReferenceAccount(t *testing.T) {
	root := os.Getenv("TEST_REFERENCE")
	if root == "" {
		t.Skip("provide the local Kipivo source path to check the real API")
	}
	root, err := filepath.Abs(root)
	check(t, err)
	r, _ := fixtureRuntime(t)
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, testBun(t), "--no-env-file", "--no-install", "tests/auth-site.ts", root)
	cmd.Env = []string{"HOME=" + t.TempDir(), "PATH=/usr/bin:/bin", "NODE_ENV=test"}
	stdout, err := cmd.StdoutPipe()
	check(t, err)
	input, err := cmd.StdinPipe()
	check(t, err)
	check(t, cmd.Start())
	defer func() { _, _ = io.WriteString(input, "exit\n"); input.Close(); check(t, cmd.Wait()) }()
	scan := bufio.NewScanner(stdout)
	if !scan.Scan() || !strings.HasPrefix(scan.Text(), "http://127.0.0.1:") {
		t.Fatal("local reference API did not start")
	}
	r.Site = scan.Text()
	h := host.New(r, host.Dialogs{
		Confirm: func(context.Context, string, string, string, string) bool { return true },
		Browse: func(url string) error {
			code, ok := strings.CutPrefix(url, r.Site+"/device?user_code=")
			if !ok || len(code) != 8 {
				return errors.New("invalid verification address")
			}
			_, err := io.WriteString(input, code+"\n")
			if err != nil || !scan.Scan() || scan.Text() != "approved" {
				return errors.New("browser fixture failed")
			}
			return nil
		},
	})
	defer h.Close()
	s, err := h.Open(ctx)
	check(t, err)
	if s.Account.Status != "setup" {
		t.Fatal("new profile skipped identity selection")
	}
	s, err = h.Account(ctx, s.Revision, "begin", "en")
	check(t, err)
	if s.Account.Note != "" || s.Account.Code == "" {
		t.Fatal("local approval failed")
	}
	time.Sleep(time.Until(time.UnixMilli(s.Account.Next)) + 20*time.Millisecond)
	s, err = h.Account(ctx, s.Revision, "poll", "en")
	check(t, err)
	if s.Account.Status != "signedIn" || s.Account.Email != "local@example.test" {
		t.Fatalf("verification failed, status %s, note %s", s.Account.Status, s.Account.Note)
	}
	h.Close()
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "signedIn" {
		t.Fatal("restore failed")
	}
	s, err = h.Account(ctx, s.Revision, "signout", "en")
	check(t, err)
	if s.Account.Status != "setup" || s.Account.Note != "" {
		t.Fatal("live sign-out failed")
	}
}
