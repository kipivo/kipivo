use std::{
    collections::{BTreeMap, HashSet},
    sync::{Arc, Mutex},
};

use tokio::sync::{Notify, oneshot};
use tokio_util::sync::CancellationToken;

use crate::wire::{
    ApprovalContext, ApprovalDecision, ApprovalKind, ApprovalQuestion, ApprovalReply,
    ApprovalTarget, RunnerMessage,
};

#[derive(Default)]
pub(crate) struct ApprovalDetails {
    pub(crate) context: Option<ApprovalContext>,
    pub(crate) patch_preview: Option<String>,
    pub(crate) patch_truncated: Option<bool>,
    pub(crate) questions: Option<Vec<ApprovalQuestion>>,
    pub(crate) plan_markdown: Option<String>,
}

pub(crate) struct PermissionRequest {
    pub(crate) kind: ApprovalKind,
    pub(crate) target: ApprovalTarget,
    pub(crate) description: Option<String>,
    pub(crate) details: ApprovalDetails,
}

struct Pending {
    run_id: String,
    request: PermissionRequest,
    reply: oneshot::Sender<ApprovalReply>,
    cancel: CancellationToken,
}

#[derive(Default)]
struct PendingRequests {
    // Retain the negotiated capability through a disconnect. Each socket gates sending
    // independently, and a welcome without the capability rejects outstanding requests.
    supported: bool,
    interactive: bool,
    waiting: BTreeMap<String, Pending>,
}

#[derive(Clone, Default)]
pub(crate) struct Approvals {
    pending: Arc<Mutex<PendingRequests>>,
    pub(crate) ready: Arc<Notify>,
}

impl Approvals {
    pub(crate) fn set_supported(&self, supported: bool) {
        let mut pending = self.pending.lock().expect("approval lock");
        pending.supported = supported;
        if !supported {
            pending.waiting.clear();
        }
    }

    pub(crate) fn set_interactive(&self, enabled: bool) {
        let mut pending = self.pending.lock().expect("approval lock");
        pending.interactive = enabled;
        if !enabled {
            pending
                .waiting
                .retain(|_, entry| !entry.request.kind.requires_answer());
        }
    }

    pub(crate) fn unsent(&self, sent: &mut HashSet<String>) -> Vec<(String, RunnerMessage)> {
        let pending = self.pending.lock().expect("approval lock");
        sent.retain(|id| pending.waiting.contains_key(id));
        pending
            .waiting
            .iter()
            .filter(|(id, entry)| !sent.contains(*id) && !entry.cancel.is_cancelled())
            .map(|(request_id, entry)| {
                (
                    request_id.clone(),
                    RunnerMessage::ApprovalRequest {
                        run_id: entry.run_id.clone(),
                        request_id: request_id.clone(),
                        kind: entry.request.kind,
                        target: entry.request.target.clone(),
                        description: entry.request.description.clone(),
                        context: pending
                            .interactive
                            .then(|| entry.request.details.context.clone())
                            .flatten(),
                        patch_preview: pending
                            .interactive
                            .then(|| entry.request.details.patch_preview.clone())
                            .flatten(),
                        patch_truncated: pending
                            .interactive
                            .then_some(entry.request.details.patch_truncated)
                            .flatten(),
                        questions: entry.request.details.questions.clone(),
                        plan_markdown: entry.request.details.plan_markdown.clone(),
                    },
                )
            })
            .collect()
    }

    pub(crate) fn decide(
        &self,
        run_id: &str,
        request_id: &str,
        mut decision: ApprovalReply,
    ) -> bool {
        let mut pending = self.pending.lock().expect("approval lock");
        let Some(entry) = pending.waiting.get(request_id) else {
            return false;
        };
        if entry.run_id != run_id || entry.cancel.is_cancelled() {
            return false;
        }
        if !pending.interactive {
            decision.note = None;
            decision.answers = None;
        }
        if let Some(entry) = pending.waiting.remove(request_id) {
            let _ = entry.reply.send(decision);
        }
        true
    }

    pub(crate) fn port(&self, run_id: String, cancel: CancellationToken) -> PermissionPort {
        PermissionPort {
            approvals: self.clone(),
            run_id,
            cancel,
        }
    }
}

#[derive(Clone)]
pub(crate) struct PermissionPort {
    approvals: Approvals,
    run_id: String,
    cancel: CancellationToken,
}

impl PermissionPort {
    pub(crate) async fn decide(&self, request: PermissionRequest) -> ApprovalReply {
        let (reply, response) = oneshot::channel();
        let request_id = {
            let mut pending = self.approvals.pending.lock().expect("approval lock");
            if !pending.supported
                || (!pending.interactive && request.kind.requires_answer())
                || self.cancel.is_cancelled()
            {
                return ApprovalDecision::Reject.into();
            }
            let request_id = uuid::Uuid::now_v7().to_string();
            pending.waiting.insert(
                request_id.clone(),
                Pending {
                    run_id: self.run_id.clone(),
                    request,
                    reply,
                    cancel: self.cancel.clone(),
                },
            );
            request_id
        };
        let _waiting = Waiting {
            approvals: self.approvals.clone(),
            request_id,
        };
        self.approvals.ready.notify_one();
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => ApprovalDecision::Reject.into(),
            result = response => result.unwrap_or_else(|_| ApprovalDecision::Reject.into()),
        }
    }

    pub(crate) fn interactive(&self) -> bool {
        self.approvals
            .pending
            .lock()
            .expect("approval lock")
            .interactive
    }

    pub(crate) fn cancellation(&self) -> &CancellationToken {
        &self.cancel
    }

    pub(crate) async fn cancelled(&self) {
        self.cancel.cancelled().await;
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }
}

struct Waiting {
    approvals: Approvals,
    request_id: String,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.approvals
            .pending
            .lock()
            .expect("approval lock")
            .waiting
            .remove(&self.request_id);
        self.approvals.ready.notify_one();
    }
}
