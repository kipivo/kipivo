package host

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/corews"
	"kipivo/internal/schedule"
)

const ServiceFlag = "--background-worker"

func (r Runtime) startService() error {
	// Only invoke this copy of the host. Runtime paths and storage are derived
	// independently at startup. No user text or credentials go on the command line.
	exe, err := os.Executable()
	if err != nil {
		return errTask
	}
	cmd := exec.Command(exe, ServiceFlag)
	root := filepath.Dir(filepath.Dir(r.Profile))
	if r.terminalProfile != "" {
		cmd = exec.Command(exe, ServiceFlag, r.terminalProfile)
		cmd.Dir = r.Profile
	} else if filepath.Base(r.Profile) == "desktop" {
		app := filepath.Dir(filepath.Dir(r.Core))
		target := serviceTarget(app)
		if !executable(target) {
			return errTask
		}
		cmd = exec.Command(target, ServiceFlag)
		cmd.Dir = app
	} else if filepath.Base(r.Profile) == "development" {
		cmd.Dir = filepath.Dir(filepath.Dir(filepath.Dir(r.Core)))
	} else {
		return errTask
	}
	cmd.Env = serviceEnv(root)
	// Preserve only the resolved Git installation for scheduled checkouts.
	if git, err := gitBinary(); err == nil {
		cmd.Env = append(cmd.Env, "PATH="+filepath.Dir(git))
	}
	detach(cmd)
	if cmd.Start() != nil {
		return errTask
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func (r Runtime) ensureService(d taskStore, wake bool) (bool, error) {
	running, err := d.active()
	if err != nil || running || !wake {
		return running, err
	}
	err = r.startService()
	return err == nil, err
}

func (r Runtime) RunService(ctx context.Context) error {
	r.serving = true
	r.reader = newReader()
	defer r.reader.close()
	if r.ws == nil && executable(r.Core) && r.Profile != "" {
		r.ws = corews.NewClient(corews.NewLauncher(corews.Config{
			Binary:  r.Core,
			DataDir: r.Profile,
			Port:    0,
		}))
		defer func() { _ = r.ws.Close() }()
	}
	return r.runWorker(ctx, false)
}

func (r Runtime) runWorker(ctx context.Context, persistent bool) error {
	store, err := r.taskStore()
	if err != nil {
		return err
	}
	worker := taskWorker{store: store, execute: r.executeTask, persistent: persistent}
	return worker.run(ctx)
}

func (r Runtime) executeTask(ctx context.Context, t savedTask) (string, error) {
	dir, err := t.resolveProject(r.Profile)
	if err != nil {
		return "", err
	}
	driver := driverFor(t.Provider)
	if !driver.background || t.Provider == "" || t.Provider == sourceDetached {
		return "", errConfig
	}
	// Never inherit a foreground grant, browser or conversation. Chat-originated
	// while-open tasks inherit web-search eligibility and re-verify live credentials.
	j := job{folder: dir, runtime: r, source: t.Provider, background: true, chatID: t.ChatID, contextTerms: agent.ContextTerms(t.Goal)}
	if t.WebSearch && !t.RunAfterQuit {
		site := issuer(siteOrigin(r.Site, filepath.Base(r.Profile) != "desktop"))
		if t.Owner == accountLocal {
			j.allowWebSearch = true
			j.accountSite = site
		} else if t.Owner != "" {
			if token, tokenErr := (&deviceAccount{runtime: r, site: site}).readToken(); tokenErr == nil && validDesktopToken(token) {
				j.allowWebSearch = true
				j.accountSite = site
				j.accountToken = token
			}
		}
	}
	if t.RoutineID != "" || t.Zone != "" {
		// A fresh worker has no chat timestamp. Give relative requests such
		// as "yesterday" the approved calendar's local date, including on
		// a catch-up run. Only the validated zone and timestamps are added.
		if t.Start <= 0 || t.Zone == "" {
			return "", errInvalid
		}
		zone, ok := schedule.Location(t.Zone)
		if !ok {
			return "", errInvalid
		}
		kind := "Read-only scheduled run in "
		if t.Worktree != nil {
			kind = "Scheduled working copy run in "
		}
		date := "original scheduled date"
		if t.RoutineID != "" {
			date = "local run date"
		}
		j.instructions = kind + t.Zone + ". Local run time " + time.Now().In(zone).Format(time.RFC3339) + ". Original scheduled time " + time.UnixMilli(t.Start).In(zone).Format(time.RFC3339) + ". Use the " + date + " for relative dates."
	}
	if t.Worktree != nil || t.RoutineID != "" {
		// A scheduled profile may have been edited or removed since consent.
		// Check its immutable ID before allocating a branch or copying files.
		profiles, err := r.config(ctx, ProviderInput{Type: "list"})
		if err != nil {
			return "", err
		}
		if _, ok := modelProfiles(profiles).find(t.Provider); !ok {
			return "", errConfig
		}
	}
	if t.Worktree != nil {
		j.folder, err = r.provision(ctx, t)
		if err != nil {
			return "", err
		}
		worktree := *t.Worktree
		worktree.Attached = true
		t.Worktree, t.Checkout = &worktree, j.folder.reference()
		j.task = &t
		j.rights.write = true
		j.diff = diffCount
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	var engine agent.Runtime[job]
	if _, err := engine.Connect(ctx, j.source, j, driver.start); err != nil {
		return "", err
	}
	defer engine.Close()
	reply, err := engine.Run(ctx, sessionPrompt{Text: t.Goal, Scope: j}, nil)
	if err != nil {
		return "", err
	}
	if err := j.checkTaskCheckout(ctx); err != nil {
		return "", err
	}
	return reply.Answer, nil
}

// Validate both the Git linkage and the exact approved HEAD. Switching to
// another branch at the same commit must also stop the detached worker.
func (j job) checkTaskCheckout(ctx context.Context) error {
	if j.task == nil {
		if j.background && j.rights.write {
			return errWorktreeChanged
		}
		return nil
	}
	_, oid, err := j.runtime.checkCheckout(ctx, *j.task, false)
	if err != nil || oid != j.task.Worktree.Base || !j.folder.valid() || j.folder.reference() != j.task.Checkout {
		return errWorktreeChanged
	}
	return nil
}
