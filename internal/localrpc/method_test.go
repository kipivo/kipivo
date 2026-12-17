package localrpc

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestDecodeBeforeDispatch(t *testing.T) {
	type change struct {
		ID string `json:"id"`
	}
	called := 0
	method := Bind3(func(in change, revision int, enabled bool) (string, error) {
		called++
		if in.ID != "a" || revision != 0 || enabled {
			t.Error("incorrect arguments")
		}
		return in.ID, nil
	})
	for _, args := range []string{
		`[]`, `[{"id":"a"},0]`, `[{"id":"a"},0,false,{}]`,
		`[{"id":"a","id":"b"},0,false]`, `[{"Id":"a"},0,false]`,
		`[{"id":"a","extra":1},0,false]`, `[{"id":"a"},"0",false]`,
		`[{"id":"a"},0,null]`,
	} {
		var raw []json.RawMessage
		if err := json.Unmarshal([]byte(args), &raw); err != nil {
			t.Fatal(err)
		}
		if _, err := method(t.Context(), raw); !errors.Is(err, ErrUnavailable) || called != 0 {
			t.Errorf("invalid arguments dispatched: %s", args)
		}
	}
	got, err := method(t.Context(), []json.RawMessage{[]byte(`{"id":"a"}`), []byte("0"), []byte("false")})
	if err != nil || got != "a" || called != 1 {
		t.Fatal("explicit zero values were rejected", err)
	}
}

func TestBindContextAndErrors(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	method := BindContext2(func(ctx context.Context, a, b string) (string, error) {
		return a + b, ctx.Err()
	})
	args := []json.RawMessage{[]byte(`"a"`), []byte(`"b"`)}
	got, err := method(ctx, args)
	if got != "ab" || !errors.Is(err, context.Canceled) {
		t.Fatal("lost transport context or handler result", err)
	}
	failure := errors.New("fixture")
	del := BindVoid2(func(a, b string) error { return failure })
	if got, err := del(t.Context(), args); got != nil || !errors.Is(err, failure) {
		t.Fatal("lost handler error", err)
	}
}
