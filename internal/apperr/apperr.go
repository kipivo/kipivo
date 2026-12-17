// Package apperr defines the stable client-visible error contract normalized
// at the Go boundary (see docs/errors.md).
package apperr

import "fmt"

// Code identifies a stable failure category used for UI control flow.
type Code string

const (
	CodeRunBusy               Code = "RUN_BUSY"
	CodeRequestConflict       Code = "REQUEST_CONFLICT"
	CodeStaleSelection        Code = "STALE_SELECTION"
	CodeUnsupportedCapability Code = "UNSUPPORTED_CAPABILITY"
	CodeContextChanged        Code = "CONTEXT_CHANGED"
	CodeContextOverflow       Code = "CONTEXT_OVERFLOW"
	CodeTokenBudgetExceeded   Code = "TOKEN_BUDGET_EXCEEDED"
	CodeOutputLimit           Code = "OUTPUT_LIMIT"
	CodeInvalidCredentials    Code = "INVALID_CREDENTIALS"
	CodeRateLimited           Code = "RATE_LIMITED"
	CodeProviderUnavailable   Code = "PROVIDER_UNAVAILABLE"
	CodeProviderTimeout       Code = "PROVIDER_TIMEOUT"
	CodeEvidenceUnavailable   Code = "EVIDENCE_UNAVAILABLE"
	CodeSearchBlocked         Code = "SEARCH_BLOCKED"
	CodeSearchUnavailable     Code = "SEARCH_UNAVAILABLE"
	CodeToolDenied            Code = "TOOL_DENIED"
	CodeApprovalExpired       Code = "APPROVAL_EXPIRED"
	CodeStaleApproval         Code = "STALE_APPROVAL"
	CodeRunCancelled          Code = "RUN_CANCELLED"
	CodeRunInterrupted        Code = "RUN_INTERRUPTED"
	CodeStorageUnavailable    Code = "STORAGE_UNAVAILABLE"
)

// Error is a redacted, structured failure safe to cross the desktop bridge.
type Error struct {
	Code            Code           `json:"code"`
	DisplayKey      string         `json:"displayKey"`
	SuggestedAction string         `json:"suggestedAction,omitempty"`
	RunID           string         `json:"runId,omitempty"`
	RequestID       string         `json:"requestId,omitempty"`
	RetryAfterMs    *int64         `json:"retryAfterMs,omitempty"`
	Details         map[string]any `json:"details,omitempty"`
	Cause           error          `json:"-"`
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	if e.DisplayKey != "" {
		return fmt.Sprintf("%s: %s", e.Code, e.DisplayKey)
	}
	return string(e.Code)
}

func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// New constructs a structured error without exposing raw upstream details.
func New(code Code, displayKey string) *Error {
	return &Error{
		Code:       code,
		DisplayKey: displayKey,
	}
}
