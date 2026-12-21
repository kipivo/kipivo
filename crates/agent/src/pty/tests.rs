use super::*;
use std::{sync::mpsc, thread, time::Duration};

const SIZE: Size = Size { cols: 83, rows: 27 };

#[test]
fn an_interrupted_system_call_keeps_the_terminal_open() {
    struct Interrupted(bool);
    impl Read for Interrupted {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if std::mem::take(&mut self.0) {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            buffer[0] = b'x';
            Ok(1)
        }
    }
    let io = TerminalIo {
        reader: Arc::new(Mutex::new(Box::new(Interrupted(true)))),
        writer: Arc::new(Mutex::new(Box::new(std::io::sink()))),
    };
    assert_eq!(io.read().unwrap(), b"x");
}

fn shell(script: &str) -> (Terminal, mpsc::Receiver<Vec<u8>>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    let mut cmd = CommandBuilder::new("/bin/sh");
    cmd.args(["-c", script]);
    cmd.env("HOME", &cwd);
    let terminal = Terminal::spawn(&cwd, SIZE, cmd).unwrap();
    let io = terminal.io();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        loop {
            let bytes = io.read().unwrap();
            let done = bytes.is_empty();
            if tx.send(bytes).is_err() || done {
                return;
            }
        }
    });
    (terminal, rx, dir)
}

fn through(rx: &mpsc::Receiver<Vec<u8>>, suffix: &[u8]) -> Vec<u8> {
    let mut result = Vec::new();
    loop {
        let next = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("PTY stalled");
        result.extend_from_slice(&next);
        if result.ends_with(suffix) {
            return result;
        }
        assert!(!next.is_empty(), "unexpected EOF");
    }
}

#[test]
fn shell_has_a_real_tty_in_the_selected_folder_and_transfers_raw_bytes() {
    let (term, output, _dir) = shell(
        r#"
        test -t 0 && test -t 1 && test -t 2 && test "$HOME" = "$PWD" || exit 1
        stty raw -echo
        stty size
        printf 'ready'
        dd bs=1 count=7 2>/dev/null
        stty size
        printf 'done' >&2
    "#,
    );
    assert_eq!(through(&output, b"ready"), b"27 83\nready");
    term.resize(Size { cols: 91, rows: 31 }).unwrap();
    let bytes = b"\x1b[A\0\xe4\xbd\xa0";
    term.io().write(bytes).unwrap();
    assert_eq!(
        through(&output, b"done"),
        [bytes.as_slice(), b"31 91\ndone"].concat()
    );
    assert!(
        output
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn ctrl_c_interrupts_a_foreground_read() {
    let (term, output, _dir) =
        shell(r#"stty -echo; trap 'printf interrupted; exit' INT; printf ready; read -r line"#);
    through(&output, b"ready");
    term.io().write(&[3]).unwrap();
    through(&output, b"interrupted");
}

#[test]
fn close_releases_pending_reads_even_if_a_job_owns_the_terminal() {
    let (term, output, _dir) = shell("sleep 30 & printf ready; wait");
    through(&output, b"ready");
    drop(term);
    assert!(
        output
            .recv_timeout(Duration::from_secs(3))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn size_directory_and_raw_input_are_bounded() {
    let (term, output, _dir) = shell("printf ready; read -r line");
    through(&output, b"ready");
    for size in [
        Size { cols: 0, rows: 1 },
        Size {
            cols: 80,
            rows: u16::MAX,
        },
    ] {
        assert_eq!(term.resize(size), Err(TerminalInvalidInput));
    }
    for data in [vec![], vec![0; CHUNK + 1]] {
        assert_eq!(term.io().write(&data), Err(TerminalInvalidInput));
    }
    assert!(matches!(
        Terminal::open(Path::new("."), SIZE),
        Err(TerminalUnavailable)
    ));
}

#[test]
fn closing_a_shell_stops_an_unresponsive_job_in_its_group() {
    let (term, output, dir) =
        shell("trap '' HUP; (sleep 0.6; touch orphaned) & printf ready; wait");
    through(&output, b"ready");
    drop(term);
    assert!(
        output
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .is_empty()
    );
    thread::sleep(Duration::from_millis(850));
    assert!(
        !dir.path().join("orphaned").exists(),
        "the shell left its job running"
    );
}

#[test]
fn a_reload_can_close_a_shell_before_the_first_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = CommandBuilder::new("/bin/sh");
    cmd.args(["-c", "printf prompt; touch ready; read -r line"]);
    let term = Terminal::spawn(dir.path(), SIZE, cmd).unwrap();
    let ready = dir.path().join("ready");
    let start = std::time::Instant::now();
    while !ready.exists() {
        assert!(start.elapsed() < Duration::from_secs(3));
        thread::sleep(Duration::from_millis(10));
    }
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        drop(term);
        tx.send(()).unwrap();
    });
    rx.recv_timeout(Duration::from_secs(3))
        .expect("stalled reaping a shell with unread output");
}
