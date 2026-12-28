package browser

import (
	"context"
	"strconv"
	"strings"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/chromedp"
)

const (
	maxSnapshot = 8000
	maxDepth    = 12
	maxName     = 120
	maxValue    = 80
)

// Roles the model can act on. Everything else is shown only for reading.
var actionable = map[string]bool{
	"button": true, "link": true, "textbox": true, "searchbox": true,
	"checkbox": true, "radio": true, "combobox": true, "listbox": true,
	"option": true, "menuitem": true, "menuitemcheckbox": true,
	"menuitemradio": true, "switch": true, "slider": true, "spinbutton": true,
	"tab": true, "treeitem": true,
}

// Roles that add a line of their own but no ref. Structural roles stay out so
// the snapshot keeps to what a reader or the model needs.
var quiet = map[string]bool{
	"generic": true, "none": true, "presentation": true, "inlineTextBox": true,
	"rootWebArea": true, "lineBreak": true, "paragraph": true, "list": true,
	"listitem": true, "group": true, "section": true, "main": true, "banner": true,
	"navigation": true, "contentinfo": true, "complementary": true, "form": true,
	"region": true, "article": true, "table": true, "row": true, "cell": true,
	"rowheader": true, "columnheader": true, "toolbar": true, "menu": true,
	"menubar": true, "tablist": true, "treegrid": true, "grid": true,
}

// Roles whose value a reader needs next to the name.
var valued = map[string]bool{
	"textbox": true, "searchbox": true, "combobox": true, "slider": true,
	"spinbutton": true, "option": true, "listbox": true,
}

type snapshot struct {
	s     *Session
	lines []string
	full  bool
	byID  map[accessibility.NodeID]*accessibility.Node
	seen  map[cdp.BackendNodeID]bool
}

// snapshot renders the page's accessibility tree with refs for the elements
// the model may act on. Ref numbers never rewind, and a ref that survives a
// redraw keeps pointing at the same node.
func (s *Session) snapshot(ctx context.Context) (string, error) {
	var nodes []*accessibility.Node
	err := chromedp.Do(ctx, chromedp.Func(func(ctx context.Context, t *chromedp.Target) error {
		res, err := cdp.Call(ctx, t, accessibility.GetFullAXTree, accessibility.GetFullAXTreeParams{})
		if err != nil {
			return err
		}
		nodes = res.Nodes
		return nil
	}))
	if err != nil || len(nodes) == 0 {
		return "", errPage
	}
	tree := &snapshot{s: s, byID: make(map[accessibility.NodeID]*accessibility.Node, len(nodes)), seen: make(map[cdp.BackendNodeID]bool)}
	for _, n := range nodes {
		tree.byID[n.NodeID] = n
	}
	var root *accessibility.Node
	for _, n := range nodes {
		if n.ParentID == "" {
			root = n
			break
		}
	}
	if root == nil {
		return "", errPage
	}
	tree.walk(root, 0)
	if len(tree.lines) == 0 {
		return "(empty page)", nil
	}
	out := strings.Join(tree.lines, "\n")
	if tree.full {
		out += "\n[truncated]"
	}
	return out, nil
}

func (t *snapshot) walk(n *accessibility.Node, depth int) {
	if t.full || n == nil || depth > maxDepth {
		return
	}
	if !n.Ignored {
		t.line(n, depth)
	}
	for _, id := range n.ChildIDs {
		t.walk(t.byID[id], depth+1)
	}
}

func (t *snapshot) line(n *accessibility.Node, depth int) {
	role := strings.ToLower(value(n.Role))
	name := trim(value(n.Name), maxName)
	val := trim(value(n.Value), maxValue)
	if t.seen[n.BackendDOMNodeID] && n.BackendDOMNodeID != 0 {
		return
	}
	ref := ""
	if actionable[role] && n.BackendDOMNodeID != 0 && !t.seen[n.BackendDOMNodeID] {
		ref = t.s.ref(n.BackendDOMNodeID)
		t.seen[n.BackendDOMNodeID] = true
	}
	if ref == "" && (quiet[role] || (name == "" && val == "")) {
		return
	}
	var b strings.Builder
	b.WriteString(strings.Repeat("  ", depth))
	b.WriteString("- ")
	if role == "" {
		b.WriteString("text")
	} else {
		b.WriteString(role)
	}
	if name != "" {
		b.WriteString(" ")
		b.WriteString(strconv.Quote(name))
	}
	if ref != "" {
		b.WriteString(" ref=")
		b.WriteString(strings.TrimPrefix(ref, "@"))
	}
	if val != "" && (valued[role] || role == "") {
		b.WriteString(" value=")
		b.WriteString(strconv.Quote(val))
	}
	if disabled(n) {
		b.WriteString(" [disabled]")
	}
	if checked := flag(n, "checked"); checked != "" {
		b.WriteString(" [checked=")
		b.WriteString(checked)
		b.WriteString("]")
	}
	if len(t.lines) > 0 && len(strings.Join(t.lines, "\n")) > maxSnapshot {
		t.full = true
		return
	}
	t.lines = append(t.lines, b.String())
	if len(strings.Join(t.lines, "\n")) > maxSnapshot {
		t.full = true
	}
}

// ref names one node, reusing the ref an earlier snapshot gave it.
func (s *Session) ref(backend cdp.BackendNodeID) string {
	if s.refs == nil {
		s.refs = map[string]reference{}
	}
	for name, r := range s.refs {
		if r.backend == backend {
			return name
		}
	}
	s.next++
	name := "@e" + strconv.Itoa(s.next)
	s.refs[name] = reference{backend: backend}
	return name
}

// value returns an AX value as text. The protocol sends each value as JSON,
// so a quoted string arrives with its quotes.
func value(v *accessibility.Value) string {
	if v == nil || len(v.Value) == 0 {
		return ""
	}
	return strings.Trim(string(v.Value), `"`)
}

func flag(n *accessibility.Node, name string) string {
	for _, p := range n.Properties {
		if string(p.Name) != name || p.Value == nil || len(p.Value.Value) == 0 {
			continue
		}
		return strings.Trim(string(p.Value.Value), `"`)
	}
	return ""
}

func disabled(n *accessibility.Node) bool { return flag(n, "disabled") == "true" }

func trim(text string, limit int) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > limit {
		return text[:limit] + "…"
	}
	return text
}
