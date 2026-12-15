package main

import (
	"context"
	"strings"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/apperr"
)

// The account bridge checks account ownership separately. Local operations
// need a verified session, without waiting on an in-flight preference sync.
func (a *Account) requireSession(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
	service, _, _ := strings.Cut(call.Method, ".")
	switch service {
	case "Account", "Desktop", "mygo:window":
	default:
		if a.active.Load() == nil {
			return nil, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
		}
	}
	return next(ctx)
}
