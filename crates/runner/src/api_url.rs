use anyhow::{Result, bail, ensure};
use url::Url;

pub fn api_url(value: &str) -> Result<Url> {
    runner_api_url(value, false)
}

pub(crate) fn runner_api_url(value: &str, docker_mock: bool) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| anyhow::anyhow!("invalid API URL"))?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/",
        "API URL must be an origin without credentials"
    );
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let docker_host = docker_mock && url.host_str() == Some("host.docker.internal");
    if url.scheme() != "https" && !(url.scheme() == "http" && (loopback || docker_host)) {
        bail!("API URL must use HTTPS, except on loopback");
    }
    Ok(url)
}

#[cfg(test)]
mod api_url_tests {
    use super::*;

    #[test]
    fn only_opted_in_docker_mock_can_use_the_host_gateway_over_http() {
        assert!(api_url("http://host.docker.internal:3000").is_err());
        assert!(runner_api_url("http://host.docker.internal:3000", true).is_ok());
        assert!(runner_api_url("http://host.docker.internal.example:3000", true).is_err());
        assert!(runner_api_url("http://user@host.docker.internal:3000", true).is_err());
    }
}
