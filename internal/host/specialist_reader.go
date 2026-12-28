package host

import (
	"context"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"time"
)

// One serial, project-bound reader per host or supervisor. The permit also
// covers startup, cancellation, frame validation and idle retirement.
type specialistReader struct {
	gate  chan struct{}
	life  context.Context
	stop  context.CancelFunc
	idle  time.Duration
	timer *time.Timer
	proc  *child
	root  projectRef
	bin   string
	file  os.FileInfo
}

func newReader() *specialistReader {
	life, stop := context.WithCancel(context.Background())
	return &specialistReader{gate: make(chan struct{}, 1), life: life, stop: stop, idle: time.Minute}
}

func (s *specialistReader) discard() {
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	if s.proc != nil {
		s.proc.close()
		s.proc = nil
	}
	s.file = nil
	s.root = projectRef{}
}

func (s *specialistReader) close() {
	s.stop()
	s.gate <- struct{}{}
	s.discard()
	<-s.gate
}

func (s *specialistReader) read(ctx context.Context, bin string, dir identity, q coreRead) ([]byte, bool, error) {
	select {
	case s.gate <- struct{}{}:
	case <-ctx.Done():
		return nil, false, ctx.Err()
	case <-s.life.Done():
		return nil, false, errRuntime
	}
	defer func() { <-s.gate }()
	if ctx.Err() != nil || s.life.Err() != nil || !dir.valid() || !q.shareable() {
		return nil, false, errInvalid
	}
	info, err := os.Lstat(bin)
	if err != nil || !info.Mode().IsRegular() || !filepath.IsAbs(bin) {
		return nil, false, errRuntime
	}
	root := dir.reference()
	if s.proc == nil || !s.proc.alive() || s.bin != bin || s.root != root || !os.SameFile(info, s.file) || info.Size() != s.file.Size() || !info.ModTime().Equal(s.file.ModTime()) {
		s.discard()
		proc, err := launch(filepath.Dir(bin), []string{}, bin, "read-stdio", "--root", dir.path)
		if err != nil {
			return nil, false, errRuntime
		}
		s.proc, s.bin, s.file, s.root = proc, bin, info, root
	}
	if s.timer != nil {
		s.timer.Stop()
	}
	// A killed exchange may have a partial reply. Never hand its pipe to
	// the next caller, or automatically replay a read after a failure.
	p := s.proc
	stop := context.AfterFunc(ctx, p.kill)
	shutdown := context.AfterFunc(s.life, p.kill)
	data, large, err := readFrame(p, q)
	finished, open := stop(), shutdown()
	if !finished || !open || ctx.Err() != nil || !dir.valid() || err != nil && err != errFile {
		s.discard()
		if ctx.Err() != nil {
			return nil, false, ctx.Err()
		}
		return nil, false, errRuntime
	}
	var timer *time.Timer
	timer = time.AfterFunc(s.idle, func() {
		s.gate <- struct{}{}
		if s.timer == timer {
			s.discard()
		}
		<-s.gate
	})
	s.timer = timer
	return data, large, err
}

func readFrame(p *child, q coreRead) ([]byte, bool, error) {
	body := q.Operation + "\x00" + q.Target
	buf := make([]byte, 4+len(body))
	binary.BigEndian.PutUint32(buf, uint32(len(body)))
	copy(buf[4:], body)
	if _, err := p.in.Write(buf); err != nil {
		return nil, false, errWorker
	}
	if _, err := io.ReadFull(p.out, buf[:4]); err != nil {
		return nil, false, errWorker
	}
	n := binary.BigEndian.Uint32(buf)
	if n == ^uint32(0) {
		// A valid project-wide batch has no file target. An older helper
		// rejects the operation here. Retire the reader without replaying it.
		if q.Operation == batchLookup {
			return nil, false, errRuntime
		}
		return nil, false, errFile
	}
	if n > 1<<20 {
		return nil, false, errWorker
	}
	limit := q.limit()
	data := make([]byte, min(limit, int(n)))
	if _, err := io.ReadFull(p.out, data); err != nil {
		return nil, false, errWorker
	}
	if int(n) > limit {
		if _, err := io.CopyN(io.Discard, p.out, int64(n)-int64(limit)); err != nil {
			return nil, false, errWorker
		}
		return data, true, nil
	}
	return data, false, nil
}
