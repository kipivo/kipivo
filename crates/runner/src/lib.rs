/// Returns the runner crate's version.
pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::version;

    #[test]
    fn reports_the_workspace_version() {
        assert_eq!(version(), env!("CARGO_PKG_VERSION"));
    }
}
