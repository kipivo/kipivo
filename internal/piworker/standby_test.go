package piworker

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestDesktopWorkerPaths(t *testing.T) {
	for _, platform := range []string{"darwin", "linux"} {
		t.Run(platform, func(t *testing.T) {
			root := t.TempDir()
			exe := filepath.Join(root, "Kipivo")
			if platform == "darwin" {
				exe = filepath.Join(root, "Contents", "MacOS", "Kipivo")
				root = filepath.Join(root, "Contents", "Resources")
			}
			dir := filepath.Join(root, "Helpers")
			file := filepath.Join(dir, "pi-worker")
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			if _, err := desktopWorker(exe, platform); !errors.Is(err, errNotBuilt) {
				t.Fatal("accepted missing helper")
			}
			if err := os.WriteFile(file, nil, 0755); err != nil {
				t.Fatal(err)
			}
			if path, err := desktopWorker(exe, platform); err != nil || path != file {
				t.Fatal("wrong packaged path", err)
			}
			if err := os.Rename(file, file+".other"); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(file+".other", file); err != nil {
				t.Fatal(err)
			}
			if _, err := desktopWorker(exe, platform); !errors.Is(err, errNotBuilt) {
				t.Fatal("followed a substituted helper")
			}
		})
	}
}

func prime(t *testing.T, b *Standby) *Session {
	t.Helper()
	b.Warm()
	b.wg.Wait()
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.idle == nil || b.idle.seq != 1 {
		t.Fatal("worker did not complete readiness check")
	}
	return b.idle
}

func TestStandbyExclusiveHandoff(t *testing.T) {
	var b Standby
	defer b.Close()
	w := prime(t, &b)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := b.Open(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled waiter consumed standby")
	}
	var wg sync.WaitGroup
	sessions := make(chan *Session, 4)
	for range cap(sessions) {
		wg.Go(func() {
			b.Warm()
			s, err := b.Open(t.Context())
			if err != nil {
				t.Error(err)
				return
			}
			sessions <- s
		})
	}
	wg.Wait()
	close(sessions)
	b.Close()
	seen := map[*Session]bool{}
	for s := range sessions {
		defer s.Close()
		if seen[s] {
			t.Fatal("two runs share a worker")
		}
		seen[s] = true
		frame, err := s.Next(testSetup(1))
		if err != nil || frame.Type != "model" || frame.Step != 1 {
			t.Fatal("claimed worker failed", err)
		}
	}
	if !seen[w] || len(seen) != cap(sessions) {
		t.Fatal("standby was not claimed exactly once")
	}
}

func TestStandbyCancellationAndExpiry(t *testing.T) {
	var b Standby
	defer b.Close()
	idle := prime(t, &b)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s, err := b.Open(ctx)
	if err != nil || s != idle {
		t.Fatal("standby miss", err)
	}
	defer s.Close()
	cancel()
	select {
	case <-s.ctx.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("handoff lost cancellation")
	}
	b.warm(0)
	b.wg.Wait()
	deadline := time.Now().Add(3 * time.Second)
	for {
		b.mu.Lock()
		empty := b.idle == nil
		b.mu.Unlock()
		if empty {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("idle worker did not expire")
		}
		time.Sleep(time.Millisecond)
	}
	fresh := prime(t, &b)
	b.Close()
	if fresh.cmd != nil || fresh.ctx.Err() == nil {
		t.Fatal("standby survived shutdown")
	}
	b.Warm()
	if _, err := b.Open(t.Context()); !errors.Is(err, context.Canceled) {
		t.Fatal("reopened closed workspace")
	}
}

func TestDeadStandbyReplacedBeforeRun(t *testing.T) {
	var b Standby
	defer b.Close()
	w := prime(t, &b)
	if err := w.cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	s, err := b.Open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if s == w || w.cmd != nil || s.seq != 0 {
		t.Fatal("broken standby not discarded")
	}
	if frame, err := s.Next(testSetup(1)); err != nil || frame.Type != "model" {
		t.Fatal("replacement failed", err)
	}
}

func TestStandbyShutdownDuringWarmup(t *testing.T) {
	var b Standby
	b.Warm()
	b.Close()
	if b.starting != nil || b.idle != nil {
		t.Fatal("warmup survived shutdown")
	}
}

// Use a fixed iteration count (-benchtime=25x). The measured interval ends
// when Pi asks for the first model turn, before any provider or tool work.
func BenchmarkWorkerStartup(b *testing.B) {
	for _, mode := range []string{"cold", "standby"} {
		b.Run(mode, func(b *testing.B) {
			var standby Standby
			defer standby.Close()
			request := testSetup(1)
			for b.Loop() {
				b.StopTimer()
				expectedSeq := 1
				if mode == "standby" {
					standby.Warm()
					standby.wg.Wait()
					expectedSeq = 3
				}
				b.StartTimer()
				s, err := standby.Open(b.Context())
				if err != nil {
					b.Fatal(err)
				}
				frame, err := s.Next(request)
				b.StopTimer()
				s.Close()
				if err != nil || frame.Type != "model" || frame.Seq != expectedSeq {
					b.Fatal("unexpected startup", err)
				}
				b.StartTimer()
			}
		})
	}
}

func TestAdviceHandsOffToAFreshChatProcess(t *testing.T) {
	var b Standby
	defer b.Close()
	first := prime(t, &b)
	advice, err := b.OpenForAdvice(t.Context())
	if err != nil || advice != first {
		t.Fatal("advice did not consume warm worker", err)
	}
	defer advice.Close()
	b.wg.Wait()
	b.mu.Lock()
	replacement := b.idle
	b.mu.Unlock()
	if replacement == nil || replacement == advice || replacement.seq != 1 {
		t.Fatal("advice did not leave a clean warm worker for chat")
	}
	chat, err := b.Open(t.Context())
	if err != nil || chat != replacement {
		t.Fatal("chat did not consume the replacement worker", err)
	}
	defer chat.Close()
	if frame, err := chat.Next(testSetup(1)); err != nil || frame.Type != "model" || frame.Step != 1 {
		t.Fatal("chat lost the first model turn", err)
	}
}
