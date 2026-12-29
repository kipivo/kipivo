//go:build !race

package jsonx

import (
	"strings"
	"testing"
)

// TestParseEscapedStringAllocs: a string with escapes costs its own size,
// not a scratch grown to it by doubling.
func TestParseEscapedStringAllocs(t *testing.T) {
	in := `"` + strings.Repeat(`line of output\n`, 4096) + `"`
	size := testing.Benchmark(func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			if _, err := ParseString(in); err != nil {
				b.Fatal(err)
			}
		}
	}).AllocedBytesPerOp()
	if text := int64(4096 * 15); size > text*3/2 {
		t.Fatalf("%d bytes for a string of %d", size, text)
	}
}
