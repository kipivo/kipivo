package agent

import (
	"slices"
	"strings"
	"testing"
)

func TestContextTermsBoundIdentifiers(t *testing.T) {
	q := "帮我看invoiceTotal的调用方 InvoiceTotal 税率_compute 01234 sk-" + strings.Repeat("a", 30) + " " + strings.Repeat("界", 33)
	got := ContextTerms(q)
	if !slices.Equal(got, []string{"帮我看", "invoiceTotal", "的调用方", "税率", "_compute"}) {
		t.Fatal("unexpected context terms", got)
	}
	if got := ContextTerms(strings.Repeat("cat dog ", 100)); len(got) != 2 {
		t.Fatal("repeated hints")
	}
	var many []string
	for i := 1; i <= 34; i++ {
		many = append(many, strings.Repeat("t", i))
	}
	if got := ContextTerms(strings.Join(many, " ")); len(got) != 24 {
		t.Fatal("unbounded hints")
	}
}

func TestCommandTermsKeepWholeNamesAndExcludeCredentials(t *testing.T) {
	question := "本机有pe吗？查一下 `g++`、my-cli、python3.12... --help ... " + "sk-" + strings.Repeat("a", 30)
	if !slices.Equal(CommandTerms(question), []string{"pe", "g++", "my-cli", "python3.12"}) {
		t.Fatal("command names lost punctuation or included sensitive text")
	}
}
