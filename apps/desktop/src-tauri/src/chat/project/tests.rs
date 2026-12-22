use super::*;

#[test]
fn relative_names_only() {
    for name in [
        ".env",
        "../secret",
        "/etc/hosts",
        "ssh/id_ed25519",
        "foo.key",
        "cert.pem",
        "data.sqlite",
        "secrets.json",
        "config/credentials.yaml",
        "auth.json",
        "credentials",
        "test/.git/config",
        "C:/Windows",
    ] {
        assert!(!valid_path(name), "expected blocked: {name}");
    }
    for allowed in [
        "src/demo.ts",
        "packages/auth/src/server.ts",
        "src/auth.ts",
        "src/tokens.css",
        "src/token.rs",
        "src/credentials/index.ts",
        "packages/secrets/index.ts",
    ] {
        assert!(valid_path(allowed), "expected allowed: {allowed}");
    }
}

fn root() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::write(root.join("example.txt"), "before\n").unwrap();
    (dir, root)
}

const EDIT: &str = "--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n";

#[test]
fn reviewing_is_read_only_and_an_edit_has_no_authority_over_a_newer_version() {
    let (_dir, root) = root();
    let path = root.join("example.txt");
    let edit = Proposal::prepare(&root, 1, EDIT).unwrap();
    let revision = edit.revision.clone();
    assert!(
        !Proposal::prepare(&root, 2, EDIT)
            .unwrap()
            .matches(&revision)
    );
    assert!(
        !Proposal::prepare(&root, 1, &EDIT.replace("after", "other"))
            .unwrap()
            .matches(&revision)
    );
    let Inspection::Preview {
        path: label, text, ..
    } = Proposal::prepare(&root, 1, EDIT)
        .unwrap()
        .preview()
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(label, "example.txt");
    assert!(text.contains("+after"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "before\n");
    fs::write(&path, "unrelated work\n").unwrap();
    assert_eq!(edit.commit(), Err(ChatError::AccessRequired));
    assert_eq!(fs::read_to_string(&path).unwrap(), "unrelated work\n");
    fs::write(&path, "before\n").unwrap();
    Proposal::prepare(&root, 3, EDIT).unwrap().commit().unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), "after\n");
    assert!(Proposal::prepare(&root, 3, EDIT).is_err());
}

#[test]
fn file_selection_and_review_skip_hidden_and_linked_files() {
    let (_dir, root) = root();
    fs::write(root.join(".env"), "before\n").unwrap();
    fs::create_dir_all(root.join("node_modules")).unwrap();
    fs::write(root.join("node_modules/demo.js"), "before\n").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("example.txt"), root.join("link")).unwrap();
    let Inspection::Files { paths, truncated } = inspect(&root, 0, Inspect::Files).unwrap() else {
        panic!()
    };
    assert_eq!(paths, vec!["example.txt"]);
    assert!(!truncated);
    for file in [".env", "link", "../example.txt", "node_modules/demo.js"] {
        assert!(Proposal::prepare(&root, 0, &EDIT.replace("example.txt", file)).is_err())
    }
    assert!(Proposal::prepare(&root, 0, &EDIT.replace("b/example.txt", "b/new.txt")).is_err());
    assert!(Proposal::prepare(&root, 0, &format!("{EDIT}{EDIT}")).is_err());
}

#[test]
fn worktree_inspection_reports_real_line_counts_and_untracked_files() {
    let (_dir, root) = root();
    let repo = Repository::init(&root).unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(Path::new("example.txt")).unwrap();
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let who = git2::Signature::now("Test", "test@example.test").unwrap();
    repo.commit(Some("HEAD"), &who, &who, "initial", &tree, &[])
        .unwrap();
    fs::write(root.join("example.txt"), "after\nmore\n").unwrap();
    fs::write(root.join("new.txt"), "untracked\n").unwrap();
    fs::write(root.join(".env"), "private\n").unwrap();
    let Inspection::Changes {
        files, truncated, ..
    } = git(&root, None).unwrap()
    else {
        panic!()
    };
    assert_eq!(files.len(), 2);
    assert!(truncated);
    assert_eq!(files[0].added, Some(2));
    assert_eq!(files[0].removed, Some(1));
    assert_eq!(files[1].status, "added");
    let Inspection::Diff {
        text,
        before,
        after,
        ..
    } = git(&root, Some("example.txt")).unwrap()
    else {
        panic!()
    };
    assert!(text.contains("+after") && text.contains("-before"));
    assert_eq!(before.as_deref(), Some("before\n"));
    assert_eq!(after.as_deref(), Some("after\nmore\n"));
    assert!(git(&root, Some(".env")).is_err());
    assert!(git(&root, Some("../example.txt")).is_err());
}

#[cfg(unix)]
#[test]
fn replacement_and_parent_symlinks_invalidate_even_a_same_content_review() {
    let (_dir, root) = root();
    let (_outside, outside) = self::root();
    let sub = root.join("src");
    fs::create_dir(&sub).unwrap();
    let file = sub.join("example.txt");
    fs::write(&file, "before\n").unwrap();
    let edit = EDIT.replace("example.txt", "src/example.txt");
    let original = Proposal::prepare(&root, 0, &edit).unwrap();
    fs::rename(&file, sub.join("backup")).unwrap();
    fs::write(&file, "before\n").unwrap();
    assert_eq!(original.commit(), Err(ChatError::AccessRequired));
    let stale = Proposal::prepare(&root, 0, &edit).unwrap();
    fs::rename(&sub, root.join("previous")).unwrap();
    std::os::unix::fs::symlink(&outside, &sub).unwrap();
    assert!(stale.commit().is_err());
    assert_eq!(
        fs::read_to_string(outside.join("example.txt")).unwrap(),
        "before\n"
    );
}
