package agent

import "context"

// Scope is supplied afresh on each call by the host. The engine neither
// understands its grants nor obtains access to platform services on its own.
type Prompt[Scope any] struct {
	Text  string
	Scope Scope
}

// Session is the entire execution contract. An adapter may drive an SDK,
// a child process or a private service connection. Close releases it.
type Session[Scope any] interface {
	Alive() bool
	Ask(context.Context, Prompt[Scope], func(Event) error) error
	Close()
}

type Factory[Scope any] func(context.Context, Scope) (Session[Scope], error)

// Runtime belongs to one foreground conversation or one detached run. Its
// owner serializes calls and cancels them through context, never another turn.
type Runtime[Scope any] struct {
	session Session[Scope]
	source  string
}

func (r *Runtime[S]) Connected() bool { return r.session != nil }

// Connect returns true only when the adapter needs the prior visible history.
// A dead connection is replaced between turns, never during a paid request.
func (r *Runtime[S]) Connect(ctx context.Context, source string, scope S, start Factory[S]) (bool, error) {
	if ctx.Err() != nil {
		return false, ErrStopped
	}
	if r.session != nil && (r.source != source || !r.session.Alive()) {
		r.Close()
	}
	if r.session != nil {
		return false, nil
	}
	if ctx.Err() != nil {
		return false, ErrStopped
	}
	s, err := start(ctx, scope)
	if err != nil {
		return false, err
	}
	if s == nil {
		return false, ErrWorker
	}
	if ctx.Err() != nil {
		s.Close()
		return false, ErrStopped
	}
	r.session, r.source = s, source
	return true, nil
}

// Run assembles the same bounded transcript for all adapters. It never retries.
// A nil sink is for detached runs and cannot accept interactive events.
func (r *Runtime[S]) Run(ctx context.Context, prompt Prompt[S], emit func(Event) error) (Reply, error) {
	if r.session == nil {
		return Reply{}, ErrWorker
	}
	if ctx.Err() != nil {
		return Reply{}, ErrStopped
	}
	stream := NewTranscript(emit)
	return stream.Finish(r.session.Ask(ctx, prompt, stream.Add))
}

func (r *Runtime[S]) Close() {
	if r.session != nil {
		r.session.Close()
		r.session = nil
	}
	r.source = ""
}
