use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Result, ensure};

const MAX_DIRECTORIES: usize = 512;
const MAX_RESULTS: usize = 64;

#[derive(serde::Serialize)]
pub struct RepositoryCandidate {
    pub path: PathBuf,
    pub label: String,
    pub ready: bool,
}

pub async fn scan_local_repositories(path: &Path) -> Result<Vec<RepositoryCandidate>> {
    scan_repositories_to_depth(path, 2).await
}

pub async fn scan_repositories_to_depth(
    path: &Path,
    max_depth: usize,
) -> Result<Vec<RepositoryCandidate>> {
    let root = path.canonicalize()?;
    ensure!(root.is_dir(), "repository scan root must be a directory");
    let mut directories = vec![(root.clone(), 0)];
    let mut result = Vec::new();
    let mut visited = 0;
    while let Some((directory, depth)) = directories.pop() {
        visited += 1;
        if visited > MAX_DIRECTORIES || result.len() == MAX_RESULTS {
            break;
        }
        if directory
            .join(".git")
            .symlink_metadata()
            .is_ok_and(|meta| !meta.file_type().is_symlink() && (meta.is_dir() || meta.is_file()))
        {
            let ready = super::inspect_repository(&directory)
                .await
                .is_ok_and(|repo| repo.path == directory);
            let label = if directory == root {
                root.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            } else {
                directory
                    .strip_prefix(&root)?
                    .to_string_lossy()
                    .into_owned()
            };
            result.push(RepositoryCandidate {
                path: directory,
                label,
                ready,
            });
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&directory) {
            let mut children = entries
                .filter_map(std::result::Result::ok)
                .take(MAX_DIRECTORIES)
                .filter(|entry| {
                    !entry.file_name().to_string_lossy().starts_with('.')
                        && entry
                            .file_type()
                            .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
                })
                .map(|entry| (entry.path(), depth + 1))
                .collect::<Vec<_>>();
            children.sort_unstable_by(|left, right| right.0.cmp(&left.0));
            directories.append(&mut children);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn scan_checks_depth_skips_symlinks_and_reports_missing_origin() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("root");
        for relative in ["project", "group/project", "group/deep/project", ".hidden"] {
            let repo = root.join(relative);
            fs::create_dir_all(&repo)?;
            super::super::git(&repo, &["init", "-b", "main"]).await?;
            if relative == "group/project" {
                super::super::git(
                    &repo,
                    &[
                        "-c",
                        "user.name=Test",
                        "-c",
                        "user.email=test@example.invalid",
                        "commit",
                        "--allow-empty",
                        "-m",
                        "fixture",
                    ],
                )
                .await?;
                super::super::git(
                    &repo,
                    &[
                        "remote",
                        "add",
                        "origin",
                        "https://example.invalid/test.git",
                    ],
                )
                .await?;
            }
        }
        let outside = temp.path().join("outside");
        fs::create_dir(&outside)?;
        super::super::git(&outside, &["init", "-b", "main"]).await?;
        std::os::unix::fs::symlink(outside, root.join("symlink"))?;
        let result = scan_local_repositories(&root).await?;
        assert_eq!(
            result
                .iter()
                .map(|item| (item.label.as_str(), item.ready))
                .collect::<Vec<_>>(),
            vec![("group/project", true), ("project", false)]
        );
        Ok(())
    }
}
