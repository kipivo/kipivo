package host

import (
	"context"
	"errors"
)

var errService = errors.New("CORE_UNAVAILABLE")

type CoreStatus struct {
	Shared   bool `json:"shared"`
	Protocol int  `json:"protocol,omitempty"`
	Sessions int  `json:"sessions,omitempty"`
}

// CoreStatus probes the local Rust `kipivo-core serve` connection when active.
func (r Runtime) CoreStatus(ctx context.Context) (CoreStatus, error) {
	if r.ws == nil {
		return CoreStatus{}, nil
	}
	hello, err := r.ws.Hello(ctx)
	if err != nil {
		return CoreStatus{}, errService
	}
	return CoreStatus{Shared: true, Protocol: hello.Protocol}, nil
}
