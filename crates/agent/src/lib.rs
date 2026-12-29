//! Built-in Rust agent resilience, streaming providers, and orchestration loop (ADR-0001, ADR-0012).
#![forbid(unsafe_code)]

pub mod context;
pub mod jit;
pub mod loop_runner;
pub mod masking;
pub mod provider;
pub mod recovery;
pub mod repeat_guard;
pub mod runaway;
pub mod spill;
pub mod types;
