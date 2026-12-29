// Package i18n supplies native desktop display text. Wire values stay
// language-independent. A caller's locale never changes another client's text.
package i18n

import (
	"encoding/json"
	"strings"

	"golang.org/x/text/language"

	"kipivo/locales"
)

const (
	English = "en"
	Chinese = "zh-CN"
)

var (
	english   = load(English)
	chinese   = load(Chinese)
	supported = language.NewMatcher([]language.Tag{language.English, language.Chinese})
)

func decode(name string, dest any) {
	f, err := locales.Files().Open(name)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		panic(err)
	}
}

func load(locale string) *catalog {
	var data catalog
	decode(locale+"/native.json", &data)
	data.addCommon(locale)
	return &data
}

// Only these static labels come from the shared catalog. Prompt details
// and the association between an action and its button stay native.
func (c *catalog) addCommon(locale string) {
	var common map[string]string
	decode(locale+"/common.json", &common)
	bind := func(dest *string, key string) {
		if *dest != "" || strings.TrimSpace(common[key]) == "" {
			panic("missing or conflicting shared label: " + locale + "/" + key)
		}
		*dest = common[key]
	}
	bind(&c.Native.Cancel, "cancel")
	bind(&c.Native.Signin.Accept, "continue")
	bind(&c.Native.Signout.Accept, "signOut")
	bind(&c.Native.Reopen.Accept, "openProject")
	bind(&c.Tray.Refresh, "refresh")
	bind(&c.Tray.Project, "project")
	bind(&c.Tray.Model, "model")
	bind(&c.Tray.ReadOnly, "readOnly")
	bind(&c.Tray.TasksPaused, "paused")
	bind(&c.Tray.LocalProfile, "localProfile")
	bind(&c.Tray.SignedIn, "signedIn")
	bind(&c.Schedule.Daily, "daily")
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
func ForTray(locale string) Tray         { return forLocale(locale).Tray }
func ForNative(locale string) Native     { return forLocale(locale).Native }
func ForSchedule(locale string) Schedule { return forLocale(locale).Schedule }
