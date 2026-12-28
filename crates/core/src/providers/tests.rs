use super::*;

#[test]
fn provider_crud_validation_and_chain_resolution() {
    let dir = std::env::temp_dir().join(format!("kipivo-providers-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    // Reject embedded credentials and non-local empty key.
    assert!(
        add_provider(
            &dir,
            "Bad".into(),
            "gpt".into(),
            "https://user:pass@api.example.com/v1".into(),
            "openai-completions".into(),
            "sk-123".into(),
            32768,
        )
        .is_err()
    );
    assert!(
        add_provider(
            &dir,
            "NoKey".into(),
            "gpt".into(),
            "https://api.example.com/v1".into(),
            "openai-completions".into(),
            "".into(),
            32768,
        )
        .is_err()
    );
    let added = add_provider(
        &dir,
        "Local".into(),
        "gpt-test".into(),
        "http://127.0.0.1:8080/v1".into(),
        "openai-completions".into(),
        "sk-secret".into(),
        32768,
    )
    .unwrap();
    assert!(added.has_key);
    assert_eq!(list_public(&dir).unwrap().len(), 1);
    let (selected, chain) = resolve_chain(&dir, Some("Local")).unwrap();
    assert_eq!(selected, added);
    assert_eq!(chain.len(), 1);
    assert_eq!(chain[0].model, "gpt-test");
    assert!(remove_provider(&dir, &added.id).unwrap());
    assert!(list_public(&dir).unwrap().is_empty());

    #[cfg(unix)]
    {
        let target = dir.join("decoy.json");
        fs::write(&target, "[]").unwrap();
        let _ = fs::remove_file(dir.join(PROVIDERS_FILE));
        std::os::unix::fs::symlink(&target, dir.join(PROVIDERS_FILE)).unwrap();
        assert!(load_providers(&dir).is_err());
    }

    let _ = fs::remove_dir_all(&dir);
}

fn local(dir: &Path, name: &str) -> PublicProvider {
    add_provider(
        dir,
        name.into(),
        "model".into(),
        "http://127.0.0.1:8181/v1".into(),
        "openai-completions".into(),
        String::new(),
        128_000,
    )
    .unwrap()
}

#[test]
fn adding_a_connection_preserves_the_implicit_default() {
    let dir = tempfile::tempdir().unwrap();
    let active = local(dir.path(), "Active");
    let other = local(dir.path(), "Other");
    assert_eq!(resolve_chain(dir.path(), None).unwrap().0, active);
    assert_eq!(list_public(dir.path()).unwrap(), [active, other]);
}

#[test]
fn provider_names_must_be_unambiguous_for_both_queries_and_deletion() {
    let dir = tempfile::tempdir().unwrap();
    let first = local(dir.path(), "Work");
    let second = local(dir.path(), "work");
    let third = local(dir.path(), &first.id);
    assert!(resolve_chain(dir.path(), Some("WORK")).is_err());
    assert!(remove_provider(dir.path(), "Work").is_err());
    assert_eq!(list_public(dir.path()).unwrap().len(), 3);
    assert!(remove_provider(dir.path(), &first.id).unwrap());
    let left = list_public(dir.path()).unwrap();
    assert_eq!(
        left.iter().map(|p| &p.id).collect::<Vec<_>>(),
        [&second.id, &third.id]
    );
    assert!(remove_provider(dir.path(), "WORK").unwrap());
    assert_eq!(list_public(dir.path()).unwrap().len(), 1);
}

#[test]
fn invalid_saved_profiles_and_fallbacks_fail_before_a_request() {
    let dir = tempfile::tempdir().unwrap();
    local(dir.path(), "local");
    let mut items = load_providers(dir.path()).unwrap();
    let id = items[0].id.clone();
    items[0].fallback_ids.push(id);
    save_providers(dir.path(), &items).unwrap();
    assert!(resolve_chain(dir.path(), None).is_err());
    items[0].fallback_ids.clear();
    items[0].base_url = "http://example.test/v1".into();
    save_providers(dir.path(), &items).unwrap();
    assert!(resolve_chain(dir.path(), None).is_err());
    items[0].base_url = "http://127.0.0.1:8181/v1".into();
    items[0].disable_web_search = true;
    save_providers(dir.path(), &items).unwrap();
    local(dir.path(), "another");
    assert!(load_providers(dir.path()).unwrap()[0].disable_web_search);
}
