package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"strings"
)

type rpcFrame struct {
	ID, Type, Command, ToolName, ToolCallID string
	Success, IsError                        bool
	Aborted                                 *bool
	Data                                    struct{ Disposition string }
	Delta                                   struct{ Type, Delta string } `json:"assistantMessageEvent"`
	Message                                 *struct {
		Role, StopReason string
		Content          json.RawMessage
	}
}

type piStream struct {
	cliStream
	id                                    string
	accepted, settled, completed, aborted bool
	partial                               strings.Builder
}

// ReadPiCLI stops at the matching acknowledgement and settlement, in either
// order. Leave subsequent lines for the next prompt on the same connection.
func ReadPiCLI(ctx context.Context, lines *bufio.Scanner, id string, emit func(Event) error) error {
	s := piStream{cliStream: newCLIStream(48<<20, emit), id: id}
	for lines.Scan() {
		var f rpcFrame
		if err := s.decode(lines.Bytes(), &f); err != nil {
			return err
		}
		if err := s.apply(f); err != nil {
			return err
		}
		if s.accepted && s.settled {
			if s.aborted || ctx.Err() != nil {
				return ErrStopped
			}
			if !s.completed {
				return ErrCLI
			}
			return nil
		}
	}
	return ErrCLI
}

func (s *piStream) apply(f rpcFrame) error {
	switch f.Type {
	case "":
		return ErrCLI
	case "response":
		if f.Command == "parse" {
			return ErrCLI
		}
		if f.ID != s.id {
			return nil
		}
		if !f.Success || f.Command != "prompt" || f.Data.Disposition == "handled" {
			return ErrCLI
		}
		s.accepted = true
	case "agent_settled":
		if f.Aborted == nil {
			return ErrCLI
		}
		s.settled, s.aborted = true, *f.Aborted
	case "tool_execution_start":
		return s.step(f.ToolCallID, f.ToolName, "running")
	case "tool_execution_end":
		status := "succeeded"
		if f.IsError {
			status = "failed"
		}
		return s.step(f.ToolCallID, f.ToolName, status)
	case "message_start", "message_update", "message_end":
		return s.message(f)
	}
	return nil
}

func (s *piStream) message(f rpcFrame) error {
	if f.Message != nil && f.Message.Role != "assistant" {
		return nil
	}
	s.completed = false
	if f.Type == "message_update" && f.Delta.Type == "text_delta" {
		s.partial.WriteString(f.Delta.Delta)
		return s.emit(Event{Type: "delta", Text: f.Delta.Delta})
	}
	if f.Type != "message_end" || f.Message == nil {
		return nil
	}
	defer s.partial.Reset()
	// A retry may follow. Clear the failed draft without ending the prompt.
	if f.Message.StopReason == "error" || f.Message.StopReason == "aborted" {
		return s.replace("")
	}
	var parts []struct{ Type, Text string }
	if json.Unmarshal(f.Message.Content, &parts) != nil {
		return ErrCLI
	}
	var answer strings.Builder
	for _, part := range parts {
		if part.Type == "text" {
			answer.WriteString(part.Text)
		}
	}
	text := answer.String()
	s.completed = f.Message.StopReason == "stop" && strings.TrimSpace(text) != ""
	return s.replace(text)
}

func (s *piStream) replace(text string) error {
	if text == s.partial.String() {
		return nil
	}
	return s.emit(Event{Type: "replace", Text: text})
}
