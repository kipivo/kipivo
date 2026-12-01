use anyhow::{Result, anyhow};
use kipivo_runner::{Home, LOG_GENERATIONS, MAX_LOG_BYTES, Redactor, open_daemon_log};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    os::unix::fs::MetadataExt,
    time::Duration,
};

const ANCHOR_BYTES: usize = 64;

pub(super) async fn run(home: &Home, lines: usize, follow: bool) -> Result<()> {
    let result = stream(home, lines, follow).await;
    match result {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => Ok(()),
        Err(_) => Err(anyhow!(
            "Could not read or print the daemon log. Check its permissions."
        )),
    }
}

async fn stream(home: &Home, lines: usize, follow: bool) -> io::Result<()> {
    let mut out = io::stdout().lock();
    let Some(mut cursor) = current(home)? else {
        writeln!(
            out,
            "No daemon log yet. Start the runner with kipivo daemon."
        )?;
        return Ok(());
    };
    let mut redactor = home
        .credentials()
        .ok()
        .flatten()
        .map(|credentials| Redactor::new(credentials.runner_token))
        .unwrap_or_default();
    if let Ok(Some(session)) = home.user_session() {
        redactor = redactor.with_token(session.access_token);
    }
    let batch = cursor.read(!follow)?;
    let start = batch.iter().filter(|&&byte| byte == b'\n').count()
        + usize::from(!batch.is_empty() && !batch.ends_with(b"\n"));
    write_lines(&batch, start.saturating_sub(lines), &redactor, &mut out)?;
    out.flush()?;
    if follow {
        let interrupt = tokio::signal::ctrl_c();
        tokio::pin!(interrupt);
        let mut ticks = tokio::time::interval(Duration::from_millis(200));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                result = &mut interrupt => return result,
                _ = ticks.tick() => {
                    cursor = poll(home, cursor, &redactor, &mut out)?;
                    out.flush()?;
                }
            }
        }
    }
    Ok(())
}

struct Cursor {
    file: File,
    key: (u64, u64),
    position: u64,
    anchor: Vec<u8>,
}

impl Cursor {
    fn new(file: File) -> io::Result<Self> {
        let metadata = file.metadata()?;
        Ok(Self {
            file,
            key: (metadata.dev(), metadata.ino()),
            position: 0,
            anchor: Vec::new(),
        })
    }

    fn read(&mut self, include_partial: bool) -> io::Result<Vec<u8>> {
        let length = self.file.metadata()?.len();
        if length > MAX_LOG_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "daemon log exceeds its limit",
            ));
        }
        if length < self.position || !self.anchor_matches()? {
            self.position = 0;
            self.anchor.clear();
        }
        self.file.seek(SeekFrom::Start(self.position))?;
        let mut bytes = Vec::new();
        (&mut self.file)
            .take(MAX_LOG_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_LOG_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "daemon log exceeds its limit",
            ));
        }
        if !include_partial {
            bytes.truncate(
                bytes
                    .iter()
                    .rposition(|&byte| byte == b'\n')
                    .map_or(0, |index| index + 1),
            );
        }
        self.position += bytes.len() as u64;
        if !bytes.is_empty() {
            let keep = (self.position as usize).min(ANCHOR_BYTES);
            self.file
                .seek(SeekFrom::Start(self.position - keep as u64))?;
            self.anchor.resize(keep, 0);
            if let Err(error) = self.file.read_exact(&mut self.anchor)
                && error.kind() != io::ErrorKind::UnexpectedEof
            {
                return Err(error);
            }
        }
        Ok(bytes)
    }

    fn anchor_matches(&mut self) -> io::Result<bool> {
        if self.anchor.is_empty() {
            return Ok(true);
        }
        self.file
            .seek(SeekFrom::Start(self.position - self.anchor.len() as u64))?;
        let mut bytes = [0; ANCHOR_BYTES];
        match self.file.read_exact(&mut bytes[..self.anchor.len()]) {
            Ok(()) => Ok(bytes[..self.anchor.len()] == self.anchor),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
            Err(error) => Err(error),
        }
    }
}

fn open(home: &Home, generation: usize) -> io::Result<Option<Cursor>> {
    match open_daemon_log(home, generation) {
        Ok(file) => Cursor::new(file).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn current(home: &Home) -> io::Result<Option<Cursor>> {
    open(home, 0)
}

fn poll(
    home: &Home,
    mut previous: Cursor,
    redactor: &Redactor,
    out: &mut impl Write,
) -> io::Result<Cursor> {
    let next = current(home)?;
    write_lines(&previous.read(false)?, 0, redactor, out)?;
    let Some(mut next) = next.filter(|next| next.key != previous.key) else {
        return Ok(previous);
    };
    // Replay any intervening rotations still retained, oldest first.
    let mut intervening = Vec::new();
    for generation in 1..=LOG_GENERATIONS {
        if let Some(log) = open(home, generation)? {
            if log.key == previous.key {
                break;
            }
            if log.key == next.key {
                intervening.clear();
            } else {
                intervening.push(log);
            }
        }
    }
    for mut log in intervening.into_iter().rev() {
        write_lines(&log.read(false)?, 0, redactor, out)?;
    }
    write_lines(&next.read(false)?, 0, redactor, out)?;
    Ok(next)
}

fn write_lines(
    bytes: &[u8],
    skip: usize,
    redactor: &Redactor,
    out: &mut impl Write,
) -> io::Result<()> {
    for line in bytes.split_inclusive(|&byte| byte == b'\n').skip(skip) {
        let line = line.strip_suffix(b"\n").unwrap_or(line);
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let text = String::from_utf8_lossy(line);
        writeln!(out, "{}", redactor.text(&text))?;
    }
    Ok(())
}
