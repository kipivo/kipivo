package host

import (
	"math/bits"
	"slices"
	"strconv"
	"strings"
)

const maxDiffCountLines = 1200

type diffCounter func([]uint32, []uint32) (int, int)

func (fn diffCounter) Changes(left, right []uint32) (int, int, bool) {
	if fn == nil || left == nil || right == nil || len(left) > maxDiffCountLines || len(right) > maxDiffCountLines {
		return 0, 0, false
	}
	plus, minus := fn(left, right)
	if plus < 0 || minus < 0 || plus > len(right) || minus > len(left) {
		return 0, 0, false
	}
	return plus, minus, true
}

func diffCount(left, right []uint32) (int, int) {
	_, left, right = diffChangedSpan(left, right)
	if len(left) == 0 || len(right) == 0 || len(left) == 1 && len(right) == 1 {
		return len(right), len(left)
	}
	if max(slices.Max(left), slices.Max(right)) > 2*maxDiffCountLines {
		left, right = diffIndexLines(left, right)
	}
	var masks [2*maxDiffCountLines + 1]uint64
	matcher := diffLineMatcher{left, right, masks[:]}
	common, aligned := matcher.alignedMatches()
	if !aligned {
		var borrow [maxDiffCountLines]uint64
		common = matcher.lcs(borrow[:len(right)], nil)
	}
	return len(right) - common, len(left) - common
}

func diffChangedSpan[T comparable](left, right []T) (int, []T, []T) {
	start := 0
	for start < len(left) && start < len(right) && left[start] == right[start] {
		start++
	}
	i, j := len(left), len(right)
	for i > start && j > start && left[i-1] == right[j-1] {
		i--
		j--
	}
	return start, left[start:i], right[start:j]
}

func diffIndexLines[T comparable](left, right []T) ([]uint32, []uint32) {
	ids := make(map[T]uint32, len(right))
	a, b := make([]uint32, len(left)), make([]uint32, len(right))
	for i, line := range right {
		id := ids[line]
		if id == 0 {
			id = uint32(len(ids) + 1)
			ids[line] = id
		}
		b[i] = id
	}
	for i, line := range left {
		a[i] = ids[line]
	}
	return a, b
}

type diffLineMatcher struct {
	left, right []uint32
	masks       []uint64
}

func (m diffLineMatcher) alignedMatches() (int, bool) {
	if len(m.left) != len(m.right) {
		return 0, false
	}
	common := 0
	for i, line := range m.left {
		if line == m.right[i] {
			common++
		} else {
			m.masks[line] = 1
		}
	}
	for i, line := range m.right {
		if line != m.left[i] && m.masks[line] != 0 {
			return 0, false
		}
	}
	return common, true
}

func (m diffLineMatcher) lcs(borrow, history []uint64) int {
	common := 0
	for start := 0; start < len(m.left); start += 64 {
		block := m.left[start:min(start+64, len(m.left))]
		clear(m.masks)
		for j, line := range block {
			m.masks[line] |= 1 << j
		}
		var ends uint64
		for i, id := range m.right {
			matches := m.masks[id]
			diff, next := bits.Sub64(ends, matches&^ends, borrow[i])
			ends = diff & (ends | matches)
			borrow[i] = next
			if history != nil {
				history[i] = ends
			}
		}
		common += bits.OnesCount64(ends)
		if history != nil {
			history = history[len(m.right):]
		}
	}
	return common
}

type diffLineEdit struct{ oldStart, oldEnd, newStart, newEnd int }

func diffLineEdits(old, new []string) []diffLineEdit {
	start, left, right := diffChangedSpan(old, new)
	if len(left) == 0 || len(right) == 0 || len(left) == 1 && len(right) == 1 {
		return []diffLineEdit{{start, start + len(left), start, start + len(right)}}
	}
	a, b := diffIndexLines(left, right)
	matcher := diffLineMatcher{a, b, make([]uint64, len(b)+1)}
	if _, aligned := matcher.alignedMatches(); !aligned {
		return matcher.backtrack(start)
	}
	var edits []diffLineEdit
	for i := 0; i < len(a); {
		from := i
		for i < len(a) && a[i] != b[i] {
			i++
		}
		edits = append(edits, diffLineEdit{start + from, start + i, start + from, start + i})
		for i < len(a) && a[i] == b[i] {
			i++
		}
	}
	return edits
}

func (m diffLineMatcher) backtrack(start int) []diffLineEdit {
	height := len(m.right)
	history := make([]uint64, (len(m.left)+63)/64*height)
	m.lcs(make([]uint64, height), history)
	var edits []diffLineEdit
	i, j := len(m.left), len(m.right)
	for i > 0 || j > 0 {
		endOld, endNew := i, j
		for i > 0 && j > 0 && m.left[i-1] != m.right[j-1] {
			col := i - 1
			if history[col/64*height+j-1]&(1<<(col%64)) == 0 {
				i--
			} else {
				j--
			}
		}
		if i == 0 || j == 0 {
			i, j = 0, 0
		}
		edits = append(edits, diffLineEdit{start + i, start + endOld, start + j, start + endNew})
		for i > 0 && j > 0 && m.left[i-1] == m.right[j-1] {
			i--
			j--
		}
	}
	slices.Reverse(edits)
	return edits
}

func splitDiffLines(text string) []string {
	lines := strings.SplitAfter(text, "\n")
	if lines[len(lines)-1] == "" {
		return lines[:len(lines)-1]
	}
	lines[len(lines)-1] += "\n\\ No newline at end of file\n"
	return lines
}

func writeUnifiedRange(out *strings.Builder, start, end int) {
	n := end - start
	if n != 0 {
		start++
	}
	var buf [32]byte
	text := strconv.AppendInt(buf[:0], int64(start), 10)
	if n != 1 {
		text = strconv.AppendInt(append(text, ','), int64(n), 10)
	}
	out.Write(text)
}

func diffUnified(name, before, after string) string {
	if before == after {
		return ""
	}
	old, new := splitDiffLines(before), splitDiffLines(after)
	edits := diffLineEdits(old, new)
	var out strings.Builder
	out.WriteString("--- a/" + name + "\n+++ b/" + name + "\n")
	write := func(prefix byte, lines []string) {
		for _, line := range lines {
			out.WriteByte(prefix)
			out.WriteString(line)
		}
	}
	const contextLines = 3
	for len(edits) > 0 {
		n := 1
		for n < len(edits) && edits[n].oldStart-edits[n-1].oldEnd <= 2*contextLines {
			n++
		}
		first, last := edits[0], edits[n-1]
		leading := min(contextLines, first.oldStart)
		trailing := min(contextLines, len(old)-last.oldEnd)
		start, end := first.oldStart-leading, last.oldEnd+trailing
		out.WriteString("@@ -")
		writeUnifiedRange(&out, start, end)
		out.WriteString(" +")
		writeUnifiedRange(&out, first.newStart-leading, last.newEnd+trailing)
		out.WriteString(" @@\n")
		for _, edit := range edits[:n] {
			write(' ', old[start:edit.oldStart])
			write('-', old[edit.oldStart:edit.oldEnd])
			write('+', new[edit.newStart:edit.newEnd])
			start = edit.oldEnd
		}
		write(' ', old[start:end])
		edits = edits[n:]
	}
	return out.String()
}
