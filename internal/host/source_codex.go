package host

import (
	"context"
	"io"
	"os/exec"
	"strings"

	"kipivo/internal/agent"
)

type codexSession struct {
	job    job
	thread string
}

func startCodex(_ context.Context, j job) (session, error) {
	return &codexSession{job: j}, nil
}

func (c *codexSession) Close()      { c.thread = "" }
func (c *codexSession) Alive() bool { return c.thread != "" && c.job.program.trusted() }

func (c *codexSession) Ask(ctx context.Context, prompt sessionPrompt, emit func(Event) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd, out, err := c.launch(ctx, prompt.Text)
	if err != nil {
		return err
	}
	defer out.Close()
	next, err := readCodex(ctx, out, emit)
	if err != nil {
		cancel()
		_ = out.Close()
	}
	exit := cmd.Wait()
	if err != nil {
		return err
	}
	if exit != nil || ctx.Err() != nil {
		return errCLI
	}
	c.thread = next
	return nil
}

func (c *codexSession) arguments() []string {
	mode := "read-only"
	if c.job.rights.write {
		mode = "workspace-write"
	}
	args := []string{"exec", "--json", "--sandbox", mode, "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check"}
	if c.thread != "" {
		args = append(args, "resume", c.thread)
	}
	return append(args, "-")
}

func (c *codexSession) launch(ctx context.Context, prompt string) (*exec.Cmd, io.ReadCloser, error) {
	j := c.job
	if !j.program.trusted() || !j.folder.valid() || (c.thread != "" && !agent.ValidCodexThread(c.thread)) {
		return nil, nil, errCLI
	}
	cmd := command(ctx, j.folder.path, toolEnv(j), j.program.path, c.arguments()...)
	cmd.Stdin = strings.NewReader(prompt)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, errCLI
	}
	if cmd.Start() != nil {
		_ = out.Close()
		return nil, nil, errCLI
	}
	return cmd, out, nil
}

func readCodex(ctx context.Context, out io.ReadCloser, emit func(Event) error) (string, error) {
	// Close the read end as well if a descendant inherited stdout.
	closeOnCancel := context.AfterFunc(ctx, func() { _ = out.Close() })
	defer closeOnCancel()
	return agent.ReadCodex(scanLines(out, 2<<20), emit)
}
