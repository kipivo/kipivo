package corews

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const tokenFileName = "serve-token"
const manifestFileName = "serve.json"
const expectedProtocol = 2

// InstanceInfo mirrors `serve.json` written by a running `kipivo-core serve`.
type InstanceInfo struct {
	PID       int    `json:"pid"`
	Port      int    `json:"port"`
	Version   string `json:"version"`
	Protocol  int    `json:"protocol"`
	StartedAt uint64 `json:"startedAt"`
}

// Discover reads `serve.json` from dataDir if present and valid.
func Discover(dataDir string) (InstanceInfo, bool) {
	if dataDir == "" {
		return InstanceInfo{}, false
	}
	path := filepath.Join(dataDir, manifestFileName)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return InstanceInfo{}, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return InstanceInfo{}, false
	}
	var out InstanceInfo
	if json.Unmarshal(raw, &out) != nil || out.Port <= 0 || out.Port > 65535 {
		return InstanceInfo{}, false
	}
	return out, true
}

// Config configures how the desktop broker supervises or connects to `kipivo-core serve`.
type Config struct {
	Binary  string
	DataDir string
	Port    int
}

// Launcher ensures a local `kipivo-core serve` instance is reachable on 127.0.0.1.
// It probes an existing listener when Port > 0, otherwise spawns the bundled binary
// with `--ready-stdout --exit-on-stdin-eof` and holds its stdin open for lifetime coupling.
type Launcher struct {
	cfg Config

	mu     sync.Mutex
	closed bool
	port   int
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	waitCh chan struct{}
}

// NewLauncher creates a supervisor for `kipivo-core serve`.
func NewLauncher(cfg Config) *Launcher {
	return &Launcher{cfg: cfg}
}

// EnsureRunning probes an existing server (when Port > 0) or spawns one and waits for readiness.
func (l *Launcher) EnsureRunning(ctx context.Context) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return 0, errors.New("core launcher closed")
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	// An owned child reports its lifetime via waitCh. Only an external
	// listener needs an HTTP probe. Never replace a live child on a timeout.
	if l.cmd != nil && !channelClosed(l.waitCh) {
		return l.port, nil
	}
	if l.cfg.Port > 0 {
		l.mu.Unlock()
		healthy := probeHealth(ctx, l.cfg.Port)
		l.mu.Lock()
		if l.closed {
			return 0, errors.New("core launcher closed")
		}
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if l.cmd != nil && !channelClosed(l.waitCh) {
			return l.port, nil
		}
		if healthy {
			return l.cfg.Port, nil
		}
	} else if discovered, ok := Discover(l.cfg.DataDir); ok && discovered.Protocol == expectedProtocol {
		l.mu.Unlock()
		healthy := probeHealth(ctx, discovered.Port)
		l.mu.Lock()
		if l.closed {
			return 0, errors.New("core launcher closed")
		}
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if l.cmd != nil && !channelClosed(l.waitCh) {
			return l.port, nil
		}
		if healthy {
			return discovered.Port, nil
		}
	}
	return l.spawnLocked(ctx)
}

// Token reads the current serve-token from the configured data directory.
func (l *Launcher) Token() (string, error) {
	tokenPath := filepath.Join(l.cfg.DataDir, tokenFileName)
	info, err := os.Lstat(tokenPath)
	if err != nil {
		return "", fmt.Errorf("read serve-token: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("serve-token is not a regular file")
	}
	raw, err := os.ReadFile(tokenPath)
	if err != nil {
		return "", fmt.Errorf("read serve-token: %w", err)
	}
	token := strings.TrimSpace(string(raw))
	if len(token) == 0 {
		return "", errors.New("empty serve-token")
	}
	return token, nil
}

// Close terminates any child process spawned by this launcher.
func (l *Launcher) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	stdin := l.stdin
	cmd := l.cmd
	waitCh := l.waitCh
	l.stdin = nil
	l.cmd = nil
	l.port = 0
	l.mu.Unlock()

	if stdin != nil {
		_ = stdin.Close()
	}
	if cmd != nil && waitCh != nil {
		select {
		case <-waitCh:
		case <-time.After(2 * time.Second):
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			<-waitCh
		}
	}
	return nil
}

type readyLine struct {
	Ready bool `json:"ready"`
	Port  int  `json:"port"`
}

func (l *Launcher) spawnLocked(ctx context.Context) (int, error) {
	if l.cfg.Binary == "" || l.cfg.DataDir == "" {
		return 0, errors.New("missing core binary or data directory")
	}
	if err := os.MkdirAll(l.cfg.DataDir, 0o700); err != nil {
		return 0, fmt.Errorf("create data dir: %w", err)
	}
	if l.stdin != nil {
		_ = l.stdin.Close()
		l.stdin = nil
	}
	args := []string{
		"serve",
		"--port", strconv.Itoa(l.cfg.Port),
		"--data-dir", l.cfg.DataDir,
		"--ready-stdout",
		"--exit-on-stdin-eof",
	}
	cmd := exec.Command(l.cfg.Binary, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return 0, fmt.Errorf("open core stdin: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return 0, fmt.Errorf("open core stdout: %w", err)
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return 0, fmt.Errorf("start core serve: %w", err)
	}

	waitCh := make(chan struct{})
	readyCh := make(chan readyLine, 1)
	errCh := make(chan error, 1)
	go func() {
		// Drain StdoutPipe before Wait closes it. Startup failures also wait
		// on waitCh while holding mu, so reaping must never acquire that lock.
		defer close(waitCh)
		defer func() { _ = cmd.Wait() }()
		scanner := bufio.NewScanner(stdout)
		if !scanner.Scan() {
			if scanErr := scanner.Err(); scanErr != nil {
				errCh <- scanErr
			} else {
				errCh <- errors.New("core serve exited before ready")
			}
			return
		}
		var ready readyLine
		if err := json.Unmarshal(scanner.Bytes(), &ready); err != nil || !ready.Ready || ready.Port <= 0 {
			errCh <- errors.New("invalid core serve readiness line")
			return
		}
		readyCh <- ready
		_, _ = io.Copy(io.Discard, stdout)
	}()

	readyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	select {
	case ready := <-readyCh:
		l.cmd = cmd
		l.stdin = stdin
		l.waitCh = waitCh
		l.port = ready.Port
		return ready.Port, nil
	case err := <-errCh:
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		<-waitCh
		return 0, err
	case <-readyCtx.Done():
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		<-waitCh
		return 0, fmt.Errorf("waiting for core serve: %w", readyCtx.Err())
	}
}

func probeHealth(ctx context.Context, port int) bool {
	reqCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	url := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32))
	return err == nil && string(body) == "kipivo"
}

func channelClosed(ch chan struct{}) bool {
	if ch == nil {
		return true
	}
	select {
	case <-ch:
		return true
	default:
		return false
	}
}
