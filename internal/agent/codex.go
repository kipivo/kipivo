package agent

import (
	"bufio"
	"regexp"
	"strings"
)

var threadPattern = regexp.MustCompile(`^[0-9A-Fa-f][0-9A-Fa-f-]{0,63}$`)

// ValidCodexThread accepts only opaque IDs safe to pass as a resume argument.
func ValidCodexThread(id string) bool { return threadPattern.MatchString(id) }

// Decode only the fields needed for a resume handle and public activity.
type codexFrame struct {
	Type   string
	Thread string `json:"thread_id"`
	Item   struct{ ID, Type, Text, Status string }
}

// A stream belongs to one execution. Even after turn.completed, a bad frame
// or a scanner error invalidates the resume handle.
type codexStream struct {
	cliStream
	thread   string
	complete bool
	answered bool
}

// ReadCodex returns a resume ID only after consuming the entire stream.
func ReadCodex(lines *bufio.Scanner, emit func(Event) error) (string, error) {
	stream := codexStream{cliStream: newCLIStream(32<<20, emit)}
	for lines.Scan() {
		var frame codexFrame
		if err := stream.decode(lines.Bytes(), &frame); err != nil {
			return "", err
		}
		if err := stream.apply(frame); err != nil {
			return "", err
		}
	}
	if lines.Err() != nil || !stream.complete || !stream.answered || stream.thread == "" {
		return "", ErrCLI
	}
	return stream.thread, nil
}

func (s *codexStream) apply(frame codexFrame) error {
	switch frame.Type {
	case "thread.started":
		return s.startThread(frame.Thread)
	case "", "turn.failed":
		return ErrCLI
	case "turn.completed":
		s.complete = true
	case "item.started", "item.completed":
		return s.publishItem(frame)
	}
	return nil
}

func (s *codexStream) startThread(id string) error {
	if s.thread != "" || !ValidCodexThread(id) {
		return ErrCLI
	}
	s.thread = id
	return nil
}

func (s *codexStream) publishItem(frame codexFrame) error {
	item := frame.Item
	switch item.Type {
	case "agent_message":
		if frame.Type == "item.completed" && strings.TrimSpace(item.Text) != "" {
			return s.publishMessage(item.Text)
		}
	case "command_execution", "file_change", "mcp_tool_call", "web_search", "collab_tool_call":
		return s.step(item.ID, item.Type, frame.stepStatus())
	}
	return nil
}

func (s *codexStream) publishMessage(text string) error {
	if s.answered {
		text = "\n\n" + text
	}
	if err := s.emit(Event{Type: "delta", Text: text}); err != nil {
		return err
	}
	s.answered = true
	return nil
}

func (f codexFrame) stepStatus() string {
	if f.Type == "item.started" {
		return "running"
	}
	if f.Item.Status == "failed" || f.Item.Status == "declined" {
		return "failed"
	}
	return "succeeded"
}
