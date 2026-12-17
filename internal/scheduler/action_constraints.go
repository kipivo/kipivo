package scheduler

import (
	"regexp"
	"strings"
)

// These constraints apply to model suggestions and to hand-edited forms.
// An omitted live flag must not turn a currency lookup into an estimate.
const currency = `(?:人民币|日元|日币|美元|美金|港币|港元|欧元|英镑|韩元|韩币|澳元|加元|台币|新台币|泰铢|新加坡元|新币|cny|rmb|jpy|usd|eur|hkd|gbp|krw|aud|cad|twd|thb|sgd|yen|yuan|dollars?|euros?)`

var (
	external = regexp.MustCompile(`(?:发送给|发给|转发给|通知|提醒)(?:他|她|他们|大家|同事|老板|父母|家人|客户|朋友|小|@)|(?:发到|发送到|转发到|寄到|发给群|微信群|发邮件|发短信|打电话)|(?:send|email|text) (?:to |him|her|them)|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]+`)
	liveData = regexp.MustCompile(`天气|气温|降雨|汇率|能换|兑换|股价|实时|新闻|路况|联网|搜索|上网|查一下|最新|weather|exchange rate|stock price|search (?:the )?web|latest news`)
	// Asking for a conversion can imply a live rate without naming it.
	// Merely mentioning two currencies in a writing task is insufficient.
	conversion = regexp.MustCompile(currency + `\s*(?:(?:兑|换|成|算|折合|折算|相当于|等于|约|是|值|多少|钱|几|对|现在|能买|[=/]|to|in|into)\s*)+(?:[0-9.,]+\s*)?` + currency)
)

func requiresSearch(s string) bool {
	text := strings.Map(foldRune, s)
	return liveData.MatchString(text) || conversion.MatchString(text)
}

func prohibitedPrompt(s string) bool {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.HasPrefix(s, "/") || strings.HasPrefix(s, "@") || strings.HasPrefix(s, "conv_") || strings.HasPrefix(s, "#conv_") || external.MatchString(s)
}
