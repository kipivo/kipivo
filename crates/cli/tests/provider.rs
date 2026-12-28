use std::process::Command;

#[test]
fn adding_a_provider_only_uses_an_explicit_key() {
    let profile = tempfile::tempdir().unwrap();
    let add = |url: &str, extra: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_kipivo-cli"))
            .env("KIPIVO_DATA_DIR", profile.path())
            .env("KIPIVO_API_KEY", "unrelated-fixture")
            .args([
                "provider",
                "add",
                "--name",
                "Fixture",
                "--model",
                "fixture",
                "--base-url",
                url,
            ])
            .args(extra)
            .output()
            .unwrap();
        for bytes in [&result.stdout, &result.stderr] {
            let output = String::from_utf8_lossy(bytes);
            assert!(!output.contains("unrelated-fixture") && !output.contains("chosen-fixture"));
        }
        result.status.success()
    };
    assert!(add("http://127.0.0.1:8080/v1", &[]));
    assert!(!add("https://example.invalid/v1", &[]));
    assert!(add(
        "https://example.invalid/v1",
        &["--api-key", "chosen-fixture"]
    ));
    let saved = kipivo_core::providers::load_providers(profile.path()).unwrap();
    assert_eq!(saved.len(), 2);
    assert!(saved.iter().all(|p| if p.base_url.starts_with("http://") {
        p.api_key.is_empty()
    } else {
        p.api_key == "chosen-fixture"
    }));
}
