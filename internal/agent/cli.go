package agent

import "encoding/json"

// One prompt owns its byte budget and tool IDs. A persistent CLI keeps its
// scanner between prompts, but never carries numbering or limits forward.
type cliStream struct {
	emit      func(Event) error
	steps     StepIDs[string]
	remaining int
}

func newCLIStream(limit int, emit func(Event) error) cliStream {
	return cliStream{emit: emit, steps: make(StepIDs[string]), remaining: limit}
}

func (s *cliStream) decode(line []byte, frame any) error {
	s.remaining -= len(line)
	if s.remaining < 0 {
		return ErrLimit
	}
	if json.Unmarshal(line, frame) != nil {
		return ErrCLI
	}
	return nil
}

func (s *cliStream) step(id, kind, status string) error {
	if len(id) > 256 || len(s.steps) > 512 {
		return ErrLimit
	}
	switch kind {
	case "project_edit", "project_write", "file_change":
		kind = "edit"
	case "grep", "find":
		kind = "search"
	case "ls":
		kind = "list"
	}
	return s.emit(Event{Type: "step", Kind: kind, Sequence: s.steps.Sequence(id), Status: status})
}
