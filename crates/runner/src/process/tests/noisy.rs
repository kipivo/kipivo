use super::*;

const LIMIT: usize = 1024;
const NOISE: &str = "yes stdout | head -n 32768; yes stderr | head -n 32768 >&2";

#[tokio::test]
async fn drains_both_pipes_after_the_output_limit() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut shell = command("/bin/sh", dir.path());
    shell.args(["-c", NOISE]);
    let output = complete(
        run(
            shell,
            None,
            LIMIT,
            Duration::from_secs(5),
            &CancellationToken::new(),
        )
        .await,
    )?;
    assert!(output.truncated && output.stdout_truncated);
    assert_eq!(output.stdout, "stdout\n".repeat(LIMIT)[..LIMIT]);
    assert_eq!(output.stderr, "stderr\n".repeat(LIMIT)[..LIMIT]);
    Ok(())
}

async fn noisy_group_is_killed(cancelled: bool) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let script = format!(
        "(trap '' TERM; touch child-ready; while [ ! -f release ]; do sleep 0.02; done; touch escaped) &
        {NOISE}; touch output-drained; wait"
    );
    let mut shell = command("/bin/sh", dir.path());
    shell.args(["-c", &script]);
    let cancel = CancellationToken::new();
    let readiness = async {
        loop {
            if dir.path().join("output-drained").is_file()
                && dir.path().join("child-ready").is_file()
            {
                if cancelled {
                    cancel.cancel();
                }
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let timeout = if cancelled { 5 } else { 2 };
    let (result, ready) = tokio::join!(
        run(shell, None, LIMIT, Duration::from_secs(timeout), &cancel),
        tokio::time::timeout(Duration::from_secs(5), readiness),
    );
    std::fs::write(dir.path().join("release"), "")?;
    ready?;
    if cancelled {
        assert!(matches!(result, Err(ProcessError::Cancelled)));
    } else {
        assert!(matches!(result, Err(ProcessError::Timeout)));
    }
    // A descendant that survived group cleanup would now be able to write.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!dir.path().join("escaped").exists());
    Ok(())
}

#[tokio::test]
async fn timeout_terminates_the_process_group_after_truncation() -> Result<()> {
    noisy_group_is_killed(false).await
}

#[tokio::test]
async fn cancellation_terminates_the_process_group_after_truncation() -> Result<()> {
    noisy_group_is_killed(true).await
}
