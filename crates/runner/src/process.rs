//! Worker-scoped cancellation applies to every child, including nested Git commands.
use process_wrap::std::*;
use std::cell::RefCell;
use std::io::{self, Read};
use std::process::{Command, Output, Stdio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

thread_local! {
    static BUDGET: RefCell<Option<(Arc<AtomicBool>, Instant)>> = const { RefCell::new(None) };
}
pub fn with_budget<T>(stop: Arc<AtomicBool>, timeout_ms: u64, job: impl FnOnce() -> T) -> T {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(1, 86_400_000));
    BUDGET.set(Some((stop, deadline)));
    let result = job();
    BUDGET.set(None);
    result
}

fn check() -> io::Result<()> {
    BUDGET.with_borrow(|budget| {
        if let Some((stop, end)) = budget {
            if stop.load(Ordering::Acquire) {
                return Err(io::Error::other("Execution cancelled"));
            }
            if Instant::now() >= *end {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Execution timed out",
                ));
            }
        }
        Ok(())
    })
}

// Drain both pipes concurrently even when the retained output reaches the cap.
fn capture(mut pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<io::Result<Vec<u8>>> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        pipe.by_ref().take(8 * 1024 * 1024).read_to_end(&mut kept)?;
        if io::copy(&mut pipe, &mut io::sink())? > 0 {
            return Err(io::Error::other("Command output limit exceeded"));
        }
        Ok(kept)
    })
}
pub trait ManagedOutput {
    fn managed_output(self) -> io::Result<Output>;
}
impl ManagedOutput for Command {
    fn managed_output(mut self) -> io::Result<Output> {
        check()?;
        self.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut cmd = CommandWrap::from(self);
        #[cfg(unix)]
        cmd.wrap(ProcessGroup::leader());
        #[cfg(windows)]
        cmd.wrap(JobObject);
        let mut child = cmd.spawn()?;
        let out = capture(child.stdout().take().unwrap());
        let err = capture(child.stderr().take().unwrap());
        loop {
            if let Err(error) = check() {
                let _ = child.start_kill();
                let _ = child.wait();
                return Err(error);
            }
            if let Some(status) = child.try_wait()? {
                // Background descendants may still own the pipes.
                let _ = child.start_kill();
                let stdout = out
                    .join()
                    .map_err(|_| io::Error::other("stdout reader failed"))??;
                let stderr = err
                    .join()
                    .map_err(|_| io::Error::other("stderr reader failed"))??;
                return Ok(Output {
                    status,
                    stdout,
                    stderr,
                });
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
