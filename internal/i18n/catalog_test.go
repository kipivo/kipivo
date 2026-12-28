package i18n

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"strings"
	"testing"
)

func TestLocaleSelection(t *testing.T) {
	for _, locale := range []string{"zh", "zh-CN", "zh_CN.UTF-8", "ZH_hans_cn", "zh-TW", "zh_HK.UTF-8@variant", "zh-Hant-HK"} {
		if got := Match(locale); got != Chinese {
			t.Errorf("Match(%q) = %q", locale, got)
		}
	}
	for _, locale := range []string{"", "system", "C", "C.UTF-8", "POSIX", "en_GB", "en-US", "it", "de-DE", "zhbogus", "zh-@@", "not a language", "../../zh"} {
		if got := Match(locale); got != English {
			t.Errorf("Match(%q) = %q", locale, got)
		}
	}
	env := map[string]string{"LANG": "zh_CN.UTF-8", "LC_MESSAGES": "en_US", "LC_ALL": "zh-Hant"}
	lookup := func(key string) string { return env[key] }
	for _, step := range []struct{ all, messages, lang, want string }{
		{"zh-Hant", "en_US", "en", Chinese}, {"C", "zh_CN", "zh", English}, {"", "en_US", "zh_CN", English},
		{"", "zh-CN", "en", Chinese}, {"  ", "", "zh_CN.UTF-8", Chinese}, {"", "", "", English},
	} {
		env["LC_ALL"], env["LC_MESSAGES"], env["LANG"] = step.all, step.messages, step.lang
		if got := Environment(lookup); got != step.want {
			t.Errorf("Environment(%v) = %s", env, got)
		}
	}
}

// Walk the original JSON tokens: encoding/json otherwise accepts duplicate
// fields, case changes, truncated arrays and missing object members.
func checkShape(t *testing.T, dec *json.Decoder, typ reflect.Type, path string, texts map[string]string) {
	t.Helper()
	value, err := dec.Token()
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	switch typ.Kind() {
	case reflect.Struct:
		if value != json.Delim('{') {
			t.Fatalf("%s must be an object", path)
		}
		seen := map[string]bool{}
		for dec.More() {
			key, err := dec.Token()
			if err != nil {
				t.Fatal(err)
			}
			name := key.(string)
			field, ok := typ.FieldByName(name)
			if !ok || seen[name] {
				t.Fatalf("%s: unknown or duplicate field %q", path, name)
			}
			seen[name] = true
			checkShape(t, dec, field.Type, path+"."+name, texts)
		}
		for i := range typ.NumField() {
			if name := typ.Field(i).Name; !seen[name] {
				t.Errorf("%s missing %s", path, name)
			}
		}
	case reflect.Array:
		if value != json.Delim('[') {
			t.Fatalf("%s must be an array", path)
		}
		for i := range typ.Len() {
			checkShape(t, dec, typ.Elem(), fmt.Sprintf("%s[%d]", path, i), texts)
		}
		if dec.More() {
			t.Fatalf("%s has extra entries", path)
		}
	case reflect.String:
		s, ok := value.(string)
		if !ok || strings.TrimSpace(s) == "" {
			t.Fatalf("%s must be nonempty", path)
		}
		texts[path] = s
		return
	default:
		t.Fatalf("%s unsupported field type %s", path, typ)
	}
	if _, err = dec.Token(); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

func TestCatalogsMatchGoFieldsAndPlaceholders(t *testing.T) {
	// Pin the contract with the callers, even if both languages change together.
	tokens := map[string]string{
		".CLI.Code.Continue": "%d", ".TUI.View.Unread": "%d",
		".CLI.Code.BatchContinue": "%s %d",
		".Tray.ShowApp":           "%s", ".Tray.QuitApp": "%s",
		".Schedule.Interval": "%d", ".Schedule.Monthly": "%d",
	}
	for _, name := range strings.Fields("Task Routine TaskWorktree TaskRemove TaskForgetCopy Cli Shell Apply Browser External AcpPermission AcpWrite AcpShell") {
		tokens[".Native."+name+".Detail"] = "{extra}"
	}
	for _, locale := range []string{English, Chinese} {
		t.Run(locale, func(t *testing.T) {
			data, err := catalogs.ReadFile(locale + ".json")
			if err != nil {
				t.Fatal(err)
			}
			dec := json.NewDecoder(bytes.NewReader(data))
			texts := map[string]string{}
			checkShape(t, dec, reflect.TypeFor[catalog](), "", texts)
			if _, err := dec.Token(); err != io.EOF {
				t.Fatal("unexpected data after catalog")
			}
			for path := range tokens {
				if _, ok := texts[path]; !ok {
					t.Errorf("unknown format string %s", path)
				}
			}
			for path, s := range texts {
				for _, token := range strings.Fields(tokens[path]) {
					before, after, found := strings.Cut(s, token)
					if !found || strings.ContainsAny(before, "%{}") {
						t.Errorf("%s expected format tokens %q in order", path, tokens[path])
					}
					s = after
				}
				if strings.ContainsAny(s, "%{}") {
					t.Errorf("%s contains an unexpected format token", path)
				}
			}
		})
	}
}

func TestClientLocalesAreIndependent(t *testing.T) {
	for i := range 8 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Parallel()
			locale, want := English, "ask"
			if i%2 != 0 {
				locale, want = Chinese, "只读"
			}
			for range 50 {
				view := ForCLI(locale)
				view.Command.Root = ""
				if ForCLI(locale).Command.Root == "" || Mode(locale, "ask") != want || Mode(locale, "other") != "other" {
					t.Fatal("client locale or catalog changed")
				}
			}
		})
	}
}
