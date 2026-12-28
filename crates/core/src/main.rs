//! The single process entry point. Only an explicit exec invocation can
//! start a sandboxed command. The persistent reader accepts read operations.
#![forbid(unsafe_code)]

use std::env;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        eprintln!("{}", kipivo_core::usage());
        return ExitCode::from(2);
    };

    match kipivo_core::dispatch(cmd, rest) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("kipivo-core: {message}");
            ExitCode::from(1)
        }
    }
}
