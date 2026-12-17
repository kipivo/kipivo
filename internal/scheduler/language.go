package scheduler

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Only structural operations are shared with the model path. Keep the
// optional offline grammar separate from routing and evidence checks.
var (
	quoted   = regexp.MustCompile("“[^”]*”|「[^」]*」|『[^』]*』|«[^»]*»|‘[^’]*’|\"[^\"]*\"|\x60[^\x60]*\x60")
	ianaZone = regexp.MustCompile(`(?i)(?:Asia|Europe|America|Australia|Africa|Pacific|Atlantic|Indian|Antarctica|Arctic|Etc)/[A-Za-z_+0-9-]+(?:/[A-Za-z_+-]+)?|\bUTC\b`)
)

// containsTiming ignores quoted examples. A quoted payload is still valid
// reminder text, so only timing evidence is filtered here.
func containsTiming(draft, span string) bool {
	if strings.TrimSpace(span) == "" {
		return false
	}
	start := 0
	for _, q := range quoted.FindAllStringIndex(draft, -1) {
		if strings.Contains(draft[start:q[0]], span) {
			return true
		}
		start = q[1]
	}
	return strings.Contains(draft[start:], span)
}

func foldRune(r rune) rune {
	if r >= 0xff01 && r <= 0xff5e {
		r -= 0xfee0
	}
	if r >= 'A' && r <= 'Z' {
		return r + 'a' - 'A'
	}
	return r
}

// Keep original byte spans for the reminder or prompt. Width/case folding
// and masking quotes only affect recognition, never the supplied payload.
type sentence struct {
	original, text string
	offsets        []int
	removed        []bool
}

func normalized(raw string) *sentence {
	s := &sentence{original: raw, removed: make([]bool, len(raw))}
	var b strings.Builder
	for i, r := range raw {
		r = foldRune(r)
		for range utf8.RuneLen(r) {
			s.offsets = append(s.offsets, i)
		}
		b.WriteRune(r)
	}
	s.offsets = append(s.offsets, len(raw))
	masked := []byte(b.String())
	for _, span := range quoted.FindAllIndex(masked, -1) {
		for i := span[0]; i < span[1]; i++ {
			masked[i] = '~'
		}
	}
	s.text = string(masked)
	return s
}
func (s *sentence) remove(span []int) {
	for i := s.offsets[span[0]]; i < s.offsets[span[1]]; i++ {
		s.removed[i] = true
	}
	s.text = s.text[:span[0]] + strings.Repeat(" ", span[1]-span[0]) + s.text[span[1]:]
}
func (s *sentence) take(pattern *regexp.Regexp) []string {
	span := pattern.FindStringIndex(s.text)
	if span == nil {
		return nil
	}
	match := pattern.FindStringSubmatch(s.text[span[0]:span[1]])
	s.remove(span)
	return match
}

func (s *sentence) body() string {
	var b strings.Builder
	for i, r := range s.original {
		if !s.removed[i] {
			b.WriteRune(r)
		}
	}
	return strings.TrimLeft(strings.TrimSpace(b.String()), "，,、。:： ")
}
