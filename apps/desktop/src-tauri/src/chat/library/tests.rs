use super::*;
use serde_json::json;
use std::collections::BTreeMap;

fn setup() -> (tempfile::TempDir, Library) {
    let dir = tempfile::tempdir().unwrap();
    let library = Library(Some(dir.path().to_owned()));
    (dir, library)
}

fn thread(id: &str, title: &str) -> String {
    serde_json::to_string(&json!({
        "id": id,
        "project": null,
        "title": title,
        "pinned": false,
        "hidden": false,
        "unread": false,
        "updated": 1,
        "messages": [],
        "runs": [],
        "tasks": [],
        "decisions": {},
    }))
    .unwrap()
}

fn projects(label: &str) -> String {
    json!([{
        "key": "p1",
        "label": label,
        "memory": {
            "goal": "",
            "constraints": "",
            "decisions": "",
            "references": "",
        },
    }])
    .to_string()
}

fn patch(updates: &[(&str, Option<&str>)], projects_update: Option<&str>) -> LibraryChange {
    LibraryChange {
        threads: updates
            .iter()
            .map(|(id, content)| ThreadChange {
                id: (*id).to_owned(),
                content: content.map(str::to_owned),
            })
            .collect(),
        projects: projects_update.map(str::to_owned),
    }
}

fn parsed(stored: &Stored) -> Value {
    serde_json::from_str(stored.content.as_deref().unwrap()).unwrap()
}

fn ids(value: &Value) -> Vec<String> {
    value["threads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|thread| thread["id"].as_str().unwrap().to_owned())
        .collect()
}

fn titles(value: &Value) -> Vec<String> {
    value["threads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|thread| thread["title"].as_str().unwrap().to_owned())
        .collect()
}

fn shard_path(library: &Library, owner: &str, id: &str, content: &str) -> PathBuf {
    let value: Value = serde_json::from_str(content).unwrap();
    let bytes = serde_json::to_vec(&value).unwrap();
    library
        .location()
        .unwrap()
        .join(owner)
        .join("threads")
        .join(shard_name(id, &digest(&bytes)))
}

fn shard_names(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            (name, fs::read(entry.path()).unwrap())
        })
        .collect()
}

#[test]
fn saves_content_addressed_shards_and_only_rewrites_changed_threads() {
    let (_temp, library) = setup();
    let owner = &"a".repeat(64);
    let one = thread("t1", "One");
    let two = thread("t2", "Two");
    let first = library
        .save(
            owner,
            "",
            Some(&patch(
                &[("t1", Some(&one)), ("t2", Some(&two))],
                Some(&projects("P")),
            )),
        )
        .unwrap();
    assert!(!first.is_empty());

    let stored = library.load(owner).unwrap();
    assert_eq!(stored.revision, first);
    assert_eq!(stored.skipped, 0);
    let value = parsed(&stored);
    assert_eq!(ids(&value), ["t1", "t2"]);
    assert_eq!(titles(&value), ["One", "Two"]);
    assert_eq!(value["projects"][0]["label"], "P");

    let dir = library.location().unwrap().join(owner);
    let threads = dir.join("threads");
    let before = shard_names(&threads);
    assert_eq!(before.len(), 2);
    let t2_name = shard_path(&library, owner, "t2", &two)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let old_t1_name = shard_path(&library, owner, "t1", &one)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(before.contains_key(&t2_name));
    assert!(before.contains_key(&old_t1_name));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o077, 0);
        assert_eq!(
            fs::metadata(dir.join("manifest.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o077,
            0
        );
        for entry in before.keys() {
            assert_eq!(
                fs::metadata(threads.join(entry))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o077,
                0
            );
        }
    }

    let changed = thread("t1", "Changed");
    let second = library
        .save(owner, &first, Some(&patch(&[("t1", Some(&changed))], None)))
        .unwrap();
    assert_ne!(second, first);
    let after = shard_names(&threads);
    assert_eq!(after.len(), 2);
    assert_eq!(after.get(&t2_name), before.get(&t2_name));
    assert!(!after.contains_key(&old_t1_name));
    let value = parsed(&library.load(owner).unwrap());
    assert_eq!(titles(&value), ["Changed", "Two"]);

    let third = library
        .save(owner, &second, Some(&patch(&[], Some(&projects("Q")))))
        .unwrap();
    assert_eq!(shard_names(&threads), after);
    let value = parsed(&library.load(owner).unwrap());
    assert_eq!(value["projects"][0]["label"], "Q");
    assert_eq!(titles(&value), ["Changed", "Two"]);

    let fourth = library
        .save(owner, &third, Some(&patch(&[("t2", None)], None)))
        .unwrap();
    assert_eq!(shard_names(&threads).len(), 1);
    assert_eq!(ids(&parsed(&library.load(owner).unwrap())), ["t1"]);
    assert_eq!(library.save(owner, &fourth, None).unwrap(), "");
    let empty = library.load(owner).unwrap();
    assert_eq!(empty.revision, "");
    assert!(empty.content.is_none());
    assert_eq!(empty.skipped, 0);
    assert!(!dir.join("manifest.json").exists());
}

#[test]
fn account_history_round_trips_beyond_the_windows_path_limit() {
    let temp = tempfile::tempdir().unwrap();
    let library = Library(Some(temp.path().join("profile-".repeat(24))));
    let owner = &"a".repeat(64);
    let one = thread("t1", "One");
    let path = shard_path(&library, owner, "t1", &one);
    assert!(path.as_os_str().len() > 260);

    let first = library
        .save(owner, "", Some(&patch(&[("t1", Some(&one))], None)))
        .unwrap();
    assert_eq!(titles(&parsed(&library.load(owner).unwrap())), ["One"]);
    let changed = thread("t1", "Changed");
    let second = library
        .save(owner, &first, Some(&patch(&[("t1", Some(&changed))], None)))
        .unwrap();
    assert!(!path.try_exists().unwrap());
    assert_eq!(titles(&parsed(&library.load(owner).unwrap())), ["Changed"]);
    library.save(owner, &second, None).unwrap();
    assert!(library.load(owner).unwrap().content.is_none());
}

#[test]
fn rejects_stale_revisions_and_invalid_thread_patches() {
    let (_temp, library) = setup();
    let owner = &"a".repeat(64);
    let good = thread("t1", "Good");
    let revision = library
        .save(
            owner,
            "",
            Some(&patch(&[("t1", Some(&good))], Some(&projects("P")))),
        )
        .unwrap();
    assert_eq!(
        library.save(owner, "stale", Some(&patch(&[("t1", Some(&good))], None))),
        Err(ChatError::ChatBusy)
    );
    assert_eq!(
        library.save(owner, "", Some(&patch(&[("t1", None)], None))),
        Err(ChatError::ChatBusy)
    );

    let invalid = [
        LibraryChange {
            threads: vec![
                ThreadChange {
                    id: "t1".into(),
                    content: Some(good.clone()),
                },
                ThreadChange {
                    id: "t1".into(),
                    content: Some(thread("t1", "Again")),
                },
            ],
            projects: None,
        },
        LibraryChange {
            threads: vec![],
            projects: Some("{}".into()),
        },
        LibraryChange {
            threads: vec![ThreadChange {
                id: "t1".into(),
                content: Some(thread("other", "Mismatch")),
            }],
            projects: None,
        },
        LibraryChange {
            threads: vec![ThreadChange {
                id: String::new(),
                content: Some(good.clone()),
            }],
            projects: None,
        },
        LibraryChange {
            threads: vec![ThreadChange {
                id: "t1".into(),
                content: Some("{".into()),
            }],
            projects: None,
        },
    ];
    for change in &invalid {
        assert_eq!(
            library.save(owner, &revision, Some(change)),
            Err(ChatError::ChatUnavailable)
        );
        let stored = library.load(owner).unwrap();
        assert_eq!(stored.revision, revision);
        assert_eq!(titles(&parsed(&stored)), ["Good"]);
    }
}

#[test]
fn recovers_corrupt_or_missing_shards_and_rewrites_a_missing_shard_on_save() {
    let (_temp, library) = setup();
    let owner = "guest";
    let one = thread("t1", "One");
    let two = thread("t2", "Two");
    let revision = library
        .save(
            owner,
            "",
            Some(&patch(&[("t1", Some(&one)), ("t2", Some(&two))], None)),
        )
        .unwrap();
    let one_path = shard_path(&library, owner, "t1", &one);
    let two_path = shard_path(&library, owner, "t2", &two);
    fs::write(&one_path, "{}").unwrap();
    let stored = library.load(owner).unwrap();
    assert_eq!(stored.skipped, 1);
    assert_eq!(ids(&parsed(&stored)), ["t2"]);

    // Removing a shard and saving the same content again re-materializes the shard file.
    fs::remove_file(&one_path).unwrap();
    let healed = library
        .save(owner, &revision, Some(&patch(&[("t1", Some(&one))], None)))
        .unwrap();
    assert_eq!(healed, revision);
    assert!(one_path.exists());
    assert_eq!(library.load(owner).unwrap().skipped, 0);

    fs::remove_file(&one_path).unwrap();
    fs::remove_file(&two_path).unwrap();
    assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
}

#[test]
fn load_waits_for_owner_lock_and_returns_busy_under_contention() {
    let (_temp, library) = setup();
    let owner = "guest";
    let one = thread("t1", "One");
    library
        .save(owner, "", Some(&patch(&[("t1", Some(&one))], None)))
        .unwrap();
    let lock_path = library.location().unwrap().join(format!(".{owner}.lock"));
    let _held = lock_file(&lock_path).unwrap();
    assert_eq!(library.load(owner), Err(ChatError::ChatBusy));
}

#[test]
fn histories_are_isolated_by_owner_and_unrelated_files_stay_untouched() {
    let (_temp, library) = setup();
    let root = library.location().unwrap();
    fs::create_dir(&root).unwrap();
    let unrelated = root.join("conversations.json");
    fs::write(&unrelated, "unassigned").unwrap();
    let a = &"a".repeat(64);
    let b = &"b".repeat(64);
    let one = thread("t1", "One");
    let data = patch(&[("t1", Some(&one))], None);
    assert_eq!(library.load(a).unwrap().content, None);
    let id = library.save(a, "", Some(&data)).unwrap();
    assert_eq!(library.load(b).unwrap().content, None);
    assert_eq!(library.load("guest").unwrap().content, None);
    library.save(b, "", Some(&data)).unwrap();
    library.save("guest", "", Some(&data)).unwrap();
    assert_eq!(library.save(a, "", Some(&data)), Err(ChatError::ChatBusy));
    assert_eq!(library.load(a).unwrap().revision, id);
    assert_eq!(library.save(a, &id, None).unwrap(), "");
    assert!(library.load(a).unwrap().content.is_none());
    assert!(library.load(b).unwrap().content.is_some());
    assert!(library.load("guest").unwrap().content.is_some());
    assert_eq!(fs::read_to_string(unrelated).unwrap(), "unassigned");
}

#[test]
fn an_invalid_or_unverified_owner_cannot_read_or_write_history() {
    let (_temp, library) = setup();
    let content = patch(&[("t1", Some(&thread("t1", "One")))], None);
    for owner in [
        "",
        "temporary",
        "conversations",
        "guest.json",
        "../guest",
        &"a".repeat(63),
        &"A".repeat(64),
        &"g".repeat(64),
    ] {
        assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
        assert_eq!(
            library.save(owner, "", Some(&content)),
            Err(ChatError::ChatUnavailable)
        );
        assert_eq!(
            library.save(owner, "", None),
            Err(ChatError::ChatUnavailable)
        );
    }
    assert!(!library.location().unwrap().exists());
}

#[cfg(unix)]
#[test]
fn history_rejects_symlinks_and_shared_permissions() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let (_temp, library) = setup();
    let owner = "guest";
    let one = thread("t1", "One");
    let two = thread("t2", "Two");
    let revision = library
        .save(
            owner,
            "",
            Some(&patch(
                &[("t1", Some(&one)), ("t2", Some(&two))],
                Some(&projects("P")),
            )),
        )
        .unwrap();
    let root = library.location().unwrap();
    let dir = root.join(owner);
    let manifest = dir.join("manifest.json");
    let threads = dir.join("threads");

    fs::set_permissions(&manifest, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
    assert_eq!(
        library.save(owner, &revision, Some(&patch(&[("t1", None)], None))),
        Err(ChatError::ChatUnavailable)
    );
    fs::set_permissions(&manifest, fs::Permissions::from_mode(0o600)).unwrap();

    for mode in [0o755, 0o777] {
        fs::set_permissions(&threads, fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
        assert_eq!(
            library.save(
                owner,
                &revision,
                Some(&patch(&[("t1", Some(&thread("t1", "Changed")))], None))
            ),
            Err(ChatError::ChatUnavailable)
        );
        fs::set_permissions(&threads, fs::Permissions::from_mode(0o700)).unwrap();

        fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
        assert_eq!(
            library.save(owner, &revision, Some(&patch(&[("t1", None)], None))),
            Err(ChatError::ChatUnavailable)
        );
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    }

    let one_path = shard_path(&library, owner, "t1", &one);
    fs::set_permissions(&one_path, fs::Permissions::from_mode(0o644)).unwrap();
    let stored = library.load(owner).unwrap();
    assert_eq!(stored.skipped, 1);
    assert_eq!(ids(&parsed(&stored)), ["t2"]);
    fs::set_permissions(&one_path, fs::Permissions::from_mode(0o600)).unwrap();

    let copy = root.join("manifest-copy.json");
    fs::copy(&manifest, &copy).unwrap();
    fs::remove_file(&manifest).unwrap();
    symlink(&copy, &manifest).unwrap();
    assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
    assert_eq!(
        library.save(owner, &revision, Some(&patch(&[("t1", None)], None))),
        Err(ChatError::ChatUnavailable)
    );
    fs::remove_file(&manifest).unwrap();
    fs::copy(&copy, &manifest).unwrap();
    fs::set_permissions(&manifest, fs::Permissions::from_mode(0o600)).unwrap();
    fs::remove_file(&copy).unwrap();

    let real = root.join("real-owner");
    fs::rename(&dir, &real).unwrap();
    symlink(&real, &dir).unwrap();
    assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
    assert_eq!(
        library.save(owner, &revision, Some(&patch(&[("t1", None)], None))),
        Err(ChatError::ChatUnavailable)
    );
}
