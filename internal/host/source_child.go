package host

import (
	"context"
	"os"
	"os/exec"
	"sync"
	"time"
)

// The process lifetime is independent of a single request. Reap the child
// exactly once, including after EOF, a broken pipe or a timed-out cancellation.
type child struct {
	in, out *os.File
	done    chan struct{}
	kill    context.CancelFunc
	once    sync.Once
}

func launch(dir string, env []string, bin string, args ...string) (*child, error) {
	lifetime, kill := context.WithCancel(context.Background())
	cmd := command(lifetime, dir, env, bin, args...)
	return startChild(cmd, kill)
}

func startChild(cmd *exec.Cmd, kill context.CancelFunc) (*child, error) {
	r, in, err := os.Pipe()
	if err != nil {
		kill()
		return nil, errWorker
	}
	defer r.Close()
	out, w, err := os.Pipe()
	if err != nil {
		_ = in.Close()
		kill()
		return nil, errWorker
	}
	defer w.Close()
	cmd.Stdin = r
	cmd.Stdout = w
	if cmd.Start() != nil {
		kill()
		_ = in.Close()
		_ = out.Close()
		return nil, errWorker
	}
	c := &child{in: in, out: out, done: make(chan struct{}), kill: kill}
	go func() { _ = cmd.Wait(); close(c.done) }()
	return c, nil
}
func (c *child) close() {
	c.once.Do(func() {
		_ = c.in.Close()
		select {
		case <-c.done:
		case <-time.After(200 * time.Millisecond):
			c.kill()
			<-c.done
		}
		_ = c.out.Close()
		c.kill()
	})
}
func (c *child) alive() bool {
	select {
	case <-c.done:
		return false
	default:
		return true
	}
}

// A worker may complete the cancellation handshake and stay usable. Kill the
// entire process group when it fails to acknowledge before the deadline.
func (c *child) interrupt(ctx context.Context, cancel func()) func() {
	finished := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		select {
		case <-finished:
			return
		case <-ctx.Done():
			sent := make(chan struct{})
			go func() { defer close(sent); cancel() }()
			select {
			case <-finished:
			case <-time.After(2 * time.Second):
				c.kill()
				_ = c.out.Close()
			}
			select {
			case <-sent:
			case <-time.After(100 * time.Millisecond):
				c.kill()
				_ = c.in.Close()
			}
		}
	}()
	return func() { close(finished); <-done }
}
