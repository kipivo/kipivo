use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use git2::{Repository, Signature};

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kipivo-git-{name}-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let fixture = Self(dir);
        Repository::init(fixture.root()).unwrap();
        fixture
    }

    fn root(&self) -> PathBuf {
        self.0.join("project with spaces")
    }

    fn write(&self, name: &str, contents: impl AsRef<[u8]>) {
        let path = self.root().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn commit(&self, names: &[&str]) {
        let repo = Repository::open(self.root()).unwrap();
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        let mut index = repo.index().unwrap();
        for name in names {
            if self.root().join(name).exists() {
                index.add_path(Path::new(name)).unwrap();
            } else {
                index.remove_path(Path::new(name)).unwrap();
            }
        }
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let author = Signature::now("Example", "test@example.invalid").unwrap();
        let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
        let parents = parent.as_ref().map_or_else(Vec::new, |commit| vec![commit]);
        repo.commit(Some("HEAD"), &author, &author, "fixture", &tree, &parents)
            .unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(root: &Path, name: Option<&str>) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_kipivo-core"));
    cmd.env_clear()
        .arg(if name.is_some() {
            "git-inspect"
        } else {
            "git-status"
        })
        .arg("--root")
        .arg(root)
        .args(name);
    cmd.output().unwrap()
}

#[test]
fn batch_inspection_is_exact_bounded_and_all_or_nothing() {
    let f = Fixture::new("inspection-batch");
    f.write("nested/测试.txt", "previous\n");
    f.write("removed.txt", "removed\n");
    f.write("unchanged.txt", "same\n");
    f.write("bad.bin", b"\0binary");
    f.commit(&["nested/测试.txt", "removed.txt", "unchanged.txt", "bad.bin"]);
    f.write("nested/测试.txt", "replacement\n");
    f.write("new.txt", "new\n");
    f.write("bad.bin", "new");
    fs::remove_file(f.root().join("removed.txt")).unwrap();
    let batch = |names: &[u8]| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
            .env_clear()
            .args(["git-inspect-batch", "--root"])
            .arg(f.root())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(names).unwrap();
        child.wait_with_output().unwrap()
    };
    let valid = ["removed.txt", "new.txt", "nested/测试.txt"];
    let mut expected = Vec::new();
    for name in valid {
        expected.extend(name.as_bytes());
        expected.push(0);
        expected.extend(success(&f.root(), Some(name)));
        expected.push(0);
    }
    let output = batch(format!("{}\0", valid.join("\0")).as_bytes());
    assert!(output.status.success());
    assert_eq!(output.stdout, expected);
    for names in [
        "",
        "new.txt",
        "new.txt\0\0",
        "new.txt\0new.txt\0",
        "new.txt\0.env\0",
        "new.txt\0bad.bin\0",
        "new.txt\0unchanged.txt\0",
        "../new.txt\0",
        "nested/*.txt\0",
    ] {
        let out = batch(names.as_bytes());
        assert!(!out.status.success() && out.stdout.is_empty());
    }
    let mut all = String::new();
    for i in 0..13 {
        let name = format!("file{i}");
        f.write(&name, "extra");
        all.push_str(&name);
        all.push('\0');
        if i == 11 {
            assert!(batch(all.as_bytes()).status.success());
        }
    }
    assert!(!batch(all.as_bytes()).status.success());
}

#[test]
fn stdio_reads_refresh_state_and_never_accept_an_execution_request() {
    let fixture = Fixture::new("reader");
    let mut child = Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
        .env_clear()
        .args(["read-stdio", "--root"])
        .arg(fixture.root())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut output = child.stdout.take().unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut call = |query: &str| -> Option<Vec<u8>> {
        input
            .write_all(&(query.len() as u32).to_be_bytes())
            .unwrap();
        input.write_all(query.as_bytes()).unwrap();
        let mut n = [0; 4];
        output.read_exact(&mut n).unwrap();
        let len = u32::from_be_bytes(n);
        if len == u32::MAX {
            return None;
        }
        assert!(len <= 1 << 20);
        let mut reply = vec![0; len as usize];
        output.read_exact(&mut reply).unwrap();
        Some(reply)
    };
    assert_eq!(call("git-status\0"), Some(vec![]));
    for msg in [
        "exec\0",
        "git-task\0",
        "git-inspect\0demo.ts",
        "git-inspect-batch\0demo.ts",
        "git-task\0--review",
        "map\0../",
        "map\0--root",
        "outline\0.env",
        "git-log\0\0",
        "git-commit\0evil",
        "find_symbol\0{\"query\":\"foo\",\"exec\":\"run\"}",
        "find_references\0{\"query\":\"foo\",\"path\":\"../outside.js\"}",
        "batch_lookup\0{\"queries\":[]}",
        "batch_lookup\0{\"queries\":[{\"op\":\"find_symbol\",\"query\":\"foo\"},{\"op\":\"exec\",\"query\":\"example\"}]}",
        "batch_lookup\0{\"queries\":[{\"op\":\"find_symbol\",\"query\":\"foo\",\"scope\":\"visible\"}]}",
        "project_context\0{\"query\":\"foo\",\"budget\":999999}",
        "search\0{\"query\":\"foo\",\"mode\":\"literal\",\"scope\":\"system\"}",
        "git-view",
    ] {
        assert!(call(msg).is_none());
    }
    fixture.write("demo.ts", "export function example() {}");
    let find = "find_definition\0{\"query\":\"example\"}";
    let page: serde_json::Value = serde_json::from_slice(&call(find).unwrap()).unwrap();
    assert_eq!(page["hits"][0]["path"], "demo.ts");
    assert_eq!(page["hits"][0]["line"], 1);
    assert!(!page.to_string().contains("export function"));
    let batch = "batch_lookup\0{\"queries\":[{\"op\":\"find_callers\",\"query\":\"example\"},{\"op\":\"find_definition\",\"query\":\"example\"}]}";
    let pages: serde_json::Value = serde_json::from_slice(&call(batch).unwrap()).unwrap();
    assert_eq!(pages[0]["page"]["hits"], serde_json::json!([]));
    assert_eq!(pages[1]["position"], 2);
    assert_eq!(pages[1]["page"], page);
    assert!(!pages.to_string().contains("export function"));
    assert!(
        call("batch_lookup\0{\"queries\":[{\"op\":\"git-inspect\",\"query\":\"demo.ts\"}]}")
            .is_none()
    );
    let next: serde_json::Value = serde_json::from_slice(&call(find).unwrap()).unwrap();
    assert_eq!(next, page);
    assert_eq!(
        call("git-status\0").unwrap(),
        run(&fixture.root(), None).stdout
    );
    // No terms match. Only the current Git page can supply this ranking hint.
    let context = "project_context\0{\"query\":\"unrelated\",\"budget\":1024}";
    let page: serde_json::Value = serde_json::from_slice(&call(context).unwrap()).unwrap();
    assert_eq!(page["hits"][0]["path"], "demo.ts");
    assert_eq!(page["hits"][0]["kind"], "changed");
    assert!(
        String::from_utf8(call("outline\0demo.ts").unwrap())
            .unwrap()
            .contains("example")
    );
    fixture.write("demo.ts", "export function updated() {}");
    let page: serde_json::Value = serde_json::from_slice(&call(find).unwrap()).unwrap();
    assert_eq!(page["hits"], serde_json::json!([]));
    assert!(
        String::from_utf8(call("outline\0demo.ts").unwrap())
            .unwrap()
            .contains("updated")
    );
    fixture.commit(&["demo.ts"]);
    assert_eq!(call("git-status\0"), Some(vec![]));
    let page: serde_json::Value = serde_json::from_slice(&call(context).unwrap()).unwrap();
    assert_eq!(page["hits"], serde_json::json!([]));
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn view_matches_summary_and_status_without_disclosing_contents() {
    let fixture = Fixture::new("view");
    let read = |op: &str| {
        let output = Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
            .env_clear()
            .arg(op)
            .arg("--root")
            .arg(fixture.root())
            .output()
            .unwrap();
        assert!(output.status.success());
        output.stdout
    };
    for committed in [false, true] {
        if committed {
            fixture.write("example.txt", "baseline");
            fixture.commit(&["example.txt"]);
        }
        fixture.write("example.txt", "private");
        fixture.write(".env", "secret");
        let bytes = read("git-view");
        assert_eq!(bytes, [read("git-summary"), read("git-status")].concat());
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("example.txt"));
        assert!(!text.contains(".env") && !text.contains("private") && !text.contains("secret"));
    }
}

fn run_log(root: &Path) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_kipivo-core"));
    cmd.env_clear().arg("git-log").arg("--root").arg(root);
    cmd.output().unwrap()
}

fn run_commit(root: &Path, id: &str) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_kipivo-core"));
    cmd.env_clear()
        .arg("git-commit")
        .arg("--root")
        .arg(root)
        .arg(id);
    cmd.output().unwrap()
}

fn success(root: &Path, name: Option<&str>) -> Vec<u8> {
    let output = run(root, name);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    output.stdout
}

fn rejected(root: &Path, name: Option<&str>) {
    let output = run(root, name);
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(!String::from_utf8_lossy(&output.stderr).contains("fixture contents"));
}

#[test]
fn reads_head_and_filters_untracked_files_without_a_git_executable() {
    let f = Fixture::new("status");
    let root = f.root();
    f.write("src/[1] 测试.txt", "fixture contents\r\n");
    f.write("old", "gone");
    f.write("clean", "same");
    f.write("target/tracked", "generated");
    f.write(".gitignore", "ignored\n");
    f.commit(&[
        "src/[1] 测试.txt",
        "old",
        "clean",
        "target/tracked",
        ".gitignore",
    ]);
    assert!(success(&root, None).is_empty());
    fs::remove_file(root.join("old")).unwrap();
    f.write("src/[1] 测试.txt", "new");
    f.write("-new", "worktree");
    for name in [
        "ignored",
        "secrets/id_rsa",
        ".env.test",
        "key.PEM",
        "key.Key",
        "vendor/src",
        "target/tracked",
        "dist/data",
        "nested/.cache/data",
        "node_modules/pkg/file",
    ] {
        f.write(name, "fixture contents");
        rejected(&root, Some(name));
    }
    assert_eq!(
        success(&root, None),
        " D old\0 M src/[1] 测试.txt\0?? -new\0".as_bytes()
    );
    assert_eq!(
        success(&root, Some("src/[1] 测试.txt")),
        b"worktree\0fixture contents\r\n"
    );
    assert_eq!(success(&root, Some("-new")), b"worktree\0");
    assert_eq!(success(&root, Some("old")), b"deleted\0gone");
    assert_eq!(fs::read(root.join(".gitignore")).unwrap(), b"ignored\n");
    for name in [
        "clean",
        "src/*",
        "../old",
        "src//old",
        "src/./old",
        ".git/config",
        "HEAD:clean",
        "",
    ] {
        rejected(&root, Some(name));
    }
}

#[test]
fn reads_bounded_commit_history_without_running_git() {
    let f = Fixture::new("log");
    f.write("entry", "one");
    f.commit(&["entry"]);
    f.write("entry", "two");
    f.commit(&["entry"]);
    let output = run_log(&f.root());
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let text = String::from_utf8(output.stdout).unwrap();
    let rows: Vec<_> = text.lines().collect();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let fields: Vec<_> = row.split('\t').collect();
        assert_eq!(fields.len(), 4);
        assert!(fields[1].parse::<i64>().unwrap() > 0);
        assert_eq!(fields[2], "Example");
        assert_eq!(fields[3], "fixture");
        assert_eq!(fields[0].len(), 12);
    }
}

#[test]
fn reads_changed_paths_for_a_selected_commit() {
    let f = Fixture::new("commit-detail");
    f.write("kept", "one");
    f.write("removed", "gone");
    f.commit(&["kept", "removed"]);
    let first = String::from_utf8(run_log(&f.root()).stdout).unwrap();
    let first_id = first.lines().next().unwrap().split('\t').next().unwrap();
    f.write("kept", "two");
    fs::remove_file(f.root().join("removed")).unwrap();
    f.write("added", "new");
    f.commit(&["kept", "removed", "added"]);
    let output = run_log(&f.root());
    let current_id = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .split('\t')
        .next()
        .unwrap()
        .to_owned();
    let detail = run_commit(&f.root(), &current_id);
    assert!(detail.status.success());
    let text = String::from_utf8(detail.stdout).unwrap();
    assert!(text.starts_with("C\t"));
    assert!(text.contains("F\tM\tkept\n"));
    assert!(text.contains("F\tD\tremoved\n"));
    assert!(text.contains("F\tA\tadded\n"));
    assert!(!run_commit(&f.root(), first_id).stdout.is_empty());
    assert!(!run_commit(&f.root(), "000000000000").status.success());
}

#[test]
fn bounds_head_before_writing_any_output() {
    let f = Fixture::new("limits");
    f.write("nul-byte", b"x\0y");
    f.write("invalid", [0xff]);
    f.write("too-many", "\n".repeat(3501));
    f.write("too-large", vec![b'x'; 256 * 1024 + 1]);
    f.write("limit", vec![b'x'; 256 * 1024]);
    let files = ["nul-byte", "invalid", "too-many", "too-large", "limit"];
    f.commit(&files);
    for name in files {
        f.write(name, "new");
        if name == "limit" {
            assert_eq!(
                success(&f.root(), Some(name)).len(),
                b"worktree\0".len() + 256 * 1024
            );
        } else {
            rejected(&f.root(), Some(name));
        }
    }
}

#[test]
fn task_checks_pin_the_source_and_include_ignored_changes_without_writing() {
    let f = Fixture::new("task");
    let id = "0123456789abcdef0123456789abcdef";
    let linked = f.0.join(id);
    let check = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
            .env_clear()
            .args(["git-task", "--root"])
            .arg(f.root())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(!check(&[]).status.success());
    f.write("sample.txt", "sample");
    f.write(".gitignore", "ignored/\n");
    f.commit(&["sample.txt", ".gitignore"]);
    let repo = Repository::open(f.root()).unwrap();
    let commit = repo.head().unwrap().peel_to_commit().unwrap();
    let oid = commit.id().to_string();
    assert_eq!(check(&[]).stdout, oid.as_bytes());
    assert_eq!(check(&["--base", &oid]).stdout, oid.as_bytes());
    for invalid in [
        "HEAD",
        "HEAD~1",
        &oid[..12],
        &"0".repeat(40),
        &commit.tree_id().to_string(),
    ] {
        assert!(!check(&["--base", invalid]).status.success());
    }
    repo.set_head("refs/heads/not-yet-born").unwrap();
    assert!(!check(&[]).status.success());
    assert_eq!(check(&["--base", &oid]).stdout, oid.as_bytes());
    repo.set_head_detached(commit.id()).unwrap();
    let branch = repo
        .branch("kipivo/task/0123456789abcdef", &commit, false)
        .unwrap();
    let mut opts = git2::WorktreeAddOptions::new();
    opts.reference(Some(branch.get()));
    repo.worktree(id, &linked, Some(&opts)).unwrap();
    let path = linked.to_str().unwrap();
    let index = repo.path().join("worktrees").join(id).join("index");
    let original = fs::read(&index).unwrap();
    assert_eq!(check(&[path, id, "--clean"]).stdout, oid.as_bytes());
    assert!(!check(&[path, "../wrong"]).status.success());
    assert!(!check(&[path, id, "--force"]).status.success());
    assert!(!check(&[f.root().to_str().unwrap(), id]).status.success());
    fs::create_dir(linked.join("ignored")).unwrap();
    fs::write(linked.join("ignored/data"), b"preserve").unwrap();
    fs::write(linked.join("ignored/other"), b"not a task output").unwrap();
    let outputs = |names: &[u8]| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
            .env_clear()
            .args(["git-task", "--root"])
            .arg(f.root())
            .args([path, id, "--review"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(names).unwrap();
        child.wait_with_output().unwrap()
    };
    let result = outputs(b"sample.txt\0missing.txt\0ignored/data\0");
    assert!(result.status.success());
    assert_eq!(&result.stdout[..4], &1u32.to_be_bytes());
    let mut expected = Command::new(env!("CARGO_BIN_EXE_kipivo-core"))
        .env_clear()
        .args(["git-view", "--root", path])
        .output()
        .unwrap()
        .stdout;
    expected.extend(b"?? ignored/data\0");
    assert_eq!(&result.stdout[4..], expected);
    fs::write(linked.join("visible"), b"task output").unwrap();
    let mixed = outputs(b"visible\0ignored/data\0missing.txt\0visible\0");
    assert!(mixed.status.success());
    assert_eq!(&mixed.stdout[..4], &1u32.to_be_bytes());
    assert!(mixed.stdout.ends_with(b"?? ignored/data\0?? visible\0"));
    fs::remove_file(linked.join("visible")).unwrap();
    for invalid in [
        b".env\0".as_slice(),
        b"../secret\0",
        b"ignored/data",
        b"ignored/data\0\0",
    ] {
        assert!(!outputs(invalid).status.success());
    }
    assert!(!outputs(&b"ignored/data\0".repeat(129)).status.success());
    assert_eq!(check(&[path, id]).stdout, oid.as_bytes());
    assert_eq!(check(&[path, id, "--clean"]).stdout, b"dirty");
    assert_eq!(fs::read(index).unwrap(), original);
    Repository::open(&linked)
        .unwrap()
        .set_head_detached(commit.id())
        .unwrap();
    assert!(!check(&[path, id]).status.success());
    repo.config()
        .unwrap()
        .set_str("filter.fixture.smudge", "fixture")
        .unwrap();
    assert!(!check(&["--base", &oid]).status.success());
    assert!(!check(&[]).status.success());
    assert!(run(&f.root(), None).status.success());
}

#[test]
fn only_the_selected_worktree_is_eligible() {
    let f = Fixture::new("roots");
    f.write("src/data", "original");
    f.commit(&["src/data"]);
    rejected(&f.root().join("src"), None);
    let repo = Repository::open(f.root()).unwrap();
    let linked = f.0.join("linked");
    repo.worktree("review", &linked, None).unwrap();
    fs::write(linked.join("src/data"), "changed").unwrap();
    assert_eq!(success(&linked, None), b" M src/data\0");
    assert_eq!(success(&linked, Some("src/data")), b"worktree\0original");
    let redirected = f.0.join("redirected");
    fs::create_dir(&redirected).unwrap();
    fs::copy(linked.join(".git"), redirected.join(".git")).unwrap();
    rejected(&redirected, None);
    fs::write(
        redirected.join(".git"),
        format!("gitdir: {}\n", repo.path().display()),
    )
    .unwrap();
    rejected(&redirected, None);
    let bare = f.0.join("bare");
    Repository::init_bare(&bare).unwrap();
    rejected(&bare, None);
}

#[cfg(unix)]
#[test]
fn rejects_linked_files_and_metadata() {
    use std::os::unix::fs::symlink;

    let f = Fixture::new("links");
    let root = f.root();
    symlink(f.0.join("outside"), root.join("link")).unwrap();
    assert!(success(&root, None).is_empty());
    rejected(&root, Some("link"));
    fs::rename(root.join(".git"), f.0.join("metadata")).unwrap();
    symlink(f.0.join("metadata"), root.join(".git")).unwrap();
    rejected(&root, None);
}

#[test]
fn large_nested_worktrees_merge_changes_across_directories() {
    use git2::{IndexEntryExtendedFlag, IndexEntryFlag};

    let f = Fixture::new("wide");
    let root = f.root();
    let tracked = [
        "src/a/file",
        "src/b/deleted",
        "src/k/staged",
        "src/m/file",
        "src/z/file",
    ];
    for path in tracked {
        f.write(path, "original");
    }
    f.commit(&tracked);

    // Build a large, sparse index without writing thousands of test files.
    let repo = Repository::open(&root).unwrap();
    let mut index = repo.index().unwrap();
    let mut entry = index.get_path(Path::new("src/a/file"), 0).unwrap();
    entry.flags |= IndexEntryFlag::EXTENDED.bits();
    entry.flags_extended = IndexEntryExtendedFlag::SKIP_WORKTREE.bits();
    for dir in ["a", "m", "z"] {
        for i in 0..2500 {
            entry.path = format!("src/{dir}/sparse/file-{i:04}.txt").into_bytes();
            index.add(&entry).unwrap();
        }
    }
    let parent = repo.head().unwrap().peel_to_commit().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let author = Signature::now("Example", "test@example.invalid").unwrap();
    repo.commit(Some("HEAD"), &author, &author, "sparse", &tree, &[&parent])
        .unwrap();

    fs::remove_dir_all(root.join("src/b")).unwrap();
    fs::remove_dir_all(root.join("src/k")).unwrap();
    index.remove_path(Path::new("src/k/staged")).unwrap();
    f.write("src/t/index-only", "added");
    index.add_path(Path::new("src/t/index-only")).unwrap();
    fs::remove_dir_all(root.join("src/t")).unwrap();
    index.write().unwrap();
    let original = fs::read(root.join(".git/index")).unwrap();
    for dir in ["a", "m", "z"] {
        f.write(&format!("src/{dir}/file"), "updated");
        f.write(&format!("src/{dir}/new"), "new");
    }
    f.write("q/new", "new");
    f.write("src/m/node_modules/ignored", "ignored");
    let expected = b" M src/a/file\0 D src/b/deleted\0D  src/k/staged\0 M src/m/file\0AD src/t/index-only\0 M src/z/file\0?? q/new\0?? src/a/new\0?? src/m/new\0?? src/z/new\0";
    assert_eq!(success(&root, None), expected);
    rejected(&root, Some("src/a/sparse/file-0001.txt"));
    for i in 0..301 {
        f.write(&format!("src/m/page-{i:03}"), "page");
    }
    let page = success(&root, None);
    assert!(page.starts_with(&expected[..expected.len() - b"?? src/z/new\0".len()]));
    assert!(page.ends_with(b"?? src/m/page-290\0\0"));
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), original);
}

#[test]
fn conflict_codes_follow_the_occupied_index_stages() {
    let f = Fixture::new("conflicts");
    f.write("base", "original");
    f.commit(&["base"]);
    let repo = Repository::open(f.root()).unwrap();
    let mut index = repo.index().unwrap();
    let mut entry = index.get_path(Path::new("base"), 0).unwrap();
    // Bits 12 and 13 encode the ancestor, ours and theirs stages.
    for (name, stages) in [
        ("one", &[1][..]),
        ("two", &[2]),
        ("three", &[3]),
        ("four", &[1, 2]),
        ("five", &[1, 3]),
        ("six", &[2, 3]),
        ("seven", &[1, 2, 3]),
    ] {
        entry.path = name.as_bytes().to_vec();
        for stage in stages {
            entry.flags = stage << 12;
            index.add(&entry).unwrap();
        }
        f.write(name, "conflict");
    }
    index.write().unwrap();
    assert_eq!(
        success(&f.root(), None),
        b"DU five\0UD four\0DD one\0UU seven\0AA six\0UA three\0AU two\0"
    );
}
