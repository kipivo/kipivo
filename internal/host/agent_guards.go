package host

import (
	"bytes"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"kipivo/internal/ai/jsjson"
	"kipivo/internal/ai/providerutils"
)

// --- Reasoning repetition loop guard (ported from Alma turns/reasoningloop.go) ---

const (
	reasoningLoopWindow     = 32 << 10
	reasoningLoopNeedle     = 200
	reasoningLoopMinSpan    = 4000
	reasoningLoopMinRepeats = 4
	reasoningLoopCheckEvery = 512
)

// reasoningLooping reports whether s ends in one passage repeated verbatim:
// at least reasoningLoopMinRepeats copies covering reasoningLoopMinSpan bytes.
func reasoningLooping(s string) bool {
	if len(s) > reasoningLoopWindow {
		s = s[len(s)-reasoningLoopWindow:]
	}
	n := len(s)
	if n < reasoningLoopMinSpan {
		return false
	}
	needle := s[n-reasoningLoopNeedle:]
	i := strings.LastIndex(s[:n-1], needle)
	if i < 0 {
		return false
	}
	period := n - reasoningLoopNeedle - i
	j := n - period - 1
	for j >= 0 && s[j] == s[j+period] {
		j--
	}
	span := n - (j + 1)
	return span >= reasoningLoopMinSpan && span >= reasoningLoopMinRepeats*period
}

type reasoningLoopGuard struct {
	buf       strings.Builder
	lastCheck int
	tripped   bool
}

func (g *reasoningLoopGuard) feed(delta string) bool {
	if g.tripped || delta == "" {
		return g.tripped
	}
	g.buf.WriteString(delta)
	n := g.buf.Len()
	if n < reasoningLoopMinSpan || n-g.lastCheck < reasoningLoopCheckEvery {
		return false
	}
	g.lastCheck = n
	if reasoningLooping(g.buf.String()) {
		g.tripped = true
	}
	return g.tripped
}

// --- Provider refused-parameter fallback (ported from Alma turns/refusedparams.go) ---

const maxRefusedParamRetries = 4

var droppableRefusedParams = map[string]bool{
	"prompt_cache_key": true, "prompt_cache_retention": true, "safety_identifier": true,
	"store": true, "include": true, "tool_choice": true, "parallel_tool_calls": true,
	"reasoning_effort": true, "reasoning": true, "reasoning.effort": true, "reasoning.summary": true,
	"verbosity": true, "text.verbosity": true,
	"thinking": true, "enable_thinking": true,
}

var (
	refusedListRe = regexp.MustCompile(`(?i)not support param(?:eter)?s?:?\s*[\[{]([^\]}]*)[\]}]`)
	refusedWordRe = regexp.MustCompile(`[a-z_]+(?:\.[a-z_]+)*`)
	refusedNameRe = regexp.MustCompile(
		`(?i)(?:unsupported|unknown|unrecognized|unexpected)(?: request| keyword)? (?:parameter|param|argument|field|name|property)(?:s|\(s\))?(?: supplied)?\s*:?\s*[\\"'` + "`" + `]*([a-z_]+(?:\.[a-z_]+)*)` +
			`|["'` + "`" + `]([a-z_]+(?:\.[a-z_]+)*)[\\"'` + "`" + `]+ (?:is|are) (?:not supported|unsupported|not permitted|not allowed)`)
	refusedExtraRe = regexp.MustCompile(`(?i)extra_forbidden|extra inputs are not permitted`)
	refusedLocRe   = regexp.MustCompile(`(?i)"body\\*"\s*,\s*\\*"([a-z_]+)\\*"\s*\]|([a-z_]+(?:\.[a-z_]+)*)\s*(?::|—|-)\s*extra inputs`)
)

func unsupportedRefusedParams(text string) []string {
	var out []string
	add := func(names ...string) {
		for _, n := range names {
			if n = strings.ToLower(n); droppableRefusedParams[n] {
				out = append(out, n)
			}
		}
	}
	for _, m := range refusedListRe.FindAllStringSubmatch(text, -1) {
		add(refusedWordRe.FindAllString(m[1], -1)...)
	}
	for _, m := range refusedNameRe.FindAllStringSubmatch(text, -1) {
		add(m[1:]...)
	}
	if refusedExtraRe.MatchString(text) {
		for _, m := range refusedLocRe.FindAllStringSubmatch(text, -1) {
			add(m[1:]...)
		}
	}
	return out
}

func dropRefusedParams(raw []byte, names []string) ([]byte, []string) {
	if len(names) == 0 {
		return raw, nil
	}
	v, err := jsjson.Decode(raw)
	o, ok := v.(*jsjson.Object)
	if err != nil || !ok || o == nil {
		return raw, nil
	}
	var dropped []string
	for _, n := range names {
		at, field := o, n
		parent, child, nested := strings.Cut(n, ".")
		if nested {
			pv, exists := o.Get(parent)
			po, ok := pv.(*jsjson.Object)
			if !exists || !ok || po == nil {
				continue
			}
			at, field = po, child
		} else if n == "reasoning_effort" && !o.Has(n) {
			field = "reasoning"
		}
		fv, exists := at.Get(field)
		if !exists {
			continue
		}
		if field == "tool_choice" && fv != "auto" {
			continue
		}
		at.Delete(field)
		if nested && len(at.Keys()) == 0 {
			o.Delete(parent)
		}
		dropped = append(dropped, n)
	}
	if len(dropped) == 0 {
		return raw, nil
	}
	encoded, err := o.MarshalJSON()
	if err != nil {
		return raw, nil
	}
	return encoded, dropped
}

var (
	refusedParamsMu    sync.Mutex
	refusedParamsCache = map[string][]string{}
)

func refusedParamsFor(key string) []string {
	refusedParamsMu.Lock()
	defer refusedParamsMu.Unlock()
	return refusedParamsCache[key]
}

func recordRefusedParams(key string, names []string) {
	refusedParamsMu.Lock()
	defer refusedParamsMu.Unlock()
	refusedParamsCache[key] = append(append([]string(nil), refusedParamsCache[key]...), names...)
}

func wrapFetchWithRefusedParams(modelID string, next providerutils.FetchFunc) providerutils.FetchFunc {
	return func(req *http.Request) (*http.Response, error) {
		if req.Body == nil || req.Body == http.NoBody {
			return next(req)
		}
		raw, err := io.ReadAll(req.Body)
		req.Body.Close()
		if err != nil {
			return nil, err
		}
		key := req.URL.String() + "\x00" + modelID
		if known := refusedParamsFor(key); len(known) > 0 {
			raw, _ = dropRefusedParams(raw, known)
		}
		for tries := 0; ; tries++ {
			cloned := req.Clone(req.Context())
			cloned.Body = io.NopCloser(bytes.NewReader(raw))
			cloned.ContentLength = int64(len(raw))
			res, err := next(cloned)
			if err != nil || (res.StatusCode != 400 && res.StatusCode != 422) || tries == maxRefusedParamRetries {
				return res, err
			}
			text, rerr := io.ReadAll(res.Body)
			res.Body.Close()
			res.Body = io.NopCloser(bytes.NewReader(text))
			if rerr != nil {
				return res, nil
			}
			less, dropped := dropRefusedParams(raw, unsupportedRefusedParams(string(text)))
			if len(dropped) == 0 {
				return res, nil
			}
			recordRefusedParams(key, dropped)
			raw = less
		}
	}
}

// --- DeepSeek / Qwen leaked DSML markup scrubber ---

var (
	dsmlBlockRE       = regexp.MustCompile(`(?s)[<＜]\s*[|｜]+[^<＜>＞]*DSML[^<＜>＞]*[|｜]+\s*(?:function_)?calls\s*[>＞].*?[<＜]\s*/\s*[|｜]+[^<＜>＞]*DSML[^<＜>＞]*[|｜]+\s*(?:function_)?calls\s*[>＞]`)
	dsTokenBlockRE    = regexp.MustCompile(`(?s)[<＜]\s*[|｜]\s*tool[▁_]calls[▁_]begin\s*[|｜]\s*[>＞].*?[<＜]\s*[|｜]\s*tool[▁_]calls[▁_]end\s*[|｜]\s*[>＞]`)
	orphanToolCloseRE = regexp.MustCompile(`(?i)[<＜]\s*/\s*tool_call\s*[>＞]`)
)

func stripLeakedDSML(text string) string {
	if !strings.ContainsAny(text, "<＜") {
		return text
	}
	text = dsmlBlockRE.ReplaceAllString(text, "")
	text = dsTokenBlockRE.ReplaceAllString(text, "")
	text = orphanToolCloseRE.ReplaceAllString(text, "")
	return text
}
