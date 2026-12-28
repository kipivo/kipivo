// The tool contract exercises the real native process boundary on every OS.
package main

import (
	"os"
	"slices"
)

func main() {
	root, err := os.Getwd()
	if err != nil {
		os.Exit(1)
	}
	args := os.Args[1:]
	switch {
	case slices.Equal(args, []string{"outline", "--root", root, "demo.ts"}):
		os.Stdout.WriteString("first\tcolumn\nsecond")
	case slices.Equal(args, []string{"map", "--root", root, "--path", "src"}):
		os.Stdout.WriteString("src/demo.ts")
	default:
		os.Exit(1)
	}
}
