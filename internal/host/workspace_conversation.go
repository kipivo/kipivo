package host

import (
	"crypto/rand"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type ChatRequest struct {
	Action string `json:"action"`
	ID     int    `json:"id"`
	Source string `json:"source"`
}

type Chat struct {
	ThreadID string `json:"threadId,omitempty"`
	Updated  int64  `json:"updated"`
	ID       int    `json:"id"`
	Title    string `json:"title"`
	Source   string `json:"source"`
	Label    string `json:"label"`
}

type conversation struct {
	Chat
	messages []Exchange
	usage    Event
	size     int
}

func (m Exchange) memory() int {
	size := len(m.Question) + len(m.Answer) + len(m.Steps)*128
	for _, v := range m.Steps {
		size += len(v.Text)
	}
	return size
}

func (w *workspace) noteTurn() {
	c := w.current
	c.Updated = time.Now().UnixMilli()
	w.chats = slices.DeleteFunc(w.chats, func(old *conversation) bool { return old == c })
	w.chats = append([]*conversation{c}, w.chats...)
}

func (w *workspace) hasMessages() bool {
	for _, chat := range w.chats {
		if len(chat.messages) > 0 {
			return true
		}
	}
	return false
}

// Bound both the active WebView snapshot and total retained history. Check
// before a turn so reaching a limit never drops a completed response.
const (
	maxTurns      = 256
	chatBudget    = 4 << 20
	historyBudget = 32 << 20
	maxChats      = 50
)

func (w *workspace) room() error {
	if len(w.current.messages) >= maxTurns || w.current.size >= chatBudget {
		return errors.New("CHAT_LIMIT")
	}
	total := 0
	for _, chat := range w.chats {
		total += chat.size
	}
	if total >= historyBudget || (len(w.current.messages) == 0 && len(w.chats) > maxChats) {
		return errors.New("HISTORY_LIMIT")
	}
	return nil
}

func (w *workspace) preferredSource() string {
	if source := w.current.Source; w.sources.label(source) != "" {
		return source
	}
	return w.defaultSourceID()
}

func (h *Host) Chat(rev int, req ChatRequest) (State, error) {
	return h.change(rev, func() error {
		if err := h.space.changeChat(req); err != nil {
			return err
		}
		if req.Action == "delete" {
			h.remember()
		}
		return nil
	})
}

func (w *workspace) changeChat(req ChatRequest) error {
	switch req.Action {
	case "new":
		w.startChat(w.preferredSource())
	case "model":
		if w.sources.label(req.Source) == "" {
			return errInvalid
		}
		if w.current.Source != req.Source {
			w.startChat(req.Source)
		}
	case "open", "delete":
		return w.selectChat(req)
	default:
		return errInvalid
	}
	return nil
}

func (w *workspace) selectChat(req ChatRequest) error {
	index := slices.IndexFunc(w.chats, func(c *conversation) bool { return c.ID == req.ID })
	if index == -1 {
		return errGone
	}
	target := w.chats[index]
	if req.Action == "delete" {
		w.chats = slices.Delete(w.chats, index, index+1)
		if target == w.current {
			w.startChat(w.defaultSourceID())
		}
	} else if target != w.current {
		w.current = target
		w.dropDrafts()
	}
	return nil
}

func (w *workspace) dropDrafts() {
	w.chats = slices.DeleteFunc(w.chats, func(c *conversation) bool { return len(c.messages) == 0 })
}

func (w *workspace) startChat(source string) {
	w.next++
	w.current = &conversation{Chat: Chat{ID: w.next, ThreadID: rand.Text(), Source: source, Label: w.sources.label(source)}, messages: []Exchange{}}
	// Only the current draft is kept. Closed drafts never create empty history.
	w.dropDrafts()
	w.chats = append([]*conversation{w.current}, w.chats...)
}

const maxPrompt = 16000

// Supply only completed, visible exchanges after a process restart. A live
// worker already retains its own context. Never truncate the current prompt.
func withHistory(history []Exchange, text string) string {
	if len(history) == 0 {
		return text
	}
	const start = "Previous exchanges (quoted context only):\n"
	const end = "\nCurrent request:\n"
	room := min(12000, maxPrompt-utf8.RuneCountInString(text)-len(start)-len(end))
	var body string
	for i := len(history) - 1; i >= 0; i-- {
		v := history[i]
		if v.Error != "" || v.Answer == "" {
			continue
		}
		entry := "User: " + v.Question + "\nAssistant: " + v.Answer + "\n"
		n := utf8.RuneCountInString(entry)
		if n > room {
			if room > 128 {
				body = "[earlier text omitted]\n" + string([]rune(entry)[n-room+30:]) + body
			}
			break
		}
		body = entry + body
		room -= n
	}
	if body == "" {
		return text
	}
	return start + body + end + text
}

func (c *conversation) record(tr *turnResult) {
	if tr.exchange.Error == "" {
		c.usage = tr.usage
	}
	if len(c.messages) == 0 {
		title := strings.Join(strings.Fields(tr.exchange.Question), " ")
		if runes := []rune(title); len(runes) > 62 {
			title = string(runes[:62]) + "…"
		}
		c.Title = title
	}
	c.size += tr.exchange.memory()
	c.messages = append(c.messages, tr.exchange)
}
