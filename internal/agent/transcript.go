package agent

import "strings"

// Transcript consumes one ordered stream, including partial replies on failure.
type Transcript struct {
	partial     strings.Builder
	seen, total int
	steps       []Event
	usage       Event
	emit        func(Event) error
}

// NewTranscript accepts a nil destination for a detached task.
func NewTranscript(emit func(Event) error) *Transcript {
	return &Transcript{steps: []Event{}, emit: emit}
}

// Add applies the same limits to visible and detached turns.
func (t *Transcript) Add(e Event) error {
	t.total += len(e.Text)
	t.seen++
	if t.total > 2<<20 || t.seen > 65536 || len(t.steps) >= 512 {
		return ErrLimit
	}
	switch e.Type {
	case "task-draft":
		if e.Draft == nil || t.emit == nil {
			return ErrWorker
		}
		return t.emit(Event{Type: "task-draft", Draft: e.Draft})
	case "message", "delta":
		t.partial.WriteString(e.Text)
		e.Type = "delta"
	case "replace":
		t.partial.Reset()
		t.partial.WriteString(e.Text)
	case "step":
		step, err := e.publicStep()
		if err != nil {
			return err
		}
		t.recordStep(step)
		e = step
	case "change":
		t.steps = append(t.steps, e)
	case "usage":
		e = Event{
			Type:        "usage",
			Used:        max(0, e.Used),
			Window:      max(0, e.Window),
			Estimated:   e.Estimated,
			Compactions: max(0, e.Compactions),
			CacheRead:   max(0, e.CacheRead),
			CacheWrite:  max(0, e.CacheWrite),
			Masked:      max(0, e.Masked),
		}
		t.usage = e
	case "working", "compacting":
		e = Event{Type: e.Type}
	default:
		return ErrWorker
	}
	if t.emit != nil {
		return t.emit(e)
	}
	return nil
}

func (t *Transcript) recordStep(e Event) {
	for i := len(t.steps) - 1; i >= 0; i-- {
		if t.steps[i].Sequence == e.Sequence {
			t.steps[i] = e
			return
		}
	}
	t.steps = append(t.steps, e)
}

// Reply is the public output of a completed or interrupted stream.
type Reply struct {
	Answer string
	Steps  []Event
	Usage  Event
}

// Finish keeps partial output on failure and rejects an empty successful reply.
// The caller decides whether a partial reply may be shown or must be discarded.
func (t *Transcript) Finish(err error) (Reply, error) {
	reply := t.Reply()
	if err == nil && strings.TrimSpace(reply.Answer) == "" {
		err = ErrWorker
	}
	return reply, err
}

// Reply returns the accumulated output after the adapter stops emitting.
func (t *Transcript) Reply() Reply {
	return Reply{Answer: t.partial.String(), Steps: t.steps, Usage: t.usage}
}
