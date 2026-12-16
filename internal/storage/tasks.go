package storage

import "context"

// The plan and input stay in their original tables. Targets and graph are
// versioned host metadata, never a provider request or a worker transcript.
type TaskAttempt struct {
	TaskID, RunID, ConversationID, InputMessageID string
	Kind                                          string
	Number, PolicyVersion, TokenLimit             int
	PlanAnchor                                    string
	PlanRevision, SelectionRevision               int64
	Targets, Graph                                []byte
}

type TaskHeader struct {
	TaskID         string    `json:"taskId"`
	RunID          string    `json:"runId"`
	InputMessageID string    `json:"inputMessageId"`
	Goal           string    `json:"goal"`
	PlanRevision   int64     `json:"planRevision"`
	AttemptNo      int       `json:"attemptNo"`
	Status         RunStatus `json:"status"`
	Saved          int       `json:"saved"`
	Total          int       `json:"total"`
	Uncertain      int       `json:"uncertain"`
	ReportID       string    `json:"reportId"`
}

type TaskCheckpoint struct {
	StepID        string `json:"stepId"`
	Position      int    `json:"position"`
	State         string `json:"state"`
	BranchID      string `json:"branchId"`
	CallID        string `json:"modelCallId"`
	ArtifactID    string `json:"artifactId"`
	ProducerRunID string `json:"producerRunId"`
	Reserved      int    `json:"reserved"`
	Charged       int    `json:"charged"`
	ErrorCode     string `json:"errorCode"`
	InputHash     string `json:"-"`
}

type TaskArtifact struct{ ID, StepID, RunID, Body, MessageID, Digest string }

type TaskRepository interface {
	Workspace(ctx context.Context, filter WorkspaceTaskQuery, beforeTime, beforeID string) ([]WorkspaceTask, error)
	RunAt(ctx context.Context, conversation, task string, number int) (string, error)
	Trace(ctx context.Context, run string, after, through int64) ([]TaskTraceEvent, error)
	Report(ctx context.Context, run string) (string, error)
	CreateAttempt(context.Context, TaskAttempt) error
	Attempt(ctx context.Context, conversation, task, run string) (TaskAttempt, error)
	List(ctx context.Context, conversation, before string, limit int) ([]TaskHeader, error)
	Steps(ctx context.Context, run string) ([]TaskCheckpoint, error)
	Artifact(ctx context.Context, conversation, task, id string) (TaskArtifact, error)
	SaveArtifact(ctx context.Context, task string, a TaskArtifact) error
	BindGraph(ctx context.Context, attempt TaskAttempt, steps []TaskCheckpoint) error
	Request(ctx context.Context, run, step, branch string) error
	Dispatch(ctx context.Context, run string, c TaskCheckpoint) error
	Finish(ctx context.Context, run string, c TaskCheckpoint) error
	HistoryConsistent(ctx context.Context, task, latest string) (bool, error)
	Spent(ctx context.Context, task string) (int, error)
	Reconcile(ctx context.Context, run string) error
	RecordRestore(ctx context.Context, source TaskAttempt, plan, original TaskPlan) error
	Risks(ctx context.Context, task string, steps []PlanStep) ([]TaskCheckpoint, error)
	Neighbors(ctx context.Context, task string, number int) (string, string, error)
}
