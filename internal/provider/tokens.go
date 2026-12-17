package provider

import (
	"context"
	"crypto/sha256"
	"strings"
	"sync"

	"github.com/tiktoken-go/tokenizer"
)

// Only recognize established model families. OpenAI-compatible transport
// alone tells us nothing about the tokenizer used by a custom deployment.
func counterFor(id string) string {
	id = strings.TrimPrefix(id, "openai/")
	for _, name := range []string{"gpt-4o", "gpt-4.1", "gpt-4.5", "gpt-5", "o1", "o3", "o4-mini"} {
		if id == name || strings.HasPrefix(id, name+"-") {
			return string(tokenizer.O200kBase)
		}
	}
	for _, name := range []string{"gpt-4", "gpt-3.5-turbo"} {
		if id == name || strings.HasPrefix(id, name+"-") {
			return string(tokenizer.Cl100kBase)
		}
	}
	return "estimate"
}

var o200k = sync.OnceValues(func() (tokenizer.Codec, error) { return tokenizer.Get(tokenizer.O200kBase) })
var cl100k = sync.OnceValues(func() (tokenizer.Codec, error) { return tokenizer.Get(tokenizer.Cl100kBase) })

type countKey struct {
	encoding string
	hash     [32]byte
}

// Per-adapter bounded cache. Never retain user text, including draft and
// attachment content, in the cache or in diagnostics.
type tokenCache struct {
	mu     sync.Mutex
	counts map[countKey]int
}

func (c *tokenCache) count(enc, text string) (int, error) {
	if text == "" {
		return 0, nil
	}
	if enc != string(tokenizer.Cl100kBase) && enc != string(tokenizer.O200kBase) {
		return estimateTextTokens(text), nil
	}
	key := countKey{enc, sha256.Sum256([]byte(text))}
	c.mu.Lock()
	n, ok := c.counts[key]
	c.mu.Unlock()
	if ok {
		return n, nil
	}
	codec := o200k
	if enc == string(tokenizer.Cl100kBase) {
		codec = cl100k
	}
	tokenizerInstance, err := codec()
	if err != nil {
		return 0, err
	}
	n, err = tokenizerInstance.Count(text)
	if err != nil {
		return 0, err
	}
	c.mu.Lock()
	if c.counts == nil || len(c.counts) >= 8192 {
		c.counts = make(map[countKey]int)
	}
	c.counts[key] = n
	c.mu.Unlock()
	return n, nil
}

// The text counts can be exact, but provider-specific chat framing, tool
// wrappers and hidden instructions still require a safety margin.
func (a *OpenAIAdapter) EstimateTokens(ctx context.Context, req Request) (int, error) {
	enc := req.Model.TokenCounter
	if enc == "" {
		enc = counterFor(req.Model.ModelID)
	}
	total := 0
	var err error
	add := func(text string) {
		if err != nil {
			return
		}
		if err = ctx.Err(); err != nil {
			return
		}
		var n int
		n, err = a.counts.count(enc, text)
		total += n
	}
	if req.Instructions != "" {
		add(req.Instructions)
		total += 4
	}
	for _, m := range req.Messages {
		add(m.Content)
		add(m.ToolCallID)
		total += 4
		if len(m.ToolCalls) > 0 {
			add(m.ToolCalls[0].continuation)
		}
		for _, tc := range m.ToolCalls {
			add(tc.CallID)
			add(tc.ToolName)
			add(string(tc.ArgumentsJSON))
			total += 6
		}
	}
	for _, t := range req.Tools {
		add(t.Name)
		add(t.Description)
		add(string(t.SchemaJSON))
		total += 8
	}
	if err != nil {
		return 0, err
	}
	return total, nil
}

func estimateTextTokens(text string) int {
	// Keep a floor for dense identifiers, where four bytes per token
	// significantly undercounts. Ordinary prose still has framing headroom.
	digits := 0
	for i := 0; i < len(text); i++ {
		if text[i] >= '0' && text[i] <= '9' {
			digits++
		}
	}
	if digits > len(text)/3 {
		return (len(text) + 1) / 2
	}
	return (len(text) + 3) / 4
}
