use std::collections::HashSet;
use std::fs;

use kipivo_git::{Git, Query};

#[test]
fn ranking_hints_follow_the_filtered_and_bounded_status_page() {
    let dir = std::env::temp_dir().join(format!("kipivo-status-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let git = Git::new(dir.to_str().unwrap()).unwrap();
    assert!(git.changed_paths().is_err());
    git2::Repository::init(&dir).unwrap();
    fs::write(dir.join("0.pem"), "ignored").unwrap();
    for i in 0..302 {
        fs::write(dir.join(format!("file-{i:03}.ts")), "").unwrap();
    }
    let status = git.query(Query::Status).unwrap();
    assert!(status.ends_with(b"\0\0"));
    let page: HashSet<_> = status
        .split(|&b| b == 0)
        .filter(|row| !row.is_empty())
        .map(|row| std::str::from_utf8(&row[3..]).unwrap().to_owned())
        .collect();
    assert_eq!(page.len(), 300);
    assert!(!page.contains("0.pem"));
    assert_eq!(git.changed_paths().unwrap(), page);
    fs::remove_dir_all(&dir).unwrap();
}
