use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

#[test]
fn browser_and_api_share_one_trusted_origin() {
    assert_eq!(web_origin(None, true).unwrap(), "http://127.0.0.1:3100");
    assert_eq!(web_origin(None, false), Err(CONFIG));
    assert_eq!(
        web_origin(Some("http://localhost:3100"), false),
        Err(CONFIG)
    );
    assert_eq!(
        web_origin(Some("https://app.example.test/"), false).unwrap(),
        "https://app.example.test"
    );
    for invalid in [
        "http://app.example.test",
        "https://user@app.example.test",
        "https://app.example.test/device",
        "https://app.example.test/?next=elsewhere",
        "https://app.example.test/#fragment",
        "file:///tmp/device",
        "https://app.example.test/../",
    ] {
        assert_eq!(web_origin(Some(invalid), true), Err(CONFIG));
    }
}

fn codes() -> Codes {
    Codes {
        user_code: "ABCD2345".into(),
        device_code: "private-test-value".into(),
        expires_in: 600,
        interval: 5,
    }
}

#[test]
fn only_public_fields_cross_the_bridge() {
    let pending = Pending::new(codes(), Instant::now()).unwrap();
    let status = serde_json::to_value(pending.status("https://app.example.test")).unwrap();
    assert_eq!(status.as_object().unwrap().len(), 5);
    assert_eq!(status["state"], "pending");
    assert_eq!(status["url"], "https://app.example.test/device");
    assert_eq!(status["code"], "ABCD2345");
    assert_eq!(status["retrying"], false);
    assert!((1..=5001).contains(&status["retryMs"].as_u64().unwrap()));
    let user = serde_json::from_value(json!({
        "name": "Ada", "email": "ada@example.test", "id": "internal", "token": "private-test-value"
    }))
    .unwrap();
    let status = serde_json::to_value(AccountStatus::SignedIn {
        user,
        temporary: true,
    })
    .unwrap();
    assert_eq!(
        status,
        json!({
            "state": "signedIn", "user": { "name": "Ada", "email": "ada@example.test" }, "temporary": true
        })
    );
}

#[test]
fn reject_untrusted_codes_and_timing_before_opening_the_browser() {
    for invalid in [
        Codes {
            user_code: "ABCD&X=1".into(),
            ..codes()
        },
        Codes {
            device_code: String::new(),
            ..codes()
        },
        Codes {
            interval: 0,
            ..codes()
        },
        Codes {
            expires_in: u64::MAX,
            ..codes()
        },
    ] {
        assert!(Pending::new(invalid, Instant::now()).is_err());
    }
}

async fn waiting() -> (Account, TcpListener) {
    // Share mock entries across operations for a site. Each test gets a distinct loopback origin.
    static STORE: std::sync::LazyLock<std::sync::Arc<keyring_core::mock::Store>> =
        std::sync::LazyLock::new(|| keyring_core::mock::Store::new().unwrap());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let site = Site {
        origin: format!("http://{}", listener.local_addr().unwrap()),
        identifier: "test".into(),
        entry: |service, origin| STORE.build(service, origin, None),
        http: Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap(),
    };
    let login = Login::Waiting {
        request: Pending::new(codes(), Instant::now()).unwrap(),
        persist: false,
    };
    (
        Account {
            site: Ok(site),
            login: Mutex::new(login),
            cancel: watch::channel(0).0,
            aborted: AtomicU64::new(0),
        },
        listener,
    )
}

async fn make_due(account: &Account) {
    let mut login = account.login.lock().await;
    let Login::Waiting { request, .. } = &mut *login else {
        panic!("lost pending login")
    };
    request.next = Some(Instant::now());
}

// A local HTTP peer lets the test decide when each request completes, without using the OS store.
async fn receive(listener: &TcpListener, path: &str) -> TcpStream {
    let (mut socket, _) = timeout(Duration::from_secs(3), listener.accept())
        .await
        .unwrap()
        .unwrap();
    let mut data = Vec::new();
    loop {
        assert_ne!(socket.read_buf(&mut data).await.unwrap(), 0);
        let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        let head = std::str::from_utf8(&data[..end]).unwrap();
        assert!(
            head.lines()
                .next()
                .unwrap()
                .contains(&format!(" /api/auth/{path} "))
        );
        let size = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().unwrap())
            })
            .unwrap_or(0);
        if data.len() >= end + 4 + size {
            return socket;
        }
    }
}

async fn reply(mut socket: TcpStream, status: &str, body: &str) {
    let message = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(message.as_bytes()).await.unwrap();
}

async fn authorize(socket: TcpStream, listener: &TcpListener) {
    reply(socket, "200 OK", r#"{"access_token":"test"}"#).await;
    reply(
        receive(listener, "get-session").await,
        "200 OK",
        r#"{"user":{"name":"Ada","email":"ada@example.test"}}"#,
    )
    .await;
}

async fn poll(
    account: &Account,
    listener: &TcpListener,
    status: &str,
    body: &str,
) -> Result<AccountStatus> {
    make_due(account).await;
    let (result, ()) = tokio::join!(account.status(), async {
        reply(receive(listener, "device/token").await, status, body).await;
    });
    result
}

#[tokio::test]
async fn polling_enforces_the_deadline_and_minimum_interval() {
    let (account, listener) = waiting().await;
    assert!(matches!(
        account.status().await,
        Ok(AccountStatus::Pending {
            retrying: false,
            ..
        })
    ));
    {
        let mut login = account.login.lock().await;
        let Login::Waiting { request, .. } = &mut *login else {
            panic!()
        };
        request.expires = Instant::now();
    }
    assert!(matches!(account.status().await, Err(EXPIRED)));
    assert!(matches!(*account.login.lock().await, Login::Idle));
    drop(listener);
}

#[test]
fn retry_delays_are_bounded_by_the_deadline_and_reset_on_recovery() {
    let now = Instant::now();
    let mut request = Pending::new(codes(), now).unwrap();
    for seconds in [10, 20, 40, 60, 60] {
        request.schedule(now, Some(Duration::ZERO));
        assert_eq!(request.next, Some(now + Duration::from_secs(seconds)));
    }
    request.schedule(now, Some(Duration::MAX));
    assert_eq!(request.next, Some(request.expires));
    request.schedule(now, None);
    assert_eq!(request.next, Some(now + request.interval));
    assert!(request.backoff.is_zero());
}

#[tokio::test]
async fn a_network_failure_and_throttling_preserve_the_code_until_approval() {
    let (account, listener) = waiting().await;
    make_due(&account).await;
    let (result, ()) = tokio::join!(account.status(), async {
        drop(receive(&listener, "device/token").await);
    });
    assert!(matches!(
        result,
        Ok(AccountStatus::Pending { retrying: true, .. })
    ));
    for (status, minimum) in [
        ("502 Bad Gateway", 19_000),
        ("429 Too Many Requests\r\nX-Retry-After: 65", 64_000),
        ("429 Too Many Requests\r\nRetry-After: 75", 74_000),
    ] {
        let result = poll(&account, &listener, status, "").await;
        assert!(
            matches!(result, Ok(AccountStatus::Pending { code, retrying: true, retry_ms, .. }) if code == "ABCD2345" && retry_ms >= minimum)
        );
    }
    for error in ["slow_down", "authorization_pending"] {
        let result = poll(
            &account,
            &listener,
            "400 Bad Request",
            &json!({"error": error}).to_string(),
        )
        .await;
        assert!(matches!(
            result,
            Ok(AccountStatus::Pending {
                retrying: false,
                retry_ms: 9000..=10001,
                ..
            })
        ));
    }
    make_due(&account).await;
    let (result, ()) = tokio::join!(account.status(), async {
        authorize(receive(&listener, "device/token").await, &listener).await;
    });
    assert!(matches!(
        result,
        Ok(AccountStatus::SignedIn {
            temporary: true,
            ..
        })
    ));
}

#[tokio::test]
async fn a_saved_session_survives_offline_checks_and_store_errors_until_explicit_sign_out() {
    let (mut account, listener) = waiting().await;
    let Login::Waiting { persist, .. } = account.login.get_mut() else {
        panic!()
    };
    *persist = true;
    make_due(&account).await;
    let (result, ()) = tokio::join!(account.status(), async {
        authorize(receive(&listener, "device/token").await, &listener).await;
    });
    assert!(matches!(
        result,
        Ok(AccountStatus::SignedIn {
            temporary: false,
            ..
        })
    ));
    let (result, ()) = tokio::join!(account.status(), async {
        reply(
            receive(&listener, "get-session").await,
            "503 Unavailable",
            "",
        )
        .await;
    });
    assert!(matches!(result, Ok(AccountStatus::Offline)));
    let entry = account.site().unwrap().entry;
    account.site.as_mut().unwrap().entry = |_, _| Err(Error::NoDefaultStore);
    assert!(matches!(account.sign_out().await, Err(STORAGE)));
    account.site.as_mut().unwrap().entry = entry;
    assert!(account.site().unwrap().read().await.unwrap().is_some());
    let (result, ()) = tokio::join!(account.sign_out(), async {
        reply(
            receive(&listener, "sign-out").await,
            "200 OK",
            r#"{"success":true}"#,
        )
        .await;
    });
    assert!(matches!(result, Ok(AccountStatus::SignedOut)));
    assert!(account.site().unwrap().read().await.unwrap().is_none());
}

#[tokio::test]
async fn terminal_errors_discard_the_pending_login() {
    for (error, expected) in [
        ("access_denied", "ACCOUNT_DENIED"),
        ("expired_token", EXPIRED),
        ("invalid_grant", EXPIRED),
    ] {
        let (account, listener) = waiting().await;
        let result = poll(
            &account,
            &listener,
            "400 Bad Request",
            &json!({"error": error}).to_string(),
        )
        .await;
        assert!(matches!(result, Err(actual) if actual == expected));
        assert!(matches!(*account.login.lock().await, Login::Idle));
    }
}

#[tokio::test]
async fn cancelling_before_the_browser_opens_interrupts_code_issuance() {
    let (account, listener) = waiting().await;
    *account.login.lock().await = Login::Idle;
    let (result, ()) = tokio::join!(account.start_sign_in(), async {
        let _socket = receive(&listener, "device/code").await;
        assert!(matches!(
            timeout(Duration::from_secs(1), account.cancel_sign_in()).await,
            Ok(Ok(AccountStatus::SignedOut))
        ));
    });
    assert!(matches!(result, Ok(AccountStatus::SignedOut)));
    assert!(matches!(*account.login.lock().await, Login::Idle));
}

#[tokio::test]
async fn cancelling_during_restore_preserves_an_existing_session() {
    let (account, listener) = waiting().await;
    *account.login.lock().await = Login::Idle;
    account
        .site()
        .unwrap()
        .credential(|entry| entry.set_password("saved-token"))
        .await
        .unwrap();
    let user = r#"{"user":{"name":"Ada","email":"ada@example.test"}}"#;
    let (started, cancelled) = tokio::join!(account.start_sign_in(), async {
        let socket = receive(&listener, "get-session").await;
        let cancel = account.cancel_sign_in();
        tokio::pin!(cancel);
        // Let cancel_sign_in bump the cancellation counter while start_sign_in awaits get-session.
        assert!(
            timeout(Duration::from_millis(20), &mut cancel)
                .await
                .is_err()
        );
        reply(socket, "200 OK", user).await;
        let (result, ()) = tokio::join!(cancel, async {
            reply(receive(&listener, "get-session").await, "200 OK", user).await;
        });
        result
    });
    assert!(matches!(
        started,
        Ok(AccountStatus::SignedIn {
            temporary: false,
            ..
        })
    ));
    assert!(matches!(
        cancelled,
        Ok(AccountStatus::SignedIn {
            temporary: false,
            ..
        })
    ));
    assert!(account.site().unwrap().read().await.unwrap().is_some());
}

#[tokio::test]
async fn cancelling_never_waits_for_the_exchange_and_revokes_a_late_session() {
    let (account, listener) = waiting().await;
    make_due(&account).await;
    let (result, ()) = tokio::join!(account.status(), async {
        let socket = receive(&listener, "device/token").await;
        // Another status request must not begin a second exchange.
        assert!(matches!(
            timeout(Duration::from_secs(1), account.status()).await,
            Ok(Ok(AccountStatus::Pending { .. }))
        ));
        assert!(matches!(
            timeout(Duration::from_secs(1), account.cancel_sign_in()).await,
            Ok(Ok(AccountStatus::SignedOut))
        ));
        authorize(socket, &listener).await;
        reply(
            receive(&listener, "sign-out").await,
            "200 OK",
            r#"{"success":true}"#,
        )
        .await;
    });
    assert!(matches!(result, Ok(AccountStatus::SignedOut)));
    assert!(matches!(*account.login.lock().await, Login::Idle));
}
