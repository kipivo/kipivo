package main

import (
	"context"
	"strings"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/localrpc"
)

// The account bridge checks account ownership separately. Local operations
// need a verified session, without waiting on an in-flight preference sync.
func (a *Account) requireSession(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
	service, _, _ := strings.Cut(call.Method, ".")
	switch service {
	case "Account", "Desktop", "mygo:window":
	default:
		session := a.active.Load()
		a.gate.RLock()
		defer a.gate.RUnlock()
		if session == nil || a.active.Load() != session {
			return nil, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
		}
		if h := a.host; h != nil && h.remote && call.Method != "Schedules.TakeFocus" {
			if *session != h.owner {
				return nil, localrpc.ErrUnavailable
			}
			return localrpc.Call(ctx, h.root, h.owner, call.Method, call.Args...)
		}
	}
	return next(ctx)
}
