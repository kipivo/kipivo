//go:build e2e

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kipivo/internal/host"
	"kipivo/internal/window"
)

// Exercise the actual bundled React UI in a MyGo WebView. Only the OS picker
// and native confirmation are replaced. No test inputs are linked into builds.
var testWindow window.Window
var fixtureFolder string
var pauseACPApproval = make(chan chan struct{}, 1)
var pauseCredentialRead = make(chan chan struct{}, 1)
var revealedCopy = make(chan string, 1)
var projectPicks = make(chan string, 1)
var switchPrompts = make(chan string, 1)

func TestMain(m *testing.M) {
	r, err := testRuntime()
	if err != nil {
		panic("test runtime missing")
	}
	root, err := os.MkdirTemp("", "kipivo-ui-")
	if err != nil {
		panic("test directory missing")
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		panic("test folder could not be resolved")
	}
	fixtureFolder = filepath.Join(root, "sample-project")
	r.Profile = testProfile(root)
	r.External = ""
	r.Codex = filepath.Join(root, "test-codex")
	r.Pi = filepath.Join(root, "test-pi")
	login := httptest.NewTLSServer(&authFixture{credentialHold: pauseCredentialRead})
	r.Site = login.URL
	http.DefaultTransport = login.Client().Transport
	_ = os.Setenv("SHELL", "/bin/sh")
	_ = os.Setenv("HOME", root)
	_ = os.Setenv("CFFIXED_USER_HOME", root)
	copies := filepath.Join(root, ".kipivo-worktrees", filepath.Base(fixtureFolder))
	dialogs := host.Dialogs{
		Trash: func(path string) error {
			if filepath.Dir(path) != copies || !strings.HasPrefix(filepath.Base(path), "Kipivo-") {
				return os.ErrInvalid
			}
			return os.Rename(path, filepath.Join(root, filepath.Base(path)))
		},
		Reveal: func(path string) error {
			if filepath.Dir(path) != copies {
				return os.ErrInvalid
			}
			revealedCopy <- path
			return nil
		},
		Browse: func(url string) error {
			if url != login.URL+"/device?user_code=ABCDEFG2" {
				return os.ErrInvalid
			}
			return nil
		},
		Pick: func(ctx context.Context, dir bool, locale string) (string, error) {
			if !dir {
				return filepath.Join(root, "test-agent"), nil
			}
			select {
			case selected := <-projectPicks:
				return selected, nil
			default:
				return fixtureFolder, nil
			}
		},
		Confirm: func(ctx context.Context, kind, locale, path, extra string) bool {
			switch kind {
			case "switch":
				if path != filepath.Join(root, "switch-cancel") && path != filepath.Join(root, "switch-away") {
					return false
				}
				select {
				case switchPrompts <- path:
					return path == filepath.Join(root, "switch-away")
				default:
					return false
				}
			case "history", "forget":
				return path == filepath.Join(r.Profile, "history")
			case "signin", "signout":
				return path == login.URL
			case "import-history", "move-tasks":
				return path == login.URL && extra == "ada@example.test"
			case "apply":
				return path == filepath.Join(fixtureFolder, "review.txt") ||
					path == filepath.Join(fixtureFolder, "Receipts", "budget.csv") ||
					path == filepath.Join(fixtureFolder, "checklist.md")
			case "task-worktree":
				return path == fixtureFolder && strings.Contains(extra, "kipivo/task/") && strings.Contains(extra, copies)
			case "routine":
				return path == fixtureFolder && strings.Contains(extra, "Read-only fixture") && strings.Contains(extra, "整理昨天") && !strings.Contains(extra, "Decline plan")
			case "task-remove":
				return filepath.Dir(path) == copies && strings.HasPrefix(extra, "kipivo/task/")
			}
			if path != fixtureFolder {
				return false
			}
			switch kind {
			case "write", "task", "shell", "reopen", "acp-permission", "acp-write", "acp-shell":
				return true
			case "cli":
				return extra == r.Codex || extra == r.Pi
			case "browser":
				return extra == "127.0.0.1"
			case "external":
				select {
				case entered := <-pauseACPApproval:
					close(entered)
					<-ctx.Done() // Simulate a positive answer after the user pressed Escape.
				default:
				}
				return extra == filepath.Join(root, "test-agent")
			}
			return false
		},
	}
	results := make(chan int, 1)
	err = run(r, dialogs, func(app window.App, w window.Window) {
		testWindow = w
		w.Focus()
		go func() { results <- m.Run(); app.Quit() }()
	})
	login.Close()
	_ = os.RemoveAll(root)
	if err != nil {
		os.Exit(1)
	}
	select {
	case result := <-results:
		os.Exit(result)
	default:
		os.Exit(1)
	}
}

type view struct {
	t *testing.T
	w window.Window
}

func (v view) eval(js string) any {
	v.t.Helper()
	ctx, cancel := context.WithTimeout(v.t.Context(), 4*time.Second)
	defer cancel()
	result, err := v.w.Evaluate(ctx, js)
	if err != nil {
		v.t.Fatal("unable to execute the WebView assertion")
	}
	return result
}
func (v view) wait(label, condition string) {
	v.t.Helper()
	end := time.Now().Add(12 * time.Second)
	for time.Now().Before(end) {
		r, err := v.w.Evaluate(context.Background(), "Boolean("+condition+")")
		if err == nil && r == true {
			return
		}
		time.Sleep(35 * time.Millisecond)
	}
	v.capture("failure")
	v.t.Fatal("missing WebView state: " + label)
}

// focus brings the app's window forward. A covered window keeps running, but
// the page stops painting, and a terminal renders only while it is visible.
func (v view) focus() {
	v.t.Helper()
	v.w.Focus()
	v.wait("window visible", `document.visibilityState === "visible"`)
}
func (v view) capture(name string) {
	v.t.Helper()
	if os.Getenv("UI_SHOTS") != "1" {
		return
	}
	time.Sleep(120 * time.Millisecond)
	b, err := v.w.CapturePage()
	check(v.t, err)
	check(v.t, os.MkdirAll(".cache/shots", 0700))
	check(v.t, os.WriteFile(".cache/shots/"+name+".png", b, 0600))
}
func quote(s string) string { b, _ := json.Marshal(s); return string(b) }
func (v view) click(selector string) {
	v.t.Helper()
	query := "document.querySelector(" + quote(selector) + ")"
	v.wait(selector, query+"&&!"+query+".disabled")
	v.eval(query + ".click()")
}
func (v view) fill(selector, value string) {
	v.t.Helper()
	v.eval(`(()=>{const n=document.querySelector(` + quote(selector) + `);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n),"value").set.call(n,` + quote(value) + `);n.dispatchEvent(new Event(n.tagName==="SELECT"?"change":"input",{bubbles:true}));return true})()`)
}
func (v view) key(key string, meta bool) {
	v.t.Helper()
	flag := "false"
	if meta {
		flag = "true"
	}
	v.eval("window.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,metaKey:" + flag + ",key:" + quote(key) + "}))")
}

func (v view) identitySetup() {
	v.t.Helper()
	v.wait("choose an identity before entering the workbench", `document.querySelector("[data-test=identity-setup] [data-test=choose-local]:enabled") &&
		document.querySelector("[data-test=identity-setup] [data-test=signin]:enabled") &&
		!document.querySelector("[data-test=project],[data-test=prompt],[data-test=settings],.terminal-dock,.recent-project,.command-palette")`)
}

func (v view) chooseLocal() {
	v.t.Helper()
	v.identitySetup()
	v.click("[data-test=choose-local]")
	v.wait("local workbench", `document.querySelector(".welcome") && !document.querySelector("[data-test=identity-setup],dialog")`)
}

func TestDesktopWorkflow(t *testing.T) {
	check(t, os.Mkdir(fixtureFolder, 0700))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "sample.txt"), []byte("original fixture"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), []byte("before\n"), 0600))
	for _, args := range [][]string{{"init", "-q"}, {"add", "--all"}, {"-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "Fixture"}} {
		cmd := exec.Command("/usr/bin/git", args...)
		cmd.Dir = fixtureFolder
		cmd.Env = []string{"HOME=" + filepath.Dir(fixtureFolder), "GIT_CONFIG_NOSYSTEM=1", "PATH=/usr/bin:/bin"}
		check(t, cmd.Run())
	}
	server := fakeProvider(t, "workspaceWrite")
	defer server.Close()
	v := view{t, testWindow}
	v.identitySetup()
	v.wait("identity logo loaded", `document.querySelector("[data-test=identity-setup] img")?.naturalWidth>0`)
	v.capture("identity-setup")
	v.key("k", true)
	v.w.SetSize(660, 520)
	v.wait("identity options fit a narrow window", `(() => {
		const setup = document.querySelector("[data-test=identity-setup]")
		const buttons = ["choose-local","signin"].map(id => setup?.querySelector("[data-test="+id+"]"))
		return innerWidth<=680 && !document.querySelector(".command-palette") &&
			setup?.scrollWidth <= setup?.clientWidth+1 && buttons.every(button => {
				const box = button?.getBoundingClientRect()
				return box?.width>0 && box.left>=0 && box.right<=innerWidth+1 && box.top>=0 && box.bottom<=innerHeight+1
			})
	})()`)
	v.capture("identity-narrow")
	v.w.SetSize(1136, 764)
	v.wait("normal identity window", `innerWidth>1000`)
	v.chooseLocal()
	v.wait("desktop icon matches the loaded sidebar logo", `(() => {
		const mark = document.querySelector("aside img")
		return mark?.naturalWidth > 0 && mark.src === document.querySelector('link[rel="icon"]')?.href
	})()`)
	v.capture("home")
	v.key("k", true)
	v.wait("command palette shortcut", `document.activeElement.matches("dialog.command-palette[open] input") && document.querySelector(".palette-item[aria-selected=true]")`)
	v.inputKey(".command-palette input", "Escape")
	v.wait("palette closed", `!document.querySelector(".command-palette")`)
	v.click("[data-test=settings]")
	v.wait("models", `document.querySelector("input[name=model]")`)
	v.capture("settings")
	v.click("[data-panel=appearance]")
	v.wait("appearance", `document.querySelector(".line select")`)
	v.fill(".line select", "en")
	v.wait("English", `document.documentElement.lang==="en" && document.querySelector(".create").textContent.includes("New chat")`)
	v.fill(".line select", "zh-CN")
	v.wait("Chinese", `document.documentElement.lang==="zh-CN"`)
	v.click(".theme-cards button:last-child")
	v.wait("dark theme", `document.documentElement.dataset.theme==="dark"`)
	v.wait("equal theme cards aligned with the language picker", `(() => {
		const cards = [...document.querySelectorAll(".theme-cards button")];
		const group = document.querySelector(".theme-cards").getBoundingClientRect();
		const picker = document.querySelector(".line select").getBoundingClientRect();
		return group.left === picker.left && group.width === picker.width && cards.length === 3 &&
			cards.every(card => card.offsetWidth === cards[0].offsetWidth &&
				card.offsetHeight === cards[0].offsetHeight && card.scrollWidth <= card.clientWidth);
	})()`)
	v.click("dialog .modal-head button")
	v.w.SetSize(660, 530)
	v.wait("narrow layout", `innerWidth<=680&&!document.querySelector("dialog")`)
	v.capture("narrow")
	v.wait("dark controls use the current theme", `getComputedStyle(document.querySelector(".project")).color===getComputedStyle(document.querySelector("h1")).color && getComputedStyle(document.querySelector(".create")).backgroundColor===getComputedStyle(document.querySelector(".composer")).backgroundColor`)
	v.wait("no horizontal clipping", `[...document.querySelectorAll("main,aside,.compose-tools,.welcome")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.w.SetSize(1136, 764)
	v.wait("normal layout", `innerWidth>1000`)
	v.click("[data-test=project]")
	v.wait("project selected", `document.querySelector(".project span").textContent==="sample-project"`)
	v.click("[data-test=setup-tools]")
	v.wait("local tools from onboarding", `document.querySelector("[data-test=pi-tool] [role=switch]")?.disabled && !document.querySelector("[data-test=refresh-tools]").disabled && !document.querySelector(".custom-tools").open`)
	v.click("dialog .modal-head button")
	v.click("[data-test=model]")
	v.wait("new provider form", `document.querySelector("input[name=model]")`)
	v.fill("input[name=name]", "Local fixture")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", server.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("provider saved", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Local fixture")`)
	v.click("[data-test=permissions]")
	v.wait("work modes", `document.querySelectorAll("[role=menuitemradio]").length===3`)
	v.click(".work-mode-menu button[role=menuitemradio]:nth-child(3)")
	v.wait("write granted", `document.querySelector(".access-on")`)
	v.capture("access")
	v.capture("ready")
	send := func() {
		v.fill("textarea", "Synthetic test")
		v.click("[data-test=send]")
	}
	send()
	v.wait("file actions & streaming", `document.querySelector(".markdown")?.textContent.includes("sample complete")`)
	v.wait("both saved files", `document.querySelectorAll(".change").length===2`)
	b, err := os.ReadFile(filepath.Join(fixtureFolder, "sample.txt"))
	check(t, err)
	if string(b) != "edited fixture" {
		t.Error("file change missing")
	}
	v.capture("reply")
	v.click("[data-test=changes]")
	v.wait("Git changes", `document.querySelectorAll(".file-list button").length>=2 && document.querySelector("[data-test=git-summary]")`)
	v.click(".file-list button[title^='sample.txt']")
	v.wait("Git preview", `document.querySelector(".diff-content")?.textContent.includes("edited fixture")`)
	v.capture("changes")
	v.click("[data-test=compare-split]")
	v.wait("side-by-side diff", `document.querySelector(".split-cell.removed code")?.textContent==="original fixture" && document.querySelector(".split-cell.added code")?.textContent==="edited fixture"`)
	v.wait("end-of-file markers stay outside the paired source lines", `document.querySelectorAll(".split-row").length===1 && document.querySelectorAll(".split-row .split-cell em").length===2`)
	v.click("[data-test=compare-before]")
	v.wait("HEAD", `document.querySelector(".diff-content")?.textContent==="original fixture"`)
	v.click("[data-test=compare-after]")
	v.wait("working copy", `document.querySelector(".diff-content")?.textContent==="edited fixture"`)
	v.click("dialog .modal-head button")
	send()
	v.wait("partial stream", `document.querySelector(".streaming")?.textContent.includes("interrupted fixture")`)
	v.click("[data-test=stop]")
	v.wait("stop acknowledged", `document.querySelector(".stopped")`)
	send()
	v.wait("follow-up", `document.querySelectorAll(".markdown").length===2`)
	v.wait("completed turn controls", `!document.querySelector(".stop") && !document.querySelector(".create").disabled`)
	v.key("n", true)
	v.wait("new chat revoked access", `document.querySelector(".welcome")&&!document.querySelector(".access-on")&&document.querySelectorAll(".chat-row").length===2`)
	v.click(".chat-row:last-child .chat-link")
	v.wait("transcript restored in memory", `document.querySelectorAll(".pair").length===3&&!document.querySelector(".access-on")`)
	v.capture("history")
	v.fill("textarea", "Keep this draft")
	v.click(".chat-row[data-active=true] .chat-link")
	v.wait("same chat preserves draft", `!document.querySelector(".create").disabled && document.querySelector("textarea").value==="Keep this draft"`)
	v.key("n", true)
	v.wait("new chat clears draft", `document.querySelector(".welcome")&&document.querySelector("textarea").value===""`)

	// A read-only model gets only the separately approved browser capability.
	browser := fakeProvider(t, "browser")
	defer browser.Close()
	v.click("[data-test=settings]")
	v.click(".profile-list button")
	v.wait("new connection", `document.querySelector("input[name=name]").value===""`)
	v.fill("input[name=name]", "Browser fixture")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", browser.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("browser model", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Browser fixture")`)
	v.click("[data-test=permissions]")
	v.wait("permissions", `document.querySelector(".work-mode-menu")`)
	v.click(".work-mode-menu > button:last-child")
	v.wait("read only", `document.querySelector(".toggle")?.ariaChecked==="false"`)
	v.fill("form.domain input", "127.0.0.1")
	v.click("form.domain button")
	v.wait("browser grant", `document.querySelector(".host")?.textContent.includes("127.0.0.1")`)
	v.click("dialog .modal-head button")
	send()
	v.wait("browser response", `document.querySelector(".markdown")?.textContent.includes("sample complete") && document.querySelector(".step .succeeded")`)
	v.click("[data-test=permissions]")
	v.click(".work-mode-menu > button:last-child")
	v.click(".access-row .secondary")
	v.wait("browser revoked", `document.querySelector(".domain")&&!document.querySelector(".host")`)
	v.click("dialog .modal-head button")

	r, err := testRuntime()
	check(t, err)
	addACPIn(t, &r, filepath.Dir(fixtureFolder))
	v.click("[data-test=settings]")
	v.click("[data-panel=agent]")
	v.wait("no installed CLI", `document.querySelector("[data-test=codex-tool] [role=switch]")?.disabled && document.querySelector("[data-test=pi-tool] [role=switch]")?.disabled && !document.querySelector("[data-test=refresh-tools]").disabled && !document.querySelector(".custom-tools").open`)
	v.click(".custom-tools summary")
	v.click("[data-test=pick-acp]")
	v.wait("ACP picker", `document.querySelector("[data-test=acp-tool] strong")?.textContent==="test-agent"`)
	v.click("[data-test=use-acp]")
	v.wait("ACP active", `!document.querySelector("dialog")&&document.querySelector(".model")?.textContent.includes("test-agent")`)
	v.retryCancelledApproval()
	v.wait("ACP response", `document.querySelector(".markdown")?.textContent==="Hello ACP" && !document.body.textContent.includes("wrong session")`)
	v.capture("acp")
	v.workbench()
	v.installedTools()
	v.accountFlow()
	if os.Getenv("UI_SHOTS") == "1" {
		_ = os.Remove(".cache/shots/failure.png")
	}
}

func TestHotReload(t *testing.T) {
	root := os.Getenv("TEST_UI")
	if root == "" {
		t.Skip("bun run cli desktop dev --test")
	}
	parent, err := filepath.Abs(".cache")
	check(t, err)
	fixture := filepath.Dir(filepath.Dir(root))
	if filepath.Dir(fixture) != parent || !strings.HasPrefix(filepath.Base(fixture), "hmr-") ||
		root != filepath.Join(fixture, "apps", "desktop") || devPort == "" {
		t.Fatal("expected an isolated fixture")
	}
	v := view{t, testWindow}
	v.chooseLocal()
	v.wait("development shell", `document.querySelector("textarea")&&location.hostname==="127.0.0.1"`)
	v.fill("textarea", "Keep the draft")
	filename := filepath.Join(root, "src", "features", "workbench", "composer.tsx")
	source, err := os.ReadFile(filename)
	check(t, err)
	modified := strings.Replace(string(source), "<textarea", `<textarea data-hot="applied"`, 1)
	if modified == string(source) {
		t.Fatal("composer fixture has no textarea to refresh")
	}
	check(t, os.WriteFile(filename, []byte(modified), 0600))
	v.wait("React refresh retains draft", `document.querySelector("[data-hot=applied]")?.value==="Keep the draft"`)
}
