package main

import (
	"debug/pe"
	"path/filepath"
	"testing"
)

func TestWindowsIconObject(t *testing.T) {
	logo := filepath.Join("..", "..", "..", "..", "internal", "nativeui", "icons", "app.png")
	target := filepath.Join(t.TempDir(), "icon_windows_amd64.syso")
	if err := run([]string{"build", logo, target}); err != nil {
		t.Fatal(err)
	}
	file, err := pe.Open(target)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if section := file.Section(".rsrc"); file.Machine != pe.IMAGE_FILE_MACHINE_AMD64 || section == nil || section.Size == 0 {
		t.Fatal("expected a nonempty x64 resource section")
	}
	if err := run([]string{"verify", logo, logo}); err == nil {
		t.Fatal("a PNG alone is not a linked application icon")
	}
}
