package host

import (
	"bytes"
	"fmt"
	"testing"
)

func BenchmarkCompare(b *testing.B) {
	for _, name := range []string{"single", "spread", "repeated", "mixed"} {
		b.Run(name, func(b *testing.B) {
			var before, after bytes.Buffer
			for i := range 3000 {
				line := fmt.Sprintf("const line%04d = value%04d + %d;\n", i, i, i%100)
				if name == "repeated" {
					line = fmt.Sprintf("  row(%d);\n", i%9)
				}
				before.WriteString(line)
				switch name {
				case "single":
					if i == 1500 {
						line = "const changed = 1;\n"
					}
				case "spread", "repeated":
					if i%10 == 5 {
						line = fmt.Sprintf("const line%04d = changed(%d);\n", i, i)
					}
				case "mixed":
					if i%40 == 17 {
						continue
					}
					if i%50 == 27 {
						fmt.Fprintf(&after, "new line %d\n", i)
					}
				}
				after.WriteString(line)
			}
			b.ReportAllocs()
			for b.Loop() {
				view, err := compare("sample.ts", before.Bytes(), after.Bytes())
				if err != nil || view.Diff == "" {
					b.Fatal("expected a preview", err)
				}
			}
		})
	}
}
