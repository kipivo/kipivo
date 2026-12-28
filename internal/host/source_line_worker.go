package host

import (
	"bufio"
	"context"
	"io"
	"sync"
)

func scanLines(r io.Reader, limit int) *bufio.Scanner {
	lines := bufio.NewScanner(r)
	lines.Buffer(make([]byte, 8192), limit)
	return lines
}

// Both Pi adapters reuse one pair of pipes. Scanning continues across requests,
// while the abort watcher belongs only to the prompt currently being read.
type lineWorker struct {
	*child
	lines      *bufio.Scanner
	writeError error
	writes     sync.Mutex
}

func (c *child) lineWorker(limit int, writeError error) lineWorker {
	return lineWorker{child: c, lines: scanLines(c.out, limit), writeError: writeError}
}

func (w *lineWorker) write(frame string) error {
	w.writes.Lock()
	defer w.writes.Unlock()
	_, err := w.in.WriteString(frame)
	return err
}

func (w *lineWorker) request(ctx context.Context, prompt, abort []byte, read func() error) error {
	if ctx.Err() != nil {
		return errStopped
	}
	// Arm cancellation before a potentially blocking write. The same lock keeps
	// abort behind the prompt and prevents it from interleaving with tool replies.
	w.writes.Lock()
	finish := w.interrupt(ctx, func() { _ = w.write(string(abort) + "\n") })
	defer finish()
	_, err := w.in.Write(append(prompt, '\n'))
	w.writes.Unlock()
	if err != nil {
		return w.writeError
	}
	return read()
}
