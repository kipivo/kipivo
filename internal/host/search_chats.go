package host

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Match a literal with Unicode simple folding, like ripgrep. Both the
// offsets and the returned excerpt refer to the untouched input.
func literalSearch(query string) *regexp.Regexp {
	return regexp.MustCompile("(?i)" + regexp.QuoteMeta(query))
}

func searchExcerpt(text string, at, before, width int) string {
	for at > 0 && before > 0 {
		_, size := utf8.DecodeLastRuneInString(text[:at])
		at -= size
		before--
	}
	window := text[at:]
	for offset := range window {
		if width == 0 {
			return window[:offset]
		}
		width--
	}
	return window
}

type ChatHit struct {
	ID      int    `json:"id"`
	Message int    `json:"message"`
	Excerpt string `json:"excerpt"`
}

// Return one match per chat, without sending whole inactive transcripts.
func (h *Host) SearchChats(rev int, query string) ([]ChatHit, error) {
	query = strings.TrimSpace(query)
	if query == "" || len(query) > 512 || !utf8.ValidString(query) {
		return nil, errInvalid
	}
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	// Copy immutable string headers, then do the potentially expensive
	// Unicode search without blocking user actions on large transcripts.
	type message struct{ question, answer string }
	type transcript struct {
		id       int
		title    string
		messages []message
	}
	chats := make([]transcript, len(h.space.chats))
	for i, chat := range h.space.chats {
		messages := make([]message, len(chat.messages))
		for j, m := range chat.messages {
			messages[j] = message{m.Question, m.Answer}
		}
		chats[i] = transcript{chat.ID, chat.Title, messages}
	}
	h.mu.RUnlock()
	pattern := literalSearch(query)
	result := []ChatHit{}
	for _, c := range chats {
		if pattern.MatchString(c.title) {
			result = append(result, ChatHit{ID: c.id, Message: 0})
			continue
		}
	messages:
		for i := len(c.messages) - 1; i >= 0; i-- {
			m := c.messages[i]
			for _, text := range []string{m.question, m.answer} {
				if match := pattern.FindStringIndex(text); match != nil {
					result = append(result, ChatHit{ID: c.id, Message: i, Excerpt: searchExcerpt(text, match[0], 28, 120)})
					break messages
				}
			}
		}
	}
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	h.mu.RUnlock()
	return result, nil
}
