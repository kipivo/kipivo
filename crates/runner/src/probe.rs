use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

use crate::process;

pub(crate) async fn command_version(program: &str, args: &[&str]) -> Option<String> {
    let mut command = process::command(program, Path::new("/"));
    command.args(args);
    let output = process::complete(
        process::run(
            command,
            None,
            4096,
            Duration::from_secs(2),
            &CancellationToken::new(),
        )
        .await,
    )
    .ok()?;
    version_number(&output.stdout)
}

// Only emit the numeric version, never an unchecked subprocess or ACP response string.
pub(crate) fn version_number(text: &str) -> Option<String> {
    text.split_ascii_whitespace().find_map(|word| {
        let word = word.strip_prefix('v').unwrap_or(word);
        let core = word.split(['-', '+']).next()?;
        let mut count = 0;
        for part in core.split('.') {
            if part.is_empty() || part.len() > 5 || !part.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            count += 1;
        }
        (2..=4).contains(&count).then(|| core.to_owned())
    })
}

pub async fn git_version() -> Option<String> {
    command_version("git", &["--version"]).await
}
