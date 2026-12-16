package piworker

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"unicode/utf8"
)

// The Bun build imports the same manifest. Each host frame gets exactly one
// reply bearing the same version and sequence, including token probes.
//
//go:embed protocol.json
var manifest []byte

type specification struct {
	Version, PluginVersion, MaxFrameBytes, MaxToolBatch, MaxTurns int
	Host, Worker                                                  map[string][]string
}

var contract = func() (c specification) {
	if err := json.Unmarshal(manifest, &c); err != nil {
		panic(err)
	}
	return c
}()

var ErrProtocol = errors.New("invalid Pi worker exchange")
var ErrTimeout = errors.New("Pi worker timed out")

func PluginVersion() int { return contract.PluginVersion }

type ToolRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Frame struct {
	Protocol int             `json:"protocol"`
	Seq      int             `json:"seq"`
	Type     string          `json:"type"`
	Step     int             `json:"step"`
	Limit    int             `json:"limit"`
	Calls    []ToolRef       `json:"calls"`
	Value    json.RawMessage `json:"value"`
}

func fieldsMatch[T any](fields map[string]T, required []string) bool {
	if required == nil || len(fields) != len(required)+3 {
		return false
	}
	for _, name := range required {
		if _, ok := fields[name]; !ok {
			return false
		}
	}
	return true
}

func decodeFrame(data []byte, seq int) (Frame, error) {
	var frame Frame
	var fields map[string]json.RawMessage
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if !utf8.Valid(data) || decoder.Decode(&frame) != nil || frame.Protocol != contract.Version || frame.Seq != seq ||
		json.Unmarshal(data, &fields) != nil || !fieldsMatch(fields, contract.Worker[frame.Type]) ||
		fields["type"] == nil || fields["seq"] == nil || fields["protocol"] == nil {
		return Frame{}, ErrProtocol
	}
	switch frame.Type {
	case "decision", "measure":
		if len(frame.Value) == 0 || string(frame.Value) == "null" {
			return Frame{}, ErrProtocol
		}
	case "model", "tools", "complete", "limit":
		if frame.Step < 1 || frame.Step > contract.MaxTurns {
			return Frame{}, ErrProtocol
		}
		if frame.Type == "model" && (frame.Limit < frame.Step || frame.Limit > contract.MaxTurns) {
			return Frame{}, ErrProtocol
		}
		if frame.Type == "tools" {
			if len(frame.Calls) == 0 || len(frame.Calls) > contract.MaxToolBatch {
				return Frame{}, ErrProtocol
			}
			for _, call := range frame.Calls {
				if call.ID == "" || call.Name == "" {
					return Frame{}, ErrProtocol
				}
			}
		}
	default:
		return Frame{}, ErrProtocol
	}
	return frame, nil
}
