package agent

import (
	"regexp"
	"strings"
)

// ContextTerms strips known credentials and keeps only bounded identifier
// hints. The index reader has no use for a transcript or a complete prompt.
// Split Han prose from adjacent identifiers, e.g. 查invoiceTotal的调用方.
func ContextTerms(question string) []string {
	question = sensitiveText.ReplaceAllString(question, " ")
	seen := make(map[string]bool)
	var terms []string
	for _, word := range identifierHint.FindAllString(question, 128) {
		if len(word) > 96 || strings.HasPrefix(word, "__KIPIVO_SECRET_") {
			continue
		}
		key := strings.ToLower(word)
		if seen[key] {
			continue
		}
		seen[key] = true
		terms = append(terms, word)
		if len(terms) == 24 {
			break
		}
	}
	return terms
}

var sensitiveText = regexp.MustCompile(
	`(?s:-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----.*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----)` +
		`|(?i:[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@)` +
		`|\b(?:sk-(?:(?:ant|proj|svcacct|admin)-)?[a-zA-Z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|npm_[A-Za-z0-9]{36,}|hf_[A-Za-z0-9]{34,}|(?:sk|rk)_live_[A-Za-z0-9]{24,}|(?:AKIA|ASIA)[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,})`)

var identifierHint = regexp.MustCompile(`[\p{Latin}\p{Greek}\p{Cyrillic}_][\p{Latin}\p{Greek}\p{Cyrillic}_0-9]+|\p{Han}{2,}`)

// CommandTerms keeps punctuation inside names such as g++, python3.12 and
// my-cli. Only the user's own question may supply terms for a local lookup.
func CommandTerms(question string) []string {
	words := commandWord.FindAllString(sensitiveText.ReplaceAllString(question, " "), -1)
	terms := words[:0]
	for _, word := range words {
		if !strings.ContainsAny(word[:1], ".+-") && !strings.HasPrefix(word, "__KIPIVO_SECRET_") {
			terms = append(terms, strings.TrimRight(word, "."))
		}
	}
	return terms
}

var commandWord = regexp.MustCompile(`[a-zA-Z0-9_+.-]+`)
