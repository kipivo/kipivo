package piworker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"time"
)

const Protocol = 2
const maxFrame = 16 << 20

var ErrProtocol = errors.New("invalid Pi worker exchange")

// Session has exactly one owner. A Run reuses its child for planning and Pi
// execution. Previews and advisory calls have their own short-lived children.
type Session struct {
	ctx    context.Context
	cancel context.CancelFunc
	cmd    *exec.Cmd
	input  io.WriteCloser
	output *bufio.Scanner
	seq    int
}

func Open(parent context.Context) (*Session, error) {
	ctx, cancel := context.WithCancel(parent)
	cmd, err := Command(ctx)
	if err != nil {
		cancel()
		return nil, err
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		in.Close()
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		cancel()
		in.Close()
		out.Close()
		return nil, err
	}
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 8192), maxFrame)
	return &Session{ctx: ctx, cancel: cancel, cmd: cmd, input: in, output: scanner}, nil
}

func (s *Session) Close() {
	s.cancel()
	_ = s.input.Close()
	_ = s.cmd.Wait()
}

func (s *Session) Send(frame any) error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	data, err := json.Marshal(frame)
	if err != nil || len(data) >= maxFrame {
		return ErrProtocol
	}
	_, err = s.input.Write(append(data, '\n'))
	return err
}

func (s *Session) Read(frame any) error {
	if !s.output.Scan() || s.ctx.Err() != nil || json.Unmarshal(s.output.Bytes(), frame) != nil {
		return ErrProtocol
	}
	return nil
}

type Measure func(json.RawMessage) (int, error)

// A policy may ask only for local token counts. In particular no model,
// storage or tool dispatch frames are accepted during a preview. A failed
// exchange poisons the stream and is never retried.
func (s *Session) Decide(op string, args, result any, measure Measure) (err error) {
	timer := time.AfterFunc(20*time.Second, s.cancel)
	defer func() {
		timer.Stop()
		if err != nil {
			s.cancel()
		}
	}()
	s.seq++
	if err = s.Send(map[string]any{"protocol": Protocol, "type": "policy", "seq": s.seq, "op": op, "args": args}); err != nil {
		return err
	}
	for i := 0; i < 4096; i++ {
		var f struct {
			Type  string
			Seq   int
			Value json.RawMessage
		}
		if err = s.Read(&f); err != nil || f.Seq != s.seq || len(f.Value) == 0 || string(f.Value) == "null" {
			return ErrProtocol
		}
		switch f.Type {
		case "decision":
			if json.Unmarshal(f.Value, result) != nil {
				return ErrProtocol
			}
			return nil
		case "measure":
			if measure == nil {
				return ErrProtocol
			}
			n, e := measure(f.Value)
			if e != nil {
				return e
			}
			if n < 0 {
				return ErrProtocol
			}
			if err = s.Send(map[string]any{"type": "tokens", "seq": s.seq, "tokens": n}); err != nil {
				return err
			}
		default:
			return ErrProtocol
		}
	}
	return ErrProtocol
}
