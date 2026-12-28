//! Bit-parallel LCS line counts and unified diff formatting.
//! Produces byte-identical output to Kipivo's Go `internal/diff` engine.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::hash::Hash;

pub const MAX_COUNT_LINES: usize = 1200;

/// Computes added and removed line counts from line IDs.
/// Returns `None` if either side exceeds `MAX_COUNT_LINES`.
pub fn count(left: &[u32], right: &[u32]) -> Option<(usize, usize)> {
    if left.len() > MAX_COUNT_LINES || right.len() > MAX_COUNT_LINES {
        return None;
    }
    let (_, left, right) = changed_span(left, right);
    if left.is_empty() || right.is_empty() || (left.len() == 1 && right.len() == 1) {
        return Some((right.len(), left.len()));
    }

    let max_id = left.iter().chain(right.iter()).copied().max().unwrap_or(0) as usize;

    let remapped;
    let (a, b) = if max_id > 2 * MAX_COUNT_LINES {
        remapped = index_lines(left, right);
        (remapped.0.as_slice(), remapped.1.as_slice())
    } else {
        (left, right)
    };

    let mut masks = vec![0u64; 2 * MAX_COUNT_LINES + 1];
    let mut matcher = LineMatcher {
        left: a,
        right: b,
        masks: &mut masks,
    };
    let (common, aligned) = matcher.aligned_matches();
    let common = if aligned {
        common
    } else {
        let mut borrow = vec![0u64; b.len()];
        matcher.lcs(&mut borrow, None)
    };
    Some((b.len() - common, a.len() - common))
}

/// Generates a unified diff with 3 lines of context between `before` and `after`.
pub fn unified(name: &str, before: &str, after: &str) -> String {
    if before == after {
        return String::new();
    }
    let old = diff_lines(before);
    let new = diff_lines(after);
    let edits = line_edits(&old, &new);

    let mut out = String::new();
    let _ = writeln!(out, "--- a/{name}");
    let _ = writeln!(out, "+++ b/{name}");

    const CONTEXT_LINES: usize = 3;
    let mut idx = 0;
    while idx < edits.len() {
        let mut n = 1;
        while idx + n < edits.len()
            && edits[idx + n].old_start - edits[idx + n - 1].old_end <= 2 * CONTEXT_LINES
        {
            n += 1;
        }
        let first = edits[idx];
        let last = edits[idx + n - 1];
        let leading = CONTEXT_LINES.min(first.old_start);
        let trailing = CONTEXT_LINES.min(old.len() - last.old_end);
        let mut start = first.old_start - leading;
        let end = last.old_end + trailing;

        out.push_str("@@ -");
        write_range(&mut out, start, end);
        out.push_str(" +");
        write_range(&mut out, first.new_start - leading, last.new_end + trailing);
        out.push_str(" @@\n");

        for edit in &edits[idx..idx + n] {
            write_prefixed(&mut out, ' ', &old[start..edit.old_start]);
            write_prefixed(&mut out, '-', &old[edit.old_start..edit.old_end]);
            write_prefixed(&mut out, '+', &new[edit.new_start..edit.new_end]);
            start = edit.old_end;
        }
        write_prefixed(&mut out, ' ', &old[start..end]);
        idx += n;
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LineEdit {
    old_start: usize,
    old_end: usize,
    new_start: usize,
    new_end: usize,
}

fn changed_span<'a, T: PartialEq>(left: &'a [T], right: &'a [T]) -> (usize, &'a [T], &'a [T]) {
    let mut start = 0;
    while start < left.len() && start < right.len() && left[start] == right[start] {
        start += 1;
    }
    let mut i = left.len();
    let mut j = right.len();
    while i > start && j > start && left[i - 1] == right[j - 1] {
        i -= 1;
        j -= 1;
    }
    (start, &left[start..i], &right[start..j])
}

fn index_lines<T: Eq + Hash>(left: &[T], right: &[T]) -> (Vec<u32>, Vec<u32>) {
    let mut ids: HashMap<&T, u32> = HashMap::with_capacity(right.len());
    let mut b = Vec::with_capacity(right.len());
    for line in right {
        let next = (ids.len() + 1) as u32;
        let id = *ids.entry(line).or_insert(next);
        b.push(id);
    }
    let mut a = Vec::with_capacity(left.len());
    for line in left {
        a.push(ids.get(line).copied().unwrap_or(0));
    }
    (a, b)
}

struct LineMatcher<'a> {
    left: &'a [u32],
    right: &'a [u32],
    masks: &'a mut [u64],
}

impl LineMatcher<'_> {
    fn aligned_matches(&mut self) -> (usize, bool) {
        if self.left.len() != self.right.len() {
            return (0, false);
        }
        let mut common = 0;
        for (i, &line) in self.left.iter().enumerate() {
            if line == self.right[i] {
                common += 1;
            } else {
                self.masks[line as usize] = 1;
            }
        }
        for (i, &line) in self.right.iter().enumerate() {
            if line != self.left[i] && self.masks[line as usize] != 0 {
                return (0, false);
            }
        }
        (common, true)
    }

    fn lcs(&mut self, borrow: &mut [u64], mut history: Option<&mut [u64]>) -> usize {
        let mut common = 0;
        let mut start = 0;
        let mut hist_offset = 0;
        while start < self.left.len() {
            let end = (start + 64).min(self.left.len());
            let block = &self.left[start..end];
            self.masks.fill(0);
            for (j, &line) in block.iter().enumerate() {
                self.masks[line as usize] |= 1u64 << j;
            }
            let mut ends: u64 = 0;
            for (i, &id) in self.right.iter().enumerate() {
                let matches = self.masks[id as usize];
                let (d1, b1) = ends.overflowing_sub(matches & !ends);
                let (d2, b2) = d1.overflowing_sub(borrow[i]);
                ends = d2 & (ends | matches);
                borrow[i] = u64::from(b1 || b2);
                if let Some(hist) = history.as_deref_mut() {
                    hist[hist_offset + i] = ends;
                }
            }
            common += ends.count_ones() as usize;
            hist_offset += self.right.len();
            start += 64;
        }
        common
    }

    fn backtrack(&mut self, start: usize) -> Vec<LineEdit> {
        let height = self.right.len();
        let blocks = self.left.len().div_ceil(64);
        let mut history = vec![0u64; blocks * height];
        let mut borrow = vec![0u64; height];
        self.lcs(&mut borrow, Some(&mut history));

        let mut edits = Vec::new();
        let mut i = self.left.len();
        let mut j = self.right.len();
        while i > 0 || j > 0 {
            let (end_old, end_new) = (i, j);
            while i > 0 && j > 0 && self.left[i - 1] != self.right[j - 1] {
                let col = i - 1;
                if history[(col / 64) * height + (j - 1)] & (1u64 << (col % 64)) == 0 {
                    i -= 1;
                } else {
                    j -= 1;
                }
            }
            if i == 0 || j == 0 {
                i = 0;
                j = 0;
            }
            edits.push(LineEdit {
                old_start: start + i,
                old_end: start + end_old,
                new_start: start + j,
                new_end: start + end_new,
            });
            while i > 0 && j > 0 && self.left[i - 1] == self.right[j - 1] {
                i -= 1;
                j -= 1;
            }
        }
        edits.reverse();
        edits
    }
}

fn line_edits(old: &[String], new: &[String]) -> Vec<LineEdit> {
    let (start, left, right) = changed_span(old, new);
    if left.is_empty() || right.is_empty() || (left.len() == 1 && right.len() == 1) {
        return vec![LineEdit {
            old_start: start,
            old_end: start + left.len(),
            new_start: start,
            new_end: start + right.len(),
        }];
    }
    let (a, b) = index_lines(left, right);
    let mut masks = vec![0u64; b.len() + 1];
    let mut matcher = LineMatcher {
        left: &a,
        right: &b,
        masks: &mut masks,
    };
    let (_, aligned) = matcher.aligned_matches();
    if !aligned {
        return matcher.backtrack(start);
    }
    let mut edits = Vec::new();
    let mut i = 0;
    while i < a.len() {
        let from = i;
        while i < a.len() && a[i] != b[i] {
            i += 1;
        }
        edits.push(LineEdit {
            old_start: start + from,
            old_end: start + i,
            new_start: start + from,
            new_end: start + i,
        });
        while i < a.len() && a[i] == b[i] {
            i += 1;
        }
    }
    edits
}

fn diff_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut lines: Vec<String> = text.split_inclusive('\n').map(String::from).collect();
    if let Some(last) = lines.last_mut()
        && !last.ends_with('\n')
    {
        last.push_str("\n\\ No newline at end of file\n");
    }
    lines
}

fn write_range(out: &mut String, mut start: usize, end: usize) {
    let n = end - start;
    if n != 0 {
        start += 1;
    }
    let _ = write!(out, "{start}");
    if n != 1 {
        let _ = write!(out, ",{n}");
    }
}

fn write_prefixed(out: &mut String, prefix: char, lines: &[String]) {
    for line in lines {
        out.push(prefix);
        out.push_str(line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_basic_and_shifted_edits() {
        assert_eq!(count(&[1, 2, 3], &[1, 2, 3]), Some((0, 0)));
        assert_eq!(count(&[1, 2, 3], &[1, 9, 3]), Some((1, 1)));
        assert_eq!(count(&[1, 2, 3, 4], &[2, 3, 4, 1]), Some((1, 1)));
        assert_eq!(count(&[], &[1, 2]), Some((2, 0)));
        assert_eq!(count(&[1, 2], &[]), Some((0, 2)));
        assert_eq!(count(&vec![1; MAX_COUNT_LINES + 1], &[1]), None);
    }

    #[test]
    fn counts_multi_block_lcs_beyond_64_lines() {
        let left: Vec<u32> = (1..=140).collect();
        let mut right = left.clone();
        right.remove(0);
        right.push(1);
        assert_eq!(count(&left, &right), Some((1, 1)));
    }

    #[test]
    fn formats_unified_diff_with_context_and_no_newline_marker() {
        assert_eq!(unified("a.txt", "same\n", "same\n"), "");
        let got = unified("note.txt", "a\nb\nc\n", "a\nB\nc\n");
        let want = "--- a/note.txt\n+++ b/note.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n";
        assert_eq!(got, want);

        let no_nl = unified("note.txt", "hello", "world");
        assert!(no_nl.contains("\\ No newline at end of file\n"));
    }

    #[test]
    fn splits_distant_hunks_and_merges_adjacent_ones() {
        let before = (1..=12).map(|i| format!("line {i}\n")).collect::<String>();
        let mut lines: Vec<String> = (1..=12).map(|i| format!("line {i}\n")).collect();
        lines[0] = "LINE 1\n".into();
        lines[11] = "LINE 12\n".into();
        let after = lines.concat();
        let got = unified("multi.txt", &before, &after);
        assert_eq!(got.matches("@@ ").count(), 2);
    }
}
