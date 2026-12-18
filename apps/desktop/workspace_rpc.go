package main

import (
	"context"
	"sync"

	"kipivo.local/kipivo/internal/localrpc"
)

// Both the page gate and the daemon check this list. Adding an exported Go
// method alone never makes it callable. The receiver addresses, like MyGo's
// bindings, stay fixed while the workspace gate swaps their backing services.
type workspaceRoutes struct {
	once    sync.Once
	methods map[string]localrpc.Method
}

func (h *workspaceHost) methods() map[string]localrpc.Method {
	h.routes.once.Do(func() {
		h.routes.methods = map[string]localrpc.Method{
			"Chat.Query":                   localrpc.BindContext1(h.chat.Query),
			"Chat.Invoke":                  localrpc.BindContext1(h.chat.Invoke),
			"Chat.BulkDeleteConversations": localrpc.Bind1(h.chat.BulkDeleteConversations),
			"Chat.ReadRunPage":             localrpc.Bind2(h.chat.ReadRunPage),
			"Chat.StartRun":                localrpc.Bind1(h.chat.StartRun),
			"Chat.ResolveToolApproval":     localrpc.BindVoid1(h.chat.ResolveToolApproval),

			"Tasks.Query":          localrpc.BindContext1(h.tasks.Query),
			"Tasks.Invoke":         localrpc.BindContext1(h.tasks.Invoke),
			"Tasks.PreviewAttempt": localrpc.BindContext2(h.tasks.PreviewAttempt),
			"Tasks.SubmitAttempt":  localrpc.Bind2(h.tasks.SubmitAttempt),
			"Tasks.PreviewRestore": localrpc.BindContext1(h.tasks.PreviewRestore),
			"Tasks.RestorePlan":    localrpc.Bind2(h.tasks.RestorePlan),

			"Schedules.Query":  localrpc.BindContext1(h.schedules.Query),
			"Schedules.Invoke": localrpc.BindContext1(h.schedules.Invoke),

			"Bots.ListBots":                     localrpc.Bind0(h.bots.ListBots),
			"Bots.SaveBot":                      localrpc.Bind1(h.bots.SaveBot),
			"Bots.DeleteBot":                    localrpc.BindVoid1(h.bots.DeleteBot),
			"Bots.SetBotWebPermission":          localrpc.Bind1(h.bots.SetBotWebPermission),
			"Bots.SetBotScheduledWebPermission": localrpc.Bind1(h.bots.SetBotScheduledWebPermission),
			"Bots.ListMemories":                 localrpc.Bind1(h.bots.ListMemories),
			"Bots.AddMemory":                    localrpc.Bind1(h.bots.AddMemory),
			"Bots.DeleteMemory":                 localrpc.BindVoid2(h.bots.DeleteMemory),
			"Bots.SetPartnership":               localrpc.Bind3(h.bots.SetPartnership),
			"Bots.GetDelegation":                localrpc.Bind2(h.bots.GetDelegation),

			"Providers.ListProviders":            localrpc.Bind0(h.providers.ListProviders),
			"Providers.SaveProvider":             localrpc.Bind1(h.providers.SaveProvider),
			"Providers.DeleteProvider":           localrpc.BindVoid1(h.providers.DeleteProvider),
			"Providers.ResolveModelCapabilities": localrpc.Bind2(h.providers.ResolveModelCapabilities),
			"Providers.ListModels":               localrpc.BindContext1(h.providers.ListModels),
			"Providers.ListModelCatalog":         localrpc.BindContext1(h.providers.ListModelCatalog),
			"Providers.EnableModelTools":         localrpc.BindContext2(h.providers.EnableModelTools),
			"Providers.InspectModel":             localrpc.BindContext2(h.providers.InspectModel),
			"Providers.SaveModelSettings":        localrpc.Bind1(h.providers.SaveModelSettings),
			"Providers.CheckSearchSource":        localrpc.BindContext1(h.providers.CheckSearchSource),
			"Providers.GetSearchSettings":        localrpc.Bind0(h.providers.GetSearchSettings),
			"Providers.SaveSearchSettings":       localrpc.Bind1(h.providers.SaveSearchSettings),

			"Automations.Invoke":              localrpc.Bind2(h.automations.Invoke),
			"Automations.DiscoverPiResources": localrpc.Bind0(h.automations.DiscoverPiResources),
			"Automations.ListSkills":          localrpc.Bind1(h.automations.ListSkills),
			"Automations.MatchSkill":          localrpc.Bind2(h.automations.MatchSkill),
			"Automations.InspectSkill":        localrpc.Bind1(h.automations.InspectSkill),
			"Automations.ListPlugins":         localrpc.Bind1(h.automations.ListPlugins),
			"Automations.InspectPlugin":       localrpc.Bind2(h.automations.InspectPlugin),
			"Automations.PluginSource":        localrpc.Bind2(h.automations.PluginSource),
			"Automations.ListServers":         localrpc.Bind1(h.automations.ListServers),
			"Automations.InboxPage":           localrpc.Bind3(h.automations.InboxPage),
			"Automations.MarkRead":            localrpc.BindVoid1(h.automations.MarkRead),
		}
	})
	return h.routes.methods
}

func (h *workspaceHost) invoke(ctx context.Context, r localrpc.Request) (any, error) {
	method := h.methods()[r.Method]
	if method == nil {
		return nil, localrpc.ErrUnavailable
	}
	return method(ctx, r.Args)
}
