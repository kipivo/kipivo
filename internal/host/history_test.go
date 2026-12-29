package host

import (
	"strings"
	"testing"
)

func TestConversationBudget(t *testing.T) {
	h := localTestHost(Runtime{}, Dialogs{})
	h.space.startChat("")
	h.space.current.messages = make([]Exchange, maxTurns-1)
	if err := h.space.room(); err != nil {
		t.Fatal(err)
	}
	h.space.current.messages = append(h.space.current.messages, Exchange{})
	if err := h.space.room(); err == nil || err.Error() != "CHAT_LIMIT" {
		t.Fatal("accepted turn past chat limit")
	}
	h.space.startChat("")
	h.space.current.size = chatBudget
	if err := h.space.room(); err == nil || err.Error() != "CHAT_LIMIT" {
		t.Fatal("accepted oversized transcript")
	}
	h.space.current.size = 0
	h.space.chats[1].size = historyBudget
	if err := h.space.room(); err == nil || err.Error() != "HISTORY_LIMIT" {
		t.Fatal("accepted oversized history")
	}
	_, err := h.Chat(h.space.version, ChatRequest{Action: "delete", ID: h.space.chats[1].ID})
	if err != nil || h.space.room() != nil {
		t.Fatal("deleting a full chat did not free space")
	}
	for i := 0; i < maxChats; i++ {
		if h.space.room() != nil {
			t.Fatal("history filled too early")
		}
		h.space.current.messages = []Exchange{{Answer: "ok"}}
		h.space.startChat("")
	}
	if h.space.room() == nil {
		t.Fatal("accepted too many chats")
	}
	_, err = h.Chat(h.space.version, ChatRequest{Action: "open", ID: h.space.chats[1].ID})
	if err != nil || h.space.room() != nil {
		t.Fatal("existing conversation was blocked")
	}
}

func TestHistoryBound(t *testing.T) {
	history := []Exchange{{Answer: "failed", Error: "STOPPED"}, {Question: "Q", Answer: "A"}}
	text := withHistory(history, "now")
	if strings.Contains(text, "failed") || !strings.Contains(text, "Assistant: A") || !strings.HasSuffix(text, "now") {
		t.Fatal("incorrect history")
	}
	long := strings.Repeat("中", 16000)
	if withHistory(history, long) != long {
		t.Fatal("current question was changed")
	}
}
