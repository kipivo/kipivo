use super::*;
use crate::tasks::TaskStatus;
#[cfg(unix)]
use std::fs;

#[test]
fn sqlite_wal_persists_settings_tasks_routines_fts_and_undo() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();

    let db = CoreDb::open(dir).unwrap();

    // Settings
    let mut s = db.load_settings().unwrap();
    s.locale = "zh-CN".into();
    db.save_settings(&s).unwrap();
    assert_eq!(db.load_settings().unwrap().locale, "zh-CN");

    s.terminal_font_size = 99;
    assert!(db.save_settings(&s).is_err());
    assert_eq!(db.load_settings().unwrap().terminal_font_size, 12);

    // Tasks + idempotency + conflict
    let TaskCreation {
        task: t1,
        revision: rev1,
        created,
    } = db
        .create_task(
            "Build".into(),
            "Run cargo".into(),
            "/p".into(),
            None,
            Some("r1".into()),
        )
        .unwrap();
    assert!(created);
    let TaskCreation {
        task: dup,
        revision: rev_dup,
        created,
    } = db
        .create_task(
            "Build".into(),
            "Run cargo".into(),
            "/p".into(),
            None,
            Some("r1".into()),
        )
        .unwrap();
    assert!(!created);
    assert_eq!(t1.id, dup.id);
    assert_eq!(rev1, rev_dup);
    assert!(
        db.transition_task(&t1.id, TaskStatus::Cancelled, Some(99), None, None)
            .unwrap_err()
            .contains("conflict")
    );
    db.transition_task(&t1.id, TaskStatus::Cancelled, Some(t1.revision), None, None)
        .unwrap();
    assert_eq!(db.clear_completed_tasks().unwrap().0, 1);

    // Routines
    let r = db
        .create_routine(
            "Morning check".into(),
            "Summarize status".into(),
            "/p".into(),
            "0 9 * * 1-5".into(),
            "Asia/Shanghai".into(),
            "coalesce".into(),
        )
        .unwrap();
    assert_eq!(db.list_routines().unwrap().len(), 1);
    assert_eq!(db.scheduler_counts().unwrap(), (0, 1));
    assert!(db.delete_routine(&r.id).unwrap());

    // Chat History + FTS5
    db.save_chat_message(
        "chat-1",
        "/p",
        "Rust Migration",
        "user",
        "We migrated storage to SQLite WAL with FTS5 search",
    )
    .unwrap();
    let hits = db.search_chats("SQLite", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chat_id, "chat-1");

    let project = tempfile::tempdir().unwrap();
    let receipt = db.write_file(project.path(), "test", "new", None).unwrap();
    drop(db);
    let db = CoreDb::open(dir).unwrap();
    assert_eq!(db.undo_write(&receipt.undo_id).unwrap(), Some(1));
    assert_eq!(db.undo_write(&receipt.undo_id).unwrap(), None);
    assert!(!project.path().join("test").exists());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = fs::metadata(dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700);
        let db_mode = fs::metadata(dir.join(DB_FILE))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(db_mode, 0o600);
    }
}

#[test]
fn receipt_failure_rolls_back_task_and_both_counters() {
    let dir = tempfile::tempdir().unwrap();
    let db = CoreDb::open(dir.path()).unwrap();
    db.conn
        .execute_batch(
            "CREATE TRIGGER fail_receipt BEFORE INSERT ON task_receipts
         BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END;",
        )
        .unwrap();
    let create = || {
        db.create_task(
            "one".into(),
            "do".into(),
            String::new(),
            None,
            Some("id".into()),
        )
    };
    assert!(create().is_err());
    let after = db.list_tasks().unwrap();
    assert_eq!((after.revision, after.tasks.len()), (0, 0));
    db.conn.execute_batch("DROP TRIGGER fail_receipt").unwrap();
    let TaskCreation {
        task,
        revision: rev,
        ..
    } = create().unwrap();
    assert_eq!(task.id, "task-1");
    assert_eq!(db.scheduler_counts().unwrap(), (1, 0));
    assert_eq!(rev, 1);
}

#[test]
fn index_failure_does_not_leave_an_unsearchable_message() {
    let dir = tempfile::tempdir().unwrap();
    let db = CoreDb::open(dir.path()).unwrap();
    db.conn
        .execute_batch("DROP TABLE chat_messages_fts")
        .unwrap();
    assert!(
        db.save_chat_message("c", "", "title", "user", "body")
            .is_err()
    );
    assert!(db.list_chats(10).unwrap().is_empty());
    let saved: i64 = db
        .conn
        .query_row("SELECT count(*) FROM chat_messages", [], |row| row.get(0))
        .unwrap();
    assert_eq!(saved, 0);
}

fn race<T: Send>(dir: &Path, work: impl Fn(CoreDb) -> T + Sync) -> Vec<T> {
    const WRITERS: usize = 8;
    let start = std::sync::Barrier::new(WRITERS);
    let dbs: Vec<_> = (0..WRITERS).map(|_| CoreDb::open(dir).unwrap()).collect();
    std::thread::scope(|scope| {
        let handles: Vec<_> = dbs
            .into_iter()
            .map(|db| {
                let start = &start;
                let work = &work;
                scope.spawn(move || {
                    start.wait();
                    work(db)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    })
}

#[test]
fn concurrent_profiles_share_one_receipt_and_only_one_revision_wins() {
    let dir = tempfile::tempdir().unwrap();
    let results = race(dir.path(), |db| {
        db.create_task(
            "task".into(),
            "do".into(),
            String::new(),
            None,
            Some("request".into()),
        )
    });
    assert_eq!(
        results
            .iter()
            .filter(|r| r.as_ref().is_ok_and(|r| r.created))
            .count(),
        1
    );
    for result in results {
        let TaskCreation {
            task,
            revision: rev,
            ..
        } = result.unwrap();
        assert_eq!(task.id, "task-1");
        assert_eq!(rev, 1);
    }
    let updates = race(dir.path(), |db| {
        db.transition_task("task-1", TaskStatus::Running, Some(1), None, None)
    });
    assert_eq!(updates.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(
        updates
            .iter()
            .filter_map(|r| r.as_ref().err())
            .all(|e| e.starts_with("conflict:"))
    );
    let db = CoreDb::open(dir.path()).unwrap();
    let snapshot = db.list_tasks().unwrap();
    assert_eq!((snapshot.revision, snapshot.tasks.len()), (2, 1));
    assert_eq!(snapshot.tasks[0].revision, snapshot.revision);
}

#[test]
fn request_id_cannot_be_reassigned_and_receipts_are_cleaned_with_tasks() {
    let dir = tempfile::tempdir().unwrap();
    let db = CoreDb::open(dir.path()).unwrap();
    let create = |title: &str| {
        db.create_task(
            title.into(),
            "do".into(),
            String::new(),
            None,
            Some("id".into()),
        )
    };
    let TaskCreation {
        task,
        revision: rev,
        ..
    } = create("one").unwrap();
    assert!(create("two").unwrap_err().starts_with("conflict:"));
    db.transition_task(&task.id, TaskStatus::Completed, Some(rev), None, None)
        .unwrap();
    assert_eq!(db.clear_completed_tasks().unwrap(), (1, 3));
    assert_eq!(db.clear_completed_tasks().unwrap(), (0, 3));
    let receipts: u64 = db
        .conn
        .query_row("SELECT count(*) FROM task_receipts", [], |row| row.get(0))
        .unwrap();
    assert_eq!(receipts, 0);
}

#[test]
fn undo_conflicts_are_retryable_and_replacement_preserves_executable_mode() {
    let dir = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let db = CoreDb::open(dir.path()).unwrap();
    let root = project.path();
    let file = root.join("script");
    std::fs::write(&file, "before").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o751)).unwrap();
    }
    let change = db.write_file(root, "script", "after", None).unwrap();
    std::fs::write(&file, "newer edit").unwrap();
    assert!(
        db.undo_write(&change.undo_id)
            .unwrap_err()
            .starts_with("conflict:")
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "newer edit");
    std::fs::write(&file, "after").unwrap();
    assert_eq!(db.undo_write(&change.undo_id).unwrap(), Some(1));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "before");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o751
        );
    }
}

#[test]
fn failed_journal_and_invalid_snapshots_leave_the_file_intact() {
    let dir = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let db = CoreDb::open(dir.path()).unwrap();
    let file = project.path().join("existing");
    std::fs::write(&file, [0, 1, 2]).unwrap();
    assert!(
        db.write_file(project.path(), "existing", "replacement", None)
            .is_err()
    );
    assert_eq!(std::fs::read(&file).unwrap(), [0, 1, 2]);
    std::fs::write(&file, "original").unwrap();
    db.conn.execute_batch("DROP TABLE undo_batches").unwrap();
    assert!(
        db.write_file(project.path(), "existing", "replacement", None)
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "original");
}

#[test]
fn concurrent_expected_hash_writes_do_not_overwrite_a_winner() {
    let dir = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let receipts = race(dir.path(), |db| {
        db.write_file(project.path(), "new.txt", "created", Some(""))
    });
    assert_eq!(receipts.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(
        receipts
            .iter()
            .filter_map(|r| r.as_ref().err())
            .all(|e| e.starts_with("conflict:"))
    );
    let db = CoreDb::open(dir.path()).unwrap();
    let count: usize = db
        .conn
        .query_row("SELECT count(*) FROM undo_batches", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn independent_settings_patches_do_not_reset_other_fields() {
    let dir = tempfile::tempdir().unwrap();
    let count = std::sync::atomic::AtomicUsize::new(0);
    let results = race(dir.path(), |db| {
        let mut patch = SettingsPatch::default();
        match count.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 4 {
            0 => patch.locale = Some("zh-CN".into()),
            1 => patch.theme = Some("dark".into()),
            2 => patch.default_source = Some("fixture".into()),
            _ => patch.custom_instructions = Some("concise".into()),
        }
        db.patch_settings(patch)
    });
    assert!(results.iter().all(Result::is_ok));
    let db = CoreDb::open(dir.path()).unwrap();
    let settings = db.load_settings().unwrap();
    assert_eq!(settings.locale, "zh-CN");
    assert_eq!(settings.theme, "dark");
    assert_eq!(settings.default_source, "fixture");
    assert_eq!(settings.custom_instructions, "concise");
    assert!(
        db.patch_settings(SettingsPatch {
            theme: Some("invalid".into()),
            ..Default::default()
        })
        .is_err()
    );
    assert_eq!(db.load_settings().unwrap(), settings);
}
