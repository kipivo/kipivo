package piworker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"os/exec"
	"time"
)

// Session has exactly one owner. A Run reuses its child for planning and Pi
// execution. Previews and advisory calls have their own short-lived children.
type Session struct {
	ctx     context.Context
	cancel  context.CancelFunc
	cmd     *exec.Cmd
	input   io.WriteCloser
	output  *bufio.Scanner
	seq     int
	timeout time.Duration
}

func Open(parent context.Context) (*Session, error) {
	return open(parent, Command, 20*time.Second)
}

func open(parent context.Context, command func(context.Context) (*exec.Cmd, error), timeout time.Duration) (*Session, error) {
	ctx, cancel := context.WithCancel(parent)
	cmd, err := command(ctx)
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
	scanner.Buffer(make([]byte, 8192), contract.MaxFrameBytes)
	scanner.Split(splitFrame)
	return &Session{ctx: ctx, cancel: cancel, cmd: cmd, input: in, output: scanner, timeout: timeout}, nil
}

// A valid JSON prefix without its newline can still be a torn write.
func splitFrame(data []byte, atEOF bool) (int, []byte, error) {
	if i := bytes.IndexByte(data, '\n'); i >= 0 {
		return i + 1, data[:i], nil
	}
	if atEOF && len(data) > 0 {
		return 0, nil, ErrProtocol
	}
	return 0, nil, nil
}

func (s *Session) Close() {
	s.cancel()
	if s.cmd != nil {
		_ = s.input.Close()
		_ = s.cmd.Wait()
		s.cmd = nil
	}
}

// Only time worker I/O and local policy probes. Provider calls, approvals
// and tools have their own deadlines and may legitimately take much longer.
func (s *Session) bounded(fn func() error) error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	timer := time.AfterFunc(s.timeout, s.cancel)
	err := fn()
	if !timer.Stop() {
		err = ErrTimeout
	} else if err == nil {
		err = s.ctx.Err()
	}
	if err != nil {
		s.cancel()
	}
	return err
}

func (s *Session) exchange(request map[string]any) (Frame, error) {
	if err := s.ctx.Err(); err != nil {
		return Frame{}, err
	}
	if request == nil {
		return Frame{}, ErrProtocol
	}
	request = maps.Clone(request)
	s.seq++
	request["protocol"], request["seq"] = contract.Version, s.seq
	kind, _ := request["type"].(string)
	if !fieldsMatch(request, contract.Host[kind]) {
		return Frame{}, ErrProtocol
	}
	data, err := json.Marshal(request)
	if err != nil || len(data) >= contract.MaxFrameBytes {
		return Frame{}, ErrProtocol
	}
	if _, err = s.input.Write(append(data, '\n')); err != nil || !s.output.Scan() || s.ctx.Err() != nil {
		return Frame{}, ErrProtocol
	}
	return decodeFrame(s.output.Bytes(), s.seq)
}

// Next advances the Pi loop once. A terminal success also requires clean EOF
// and exit status, so a crashed child cannot certify a completed run.
func (s *Session) Next(request map[string]any) (Frame, error) {
	var frame Frame
	err := s.bounded(func() error {
		var err error
		frame, err = s.exchange(request)
		if err != nil {
			return err
		}
		switch frame.Type {
		case "model", "tools", "limit":
			return nil
		case "complete":
			if s.input.Close() != nil || s.output.Scan() || s.output.Err() != nil {
				return ErrProtocol
			}
			err = s.cmd.Wait()
			s.cmd = nil
			if err != nil {
				return ErrProtocol
			}
			return nil
		default:
			return ErrProtocol
		}
	})
	if err != nil {
		return Frame{}, err
	}
	if frame.Type == "complete" || frame.Type == "limit" {
		s.cancel()
	}
	return frame, nil
}

type Measure func(json.RawMessage) (int, error)

// A policy may ask only for local token counts. In particular no model,
// storage or tool dispatch frames are accepted during a preview.
func (s *Session) Decide(op string, args, result any, measure Measure) error {
	return s.bounded(func() error {
		request := map[string]any{"type": "policy", "op": op, "args": args}
		for range 4096 {
			frame, err := s.exchange(request)
			if err != nil {
				return err
			}
			switch frame.Type {
			case "decision":
				if json.Unmarshal(frame.Value, result) != nil {
					return ErrProtocol
				}
				return nil
			case "measure":
				if measure == nil {
					return ErrProtocol
				}
				n, err := measure(frame.Value)
				if err != nil {
					return err
				}
				if n < 0 {
					return ErrProtocol
				}
				request = map[string]any{"type": "tokens", "tokens": n}
			default:
				return ErrProtocol
			}
		}
		return ErrProtocol
	})
}
