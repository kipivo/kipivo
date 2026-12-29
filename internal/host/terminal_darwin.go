package host

import "os"

func defaultShell() string {
	switch p := os.Getenv("SHELL"); p {
	case "/bin/bash", "/bin/zsh", "/bin/sh":
		return p
	}
	return "/bin/zsh"
}

func availableShells() []ShellOption {
	options := []ShellOption{{ID: "", Label: "System default"}}
	for _, candidate := range []ShellOption{
		{ID: "/bin/zsh", Label: "Zsh (/bin/zsh)"},
		{ID: "/bin/bash", Label: "Bash (/bin/bash)"},
		{ID: "/bin/sh", Label: "POSIX sh (/bin/sh)"},
	} {
		if info, err := os.Stat(candidate.ID); err == nil && !info.IsDir() {
			options = append(options, candidate)
		}
	}
	return options
}

func resolveShell(choice string) string {
	switch choice {
	case "/bin/zsh", "/bin/bash", "/bin/sh":
		if info, err := os.Stat(choice); err == nil && !info.IsDir() {
			return choice
		}
	}
	return defaultShell()
}

func shellCommand(program string) (args, env []string) {
	env = []string{"SHELL=" + program, "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=Kipivo", "LANG=en_US.UTF-8"}
	for _, name := range []string{"HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return []string{"-i"}, env
}
