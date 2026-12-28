package testcore

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestOnlyNonTestExecutableFromCargo(t *testing.T) {
	want := filepath.Join(t.TempDir(), "custom target", "kipivo-core")
	encoded, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	artifact := `{"reason":"compiler-artifact","target":{"kind":["bin"],"name":"kipivo-core"},"profile":{"test":false},"executable":` + string(encoded) + `}`
	testBinary := strings.Replace(artifact, `"test":false`, `"test":true`, 1)
	dep := strings.Replace(artifact, `"name":"kipivo-core"`, `"name":"other"`, 1)
	input := strings.Join([]string{testBinary, dep, artifact, `{"reason":"build-finished","success":true}`}, "\n")
	if got, err := executable(strings.NewReader(input)); err != nil || got != want {
		t.Fatalf("expected Cargo's reported binary: %v", err)
	}
	for _, bad := range []string{"", "invalid", dep, testBinary, artifact + "\n" + artifact, strings.Replace(artifact, string(encoded), `"relative"`, 1)} {
		if _, err := executable(strings.NewReader(bad)); err == nil {
			t.Fatal("unexpected executable")
		}
	}
}
