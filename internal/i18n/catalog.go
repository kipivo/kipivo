// Package i18n supplies the Go clients' display text. Wire values stay
// language-independent. A caller's locale never changes another client's text.
package i18n

import (
	"embed"
	"encoding/json"
	"strings"

	"golang.org/x/text/language"
)

const (
	English = "en"
	Chinese = "zh-CN"
)

//go:embed en.json zh-CN.json
var catalogs embed.FS

var (
	english   = load(English)
	chinese   = load(Chinese)
	supported = language.NewMatcher([]language.Tag{language.English, language.Chinese})
)

func load(locale string) *catalog {
	f, err := catalogs.Open(locale + ".json")
	if err != nil {
		panic(err)
	}
	defer f.Close()
	var data catalog
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&data); err != nil {
		panic(err)
	}
	return &data
}

// Match resolves BCP 47 tags and POSIX locales into the two supported catalogs.
// Like the WebView, all Chinese variants use Simplified Chinese.
func Match(locale string) string {
	switch locale {
	case English, Chinese:
		return locale
	case "", "system", "C", "POSIX":
		return English
	}
	raw, _, _ := strings.Cut(strings.TrimSpace(locale), ".")
	raw, _, _ = strings.Cut(raw, "@")
	tag, err := language.Parse(strings.ReplaceAll(raw, "_", "-"))
	if err != nil {
		return English
	}
	base, _, _ := tag.Raw()
	_, idx, confidence := supported.Match(language.Make(base.String()))
	if idx == 1 && confidence != language.No {
		return Chinese
	}
	return English
}

// Environment resolves the first nonempty POSIX message locale, including C.
func Environment(getenv func(string) string) string {
	for _, name := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if locale := strings.TrimSpace(getenv(name)); locale != "" {
			return Match(locale)
		}
	}
	return English
}

func forLocale(locale string) *catalog {
	if Match(locale) == Chinese {
		return chinese
	}
	return english
}

// Return groups by value so UI code cannot mutate another session's catalog.
func ForCLI(locale string) CLI           { return forLocale(locale).CLI }
func ForTUI(locale string) TUI           { return forLocale(locale).TUI }
func ForTray(locale string) Tray         { return forLocale(locale).Tray }
func ForNative(locale string) Native     { return forLocale(locale).Native }
func ForSchedule(locale string) Schedule { return forLocale(locale).Schedule }

func Mode(locale, mode string) string {
	labels := forLocale(locale).Mode
	switch mode {
	case "ask":
		return labels.Ask
	case "review":
		return labels.Review
	case "auto":
		return labels.Auto
	default:
		return mode
	}
}
