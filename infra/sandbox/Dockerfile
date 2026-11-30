# syntax=docker/dockerfile:1
FROM rust:1.95.0-trixie AS runner
WORKDIR /src
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY crates/runner crates/runner
COPY crates/cli crates/cli
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    cargo build --locked --release --package kipivo-cli && \
    install -D -m 0755 target/release/kipivo /out/kipivo

FROM node:24-trixie-slim
RUN apt-get -o Acquire::Retries=4 update \
    && apt-get -o Acquire::Retries=4 install -y --no-install-recommends \
    ca-certificates chromium-headless-shell curl fonts-liberation git gosu make \
    openssh-client python3 python3-venv tini \
    && rm -rf /var/lib/apt/lists/* \
    && git config --system user.name "Kipivo Runner" \
    && git config --system user.email "runner@kipivo.local" \
    && groupadd --gid 10001 kipivo-executor \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /var/lib/kipivo/executor kipivo-executor \
    && groupadd --gid 10002 kipivo-browser \
    && useradd --uid 10002 --gid 10002 --no-create-home --home-dir /var/lib/kipivo/browser kipivo-browser
COPY --from=runner /out/kipivo /usr/local/bin/kipivo
COPY infra/sandbox/ /opt/kipivo-sandbox/
RUN ln -s /opt/kipivo-sandbox/start.mjs /usr/local/bin/kipivo-sandbox-start \
    && ln -s /opt/kipivo-sandbox/configure.mjs /usr/local/bin/kipivo-sandbox-configure \
    && ln -s /opt/kipivo-sandbox/prepare.mjs /usr/local/bin/kipivo-sandbox-prepare \
    && ln -s /opt/kipivo-sandbox/agent-cli.mjs /usr/local/bin/kipivo-browser \
    && ln -s /opt/kipivo-sandbox/admin-cli.mjs /usr/local/bin/kipivo-browser-admin \
    && ln -s /opt/kipivo-sandbox/fly-rpc.mjs /usr/local/bin/kipivo-fly-rpc \
    && ln -s /opt/kipivo-sandbox/fly-rpc.mjs /usr/local/bin/kipivo-fly-key
VOLUME ["/var/lib/kipivo"]
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/usr/local/bin/kipivo-sandbox-start"]
