package host

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func defaultShell() string {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "cmd.exe")
}

func windowsPowerShellPath() string {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	path := filepath.Join(dir, "WindowsPowerShell", "v1.0", "powershell.exe")
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		return path
	}
	return ""
}

func pwshPath() string {
	root := os.Getenv("ProgramFiles")
	if root == "" {
		return ""
	}
	path := filepath.Join(root, "PowerShell", "7", "pwsh.exe")
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		return path
	}
	return ""
}

func availableShells() []ShellOption {
	options := []ShellOption{
		{ID: "", Label: "System default"},
		{ID: "cmd", Label: "Command Prompt (cmd.exe)"},
	}
	if windowsPowerShellPath() != "" {
		options = append(options, ShellOption{ID: "powershell", Label: "Windows PowerShell"})
	}
	if pwshPath() != "" {
		options = append(options, ShellOption{ID: "pwsh", Label: "PowerShell 7 (pwsh)"})
	}
	return options
}

func resolveShell(choice string) string {
	switch choice {
	case "powershell":
		if path := windowsPowerShellPath(); path != "" {
			return path
		}
	case "pwsh":
		if path := pwshPath(); path != "" {
			return path
		}
	}
	return defaultShell()
}

func shellCommand(program string) (args, env []string) {
	// Disable registry AutoRun commands for cmd.exe or suppress banners for PowerShell.
	args = []string{"/D"}
	base := strings.ToLower(filepath.Base(program))
	if base == "powershell.exe" || base == "pwsh.exe" {
		args = []string{"-NoLogo"}
	}
	env = []string{}
	for _, key := range []string{"APPDATA", "ComSpec", "LOCALAPPDATA", "PATH", "PATHEXT", "SystemRoot", "TEMP", "TMP", "USERNAME", "USERPROFILE", "WINDIR"} {
		if v, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+v)
		}
	}
	return args, env
}
