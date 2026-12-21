use super::*;
use crate::ipc;
use serde_json::json;
use std::sync::LazyLock;

impl Credentials {
    async fn save_confirmed(&self, token: &str) {
        let id = self.save(token.into()).await.unwrap();
        self.confirm(id).await.unwrap();
    }

    pub(crate) fn mock(identifier: &str, origin: &str, root: &tempfile::TempDir) -> Self {
        static STORE: LazyLock<Arc<keyring_core::mock::Store>> =
            LazyLock::new(|| keyring_core::mock::Store::new().unwrap());
        Self {
            entry: |service, origin| STORE.build(service, origin, None),
            ..Self::with_backend(
                identifier,
                Some(origin.into()),
                Some(root.path().join(identifier)),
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
        fs::metadata(directory.path().join("shared/keyring.lock"))
            .unwrap()
            .len(),
        0
    );
}

#[tokio::test]
async fn a_failed_rollback_keeps_the_provisional_value_private_until_cleanup_succeeds() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("blocked", "https://app.example.test", &directory);
    let mut first = host();
    let second = host();
    let id = first.save("pending".into()).await.unwrap();
    let connect = first.entry;
    first.entry = |_, _| Err(Error::NoDefaultStore);
    assert!(matches!(first.load().await, Err(AccountError::Storage)));
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    assert!(matches!(second.load().await, Err(AccountError::Storage)));
    first.entry = connect;
    assert!(first.load().await.unwrap().is_none());
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    assert!(second.load().await.unwrap().is_none());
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
async fn a_failed_cancellation_cannot_restore_a_session_after_restart() {
    let directory = tempfile::tempdir().unwrap();
    let host = || Credentials::mock("restart-cancel", "https://app.example.test", &directory);
    let mut first = host();
    let id = first.save("cancelled".into()).await.unwrap();
    first.entry = |_, _| Err(Error::NoDefaultStore);
    assert_eq!(
        first.delete("cancelled".into()).await,
        Err(AccountError::Storage)
    );
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    drop(first);

    let second = host();
    assert!(second.load().await.unwrap().is_none());
    second.save_confirmed("replacement").await;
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
    first.entry = |_, _| Err(Error::NoDefaultStore);
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    first.entry = connect;
    assert_eq!(first.confirm(id).await, Err(AccountError::Storage));
    drop(first);
    assert!(host().load().await.unwrap().is_none());
}

#[tokio::test]
async fn confirmation_never_overwrites_a_credential_replaced_outside_the_host() {
    let directory = tempfile::tempdir().unwrap();
    let site = "https://app.example.test";
    let store = Credentials::mock("external", site, &directory);
    let id = store.save("pending".into()).await.unwrap();
    let entry = (store.entry)("external", site).unwrap();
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
    store.entry = |_, _| Err(Error::NoDefaultStore);
    assert_eq!(
        store.delete("other".into()).await,
        Err(AccountError::Storage)
    );
    store.entry = connect;
    store.confirm(id).await.unwrap();
    assert!(store.delete("first".into()).await.unwrap());

    let id = store.save("second".into()).await.unwrap();
    store.entry = |_, _| Err(Error::NoDefaultStore);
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
    store.entry = |_, _| Err(Error::NoDefaultStore);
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
    store.entry = |_, _| panic!("invalid input reached the keyring");
    for invalid in ["", "abc\ndef", "a b", "pending:example", &"x".repeat(4097)] {
        assert_eq!(store.save(invalid.into()).await, Err(AccountError::Storage));
        assert_eq!(
            store.delete(invalid.into()).await,
            Err(AccountError::Storage)
        );
    }
}

#[cfg(all(dev, debug_assertions))]
#[tokio::test]
async fn temporary_files_require_explicit_local_development_and_end_with_the_host() {
    let local = Some("http://127.0.0.1:3100");
    let enabled = Some("temporary");
    for (identifier, origin, mode) in [
        ("test", local, enabled),
        ("test.dev", None, enabled),
        ("test.dev", Some("https://app.example.test"), enabled),
        ("test.dev", Some("https://localhost.other.test"), enabled),
        ("test.dev", local, None),
        ("test.dev", local, Some("unexpected")),
    ] {
        assert!(matches!(
            temporary::select(identifier, origin, mode),
            Backend::Keyring
        ));
    }
    let launch = || {
        let backend = temporary::select("test.dev", local, enabled);
        assert!(matches!(backend, Backend::Temporary(_)));
        let mut store =
            Credentials::with_backend("test.dev", local.map(str::to_owned), None, backend);
        store.entry = |_, _| panic!("a temporary store cannot touch the keyring");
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
