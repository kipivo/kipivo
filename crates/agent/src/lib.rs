//! The native host owns the conversation. An adapter owns its private resume handle.
mod codex;
mod protocol;

use std::path::Path;
use tokio::sync::watch;

pub use codex::Codex;
pub use protocol::{AgentError, Event};

pub struct Request<'a, T> {
    pub directory: &'a Path,
    pub thread: Option<&'a T>,
    pub prompt: &'a str,
}

/// Run one turn. Returning false from the sink interrupts delivery.
/// Only a successful turn supplies a replacement handle to the host.
pub trait Provider: Send + Sync {
    type Thread: Clone + Send + Sync;

    fn send(
        &self,
        request: Request<'_, Self::Thread>,
        cancel: watch::Receiver<bool>,
        emit: impl FnMut(Event) -> bool + Send,
    ) -> impl Future<Output = Result<Self::Thread, AgentError>> + Send;
}
