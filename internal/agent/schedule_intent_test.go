package agent

import (
	"encoding/json"
	"testing"
)

func TestRouteEnvelope(t *testing.T) {
	for _, tc := range []struct {
		raw, route string
		valid      bool
	}{
		{`{"route":"chat"}`, "chat", true},
		{`{"route":"web"}`, "web", true},
		{`{"route":"manage"}`, "manage", true},
		{`{"route":"unsupported"}`, "unsupported", true},
		{`{"route":"clarify"}`, "clarify", true},
		{`{"route":"create","preview":{"when":"mañana"}}`, "create", true},
		{"\x60\x60\x60json\n{\"route\":\"chat\"}\n\x60\x60\x60", "chat", true},
		{`{"route":"create"}`, "create", false},
		{`{"route":"create","preview":null}`, "create", false},
		{`{"preview":[],"route":"create"}`, "create", false},
		{`{"confirm":true,"route":"create","preview":{}}`, "create", false},
		{`{"route":"chat","preview":{}}`, "", false},
		{`{"route":"chat","preview":null}`, "", false},
		{`{"route":"chat","route":"web"}`, "", false},
		{`{"route":"create","preview":{"when":"first","when":"second"}}`, "create", false},
		{`{"route":"execute"}`, "", false},
		{`{"route":"web"}extra`, "", false},
		{`create`, "", false},
	} {
		route, preview, err := decodeRoute(tc.raw)
		if (err == nil) != tc.valid || route != tc.route || (tc.valid && route == "create") != json.Valid(preview) {
			t.Errorf("input %s returned %q (valid %t)", tc.raw, route, err == nil)
		}
	}
}
