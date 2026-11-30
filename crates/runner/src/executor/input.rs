use std::collections::HashSet;
use tokio::sync::mpsc;

pub(crate) const MAX_INPUTS: usize = 128;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RunInput {
    Steer(String),
    Queue(String),
}

pub(crate) struct RunInputPort {
    sender: mpsc::UnboundedSender<RunInput>,
    seen: HashSet<String>,
    steer: bool,
    queue: bool,
}

impl RunInputPort {
    pub(crate) fn channel(steer: bool, queue: bool) -> (Self, mpsc::UnboundedReceiver<RunInput>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        (
            Self {
                sender,
                seen: HashSet::new(),
                steer,
                queue,
            },
            receiver,
        )
    }

    pub(crate) fn accept(&mut self, id: String, input: RunInput) -> bool {
        if self.seen.contains(&id) {
            return true;
        }
        let supported = match input {
            RunInput::Steer(_) => self.steer,
            RunInput::Queue(_) => self.queue,
        };
        if !supported || self.seen.len() >= MAX_INPUTS || self.sender.send(input).is_err() {
            return false;
        }
        self.seen.insert(id);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_wrong_capabilities_and_deduplicates_input_on_reconnect() {
        let (mut port, mut rx) = RunInputPort::channel(false, true);
        assert!(!port.accept("steer".into(), RunInput::Steer("now".into())));
        assert!(port.accept("one".into(), RunInput::Queue("first".into())));
        assert!(port.accept("one".into(), RunInput::Queue("duplicate".into())));
        assert!(port.accept("two".into(), RunInput::Queue("second".into())));
        assert_eq!(rx.try_recv().unwrap(), RunInput::Queue("first".into()));
        assert_eq!(rx.try_recv().unwrap(), RunInput::Queue("second".into()));
        assert!(rx.try_recv().is_err());
    }
}
