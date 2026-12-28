package host

import (
	"context"
	"testing"
	"time"
)

func TestPromptAbortOrdering(t *testing.T) {
	c, err := launch(t.TempDir(), []string{}, "/bin/cat")
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	w := c.lineWorker(1024, errCLI)
	stopped, cancel := context.WithCancel(t.Context())
	cancel()
	if err := w.request(stopped, []byte("stale"), nil, func() error { t.Fatal("read canceled request"); return nil }); err != errStopped {
		t.Fatal(err)
	}

	ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
	defer stop()
	read := func(want string) {
		t.Helper()
		if !w.lines.Scan() || w.lines.Text() != want {
			t.Fatal("unexpected frame order")
		}
	}
	first, abort := context.WithCancel(ctx)
	defer abort()
	err = w.request(first, []byte("one"), []byte("abort"), func() error {
		abort()
		read("one")
		read("abort")
		return errStopped
	})
	if err != errStopped {
		t.Fatal("stop outcome was lost")
	}
	err = w.request(ctx, []byte("two"), nil, func() error { read("two"); return nil })
	if err != nil {
		t.Fatal(err)
	}
}
