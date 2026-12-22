use super::*;
use crate::ipc;
use keyring_core::api::CredentialStoreApi;
use serde_json::json;
use std::{fs, sync::LazyLock};

impl Credentials {
    async fn save_confirmed(&self, token: &str) {
        let id = self.save(token.into()).await.unwrap();
        self.confirm(id).await.unwrap();
    }

    pub(crate) fn mock(identifier: &str, origin: &str, root: &tempfile::TempDir) -> Self {
        static STORE: LazyLock<Arc<keyring_core::mock::Store>> =
            LazyLock::new(|| keyring_core::mock::Store::new().unwrap());
        Self {
            entry: Some(|service, origin| STORE.build(service, origin, None)),
            ..Self::with_backend(
                identifier,
                Some(origin.into()),
                Some(root.path().to_owned()),
                Backend::Keyring,
            )
        }
    }
}

#[test]
fn storage_errors_only_expose_public_codes() {
    let errors = ipc::samples!(AccountError { Config, Storage });
    assert_eq!(json!(errors), ipc::contract()["errors"]["account"]);
}

#[tokio::test]
async fn credentials_are_partitioned_by_installation_and_web_origin() {
    let directory = tempfile::tempdir().unwrap();
    let site = "https://app.example.test";
    let store = Credentials::mock("one", site, &directory);
    assert!(store.load().await.unwrap().is_none());
    store.save_confirmed("example").await;
    assert!(
        Credentials::mock("one", site, &directory)
            .load()
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        Credentials::mock("one.dev", site, &directory)
            .load()
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        Credentials::mock("one", "https://another.test", &directory)
            .load()
            .await
            .unwrap()
            .is_none()
    );
    assert!(store.delete("example".into()).await.unwrap());
    assert!(!store.delete("example".into()).await.unwrap());
    assert!(store.load().await.unwrap().is_none());
}

#[tokio::test]
async fn stale_writes_and_cleanup_cannot_replace_or_remove_another_session() {
    let directory = tempfile::tempdir().unwrap();
    let store = Credentials::mock("two", "https://app.example.test", &directory);
    let (first, second) = tokio::join!(store.save("first".into()), store.save("second".into()));
    assert_ne!(first.is_ok(), second.is_ok());
    store.confirm(first.or(second).unwrap()).await.unwrap();
    let (saved, stale) = if first.is_ok() {
        ("first", "second")
    } else {
        ("second", "first")
    };
    assert!(!store.delete(stale.into()).await.unwrap());
    assert!(store.load().await.unwrap().as_deref() == Some(saved));
}

#[tokio::test]
async fn separate_hosts_cannot_read_a_provisional_save_or_delete_a_replacement() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("shared", "https://app.example.test", &directory);
    let first = host();
    let second = host();
    let id = first.save("pending".into()).await.unwrap();
    assert!(matches!(second.load().await, Err(AccountError::Storage)));
    assert_eq!(
        second.save("other".into()).await,
        Err(AccountError::Storage)
    );
    assert_eq!(
        second.delete("pending".into()).await,
        Err(AccountError::Storage)
    );
    first.confirm(id).await.unwrap();
    assert!(second.delete("pending".into()).await.unwrap());
    second.save_confirmed("replacement").await;
    assert!(!first.delete("pending".into()).await.unwrap());
    assert!(first.load().await.unwrap().as_deref() == Some("replacement"));
    assert_eq!(
        fs::metadata(directory.path().join(".kipivo/sessions/.lock"))
            .unwrap()
            .len(),
        0
    );
}

#[tokio::test]
async fn a_failed_rollback_allows_another_host_to_clean_up_and_replace_the_value() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("blocked", "https://app.example.test", &directory);
    let mut first = host();
    let second = host();
    let id = first.save("pending".into()).await.unwrap();
    let connect = first.entry;
    first.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert!(matches!(first.load().await, Err(AccountError::Storage)));
    assert!(second.load().await.unwrap().is_none());
    second.save_confirmed("replacement").await;
    first.entry = connect;
    assert!(first.load().await.unwrap().as_deref() == Some("replacement"));
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    assert!(second.load().await.unwrap().as_deref() == Some("replacement"));
}

#[tokio::test]
async fn restarting_after_an_interrupted_save_discards_only_the_unconfirmed_credential() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("restart", "https://app.example.test", &directory);
    let first = host();
    let id = first.save("interrupted".into()).await.unwrap();
    drop(first);

    let second = host();
    assert_eq!(second.confirm(id).await, Err(AccountError::Storage));
    assert!(second.load().await.unwrap().is_none());
    second.save_confirmed("confirmed").await;
    drop(second);

    let third = host();
    assert!(third.load().await.unwrap().as_deref() == Some("confirmed"));
    assert!(third.delete("confirmed".into()).await.unwrap());
}

#[tokio::test]
async fn a_failed_cancellation_releases_the_lock_and_cannot_restore_a_session() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("restart-cancel", "https://app.example.test", &directory);
    let mut first = host();
    let id = first.save("cancelled".into()).await.unwrap();
    first.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert_eq!(
        first.delete("cancelled".into()).await,
        Err(AccountError::Storage)
    );
    let second = host();
    assert!(second.load().await.unwrap().is_none());
    second.save_confirmed("replacement").await;
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    assert!(!second.delete("cancelled".into()).await.unwrap());
    assert!(second.load().await.unwrap().as_deref() == Some("replacement"));
}

#[tokio::test]
async fn a_failed_confirmation_cannot_be_replayed_or_restored() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("restart-confirm", "https://app.example.test", &directory);
    let mut first = host();
    let id = first.save("pending".into()).await.unwrap();
    let connect = first.entry;
    first.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    assert!(host().load().await.unwrap().is_none());
    first.entry = connect;
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
}

#[tokio::test]
async fn confirmation_never_overwrites_a_credential_replaced_outside_the_host() {
    let directory = tempfile::tempdir().unwrap();
    let site = "https://app.example.test";
    let store = Credentials::mock("external", site, &directory);
    let id = store.save("pending".into()).await.unwrap();
    let entry = (store.entry.unwrap())("external", site).unwrap();
    entry.set_password("replacement").unwrap();
    assert_eq!(store.confirm(id).await, Err(AccountError::Storage));
    assert!(!store.delete("pending".into()).await.unwrap());
    assert!(store.load().await.unwrap().as_deref() == Some("replacement"));
    entry.set_password("invalid value").unwrap();
    assert!(matches!(store.load().await, Err(AccountError::Storage)));
}

#[tokio::test]
async fn reload_discards_an_unconfirmed_write_and_late_receipts_are_inert() {
    let directory = tempfile::tempdir().unwrap();
    let store = Credentials::mock("reload", "https://app.example.test", &directory);
    let abandoned = store.save("abandoned".into()).await.unwrap();
    assert!(store.load().await.unwrap().is_none());
    let current = store.save("current".into()).await.unwrap();
    assert_eq!(store.confirm(abandoned).await, Err(AccountError::Storage));
    store.confirm(current).await.unwrap();
    assert_eq!(store.confirm(current).await, Err(AccountError::Storage));
    assert!(store.load().await.unwrap().as_deref() == Some("current"));
}

#[tokio::test]
async fn cancelling_a_provisional_write_invalidates_its_receipt() {
    let directory = tempfile::tempdir().unwrap();
    let store = Credentials::mock("cancel", "https://app.example.test", &directory);
    let id = store.save("pending".into()).await.unwrap();
    assert!(store.delete("pending".into()).await.unwrap());
    assert_eq!(store.confirm(id).await, Err(AccountError::Storage));
    assert!(store.load().await.unwrap().is_none());
}

#[tokio::test]
async fn only_a_matching_cancellation_invalidates_the_receipt_when_storage_is_locked() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Credentials::mock("deny", "https://app.example.test", &directory);
    let connect = store.entry;
    let id = store.save("first".into()).await.unwrap();
    store.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert_eq!(
        store.delete("other".into()).await,
        Err(AccountError::Storage)
    );
    store.entry = connect;
    store.confirm(id).await.unwrap();
    assert!(store.delete("first".into()).await.unwrap());

    let id = store.save("second".into()).await.unwrap();
    store.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert_eq!(
        store.delete("second".into()).await,
        Err(AccountError::Storage)
    );
    assert_eq!(store.confirm(id).await, Err(AccountError::Storage));
    store.entry = connect;
    assert!(store.load().await.unwrap().is_none());
}

#[tokio::test]
async fn an_unavailable_store_is_distinct_from_an_empty_store_and_invalid_config() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Credentials::mock("three", "https://app.example.test", &directory);
    store.entry = Some(|_, _| Err(Error::NoDefaultStore));
    assert!(matches!(store.load().await, Err(AccountError::Storage)));
    assert_eq!(
        store.save("example".into()).await,
        Err(AccountError::Storage)
    );
    assert_eq!(
        store.delete("example".into()).await,
        Err(AccountError::Storage)
    );
    store.origin = None;
    assert!(matches!(store.load().await, Err(AccountError::Config)));
    assert_eq!(
        store.save("example".into()).await,
        Err(AccountError::Config)
    );
    assert_eq!(
        store.delete("example".into()).await,
        Err(AccountError::Config)
    );
}

#[tokio::test]
async fn reject_invalid_bearer_values_before_touching_the_keyring() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Credentials::mock("four", "https://app.example.test", &directory);
    store.entry = Some(|_, _| panic!("invalid input reached the keyring"));
    for invalid in ["", "abc\ndef", "a b", "pending:example", &"x".repeat(4097)] {
        assert_eq!(store.save(invalid.into()).await, Err(AccountError::Storage));
        assert_eq!(
            store.delete(invalid.into()).await,
            Err(AccountError::Storage)
        );
    }
}

mod session_files {
    use super::*;

    const DEV: &str = "com.kipivo.desktop.dev";
    const PROD: &str = "com.kipivo.desktop";
    const LOCAL: &str = "http://127.0.0.1:3100";
    const SITE: &str = "https://app.example.test";
    const FILE: &str = ".kipivo-dev/sessions/http-127.0.0.1-3100.token";

    fn host(root: &tempfile::TempDir, origin: &str) -> Credentials {
        let backend = Backend::select(DEV, Some(origin), None);
        assert!(matches!(backend, Backend::File));
        let mut store = Credentials::with_backend(
            DEV,
            Some(origin.into()),
            Some(root.path().to_owned()),
            backend,
        );
        store.entry = Some(|_, _| panic!("a file session must not touch the keyring"));
        store
    }

    #[test]
    fn only_a_local_debug_host_can_override_file_storage() {
        for mode in [None, Some("file"), Some("temporary"), Some("keyring")] {
            for (identifier, origin) in [
                (PROD, LOCAL),
                (PROD, SITE),
                (DEV, SITE),
                (DEV, "https://localhost.other.test"),
            ] {
                assert!(matches!(
                    Backend::select(identifier, Some(origin), mode),
                    Backend::File
                ));
            }
        }
        #[cfg(all(dev, debug_assertions, feature = "keyring"))]
        assert!(matches!(
            Backend::select(DEV, Some(LOCAL), Some("keyring")),
            Backend::Keyring
        ));
        #[cfg(not(all(dev, debug_assertions, feature = "keyring")))]
        assert!(matches!(
            Backend::select(DEV, Some(LOCAL), Some("keyring")),
            Backend::File
        ));
    }

    #[tokio::test]
    async fn packaged_environments_have_independent_homes_even_at_the_same_site() {
        let root = tempfile::tempdir().unwrap();
        let open = |id| {
            let mut store = Credentials::new(id, Some(SITE.into()), Some(root.path().to_owned()));
            store.entry = Some(|_, _| panic!("a packaged app must not touch the keyring"));
            store
        };
        let prod_path = root
            .path()
            .join(".kipivo/sessions/https-app.example.test-443.token");
        let dev_path = root
            .path()
            .join(".kipivo-dev/sessions/https-app.example.test-443.token");
        let dev = open(DEV);
        let id = dev.save("dev".into()).await.unwrap();
        assert!(dev_path.is_file());
        assert!(!root.path().join(".kipivo").exists());
        open(PROD).save_confirmed("prod").await;
        dev.confirm(id).await.unwrap();
        drop(dev);
        assert!(open(DEV).load().await.unwrap().as_deref() == Some("dev"));
        assert!(open(PROD).load().await.unwrap().as_deref() == Some("prod"));
        assert!(!open(PROD).delete("dev".into()).await.unwrap());
        assert!(open(DEV).delete("dev".into()).await.unwrap());
        assert!(!dev_path.exists());
        assert!(prod_path.is_file());
        assert!(open(PROD).delete("prod".into()).await.unwrap());
        assert!(!prod_path.exists());
    }

    #[tokio::test]
    async fn missing_home_or_unconfigured_site_cannot_fall_back_to_the_working_directory() {
        for home in [None, Some(PathBuf::from("relative"))] {
            let store = Credentials::new(PROD, Some(SITE.into()), home);
            assert!(matches!(store.load().await, Err(AccountError::Storage)));
            assert_eq!(
                store.save("example".into()).await,
                Err(AccountError::Storage)
            );
        }
        let root = tempfile::tempdir().unwrap();
        let store = Credentials::new(PROD, None, Some(root.path().to_owned()));
        assert!(matches!(store.load().await, Err(AccountError::Config)));
        assert!(root.path().read_dir().unwrap().next().is_none());
    }

    #[tokio::test]
    async fn confirmed_session_survives_restart_only_for_its_origin_until_sign_out() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        host(&root, LOCAL).save_confirmed("example").await;
        assert!(path.is_file());
        assert!(!root.path().join(".kipivo").exists());
        for other in [
            "http://localhost:3100",
            "http://[::1]:3100",
            "http://127.0.0.1:3101",
            "https://127.0.0.1:3100",
        ] {
            assert!(host(&root, other).load().await.unwrap().is_none());
        }
        let reopened = host(&root, LOCAL);
        assert!(reopened.load().await.unwrap().as_deref() == Some("example"));
        assert!(!reopened.delete("previous".into()).await.unwrap());
        assert_eq!(
            reopened.save("another".into()).await,
            Err(AccountError::Storage)
        );
        assert!(reopened.delete("example".into()).await.unwrap());
        assert!(!path.exists());
        assert!(host(&root, LOCAL).load().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn concurrent_hosts_cannot_restore_or_replace_an_unconfirmed_file() {
        let root = tempfile::tempdir().unwrap();
        let first = host(&root, LOCAL);
        let second = host(&root, LOCAL);
        let receipt = first.save("unfinished".into()).await.unwrap();
        assert!(matches!(second.load().await, Err(AccountError::Storage)));
        assert_eq!(
            second.save("other".into()).await,
            Err(AccountError::Storage)
        );
        drop(first);
        assert_eq!(second.confirm(receipt).await, Err(AccountError::Storage));
        assert!(second.load().await.unwrap().is_none());
        assert!(!root.path().join(FILE).exists());
        let pending = second.save("cancelled".into()).await.unwrap();
        assert!(second.delete("cancelled".into()).await.unwrap());
        assert_eq!(second.confirm(pending).await, Err(AccountError::Storage));
        second.save_confirmed("replacement").await;
        assert!(host(&root, LOCAL).load().await.unwrap().as_deref() == Some("replacement"));
    }

    #[tokio::test]
    async fn malformed_session_files_are_never_used_or_overwritten() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let store = host(&root, LOCAL);
        store.save_confirmed("example").await;
        for invalid in ["invalid value", "pending:", &"a".repeat(5000)] {
            fs::write(&path, invalid).unwrap();
            assert!(matches!(store.load().await, Err(AccountError::Storage)));
            assert_eq!(store.save("other".into()).await, Err(AccountError::Storage));
            assert!(fs::read_to_string(&path).unwrap() == invalid);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_profile_can_contain_other_files_but_must_not_redirect_session_writes() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join(".kipivo");
        let store = Credentials::new(PROD, Some(SITE.into()), Some(root.path().to_owned()));
        symlink(root.path(), &profile).unwrap();
        assert!(matches!(store.load().await, Err(AccountError::Storage)));
        assert!(!root.path().join("sessions").exists());
        fs::remove_file(&profile).unwrap();

        fs::create_dir(&profile).unwrap();
        fs::set_permissions(&profile, fs::Permissions::from_mode(0o755)).unwrap();
        let existing = profile.join("settings");
        fs::write(&existing, "untouched").unwrap();
        store.save_confirmed("example").await;
        assert!(store.delete("example".into()).await.unwrap());
        assert_eq!(fs::read_to_string(&existing).unwrap(), "untouched");
        assert_eq!(
            profile.metadata().unwrap().permissions().mode() & 0o777,
            0o755
        );
        let lock = profile.join("sessions/.lock");
        fs::remove_file(&lock).unwrap();
        symlink(existing, &lock).unwrap();
        assert_eq!(store.save("other".into()).await, Err(AccountError::Storage));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn losing_directory_access_during_confirmation_releases_the_receipt() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let store = host(&root, LOCAL);
        let receipt = store.save("unfinished".into()).await.unwrap();
        let directory = root.path().join(".kipivo-dev/sessions");
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(store.confirm(receipt).await, Err(AccountError::Storage));
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(store.confirm(receipt).await, Err(AccountError::Storage));
        assert!(host(&root, LOCAL).load().await.unwrap().is_none());
        assert!(!root.path().join(FILE).exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_credentials_are_private_and_reject_links_or_shared_permissions() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let directory = path.parent().unwrap();
        let store = host(&root, LOCAL);
        store.save_confirmed("example").await;
        assert_eq!(
            directory.metadata().unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(matches!(store.load().await, Err(AccountError::Storage)));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let copy = root.path().join("copy");
        fs::hard_link(&path, &copy).unwrap();
        assert!(matches!(store.load().await, Err(AccountError::Storage)));
        fs::remove_file(&path).unwrap();
        symlink(&copy, &path).unwrap();
        assert!(matches!(store.load().await, Err(AccountError::Storage)));
        fs::remove_file(&path).unwrap();
        fs::remove_file(directory.join(".lock")).unwrap();
        fs::remove_dir(directory).unwrap();
        symlink(root.path(), directory).unwrap();
        assert_eq!(store.save("other".into()).await, Err(AccountError::Storage));
    }
}

#[cfg(all(dev, debug_assertions))]
#[tokio::test]
async fn temporary_files_require_explicit_local_development_and_end_with_the_host() {
    let local = Some("http://127.0.0.1:3100");
    let enabled = Some("temporary");
    let launch = || {
        let backend = Backend::select("test.dev", local, enabled);
        assert!(matches!(backend, Backend::Temporary(_)));
        let mut store =
            Credentials::with_backend("test.dev", local.map(str::to_owned), None, backend);
        store.entry = Some(|_, _| panic!("a temporary store cannot touch the keyring"));
        store
    };
    let store = launch();
    assert!(store.load().await.unwrap().is_none());
    store.save_confirmed("example").await;
    assert!(store.load().await.unwrap().as_deref() == Some("example"));
    assert_eq!(store.save("other".into()).await, Err(AccountError::Storage));
    store.delete("other".into()).await.unwrap();
    assert!(store.load().await.unwrap().is_some());
    store.delete("example".into()).await.unwrap();
    assert!(store.load().await.unwrap().is_none());
    store.save_confirmed("example").await;
    drop(store);
    assert!(launch().load().await.unwrap().is_none());
}
