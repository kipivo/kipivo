package host

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestReaderRejectsUnsupportedBatchAsRuntimeError(t *testing.T) {
	// Older helpers reject unknown operations with the same sentinel used
	// for a missing file. A batch cannot target a file.
	in, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.CreateTemp(t.TempDir(), "reply")
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	if _, err = out.WriteString(strings.Repeat("\xff", 8)); err != nil {
		t.Fatal(err)
	}
	if _, err = out.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	reader := &child{in: in, out: out}
	q := coreRead{batchLookup, `{"queries":[{"op":"find_callers","query":"demo"}]}`}
	if _, _, err = readFrame(reader, q); err != errRuntime {
		t.Fatalf("unsupported batch returned %v", err)
	}
	if _, _, err = readFrame(reader, coreRead{"outline", "missing.ts"}); err != errFile {
		t.Fatalf("missing file returned %v", err)
	}
}

func TestSpecialistReaderLifecycle(t *testing.T) {
	h := reviewHost(t)
	r := h.runtime
	r.Core = testCore(t)
	first := h.space.folder
	second, err := project(t.TempDir(), r.Profile)
	if err != nil {
		t.Fatal(err)
	}
	process := func() *child {
		r.reader.gate <- struct{}{}
		defer func() { <-r.reader.gate }()
		return r.reader.proc
	}
	expectExit := func(p *child) {
		t.Helper()
		select {
		case <-p.done:
		case <-time.After(4 * time.Second):
			t.Fatal("reader was not reaped")
		}
	}
	q := coreRead{"outline", "example.ts"}
	read := func(root identity, want string) {
		t.Helper()
		data, large, err := r.readCore(t.Context(), root, q)
		if err != nil || large || !strings.Contains(string(data), want) {
			t.Errorf("stale or incomplete outline for %s: %v", want, err)
		}
	}
	write := func(root identity, name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root.path, q.Target), []byte("export function "+name+"() {}\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if process() != nil {
		t.Fatal("eager startup")
	}
	write(first, "before")
	read(first, "before")
	p := process()
	if p == nil {
		t.Fatal("no reader")
	}
	if _, _, err := r.readCore(t.Context(), first, coreRead{"outline", "missing.ts"}); err != errFile {
		t.Fatal("bad read", err)
	}
	write(first, "after")
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() { read(first, "after") })
	}
	wg.Wait()
	if process() != p {
		t.Fatal("restarted for a normal read")
	}
	canceled, stop := context.WithCancel(t.Context())
	stop()
	if _, _, err := r.reader.read(canceled, r.Core, first, q); err == nil {
		t.Fatal("canceled read succeeded")
	}
	p.kill()
	expectExit(p)
	read(first, "after")
	next := process()
	if next == nil || next == p {
		t.Fatal("dead reader reused")
	}
	write(second, "elsewhere")
	r.reader.gate <- struct{}{}
	r.reader.idle = 300 * time.Millisecond
	<-r.reader.gate
	read(second, "elsewhere")
	expectExit(next)
	other := process()
	if other == nil || other == next {
		t.Fatal("crossed projects")
	}
	expectExit(other)
	read(first, "after")
	p = process()
	if p == nil {
		t.Fatal("no replacement after idle")
	}
	h.Close()
	expectExit(p)
}
