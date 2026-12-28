//! Each request is a big-endian length followed by operation NUL target.
//! Replies are length-delimited bytes (including Git NULs) or a failure sentinel.
use std::io::{self, Read, Write};

const MAX_REQUEST: usize = 16 << 10;
const MAX_REPLY: usize = 1 << 20;
const FAILED: u32 = u32::MAX;

pub fn exchange(
    input: &mut impl Read,
    output: &mut impl Write,
    mut query: impl FnMut(&str, &str) -> Result<Vec<u8>, String>,
) -> io::Result<()> {
    let mut data = [0; MAX_REQUEST];
    let mut header = [0; 4];
    while input.read(&mut header[..1])? != 0 {
        input.read_exact(&mut header[1..])?;
        let n = u32::from_be_bytes(header) as usize;
        let frame = data.get_mut(..n).ok_or(io::ErrorKind::InvalidData)?;
        input.read_exact(frame)?;
        let reply = std::str::from_utf8(frame)
            .ok()
            .and_then(|s| s.split_once('\0'))
            .and_then(|(op, target)| query(op, target).ok());
        match reply {
            Some(bytes) if bytes.len() <= MAX_REPLY => {
                output.write_all(&(bytes.len() as u32).to_be_bytes())?;
                output.write_all(&bytes)?;
            }
            _ => output.write_all(&FAILED.to_be_bytes())?,
        }
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(data: &[u8]) -> Vec<u8> {
        let mut bytes = (data.len() as u32).to_be_bytes().to_vec();
        bytes.extend_from_slice(data);
        bytes
    }

    #[test]
    fn rejects_overlong_and_incomplete_requests_before_dispatch() {
        for (input, expected) in [
            (vec![0, 0], io::ErrorKind::UnexpectedEof),
            (vec![0, 0, 0, 3, 1], io::ErrorKind::UnexpectedEof),
            (
                ((MAX_REQUEST + 1) as u32).to_be_bytes().to_vec(),
                io::ErrorKind::InvalidData,
            ),
        ] {
            let mut output = Vec::new();
            let err =
                exchange(&mut input.as_slice(), &mut output, |_, _| unreachable!()).unwrap_err();
            assert_eq!(err.kind(), expected);
            assert!(output.is_empty());
        }
    }

    #[test]
    fn failures_are_opaque_and_preserve_the_next_binary_reply() {
        let input = [
            frame(b"\xff\0"),
            frame(b"missing-separator"),
            frame(b"error\0"),
            frame(b"large\0"),
            frame(b"ok\0path"),
        ]
        .concat();
        let mut output = Vec::new();
        exchange(&mut input.as_slice(), &mut output, |op, target| {
            match (op, target) {
                ("error", "") => Err("internal details".into()),
                ("large", "") => Ok(vec![0; MAX_REPLY + 1]),
                ("ok", "path") => Ok(b"one\0two\0".to_vec()),
                _ => unreachable!(),
            }
        })
        .unwrap();
        let mut expected = FAILED.to_be_bytes().repeat(4);
        expected.extend(frame(b"one\0two\0"));
        assert_eq!(output, expected);
    }
}
