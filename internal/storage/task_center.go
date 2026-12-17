package storage

// WorkspaceTaskQuery filters task creation times in [from, until). Before is
// an opaque keyset cursor, independent of subsequent deletion of a page.
type WorkspaceTaskQuery struct {
	BotID          string `json:"botId"`
	ConversationID string `json:"conversationId"`
	State          string `json:"state"`
	From           string `json:"from"`
	Until          string `json:"until"`
	Before         string `json:"before"`
	Limit          int    `json:"limit"`
}

type WorkspaceTask struct {
	ReportMessageID   string     `json:"reportMessageId,omitempty"`
	Task              TaskHeader `json:"task"`
	ConversationID    string     `json:"conversationId"`
	BotID             string     `json:"botId"`
	BotName           string     `json:"botName"`
	Title             string     `json:"title"`
	Kind              string     `json:"kind"`
	State             string     `json:"state"`
	CreatedAt         string     `json:"createdAt"`
	SelectionRevision int64      `json:"selectionRevision"`
	Spent             int        `json:"spent"`
	TokenLimit        int        `json:"tokenLimit"`
}

type TaskTraceEvent struct {
	Seq       int64        `json:"seq"`
	Kind      RunEventKind `json:"kind"`
	CreatedAt string       `json:"createdAt"`
	BranchID  string       `json:"branchId"`
	Step      int          `json:"step"`
	Outcome   string       `json:"outcome"`
}
