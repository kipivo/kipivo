package host

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestACPCaptureKeepsCompleteCharactersAcrossWrites(t *testing.T) {
	for _, tc := range []struct {
		name      string
		limit     int
		parts     []string
		want      string
		truncated bool
	}{
		{"empty", 2, nil, "", false},
		{"exact", 6, []string{"北京"}, "北京", false},
		{"exact in chunks", 6, []string{"北", "京"}, "北京", false},
		{"partial leading rune", 5, []string{"北京"}, "京", true},
		{"wrapped leading rune", 5, []string{"北", "京", "!"}, "京!", true},
		{"limit smaller than a rune", 1, []string{"北"}, "", true},
		{"oversized second write", 5, []string{"abc", "123456789"}, "56789", true},
		{"empty write after wrap", 3, []string{"ab", "cd", ""}, "bcd", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := &capture{limit: tc.limit}
			for _, part := range tc.parts {
				if n, err := out.Write([]byte(part)); err != nil || n != len(part) {
					t.Fatalf("capture wrote %d of %d bytes: %v", n, len(part), err)
				}
			}
			got, truncated := out.text()
			if !utf8.ValidString(got) || len(got) > tc.limit || got != tc.want || truncated != tc.truncated {
				t.Fatalf("unexpected output length %d, truncated %v", len(got), truncated)
			}
		})
	}
}

func TestACPCapturePollingPreservesIncompleteRune(t *testing.T) {
	out := &capture{limit: 4}
	_, _ = out.Write([]byte("a北")[:3])
	if partial, truncated := out.text(); partial != "a" || truncated {
		t.Fatal("polling should hold an incomplete UTF-8 sequence")
	}
	_, _ = out.Write([]byte("北")[2:])
	if full, truncated := out.text(); full != "a北" || truncated {
		t.Fatal("polling consumed the start of a character")
	}
}

func TestACPCaptureRetainsOnlyTheBoundedTail(t *testing.T) {
	out := &capture{limit: 64}
	chunk := []byte("0123456789abcdef")
	for range 10000 {
		_, _ = out.Write(chunk)
	}
	if text, truncated := out.text(); !truncated || text != strings.Repeat(string(chunk), 4) {
		t.Fatal("lost the retained tail after repeated wraps")
	}
	if n := testing.AllocsPerRun(100, func() { _, _ = out.Write(chunk) }); n != 0 {
		t.Fatalf("capture allocated %v objects per write after warmup", n)
	}
}
