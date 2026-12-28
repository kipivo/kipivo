package host

import (
	"encoding/json"
	"testing"
)

func TestSavedProjectFieldsStayFlat(t *testing.T) {
	const fixture = `{"Root":"/sample","Key":"stable"}`
	var task savedTask
	var project savedProject
	if json.Unmarshal([]byte(fixture), &task) != nil || json.Unmarshal([]byte(fixture), &project) != nil {
		t.Fatal("cannot read saved project references")
	}
	for _, value := range []any{task, project} {
		raw, err := json.Marshal(value)
		var fields map[string]json.RawMessage
		if err != nil || json.Unmarshal(raw, &fields) != nil || string(fields["Root"]) != `"/sample"` || string(fields["Key"]) != `"stable"` {
			t.Fatal("project reference changed on disk")
		}
	}
}
