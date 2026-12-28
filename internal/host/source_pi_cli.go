package host

import (
	"context"
	_ "embed"
	"encoding/json"
	"os"

	"kipivo/internal/agent"
)

//go:embed pi-workspace.ts
var workspaceExtension []byte

type piCLI struct {
	lineWorker
	extension string
}

func startPiCLI(_ context.Context, j job) (session, error) {
	if !j.program.trusted() || !j.folder.valid() {
		return nil, errCLI
	}
	tools := "read,grep,find,ls"
	if j.rights.write {
		tools += ",project_edit,project_write"
	}
	args := []string{"--mode", "rpc", "--no-session", "--tools", tools, "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve", "--offline"}
	var path string
	if j.rights.write {
		f, err := os.CreateTemp("", "kipivo-project-*.ts")
		if err != nil {
			return nil, errCLI
		}
		path = f.Name()
		_, err = f.Write(workspaceExtension)
		if closeErr := f.Close(); err != nil || closeErr != nil {
			os.Remove(path)
			return nil, errCLI
		}
		args = append(args, "--extension", path)
	}
	child, err := launch(j.folder.path, toolEnv(j), j.program.path, args...)
	if err != nil {
		if path != "" {
			os.Remove(path)
		}
		return nil, errCLI
	}
	return &piCLI{lineWorker: child.lineWorker(2<<20, errCLI), extension: path}, nil
}

func (p *piCLI) Alive() bool { return p.child.alive() }

func (p *piCLI) Close() {
	p.child.close()
	if p.extension != "" {
		os.Remove(p.extension)
		p.extension = ""
	}
}

func (p *piCLI) Ask(ctx context.Context, prompt sessionPrompt, emit func(Event) error) error {
	id := randomID()
	raw, _ := json.Marshal(map[string]string{"id": id, "type": "prompt", "message": prompt.Text})
	abort := []byte(`{"id":"abort","type":"abort"}`)
	return p.request(ctx, raw, abort, func() error {
		return agent.ReadPiCLI(ctx, p.lines, id, emit)
	})
}
