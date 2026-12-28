package i18n

// Prompt contains only the fixed text of a native approval.
type Prompt struct{ Title, Detail, Accept string }

type catalog struct {
	CLI      CLI
	TUI      TUI
	Mode     modeLabels
	Native   Native
	Tray     Tray
	Schedule Schedule
}

type CLI struct {
	Confirm struct {
		Task, Worktree, Unlink, Routine, Apply, Write, Undo, Switch string
	}
	Chat struct {
		DraftOnly, Review, DraftReady, Mode, New, Discarded, Confirm string
	}
	Models struct {
		Empty, Manage, Add, Engine, Remove, ConfirmRemove, Removed, Saved string
	}
	Code struct {
		Explore, Files, Search, Symbols, Definition, References, Callers    string
		Imports, Context, Continue, Limited, Empty, MaxBytes, Offset, Regex string
		IgnoreCase, Path, Current, Batch, BatchContinue                     string
	}
	Error struct {
		Invalid, Denied, NotFound, NoModel, Config, FailedRequest, Project  string
		Core, Runtime, RequestConflict, RequestPending, RequestRecorded     string
		RequestUnknown, Busy, Capacity, Timeout, Stopped, Stale, Task       string
		CopyLinked, CopyInvalid, Git, Schedule, Conflict, Patch, Repository string
		File, Profile, NewChat, Failed, Metadata                            string
	}
	Command struct {
		Root, Examples, Project, Model, JSON, RequestID, Print, Chat, Serve string
	}
	Feedback struct {
		Undone string
	}
	Schedule struct {
		Add, Plan, DryRun, Worktree, Preview, Separate, Paused, Routines string
		Delete, Removed, Examples                                        string
	}
	Template struct {
		Manage, Delete, Removed string
	}
	Task struct {
		Empty, Unavailable, Manage, Release, Unlinked, Delete, Removed string
		Requests, Notifications, Read, ReadAll, MarkedRead, Show, Wait string
		Cancel, Retry, Remove                                          string
	}
	Service struct {
		Manage, Idle, Paused, Running, Shared, Changes string
	}
	Status struct {
		Queued, Running, Review, Done, Failed, Canceled, Interrupted, Canceling string
		Provisioning, Interrupting                                              string
	}
	Flag struct {
		Name, Model, BaseURL, API, Context, Key, TaskID, TaskTitle, At string
		Template, Args, Zone, Days, Day, Minutes, Skip, TemplateTitle  string
		Profile, Language, Mode, Repeat, Time                          string
	}
	Help         CLIHelp
	ReceiptState struct {
		Accepted, Completed, Unknown, Stopped, Failed string
		Missing                                       string
	}
	ReceiptAction struct {
		Turn, Create, Retry, Cancel, Delete                                 string
		RemoveWorktree, Read, ReadAll, Pause, Start                         string
		RoutineSave, RoutineRun, RoutineResume, RoutinePause, RoutineDelete string
		TemplateSave, TemplateDelete                                        string
	}
}

type CLIHelp struct {
	Usage, Examples, Commands, Flags, Global, Help, Version, More string
	Command, Prompt, Options, Default, String, Int                string
	Instruction, Path, Name, Pattern, Module, Question, Lookup    string
}

type TUI struct {
	Activity struct {
		List, Read, Search, Edit, Browser        string
		Tool, Running, Succeeded, Failed, Change string
	}

	Menu struct {
		Model, Connect, Project, Mode, Review, Reject, Undo, Changes, Code  string
		Tasks, Schedule, Draft, Routines, Notifications, Templates, Service string
		Requests, Models, New, Help, Exit                                   string
	}
	Help struct {
		Keys, Example string
	}
	Mode struct {
		Ask, Review, Auto string
	}
	Input struct {
		Name, Model, BaseURL, Key, PlaceholderName, Ask string
	}
	View struct {
		NoModel, NoFolder, Unread, Confirm, Approve, Continue, Working string
		Commands, Select, Project, Connect, Draft, Undo                string
	}
}

type modeLabels struct {
	Ask, Review, Auto string
}

type Native struct {
	Executable, Folder, Cancel, StartFailed string
	Merge                                   Prompt
	Signin                                  Prompt
	Signout                                 Prompt
	Task                                    Prompt
	Routine                                 Prompt
	TaskWorktree                            Prompt
	TaskRemove                              Prompt
	TaskForgetCopy                          Prompt
	Cli                                     Prompt
	CodexWrite                              Prompt
	PiWrite                                 Prompt
	Shell                                   Prompt
	Apply                                   Prompt
	History                                 Prompt
	Forget                                  Prompt
	Reopen                                  Prompt
	Switch                                  Prompt
	Write                                   Prompt
	Browser                                 Prompt
	External                                Prompt
	AcpPermission                           Prompt
	AcpWrite                                Prompt
	AcpShell                                Prompt
	ResetSettings                           Prompt
	ClearTasks                              Prompt
}

type Tray struct {
	Title, Refresh, Project, NoProject, Model, NoModel, Permissions         string
	ReadOnly, WorkspaceEdit, Tasks, TasksRunning, TasksPaused, TasksIdle    string
	Guest, Offline, SignedIn, SyncSynced, SyncLocal, SyncOffline, SyncError string
	ShowWindow, HideWindow, SyncNow, SyncedNotice, Refreshed, Quit          string
	ShowApp, QuitApp                                                        string
}

type Schedule struct {
	Daily, CatchUp, Skip, Interval, Monthly, Weekdays, Separator, Retry string
	Days                                                                [7]string
	AfterQuit, WhileOpen                                                string
}
