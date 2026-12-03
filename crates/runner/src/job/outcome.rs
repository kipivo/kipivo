use serde::{Deserialize, Serialize};

use crate::{
    terminal_log::RawLogArtifact,
    wire::{
        ArtifactKind, ExecutionError, ExecutionTimings, Finished, MergeStrategy, MergeTimings,
        RunnerMessage,
    },
};

use super::bounded;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Outcome {
    Ready {
        head: Option<String>,
        #[serde(default)]
        checkpoint_sha: Option<String>,
        summary: String,
        diff: String,
        diff_truncated: bool,
        #[serde(default)]
        diff_file_id: Option<String>,
        checks: String,
        #[serde(default)]
        preview_file_id: Option<String>,
        #[serde(default)]
        evidence: RunEvidence,
    },
    Failed {
        code: ExecutionError,
        summary: String,
        #[serde(default)]
        evidence: RunEvidence,
    },
    Cancelled,
    Merged {
        head: String,
        sha: String,
        #[serde(default)]
        strategy: MergeStrategy,
        #[serde(default)]
        timings: Option<MergeTimings>,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct RunEvidence {
    pub(super) timings: ExecutionTimings,
    pub(super) raw: Option<RawLogArtifact>,
    pub(super) visual: Option<String>,
    #[serde(default)]
    pub(crate) changed_files: Option<Vec<String>>,
}

impl RunEvidence {
    fn timings(&self) -> Option<ExecutionTimings> {
        let timings = &self.timings;
        (timings.worktree_ms.is_some() || timings.executor_ms.is_some() || timings.checks.is_some())
            .then(|| timings.clone())
    }

    fn artifacts(&self, run: &str) -> impl Iterator<Item = RunnerMessage> {
        [
            self.raw.as_ref().map(|log| RunnerMessage::Artifact {
                run_id: run.into(),
                kind: ArtifactKind::RawLog,
                content: log.content.clone(),
                truncated: log.truncated,
                file_id: log.file_id.clone(),
            }),
            self.visual
                .as_ref()
                .map(|manifest| RunnerMessage::Artifact {
                    run_id: run.into(),
                    kind: ArtifactKind::VisualPreview,
                    content: manifest.clone(),
                    truncated: false,
                    file_id: None,
                }),
        ]
        .into_iter()
        .flatten()
    }
}

impl Outcome {
    pub(crate) fn messages(&self, run: &str) -> Vec<RunnerMessage> {
        let (artifact, finished, evidence) = match self {
            Self::Ready {
                head,
                checkpoint_sha,
                summary,
                diff,
                diff_truncated,
                diff_file_id,
                checks,
                preview_file_id,
                evidence,
            } => (
                [
                    Some(RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Diff,
                        content: diff.clone(),
                        truncated: *diff_truncated,
                        file_id: diff_file_id.clone(),
                    }),
                    Some(RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Checks,
                        content: checks.clone(),
                        truncated: false,
                        file_id: None,
                    }),
                    preview_file_id
                        .as_ref()
                        .map(|file_id| RunnerMessage::Artifact {
                            run_id: run.into(),
                            kind: ArtifactKind::Preview,
                            content: String::new(),
                            truncated: false,
                            file_id: Some(file_id.clone()),
                        }),
                ]
                .into_iter()
                .flatten()
                .collect(),
                Finished::Ok {
                    run_id: run.into(),
                    head_sha: head.clone(),
                    checkpoint_sha: checkpoint_sha.clone(),
                    changed_files: evidence.changed_files.clone(),
                    summary: summary.clone(),
                    timings: evidence.timings(),
                },
                evidence,
            ),
            Self::Failed {
                code,
                summary,
                evidence,
            } => (
                Vec::new(),
                Finished::Error {
                    run_id: run.into(),
                    head_sha: None,
                    summary: summary.clone(),
                    error_code: *code,
                    timings: evidence.timings(),
                },
                evidence,
            ),
            Self::Cancelled => return vec![RunnerMessage::Cancelled { run_id: run.into() }],
            Self::Merged { sha, timings, .. } => {
                return vec![RunnerMessage::Merged {
                    run_id: run.into(),
                    merged_sha: sha.clone(),
                    timings: *timings,
                }];
            }
        };
        artifact
            .into_iter()
            .chain(evidence.artifacts(run))
            .chain([RunnerMessage::Finished(finished)])
            .collect()
    }

    pub(crate) fn failed(code: ExecutionError, summary: String) -> Self {
        Self::Failed {
            code,
            summary: bounded(summary, 16 * 1024).0,
            evidence: RunEvidence::default(),
        }
    }
}
