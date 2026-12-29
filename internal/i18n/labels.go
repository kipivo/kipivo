package i18n

// Prompt contains only the fixed text of a native approval.
type Prompt struct{ Title, Detail, Accept string }

type catalog struct {
	Native   Native
	Tray     Tray
	Schedule Schedule
}

type Native struct {
	ImportHistory, MoveTasks                Prompt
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
	Title, Refresh, Project, NoProject, Model, NoModel, Permissions                       string
	ReadOnly, WorkspaceEdit, Tasks, TasksRunning, TasksPaused, TasksIdle                  string
	LocalProfile, Setup, Offline, SignedIn, SyncSynced, SyncLocal, SyncOffline, SyncError string
	ShowWindow, HideWindow, SyncNow, SyncedNotice, Refreshed, Quit                        string
	ShowApp, QuitApp                                                                      string
}

type Schedule struct {
	Daily, CatchUp, Skip, Interval, Monthly, Weekdays, Separator, Retry string
	Days                                                                [7]string
	AfterQuit, WhileOpen                                                string
}
