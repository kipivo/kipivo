package scheduler

import (
	"fmt"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func reference() time.Time { return time.Date(2026, 12, 17, 1, 0, 5, 0, time.UTC) }

func TestCurrencyConversionRequiresEvidence(t *testing.T) {
	for _, tc := range []struct {
		text string
		live bool
	}{
		{"告诉我 200 日元是多少人民币", true},
		{"200日币等于多少人民币", true},
		{"200 日元折合人民币多少钱", true},
		{"200JPY to CNY", true},
		{"convert 200 yen into yuan", true},
		{"２００ ＪＰＹ／ＣＮＹ", true},
		{"多少人民币能买 200 日元", true},
		{"写个关于日元和人民币的故事", false},
		{"给我出一道关于 200 日元的数学题", false},
		{"give me a study plan", false},
	} {
		if got := requiresSearch(tc.text); got != tc.live {
			t.Errorf("requiresSearch(%q) = %t", tc.text, got)
		}
	}
	const draft = "两分钟后告诉我200日元是多少人民币"
	const fields = `{"when":"两分钟后","action":"prompt","text":"告诉我200日元是多少人民币","live":false,"kind":"once","afterSeconds":120}`
	for _, p := range []parsedIntent{
		interpret(draft, "UTC", "p", "m", reference()),
		translation("create", []byte(fields), draft, "UTC", "p", "m", reference()),
	} {
		if p.route != "review" || !p.form.RequireSearch || p.form.Name != "定时查询" {
			t.Errorf("currency conversion missed search: route=%s search=%t", p.route, p.form.RequireSearch)
		}
		if p.form.TokenLimit != 0 {
			t.Errorf("recognition added a budget of %d", p.form.TokenLimit)
		}
		p.form.RequireSearch = false
		if _, _, err := p.form.definition(reference()); err == nil {
			t.Error("a reviewed currency lookup could silently lose its search requirement")
		}
	}
	if f := interpret("两分钟后提醒我自己查200日元是多少人民币", "UTC", "p", "m", reference()).form; f.Action != storage.ActionReminder || f.RequireSearch {
		t.Error("a literal reminder must remain offline")
	}
}

func TestLocalInterpretation(t *testing.T) {
	for _, tc := range []struct{ raw, route, action, at, body string }{
		{"2分钟后发我下当前的时间", "review", storage.ActionClock, "2026-12-17T09:02:05", ""},
		{"两分钟后告诉我现在几点", "review", storage.ActionClock, "2026-12-17T09:02:05", ""},
		{"２ 分钟后查一下 200 日元能换多少人民币", "review", storage.ActionPrompt, "2026-12-17T09:02:05", "查一下 200 日元能换多少人民币"},
		{"明天下午三点提醒我交报告", "review", storage.ActionReminder, "2026-12-18T15:00:00", "交报告"},
		{"明天下午三点三十分提醒我交报告", "review", storage.ActionReminder, "2026-12-18T15:30:00", "交报告"},
		{"提醒我半小时后开会", "review", storage.ActionReminder, "2026-12-17T09:30:05", "开会"},
		{"半小时后提醒我开会", "review", storage.ActionReminder, "2026-12-17T09:30:05", "开会"},
		{"明天 9:30 提醒我：打开 https://example.com/123 并执行 /tool", "review", storage.ActionReminder, "2026-12-18T09:30:00", "打开 https://example.com/123 并执行 /tool"},
		{"每天早上八点提醒我查天气", "review", storage.ActionReminder, "", "查天气"},
		{"每天早上八点发我北京天气", "review", storage.ActionPrompt, "", "发我北京天气"},
		{"每天早上八点发我天气，不要再次搜索", "review", storage.ActionPrompt, "", "发我天气，不要再次搜索"},
		{"每天早上八点不要给我发天气", "chat", "", "", ""},
		{"每周五 17:00 给我出一道英语练习题，共 4 次", "review", storage.ActionPrompt, "", "给我出一道英语练习题"},
		{"每周一和周四 09:30 提醒我开会", "review", storage.ActionReminder, "", "开会"},
		{"每隔 90 分钟提醒我休息，共 3 次", "review", storage.ActionReminder, "2026-12-17T10:30:05", "休息"},
		{"每月 31 日 18:00 提醒我对账", "review", storage.ActionReminder, "", "对账"},
		{"明天北京天气怎么样", "chat", "", "", ""},
		{"帮我翻译“十分钟后提醒我”", "chat", "", "", ""},
		{"不要提醒我开会", "chat", "", "", ""},
		{"把代码发给我", "chat", "", "", ""},
		{"请给我发一个笑话", "chat", "", "", ""},
		{"定时器是怎么工作的", "chat", "", "", ""},
		{"定时任务怎么工作？", "chat", "", "", ""},
		{"帮我写一个每天八点运行的 cron 表达式", "chat", "", "", ""},
		{"帮我查一下明天下午三点的北京天气", "chat", "", "", ""},
		{"这个闹钟为什么没响？", "chat", "", "", ""},
		{"我不需要你提醒我开会", "chat", "", "", ""},
		{"1.5分钟后提醒我喝水", "clarify", "", "", ""},
		{"一个半小时后提醒我走走", "clarify", "", "", ""},
		{"1小时30分钟后提醒我走走", "clarify", "", "", ""},
		{"再过一小时零五分钟提醒我走走", "clarify", "", "", ""},
		{"2分钟后提醒我检查 Asia/Tokyo", "review", storage.ActionReminder, "2026-12-17T09:02:05", "检查 Asia/Tokyo"},
		{"2分钟后提醒我读“UTC”", "review", storage.ActionReminder, "2026-12-17T09:02:05", "读“UTC”"},
		{"明天北京时间下午三点提醒我检查 UTC", "review", storage.ActionReminder, "2026-12-18T15:00:00", "检查 UTC"},
		{"2分钟后提醒我时间", "review", storage.ActionReminder, "2026-12-17T09:02:05", "时间"},
		{"每天提醒我吃药", "clarify", "", "", ""},
		{"下周找个时间提醒我", "clarify", "", "", ""},
		{"提前半小时提醒我开会", "clarify", "", "", ""},
		{"2分钟后或5分钟后提醒我开会", "clarify", "", "", ""},
		{"不要再提醒我了", "manage", "", "", ""},
		{"把晨报改到九点", "manage", "", "", ""},
		{"2分钟后发给他报告", "unsupported", "", "", ""},
		{"一分钟后提醒我喝水，再提醒我打电话", "unsupported", "", "", ""},
	} {
		p := interpret(tc.raw, "Asia/Shanghai", "test", "m", reference())
		f := p.form
		if p.route != tc.route || p.route == "review" && (f.Action != tc.action || f.At != tc.at || f.Text != tc.body) {
			t.Errorf("%q: %s %s %s %s %q", tc.raw, p.route, p.issue, f.Action, f.At, f.Text)
			continue
		}
		if p.route == "review" {
			s, _, err := f.definition(reference())
			if err != nil || s.RequireSearch != (f.Action == storage.ActionPrompt && requiresSearch(tc.body)) {
				t.Errorf("%q: %v, search=%t", tc.raw, err, s.RequireSearch)
			}
		}
	}
}

func TestModelTranslationDoesNotRequireLocalGrammar(t *testing.T) {
	for _, tc := range []struct {
		when    string
		seconds int
	}{
		{"1.5分钟后", 90},
		{"一个半小时后", 5400},
		{"1小时30分钟后", 5400},
		{"等一刻钟", 900},
	} {
		input := fmt.Sprintf(`{"kind":"once","action":"reminder","text":"喝水","when":%q,"afterSeconds":%d}`, tc.when, tc.seconds)
		p := translation("create", []byte(input), tc.when+"提醒我喝水", "UTC", "p", "m", reference())
		if p.route != "review" || p.form.At != reference().Add(time.Duration(tc.seconds)*time.Second).Format(civilLayout) {
			t.Errorf("%s: %s %s", tc.when, p.route, p.issue)
		}
	}
}

func TestTranslationOnlyAcceptsGroundedPreview(t *testing.T) {
	draft := "把走动这件事交给你啦，隔上一个半钟头就叫我起来走走，来三回就够了"
	valid := `{"when":"隔上一个半钟头","kind":"interval","intervalSeconds":5400,"action":"reminder","text":"起来走走","count":3,"endQuote":"来三回"}`
	p := translation("create", []byte(valid), draft, "UTC", "p", "m", reference())
	if p.route != "review" || p.form.At != "2026-12-17T02:30:05" || p.form.Count != 3 || p.form.Text != "起来走走" {
		t.Fatal("free phrasing did not reach the validated editor")
	}
	for _, bad := range []string{
		valid[:len(valid)-1] + `,"providerId":"evil"}`,
		valid[:len(valid)-1] + `,"count":999}`,
		valid[:len(valid)-1] + `,"zone":"Asia/Tokyo"}`,
		`{"kind":"once","action":"reminder","text":"捏造动作","when":"隔上一个半钟头","afterSeconds":5400}`,
		`{"kind":"once","action":"clock","when":"两秒后","afterSeconds":2}`,
		`{"kind":"once","action":"clock","when":"隔上一个半钟头","afterSeconds":-2}`,
		`{"kind":"once","action":"clock","when":"隔上一个半钟头","afterSeconds":1,"count":4}`,
		valid + valid,
	} {
		if p := translation("create", []byte(bad), draft, "UTC", "p", "m", reference()); p.route == "review" {
			t.Fatal("accepted unexpected arguments")
		}
	}
}

func TestTranslationKeepsExplicitIntervalsAndQuotePairs(t *testing.T) {
	const draft = "每隔90分钟提醒我休息"
	const base = `{"when":"每隔90分钟","kind":"interval","intervalSeconds":5400,"action":"reminder","text":"休息"`
	for _, tc := range []struct {
		name, args string
		wantReview bool
	}{
		{"same interval", base + `}`, true},
		{"duration changed", `{"when":"每隔90分钟","kind":"interval","intervalSeconds":90,"action":"reminder","text":"休息"}`, false},
		{"recurrence lost", `{"when":"每隔90分钟","kind":"once","afterSeconds":5400,"action":"reminder","text":"休息"}`, false},
		{"unpaired end", base + `,"endQuote":"not in the draft"}`, false},
		{"unpaired zone", base + `,"zoneQuote":"not in the draft"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := translation("create", []byte(tc.args), draft, "UTC", "p", "m", reference())
			if (p.route == "review") != tc.wantReview {
				t.Fatalf("unexpected route %s", p.route)
			}
		})
	}
}

func TestModelTimingEvidenceExcludesQuotedExamples(t *testing.T) {
	const proposal = `{"when":"demain","at":"2026-12-18T09:00:00","action":"reminder","text":"réviser","kind":"once"}`
	for _, draft := range []string{"Traduire «demain à neuf heures, rappelle-moi de réviser»", "『demain réviser』を訳して", "Explain `demain réviser`"} {
		if got := translation("create", []byte(proposal), draft, "UTC", "p", "m", reference()); got.route != "clarify" {
			t.Fatal("quoted timing accepted as an instruction")
		}
	}
	if got := translation("create", []byte(proposal), "demain à 9h, rappelle-moi de «réviser»", "UTC", "p", "m", reference()); got.route != "review" {
		t.Fatal("quoted reminder payload rejected")
	}
}
