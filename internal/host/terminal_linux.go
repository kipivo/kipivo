package host

func availableShells() []ShellOption           { return []ShellOption{} }
func resolveShell(string) string               { return "" }
func shellCommand(string) ([]string, []string) { return nil, nil }
