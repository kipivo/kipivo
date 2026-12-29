package command

import (
	"slices"
	"testing"
)

func TestLateWindowsPathDirsAndWiden(t *testing.T) {
	cur := `C:\Windows\System32;C:\Users\dev\AppData\Roaming\npm\`
	now := `c:\windows\system32\;C:\Users\dev\AppData\Roaming\npm;C:\Users\dev\.cargo\bin;C:\Users\dev\.cargo\bin\;C:\Program Files\Codex`

	late := lateWindowsPathDirs(cur, now)
	wantLate := []string{`C:\Users\dev\.cargo\bin`, `C:\Program Files\Codex`}
	if !slices.Equal(late, wantLate) {
		t.Fatalf("lateWindowsPathDirs = %v, want %v", late, wantLate)
	}

	wide := WidenWindowsPATH(cur, now)
	wantWide := cur + `;C:\Users\dev\.cargo\bin;C:\Program Files\Codex`
	if wide != wantWide {
		t.Fatalf("WidenWindowsPATH = %q, want %q", wide, wantWide)
	}

	if unchanged := WidenWindowsPATH(cur, cur); unchanged != cur {
		t.Fatalf("expected unchanged PATH, got %q", unchanged)
	}
}

func TestWidenWindowsEnvPATH(t *testing.T) {
	env := []string{`TEMP=C:\Temp`, `Path=C:\Windows`, `HOME=C:\Users\dev`}
	out := WidenWindowsEnvPATH(env, `C:\Windows;C:\Tools\bin`)
	if out[1] != `Path=C:\Windows;C:\Tools\bin` {
		t.Fatalf("unexpected widened Path entry: %q", out[1])
	}
	if env[1] != `Path=C:\Windows` {
		t.Fatalf("WidenWindowsEnvPATH mutated input slice: %v", env)
	}
	same := WidenWindowsEnvPATH(env, `c:\windows\`)
	if &same[0] != &env[0] {
		t.Fatal("expected original slice returned when no new dirs exist")
	}
}
