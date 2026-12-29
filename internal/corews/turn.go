package corews

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/coder/websocket"
)

type ProviderConfig struct {
	API             string `json:"api"`
	BaseURL         string `json:"base_url"`
	APIKey          string `json:"api_key"`
	Model           string `json:"model"`
	ContextWindow   int    `json:"context_window,omitempty"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
}

type Message struct {
	Role    string     `json:"role"`
	Content []TextPart `json:"content"`
}

type TextPart struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	Thinking string `json:"thinking,omitempty"`
}

func TextMessage(role, text string) Message {
	return Message{Role: role, Content: []TextPart{{Type: "text", Text: text}}}
}

// TurnRequest describes one run on the connection that admitted it. Desktop
// writes are broker calls. Only the standalone CLI sets the core's allow_write.
type TurnRequest struct {
	RunID       string           `json:"run_id"`
	Root        string           `json:"root,omitempty"`
	BrokerTools []ToolSpec       `json:"broker_tools,omitempty"`
	Providers   []ProviderConfig `json:"providers"`
	Messages    []Message        `json:"messages"`
}

type TurnEvent struct {
	Kind          string `json:"kind"`
	RunID         string `json:"run_id"`
	Delta         string `json:"delta"`
	ProviderIndex int    `json:"provider_index"`
	Step          int    `json:"step"`
	Name          string `json:"name"`
	OK            bool   `json:"ok"`
	Text          string `json:"text"`
	Usage         struct {
		InputTokens  uint64 `json:"input_tokens"`
		OutputTokens uint64 `json:"output_tokens"`
		TotalTokens  uint64 `json:"total_tokens"`
	} `json:"usage"`
	StepUsage struct {
		InputTokens  uint64 `json:"input_tokens"`
		OutputTokens uint64 `json:"output_tokens"`
		TotalTokens  uint64 `json:"total_tokens"`
	} `json:"step_usage"`
}

type BrokerHandler func(context.Context, string, json.RawMessage) (string, error)

type turnFrame struct {
	event *TurnEvent
	call  *brokerCallPayload
}

type activeTurn struct {
	conn   *websocket.Conn
	frames chan turnFrame
	cancel context.CancelCauseFunc
}

// A slow view must not stall other RPCs or a tool that calls back into core.
func (c *Client) routeTurn(conn *websocket.Conn, id string, frame turnFrame) {
	c.mu.Lock()
	defer c.mu.Unlock()
	run := c.turns[id]
	if run == nil || run.conn != conn {
		return
	}
	select {
	case run.frames <- frame:
	default:
		run.cancel(errors.New("core turn consumer fell behind"))
	}
}

// RunTurn serializes delivery and tool execution on the caller's goroutine.
// Returning guarantees there is no callback still using the turn's grants.
func (c *Client) RunTurn(ctx context.Context, request TurnRequest, broker BrokerHandler, emit func(TurnEvent) error) (string, error) {
	conn, err := c.ensureConnected(ctx)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	run := &activeTurn{conn: conn, frames: make(chan turnFrame, 256), cancel: cancel}
	c.mu.Lock()
	if c.closed || c.conn != conn {
		c.mu.Unlock()
		return "", errDisconnected
	}
	if request.RunID == "" || c.turns[request.RunID] != nil {
		c.mu.Unlock()
		return "", errors.New("invalid or duplicate turn ID")
	}
	c.turns[request.RunID] = run
	c.mu.Unlock()
	finished := false
	defer func() {
		if !finished {
			stopCtx, stop := context.WithTimeout(context.Background(), 2*time.Second)
			defer stop()
			_, _ = c.callOn(stopCtx, conn, "turn.stop", map[string]string{"run_id": request.RunID})
		}
		c.mu.Lock()
		delete(c.turns, request.RunID)
		c.mu.Unlock()
	}()

	raw, err := c.callOn(ctx, conn, "turn.start", request)
	if err != nil {
		var rpcErr *RPCError
		finished = errors.As(err, &rpcErr)
		return "", err
	}
	var ack struct {
		Started bool   `json:"started"`
		RunID   string `json:"run_id"`
	}
	if json.Unmarshal(raw, &ack) != nil || !ack.Started || ack.RunID != request.RunID {
		return "", errors.New("invalid turn acknowledgement")
	}

	for {
		select {
		case <-ctx.Done():
			return "", context.Cause(ctx)
		case frame := <-run.frames:
			if ctx.Err() != nil {
				return "", context.Cause(ctx)
			}
			if frame.call != nil {
				if err := c.replyToBroker(ctx, conn, frame.call, broker); err != nil {
					return "", err
				}
				continue
			}
			event := frame.event
			switch event.Kind {
			case "done":
				finished = true
				return event.Text, nil
			case "error":
				finished = true
				return "", errors.New("core turn failed")
			}
			if emit != nil {
				if err := emit(*event); err != nil {
					return "", err
				}
			}
		}
	}
}

func (c *Client) replyToBroker(ctx context.Context, conn *websocket.Conn, call *brokerCallPayload, broker BrokerHandler) error {
	payload := brokerReplyPayload{CallID: call.CallID}
	if broker == nil {
		payload.Error = "no broker handler registered"
	} else {
		callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		result, err := broker(callCtx, call.Tool, call.Arguments)
		cancel()
		if err != nil {
			payload.Error = err.Error()
		} else {
			payload.Result = result
		}
	}
	if err := context.Cause(ctx); err != nil {
		return err
	}
	raw, err := json.Marshal(map[string]any{"broker_reply": payload})
	if err != nil {
		return err
	}
	if len(raw) > maxRequestBytes {
		return errors.New("broker reply exceeds 4 MiB limit")
	}
	return c.writeFrame(ctx, conn, raw)
}

// SteerTurn queues a mid-turn user steering instruction on an active run so
// unstarted tool calls are deferred and the model immediately redirects.
func (c *Client) SteerTurn(ctx context.Context, runID, text string) (bool, error) {
	if runID == "" || text == "" {
		return false, errors.New("run_id and text are required")
	}
	c.mu.Lock()
	run := c.turns[runID]
	c.mu.Unlock()
	if run == nil {
		return false, nil
	}
	raw, err := c.callOn(ctx, run.conn, "turn.steer", map[string]string{
		"run_id": runID,
		"text":   text,
	})
	if err != nil {
		return false, err
	}
	var ack struct {
		Steered bool `json:"steered"`
	}
	if err := json.Unmarshal(raw, &ack); err != nil {
		return false, err
	}
	return ack.Steered, nil
}
