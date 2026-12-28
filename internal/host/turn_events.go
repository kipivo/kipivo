package host

import "kipivo/internal/agent"

// Event is the shared shape for adapter updates and saved activity.
type Event = agent.Event

// TurnEvent adds host-owned identity only on the live WebView channel.
// Workers cannot supply it and saved exchanges contain plain events.
type TurnEvent struct {
	RunID string `json:"runId"`
	Event
}

type Exchange struct {
	RequestID string `json:"requestId,omitempty"`
	// The flags make an incomplete retry detectable after restore. The file
	// coordinates live only in this open conversation, never on disk.
	HadReferences   bool `json:"hadReferences,omitempty"`
	PatchRequested  bool `json:"patchRequested,omitempty"`
	references      []FileReference
	contextPath     string
	referenceAccess access
	Proposals       []Proposal `json:"proposals,omitempty"`
	Question        string     `json:"question"`
	Answer          string     `json:"answer"`
	Steps           []Event    `json:"steps"`
	Error           string     `json:"error"`
}
