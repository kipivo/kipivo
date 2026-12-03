use super::*;

#[test]
fn scans_repositories_and_unlinks_only_the_selected_binding() {
    let mock = Mock::start(|request, _| {
        assert_eq!(request.authorization, format!("Bearer {RUNNER_TOKEN}"));
        match request.path.as_str() {
            "/rpc/binding/link" => Response::rpc(json!({"project": {
                "id": PROJECT, "workspaceId": WORKSPACE,
                "repoUrl": "https://example.invalid/project.git", "defaultBranch": "main",
            }})),
            "/rpc/binding/unlink" => match request.body["json"]["projectId"].as_str() {
                Some(PROJECT) => Response::rpc(json!({})),
                Some(BOT) => {
                    Response::rpc(json!({ "code": "CONFLICT" })).with_status("409 Conflict")
                }
                _ => panic!("unexpected project"),
            },
            _ => panic!("unexpected request {}", request.path),
        }
    });
    let temp = tempfile::tempdir().unwrap();
    let home = Home::new(temp.path().join("home")).unwrap();
    let root = temp.path().join("scan");
    let repo = root.join("nested/checkout");
    support::repo(&repo);
    let root = root.to_str().unwrap();
    assert_eq!(
        value(run(
            home.path(),
            &[
                "link",
                "--scan",
                root,
                "--depth",
                "1",
                "--dry-run",
                "--json"
            ]
        )),
        json!([])
    );
    let scan = value(run(
        home.path(),
        &[
            "link",
            "--scan",
            root,
            "--depth",
            "2",
            "--dry-run",
            "--json",
        ],
    ));
    assert_eq!(scan[0]["ready"], true);
    assert!(home.bindings().unwrap().is_empty());
    assert!(mock.requests.lock().unwrap().is_empty());

    home.save_credentials(&Credentials {
        api_url: mock.url.clone(),
        runner_token: RUNNER_TOKEN.into(),
    })
    .unwrap();
    let linked = value(run(home.path(), &["link", "--scan", root, "--json"]));
    assert_eq!(linked[0]["projectId"], PROJECT);
    assert_eq!(
        home.project_workspace(PROJECT).unwrap().as_deref(),
        Some(WORKSPACE)
    );
    let daemon = home.stopped_daemon().unwrap();
    assert!(!run(home.path(), &["unlink", PROJECT]).status.success());
    drop(daemon);
    assert_eq!(
        value(run(
            home.path(),
            &["unlink", "--path", repo.to_str().unwrap(), "--json"]
        ))["unlinked"],
        json!([PROJECT])
    );
    assert!(home.project_workspace(PROJECT).unwrap().is_none());
    assert!(home.bindings().unwrap().is_empty());

    for (id, path) in [(PROJECT, &repo), (BOT, &repo.join("other"))] {
        home.bind(
            id.into(),
            kipivo_runner::Binding {
                kind: kipivo_runner::ProjectKind::Git,
                local_path: path.to_path_buf(),
                default_branch: "main".into(),
                repo_url: "https://example.invalid/project.git".into(),
            },
        )
        .unwrap();
    }
    let partial = run(home.path(), &["unlink", "--all", "--json"]);
    assert!(!partial.status.success());
    let report: Value = serde_json::from_slice(&partial.stdout).unwrap();
    assert_eq!(report["unlinked"], json!([PROJECT]));
    assert_eq!(report["failures"][0]["projectId"], BOT);
    assert_eq!(
        home.bindings().unwrap().into_keys().collect::<Vec<_>>(),
        vec![BOT]
    );
    let _ = value(run(
        home.path(),
        &["unlink", "--all", "--local-only", "--json"],
    ));
    assert!(home.bindings().unwrap().is_empty());
}

#[test]
fn scaffolds_validates_and_generates_completions() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    let repo = temp.path().join("repo");
    support::repo(&repo);
    fs::write(repo.join("go.mod"), "module fixture\n").unwrap();
    let init = |extra: &[&str]| {
        command(&home)
            .current_dir(&repo)
            .arg("init")
            .args(extra)
            .output()
            .unwrap()
    };
    let _ = value(init(&["--json"]));
    let config = repo.join(".kipivo.toml");
    assert!(
        fs::read_to_string(&config)
            .unwrap()
            .contains("go test ./...")
    );
    fs::write(&config, "[checks]\nfixture = 'printf ok'\n").unwrap();
    assert!(!init(&[]).status.success());
    let report = value(run(
        &home,
        &[
            "validate",
            "--path",
            repo.to_str().unwrap(),
            "--dry-run",
            "--json",
        ],
    ));
    assert_eq!(report["results"][0]["status"], "passed");
    assert_eq!(report["results"][0]["stdout"], "ok");
    fs::write(&config, "[checks]\nfixture = false\n").unwrap();
    assert!(
        !run(&home, &["validate", "--path", repo.to_str().unwrap()])
            .status
            .success()
    );
    let _ = success(init(&["--force"]));
    let report = value(run(
        &home,
        &["validate", "--path", repo.to_str().unwrap(), "--json"],
    ));
    assert_eq!(report["checks"], json!(["go"]));

    for shell in ["bash", "zsh", "fish"] {
        let completions = success(run(&home, &["completions", shell]));
        assert!(completions.contains("kipivo") && completions.contains("worktrees"));
    }
    let help = success(run(&home, &["backup", "export", "--help"]));
    assert!(help.contains("--workspace"));
}

#[test]
fn prunes_orphaned_worktrees_without_touching_active_or_git_locked_ones() {
    let temp = tempfile::tempdir().unwrap();
    let home = Home::new(temp.path().join("home")).unwrap();
    let repo = temp.path().join("repo");
    support::repo(&repo);
    let root = home.path().join("worktrees").join(PROJECT);
    fs::create_dir_all(&root).unwrap();
    let create = |id| {
        let path = root.join(id);
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-b",
                &format!("kipivo/{id}"),
                path.to_str().unwrap(),
            ],
        );
        path
    };
    let active = create(RUN);
    let orphan = create(BOT);
    let locked = create(APPROVAL);
    let run_dir = home.path().join("runs").join(RUN);
    fs::create_dir_all(&run_dir).unwrap();
    fs::write(
        run_dir.join("run.json"),
        json!({"project": PROJECT, "cleanup": false}).to_string(),
    )
    .unwrap();
    git(&repo, &["worktree", "lock", locked.to_str().unwrap()]);
    fs::write(orphan.join("fixture.txt"), "dirty worktree content").unwrap();
    let list = value(run(home.path(), &["worktrees", "list", "--json"]));
    let list = list.as_array().unwrap();
    assert_eq!(list.len(), 3);
    assert!(
        list.iter()
            .any(|item| item["active"] == true && item["path"] == json!(active))
    );
    assert!(
        list.iter()
            .any(|item| item["locked"] == true && item["path"] == json!(locked))
    );
    let _ = value(run(home.path(), &["worktrees", "prune", "--json"]));
    assert!(orphan.exists());
    let report = value(run(
        home.path(),
        &["worktrees", "prune", "--force", "--json"],
    ));
    assert!(
        report
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["path"] == json!(orphan) && item["removed"] == true),
        "{report}"
    );
    assert!(active.exists() && locked.exists() && !orphan.exists());
}
