// Command winicon creates the Go linker's Windows icon resource in release
// staging and checks the icon group in the finished executable.
package main

import (
	"bytes"
	"fmt"
	"image/png"
	"os"

	"github.com/tc-hib/winres"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) != 3 || args[0] != "build" && args[0] != "verify" {
		return fmt.Errorf("usage: winicon build|verify <logo.png> <object.syso|program.exe>")
	}
	input, err := os.ReadFile(args[1])
	if err != nil {
		return err
	}
	image, err := png.Decode(bytes.NewReader(input))
	if err != nil {
		return err
	}
	icon, err := winres.NewIconFromResizedImage(image, nil)
	if err != nil {
		return err
	}
	const id = winres.ID(1)
	if args[0] == "build" {
		var resources winres.ResourceSet
		if err := resources.SetIcon(id, icon); err != nil {
			return err
		}
		var object bytes.Buffer
		if err := resources.WriteObject(&object, winres.ArchAMD64); err != nil {
			return err
		}
		return os.WriteFile(args[2], object.Bytes(), 0644)
	}
	exe, err := os.Open(args[2])
	if err != nil {
		return err
	}
	defer exe.Close()
	resources, err := winres.LoadFromEXE(exe)
	if err != nil {
		return err
	}
	actual, err := resources.GetIcon(id)
	if err != nil {
		return err
	}
	var want, got bytes.Buffer
	if err := icon.SaveICO(&want); err != nil {
		return err
	}
	if err := actual.SaveICO(&got); err != nil {
		return err
	}
	if !bytes.Equal(want.Bytes(), got.Bytes()) {
		return fmt.Errorf("Windows application icon does not match the Kipivo logo")
	}
	return nil
}
