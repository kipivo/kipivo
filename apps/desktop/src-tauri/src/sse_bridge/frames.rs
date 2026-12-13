use super::SseFramePayload;
pub(super) struct SseLineParser {
    line: Vec<u8>,
    size: usize,
    workspace_id: String,
    current_event: String,
    data_lines: Vec<String>,
}

impl SseLineParser {
    pub(super) fn new(workspace_id: String) -> Self {
        Self {
            workspace_id,
            size: 0,
            line: Vec::new(),
            current_event: "message".to_string(),
            data_lines: Vec::new(),
        }
    }

    // Body frames may split a line or even a UTF-8 code point.
    pub(super) fn feed(
        &mut self,
        bytes: &[u8],
        emit: &impl Fn(SseFramePayload),
    ) -> std::io::Result<()> {
        for part in bytes.split_inclusive(|b| *b == b'\n') {
            self.size += part.len();
            if self.size > 16 * 1024 * 1024 {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            self.line.extend_from_slice(part);
            if part.ends_with(b"\n") {
                let mut line = std::mem::take(&mut self.line);
                let text =
                    std::str::from_utf8(&line).map_err(|_| std::io::ErrorKind::InvalidData)?;
                if let Some(frame) = self.push_line(text) {
                    emit(frame);
                }
                line.clear();
                self.line = line;
            }
        }
        Ok(())
    }
    fn push_line(&mut self, raw_line: &str) -> Option<SseFramePayload> {
        let line = raw_line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            self.size = 0;
            if self.data_lines.is_empty() {
                self.current_event = "message".to_string();
                return None;
            }
            let payload = SseFramePayload {
                workspace_id: self.workspace_id.clone(),
                event_name: self.current_event.clone(),
                data_json: self.data_lines.join("\n"),
            };
            self.current_event = "message".to_string();
            self.data_lines.clear();
            return Some(payload);
        }
        if line.starts_with(':') {
            return None;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            self.current_event = rest.strip_prefix(' ').unwrap_or(rest).to_string();
        } else if let Some(rest) = line.strip_prefix("data:") {
            self.data_lines
                .push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_line_parser_extracts_named_events_and_skips_comments() {
        let mut parser = SseLineParser::new("ws_1".to_string());
        assert_eq!(parser.push_line(": connected workspace=ws_1\n"), None);
        assert_eq!(parser.push_line("\n"), None);
        assert_eq!(parser.push_line("event: workspace_event\n"), None);
        assert_eq!(
            parser.push_line("data: {\"seq\":1,\"kind\":\"run.started\"}\n"),
            None
        );
        let frame = parser.push_line("\n").expect("should emit frame");
        assert_eq!(frame.workspace_id, "ws_1");
        assert_eq!(frame.event_name, "workspace_event");
        assert_eq!(frame.data_json, "{\"seq\":1,\"kind\":\"run.started\"}");
    }
}
