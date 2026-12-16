package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPluginOfflineCLI(t *testing.T) {
	path := filepath.Join(t.TempDir(), "double.ts")
	source := `import { Type } from "@sinclair/typebox"
 export default pi => pi.registerTool({
  name:"double",description:"Double a number",parameters:Type.Object({n:Type.Integer()}),
  execute(_id, {n}){return {content:[{type:"text",text:String(2*n)}]}}
 })`
	if err := os.WriteFile(path, []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args []string
		in   string
		code int
		want string
	}{
		{[]string{"inspect", path}, "", 0, `"name":"double"`},
		{[]string{"test", path, "double"}, `{"n":21}`, 0, `{"text":"42"}`},
		{[]string{"test", path, "double"}, `{"n":"fixture-private"}`, 1, ""},
		{[]string{"test", path, "missing"}, `{"n":21}`, 1, ""},
		{[]string{"test", path, "double"}, "", 2, ""},
		{[]string{"inspect", filepath.Dir(path)}, "", 2, ""},
	} {
		var stdout, stderr bytes.Buffer
		got := pluginCommand(t.Context(), tc.args, strings.NewReader(tc.in), &stdout, &stderr)
		if got != tc.code || !strings.Contains(stdout.String(), tc.want) || strings.Contains(stderr.String(), "fixture-private") || got != 0 && stdout.Len() != 0 {
			t.Fatalf("unexpected CLI result %d, expected %d", got, tc.code)
		}
	}
}
