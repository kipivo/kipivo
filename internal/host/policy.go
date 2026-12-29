package host

// jobPolicy centralizes capability decisions for foreground turns and
// background scheduled tasks so tool catalogs, broker filtering, and runtime
// execution share one source of truth.
type jobPolicy struct {
	ProposeTask   bool
	LookupCommand bool
	WebSearch     bool
	Browser       bool
	MCP           bool
	Write         bool
	Fallbacks     bool
}

func (j job) policy() jobPolicy {
	foreground := !j.background
	return jobPolicy{
		ProposeTask:   foreground,
		LookupCommand: foreground && j.runtime.terminalProfile == "" && len(j.commandTerms) != 0 && !externalSource(j.source),
		WebSearch:     (foreground || j.allowWebSearch) && !j.runtime.webSearchDisabled && j.runtime.terminalProfile == "",
		Browser:       foreground && j.rights.browser != "",
		MCP:           foreground,
		Write:         j.rights.write,
		Fallbacks:     foreground,
	}
}
