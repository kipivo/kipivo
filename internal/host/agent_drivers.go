package host

import "kipivo/internal/agent"

// This catalog is compiled into the host. Neither a renderer nor a local
// service client can supply a command, an exec environment or new capability.
type agentDriver struct {
	id, name, protocol                 string
	start                              agent.Factory[job]
	validate                           func(identity) bool
	prompt                             string
	invalid                            error
	write, review, browser, background bool
	shell, reuseOnStop                 bool
}

var builtInDriver = agentDriver{
	protocol: "rust-core", start: startBuiltin,
	write: true, review: true, browser: true, background: true, reuseOnStop: true,
}

// The order also determines fallback selection when no saved model exists.
var externalDrivers = [...]agentDriver{
	{id: sourceCodex, name: "Codex CLI", protocol: "codex-json", start: startCodex,
		validate: identity.trusted, prompt: "cli", invalid: errCLI, write: true, review: true, shell: true},
	{id: sourcePiCLI, name: "Pi CLI", protocol: "pi-rpc", start: startPiCLI,
		validate: identity.trusted, prompt: "cli", invalid: errCLI, write: true, review: true},
	{id: sourceACP, protocol: "acp", start: startACP,
		validate: identity.trusted, prompt: "external", invalid: errACP, reuseOnStop: true},
}

func driverFor(source string) agentDriver {
	for _, driver := range externalDrivers {
		if source == driver.id {
			return driver
		}
	}
	return builtInDriver
}

func externalSource(source string) bool { return driverFor(source).id != "" }
func cliSource(source string) bool      { return driverFor(source).prompt == "cli" }
