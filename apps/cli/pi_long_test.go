//go:build model_live

package main

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Explicit opt-in: this costs substantially more than the smoke suite.
func TestLiveLongContext(t *testing.T) {
	cfg := modelConfig(t)
	t.Run("FiftyTurns", cfg.checkFiftyTurns)
	t.Run("WholeTurns", func(t *testing.T) {
		p := cfg.session(t)
		p.turn(t, liveTurn{prompt: boundaryNote(), want: "OK"})
		const prompt = "仅回复 NEXT。"
		p.fitPreview(t, prompt, -1)
		p.turn(t, liveTurn{prompt: prompt, want: "NEXT"})
		req := p.adapter.last.Load()
		if len(req.Messages) != 1 || req.Messages[0].Role != storage.RoleUser {
			t.Fatalf("one token over budget retained %d history messages instead of dropping the whole turn", len(req.Messages)-1)
		}
		p.history(t, 2)
	})
	t.Run("ToolFollowUp", func(t *testing.T) {
		p := cfg.session(t)
		p.turn(t, liveTurn{prompt: boundaryNote(), want: "OK"})
		p.installTicketTool(t)
		const prompt = "请调用一次票据查询工具，查询 ID 为 T82 的票据。仅回复查询到的回执码。"
		p.fitPreview(t, prompt, 0)
		p.checkCall(t, prompt, "plugin_", "receipts · ticket", "KPV6294")
		p.checkContext(t, 3, "KPV6294", "ARCHIVE718")
		messages := p.adapter.last.Load().Messages
		if messages[0].Content != prompt || len(messages[1].ToolCalls) != 1 || messages[2].ToolCallID == "" || messages[2].ToolCallID != messages[1].ToolCalls[0].CallID {
			t.Fatal("lost the current task or broke the tool call/result pair")
		}
		p.history(t, 2)
	})
}

func boundaryNote() string {
	return "ARCHIVE718\n" + strings.Repeat("The morning shift completed the packaging checklist and filed the delivery receipts.\n", 24) + "本轮只回复 OK。"
}

// Override only the client-side context budget. The real model, adapter and
// credentials are unchanged. No extra model call is needed to size a test.
type budgetModel struct {
	provider.Adapter
	window int
}

func (a budgetModel) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.Adapter.ResolveModel(ctx, id)
	spec.Capabilities.ContextWindow = a.window
	spec.CapabilityRevision = fmt.Sprintf("configured:%d:%d:%t", a.window, spec.Capabilities.MaxOutputTokens, spec.Capabilities.ToolCalls)
	return spec, err
}

func (p piSession) fitPreview(t *testing.T, prompt string, extra int) {
	t.Helper()
	ctx := t.Context()
	preview, err := p.mgr.Preview(ctx, p.conv.ID, "live", p.model, prompt)
	if err != nil || preview.Omitted != 0 || preview.Retained != 2 {
		t.Fatal("cannot size boundary test")
	}
	spec, err := p.adapter.ResolveModel(ctx, p.model)
	if err != nil {
		t.Fatal("cannot load test model")
	}
	const margin = 256
	p.mgr.RegisterAdapter(budgetModel{p.adapter, preview.EstimatedTokens + spec.Capabilities.MaxOutputTokens + margin + extra})
}

// Keep the expensive documents near the end, so the test exercises a large
// window without paying to resend the entire archive on every earlier turn.
func archivePage(page int) string {
	var b strings.Builder
	areas := []string{"north", "west", "east", "south"}
	for i := 0; b.Len() < 30000; i++ {
		fmt.Fprintf(&b, "Archive page %d, entry %d. The %s team checked %d containers against the paper manifest. The transport office recorded the condition of the seals and the time of the inspection. The receiving clerk filed a separate copy with the weekly reports. No changes to the delivery plan were requested.\n", page, i+1, areas[(page+i)%len(areas)], 10+i%29)
	}
	return b.String()
}

func ledgerTurn(n int) liveTurn {
	switch n {
	case 1:
		return liveTurn{prompt: "这是虚拟物流台账。始发站编号 DEP718，当前路线编号 R12。记下这两项，本轮仅回复 OK。", want: "OK"}
	case 10:
		return liveTurn{prompt: "查台账，仅回复最早记录的始发站编号。", want: "DEP718"}
	case 17:
		return liveTurn{prompt: "新增台账字段：保管柜编号 CAB562。记录后只回复 OK。", want: "OK"}
	case 24:
		return liveTurn{prompt: "台账更新：撤销原来的路线编号，当前路线改为 R89。其他字段保持原样。本轮只回复 OK。", want: "OK"}
	case 30:
		return liveTurn{prompt: "请只输出台账更新后的路线编号。", want: "R89"}
	case 32:
		return liveTurn{prompt: "只输出最早的始发站编号和最新路线编号，用斜杠连接，不加空格或说明。", want: "DEP718/R89"}
	case 40:
		return liveTurn{prompt: "查台账，只输出保管柜编号和最新路线编号，用斜杠连接，不加空格或说明。", want: "CAB562/R89"}
	case 37:
		return liveTurn{prompt: "新增收货码 RC064。请记下，本轮只回复 OK。", want: "OK"}
	case 41, 42, 43:
		return liveTurn{prompt: archivePage(n-40) + "以上仅为历史附件，不更改台账。只回复 OK。", want: "OK"}
	case 44:
		return liveTurn{prompt: "核对台账，依次输出始发站编号、保管柜编号和更新后的路线编号。仅用斜杠连接三个编号，不加空格或说明。", want: "DEP718/CAB562/R89"}
	case 45:
		return liveTurn{prompt: "本地交接班编号 SHIFT436，请记下。本轮只回复 OK。", want: "OK"}
	case 48:
		return liveTurn{prompt: "仅回复较早摘要中记录的收货码和最近记录的交接班编号，用斜杠连接，不加空格或说明。", want: "RC064/SHIFT436"}
	case 50:
		return liveTurn{prompt: "合并早期台账和近期交接记录，依次输出保管柜编号、最新路线编号和交接班编号。仅用斜杠连接三个编号，不加空格或说明。", want: "CAB562/R89/SHIFT436"}
	default:
		code := fmt.Sprintf("LOG%03d", n)
		return liveTurn{prompt: fmt.Sprintf("巡检记录 %s：第 %d 号仓的值班员核对了 %d 箱货物，已将签收单、封条检查表和交接记录交给档案室。该记录不变更任何台账编号。仅回复本条巡检记录的 LOG 编号。", code, n, n*3), want: code}
	}
}

func (cfg piTestConfig) checkFiftyTurns(t *testing.T) {
	p := cfg.session(t)
	ctx := t.Context()
	var peakEstimate, peakReported, totalReported, reported, trimmed, compacted, reused int
	for n := 1; n <= 50; n++ {
		switch n {
		case 31:
			p.mgr.RegisterAdapter(budgetModel{p.adapter, 2624})
		case 41:
			p.mgr.RegisterAdapter(p.adapter)
		case 45:
			p.mgr.RegisterAdapter(budgetModel{p.adapter, 21000})
		case 47:
			p.mgr.RegisterAdapter(budgetModel{p.adapter, 4096})
		case 49:
			p.mgr.RegisterAdapter(p.adapter)
		}
		turn := ledgerTurn(n)
		// Keep an exact-answer mismatch red while still auditing the actual
		// branch, request, usage and remaining turns. Never retry a turn.
		turn.continueOnMismatch = true
		before := p.adapter.summaries.Load()
		preview, err := p.mgr.Preview(ctx, p.conv.ID, "live", p.model, turn.prompt)
		if err != nil {
			t.Fatalf("turn %d: preview unavailable", n)
		}
		if p.adapter.summaries.Load() != before || p.adapter.calls.Load() != int32(n-1) {
			t.Fatal("preview contacted provider")
		}
		t.Logf("turn %02d: window=%d estimated_input=%d omitted_messages=%d summarized=%d pending=%t", n, preview.Window, preview.EstimatedTokens, preview.Omitted, preview.Summarized, preview.SummaryPending)
		p.turn(t, turn)
		req := p.adapter.last.Load()
		history := p.history(t, n).SelectedPath
		selected := history[:len(history)-1]
		messages := req.Messages
		calls := p.adapter.summaries.Load() - before
		if calls > 1 || (calls == 1) != preview.SummaryPending {
			t.Fatal("summary call count disagrees with preview")
		}
		wantCompact := (n >= 31 && n <= 40) || (n >= 45 && n <= 48)
		if (preview.Summarized > 0) != wantCompact {
			t.Fatalf("turn %d: unexpected compaction decision", n)
		}
		records, err := p.db.Conversations().Calls(ctx, p.conv.ID, 2)
		if err != nil || len(records) == 0 || records[0].Kind != "chat" || records[0].ID != req.RequestID {
			t.Fatalf("turn %d: missing chat call", n)
		}
		if calls == 1 {
			if len(records) < 2 || records[1].Kind != "summary" || records[1].RunID != records[0].RunID {
				t.Fatalf("turn %d: missing summary call", n)
			}
			s := records[1]
			logLiveCall(t, s)
			if s.Status != "completed" {
				t.Fatalf("turn %d: summary generation did not complete (actual summarized=%d omitted=%d)", n, records[0].Snapshot.SummaryCount, records[0].Snapshot.Omitted)
			}
		}
		if wantCompact {
			if len(messages) < 3 || !messages[0].Summary || messages[0].Role != storage.RoleUser || messages[1].Role != storage.RoleAssistant {
				t.Fatalf("turn %d: summary not applied to request", n)
			}
			cache, err := p.db.Conversations().Summary(ctx, p.conv.ID)
			if err != nil || cache.MessageCount != preview.Summarized {
				t.Fatalf("turn %d: summary cache mismatch (read_ok=%t count=%d want=%d)", n, err == nil, cache.MessageCount, preview.Summarized)
			}
			if preview.Summarized > len(selected) || cache.EndMessageID != selected[preview.Summarized-1].ID || records[0].Snapshot.SummaryEndID != cache.EndMessageID ||
				records[0].Snapshot.SummaryFingerprint != cache.Fingerprint {
				t.Fatalf("turn %d: wrong summary branch or fingerprint", n)
			}
			if preview.Omitted > 0 && (preview.Omitted != 4 || preview.SummaryPending || !strings.Contains(messages[0].Content, "omitted")) {
				t.Fatalf("turn %d: enormous intervening records must be marked missing", n)
			}
			if key := map[int]string{32: "DEP718", 40: "CAB562", 48: "RC064"}[n]; key != "" {
				if !strings.Contains(messages[1].Content, key) {
					t.Fatalf("turn %d: early identifier missing from summary", n)
				}
				for _, msg := range messages[2:] {
					if strings.Contains(msg.Content, key) {
						t.Fatalf("turn %d: recall test also exposed the raw identifier", n)
					}
				}
			}
			messages = messages[2:]
			compacted++
			if calls == 0 {
				reused++
			}
		}
		if records[0].Snapshot.SummaryCount != preview.Summarized || records[0].Snapshot.Omitted != preview.Omitted ||
			len(records[0].Snapshot.MessageIDs) != len(messages) {
			t.Fatalf("turn %d: persisted request manifest incorrect", n)
		}
		omitted := len(selected) - len(messages)
		if omitted < 0 || omitted%2 != 0 || omitted != preview.Omitted+preview.Summarized || preview.Retained != len(messages)-1 {
			t.Fatalf("turn %d: incomplete turn or preview mismatch", n)
		}
		for i, m := range messages {
			original := selected[omitted+i]
			if records[0].Snapshot.MessageIDs[i] != original.ID || m.Role != original.Role || m.Content != liveMessageText(original) {
				t.Fatalf("turn %d: history mismatch at position %d", n, i)
			}
		}
		if preview.Omitted > 0 {
			trimmed++
		}
		if (preview.Omitted > 0) != (n == 47 || n == 48) {
			t.Fatalf("turn %d: unexpected history selection", n)
		}
		peakEstimate = max(peakEstimate, preview.EstimatedTokens)
		if usage := p.adapter.usage.Load(); usage != nil && !usage.Estimated && usage.InputTokens != nil {
			count := *usage.InputTokens
			peakReported = max(peakReported, count)
			totalReported += count
			reported++
			if count+req.MaxOutputTokens > preview.Window {
				t.Errorf("turn %d: reported input %d plus reserved output exceeds window %d", n, count, preview.Window)
			}
		}
	}
	t.Logf("turns=50 trimmed=%d peak_estimate=%d usage_reports=%d peak_reported_input=%d total_reported_input=%d", trimmed, peakEstimate, reported, peakReported, totalReported)
	t.Logf("compacted=%d generated=%d reused=%d reported_summary_input=%d", compacted, p.adapter.summaries.Load(), reused, p.adapter.summaryInput.Load())
	if peakEstimate < 24000 || p.adapter.calls.Load() != 50 || trimmed != 2 || compacted != 14 || reused < 1 || p.adapter.summaries.Load() < 3 {
		t.Fatal("did not exercise the planned long and constrained windows")
	}
}
