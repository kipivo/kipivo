package localrpc

import (
	"bytes"
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
)

// Method adapts a specific Go function to the positional arguments of local
// RPC. The caller can never supply the transport context or choose a receiver.
type Method func(context.Context, []json.RawMessage) (any, error)

// Decode checks the whole argument list before invoking a handler. Reject
// duplicate keys, case aliases and extra fields, including in nested commands.
func Decode(args []json.RawMessage, targets ...any) error {
	if len(args) != len(targets) {
		return ErrUnavailable
	}
	for i, dst := range targets {
		// Each positional argument is required. In particular, a null
		// permission flag must not silently turn into an explicit false.
		arg := bytes.TrimSpace(args[i])
		if bytes.Equal(arg, []byte("null")) || jsonv2.Unmarshal(arg, dst, jsonv2.RejectUnknownMembers(true)) != nil {
			return ErrUnavailable
		}
	}
	return nil
}

func Bind0[R any](fn func() (R, error)) Method {
	return func(_ context.Context, args []json.RawMessage) (any, error) {
		if len(args) != 0 {
			return nil, ErrUnavailable
		}
		return fn()
	}
}

func BindContext1[A, R any](fn func(context.Context, A) (R, error)) Method {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		var a A
		if err := Decode(args, &a); err != nil {
			return nil, err
		}
		return fn(ctx, a)
	}
}

func BindContext2[A, B, R any](fn func(context.Context, A, B) (R, error)) Method {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		var a A
		var b B
		if err := Decode(args, &a, &b); err != nil {
			return nil, err
		}
		return fn(ctx, a, b)
	}
}

func Bind1[A, R any](fn func(A) (R, error)) Method {
	return BindContext1(func(_ context.Context, a A) (R, error) { return fn(a) })
}

func Bind2[A, B, R any](fn func(A, B) (R, error)) Method {
	return BindContext2(func(_ context.Context, a A, b B) (R, error) { return fn(a, b) })
}

func Bind3[A, B, C, R any](fn func(A, B, C) (R, error)) Method {
	return func(_ context.Context, args []json.RawMessage) (any, error) {
		var a A
		var b B
		var c C
		if err := Decode(args, &a, &b, &c); err != nil {
			return nil, err
		}
		return fn(a, b, c)
	}
}

func BindVoid1[A any](fn func(A) error) Method {
	return Bind1(func(a A) (any, error) { return nil, fn(a) })
}

func BindVoid2[A, B any](fn func(A, B) error) Method {
	return Bind2(func(a A, b B) (any, error) { return nil, fn(a, b) })
}
