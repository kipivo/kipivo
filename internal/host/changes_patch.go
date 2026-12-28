package host

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type Proposal struct {
	Path   string `json:"path"`
	Status string `json:"status"`
}
type PatchRequest struct {
	Message  int    `json:"message"`
	Proposal int    `json:"proposal"`
	Text     string `json:"text"`
	Stamp    string `json:"stamp"`
	Locale   string `json:"locale"`
	Reject   bool   `json:"reject"`
}

const patchInstruction = "\n\nPropose edits only. Return a fenced diff block for each existing project text file, with one unified diff per block, --- a/path and +++ b/path headers, accurate @@ line numbers and context. Do not edit files directly. Do not create, rename or delete files."

var diffFence = regexp.MustCompile("(?ims)^```(?:diff|patch)[ \\t]*\\r?\\n(.*?)^```[ \\t]*\\r?$")
var hunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

type patchLine struct {
	op   byte
	text string
	noLF bool
}

type patchHunk struct {
	oldStart, oldLines int
	newStart, newLines int
	lines              []patchLine
}

type parsedPatch struct {
	name  string
	hunks []patchHunk
}

func parseHunkCount(s string) (int, error) {
	if s == "" {
		return 1, nil
	}
	return strconv.Atoi(s)
}

func parsePatch(text string) (*parsedPatch, error) {
	if len(text) > 128<<10 || strings.Contains(text, "GIT binary patch") || strings.ContainsRune(text, 0) || strings.Count(text, "\n") > 3500 {
		return nil, errPatch
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	if !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	name, body, err := patchHeader(text)
	if err != nil {
		return nil, err
	}
	rawLines := strings.Split(strings.TrimSuffix(body, "\n"), "\n")
	var hunks []patchHunk
	for i := 0; i < len(rawLines); {
		m := hunkHeader.FindStringSubmatch(rawLines[i])
		if m == nil {
			return nil, errPatch
		}
		oldStart, err1 := strconv.Atoi(m[1])
		oldLines, err2 := parseHunkCount(m[2])
		newStart, err3 := strconv.Atoi(m[3])
		newLines, err4 := parseHunkCount(m[4])
		if err1 != nil || err2 != nil || err3 != nil || err4 != nil ||
			oldStart < 0 || oldStart > 3501 || newStart < 0 || newStart > 3501 ||
			oldLines < 0 || oldLines > 3500 || newLines < 0 || newLines > 3500 {
			return nil, errPatch
		}
		i++
		var lines []patchLine
		seenOld, seenNew := 0, 0
		for i < len(rawLines) && !strings.HasPrefix(rawLines[i], "@@ ") {
			line := rawLines[i]
			if line == `\ No newline at end of file` {
				if len(lines) == 0 {
					return nil, errPatch
				}
				lines[len(lines)-1].noLF = true
				i++
				continue
			}
			if len(line) == 0 {
				return nil, errPatch
			}
			op := line[0]
			if op != ' ' && op != '-' && op != '+' {
				return nil, errPatch
			}
			if op == ' ' || op == '-' {
				seenOld++
			}
			if op == ' ' || op == '+' {
				seenNew++
			}
			lines = append(lines, patchLine{op: op, text: line[1:]})
			i++
		}
		if seenOld != oldLines || seenNew != newLines {
			return nil, errPatch
		}
		hunks = append(hunks, patchHunk{
			oldStart: oldStart, oldLines: oldLines,
			newStart: newStart, newLines: newLines,
			lines: lines,
		})
		if len(hunks) > 128 {
			return nil, errPatch
		}
	}
	if len(hunks) == 0 {
		return nil, errPatch
	}
	return &parsedPatch{name: name, hunks: hunks}, nil
}

func patchHeader(text string) (string, string, error) {
	if !strings.HasPrefix(text, "--- a/") && !strings.HasPrefix(text, "diff --git a/") {
		return "", "", errPatch
	}
	lines := strings.Split(text, "\n")
	idx := 0
	if strings.HasPrefix(lines[0], "diff --git ") {
		idx++
		if len(lines) > 1 && strings.HasPrefix(lines[1], "index ") {
			idx++
		}
	}
	if len(lines) <= idx+2 || !strings.HasPrefix(lines[idx], "--- a/") || !strings.HasPrefix(lines[idx+2], "@@ ") {
		return "", "", errPatch
	}
	name := strings.TrimPrefix(lines[idx], "--- a/")
	if !reviewable(name) || lines[idx+1] != "+++ b/"+name {
		return "", "", errPatch
	}
	if idx > 0 && lines[0] != "diff --git a/"+name+" b/"+name {
		return "", "", errPatch
	}
	return name, strings.Join(lines[idx+2:], "\n"), nil
}

func applyPatch(before []byte, p *parsedPatch) ([]byte, error) {
	src := strings.SplitAfter(string(before), "\n")
	if len(src) > 0 && src[len(src)-1] == "" {
		src = src[:len(src)-1]
	}
	var out bytes.Buffer
	pos := 0
	for _, h := range p.hunks {
		target := h.oldStart - 1
		if h.oldLines == 0 {
			target = h.oldStart
		}
		if target < pos || target > len(src) {
			return nil, errPatch
		}
		for pos < target {
			out.WriteString(src[pos])
			pos++
		}
		for _, pl := range h.lines {
			expected := pl.text
			if !pl.noLF {
				expected += "\n"
			}
			switch pl.op {
			case ' ':
				if pos >= len(src) || src[pos] != expected {
					return nil, errPatch
				}
				out.WriteString(src[pos])
				pos++
			case '-':
				if pos >= len(src) || src[pos] != expected {
					return nil, errPatch
				}
				pos++
			case '+':
				out.WriteString(expected)
			}
		}
	}
	for pos < len(src) {
		out.WriteString(src[pos])
		pos++
	}
	return out.Bytes(), nil
}

func proposals(answer string) ([]Proposal, []string) {
	var meta []Proposal
	var bodies []string
	for _, match := range diffFence.FindAllStringSubmatch(answer, 16) {
		f, err := parsePatch(match[1])
		if err != nil {
			continue
		}
		meta = append(meta, Proposal{Path: f.name, Status: "pending"})
		bodies = append(bodies, match[1])
	}
	return meta, bodies
}

// Old replies can still be encoded by MyGo. Copy only the updated slice
// headers and proposals. All text and immutable step lists remain shared.
func (c *conversation) setProposalStatus(req PatchRequest, status string) {
	messages := slices.Clone(c.messages)
	m := &messages[req.Message]
	m.Proposals = slices.Clone(m.Proposals)
	m.Proposals[req.Proposal].Status = status
	c.messages = messages
}

type patchReview struct {
	folder     identity
	path, text string
}

func (w *workspace) proposal(req PatchRequest) (patchReview, error) {
	if w.current == nil || req.Message < 0 || req.Message >= len(w.current.messages) || req.Proposal < 0 || !w.folder.valid() {
		return patchReview{}, errGone
	}
	msg := &w.current.messages[req.Message]
	if msg.Error != "" || req.Proposal >= len(msg.Proposals) {
		return patchReview{}, errPatch
	}
	p := msg.Proposals[req.Proposal]
	if p.Status != "pending" {
		return patchReview{}, errGone
	}
	_, bodies := proposals(msg.Answer)
	if req.Proposal >= len(bodies) {
		return patchReview{}, errPatch
	}
	text := req.Text
	if text == "" {
		text = bodies[req.Proposal]
	}
	return patchReview{folder: w.folder, path: p.Path, text: text}, nil
}

func (review patchReview) preview() (Comparison, error) {
	folder, name, patch := review.folder, review.path, review.text
	f, err := parsePatch(patch)
	if err != nil || f.name != name {
		return Comparison{}, errPatch
	}
	parent, err := openParent(folder, name)
	if err != nil {
		return Comparison{}, err
	}
	defer parent.Close()
	before, _, err := readLocal(parent, name)
	if err != nil {
		return Comparison{}, err
	}
	proposed, err := applyPatch(before, f)
	if err != nil || bytes.Equal(before, proposed) {
		return Comparison{}, errPatch
	}
	view, err := compare(name, before, proposed)
	if err != nil {
		return Comparison{}, err
	}
	view.Stamp = fingerprint([]byte(folder.key() + "\x00" + name + "\x00" + string(before) + "\x00" + patch))
	view.Patch = patch
	return view, nil
}

func (h *Host) Preview(rev int, req PatchRequest) (Comparison, error) {
	if err := h.lockRevision(rev); err != nil {
		return Comparison{}, err
	}
	defer h.mu.Unlock()
	review, err := h.space.proposal(req)
	if err != nil {
		return Comparison{}, err
	}
	return review.preview()
}

func replaceReviewed(folder identity, view Comparison, expected os.FileInfo) (fileGuard, error) {
	parent, err := openParent(folder, view.Path)
	if err != nil {
		return fileGuard{}, err
	}
	defer parent.Close()
	before, info, err := readLocal(parent, view.Path)
	if err != nil || string(before) != view.Before || expected != nil && (!os.SameFile(info, expected) || info.Mode() != expected.Mode()) {
		return fileGuard{}, errConflict
	}
	next, err := prepareReplacement(parent, view.Path, info, before, []byte(view.After))
	if err != nil {
		return fileGuard{}, err
	}
	defer next.discard(parent)
	if err := next.publish(folder, parent, view.Path); err != nil {
		return fileGuard{}, err
	}
	return next.after, nil
}

func sameParent(folder identity, path string, parent *os.Root) bool {
	current, err := openParent(folder, path)
	if err != nil {
		return false
	}
	defer current.Close()
	return sameDirectory(current, parent)
}

func sameDirectory(current, parent *os.Root) bool {
	a, err := current.Stat(".")
	b, other := parent.Stat(".")
	return err == nil && other == nil && os.SameFile(a, b)
}

func (h *Host) Decide(ctx context.Context, rev int, req PatchRequest) (State, error) {
	return h.change(rev, func() error {
		review, err := h.space.proposal(req)
		if err != nil {
			return err
		}
		status := "rejected"
		if !req.Reject {
			approved, err := review.apply(ctx, req, h.dialogs)
			if err != nil || !approved {
				return err
			}
			status = "applied"
		}
		h.space.current.setProposalStatus(req, status)
		h.remember()
		return nil
	})
}

func (review patchReview) apply(ctx context.Context, req PatchRequest, dialogs Dialogs) (bool, error) {
	view, err := review.preview()
	if err != nil || req.Stamp == "" || req.Stamp != view.Stamp {
		return false, errConflict
	}
	detail := fmt.Sprintf("%d → %d bytes", len(view.Before), len(view.After))
	if !dialogs.Confirm(ctx, "apply", req.Locale, filepath.Join(review.folder.path, review.path), detail) {
		return false, nil
	}
	if ctx.Err() != nil || !review.folder.valid() {
		return false, errGone
	}
	if _, err := replaceReviewed(review.folder, view, nil); err != nil {
		return false, err
	}
	return true, nil
}
