use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::io::{self, Write};

#[derive(Clone, Copy)]
pub struct Output {
    pub json: bool,
}

impl Output {
    pub fn write(&self, value: &impl Serialize) -> Result<()> {
        let mut out = io::stdout().lock();
        if self.json {
            serde_json::to_writer(&mut out, value)?;
        } else {
            serde_json::to_writer_pretty(&mut out, value)?;
        }
        writeln!(out)?;
        out.flush()?;
        Ok(())
    }

    pub fn show(&self, value: &impl Serialize, human: impl FnOnce()) -> Result<()> {
        if self.json {
            self.write(value)
        } else {
            human();
            Ok(())
        }
    }
}

pub fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

pub fn safe(value: &str) -> String {
    // Remote text may include terminal control sequences or carriage returns.
    let mut result = String::with_capacity(value.len());
    for ch in value.chars() {
        if ch.is_control() && !matches!(ch, '\n' | '\t') {
            result.extend(ch.escape_default());
        } else {
            result.push(ch);
        }
    }
    result
}

pub fn cell(value: &Value, key: &str) -> String {
    safe(field(value, key)).replace(['\n', '\t'], " ")
}
