# Kipivo Sandbox image

Build from the workspace root with `docker build -f infra/sandbox/Dockerfile -t kipivo-sandbox:m9 .`. The Docker provider owns container creation, sets `KIPIVO_SANDBOX_EXECUTOR`, and mounts a private named volume at `/var/lib/kipivo` for each computer.

The container starts an enrollment supervisor. `docker exec --user 0 -i <container> kipivo-sandbox-configure` reads `{control_plane_url,runner_id,runner_token}` from stdin and writes the runner credentials to a root-only file. `docker exec --user 0 -i <container> kipivo-sandbox-prepare` reads `{runner_id,project_id,repo_url,default_branch}` and prints the bound checkout path. Preparation accepts network Git remotes. Set `KIPIVO_SANDBOX_EXECUTOR=mock` for automated tests. The `acp` setting discovers installed adapters. Extend the image with a configured ACP adapter for live agent execution.

## Browser protocol

The provider runs `docker exec --user 0 -i <container> kipivo-browser-admin` with one JSON operation on stdin. The control plane includes `approvalId` to bind a lease to its takeover card.

| Operation | Request                                    | Result                                        |
| --------- | ------------------------------------------ | --------------------------------------------- |
| Status    | `{"op":"status"}`                          | `{leaseActive}`                               |
| Revoke    | `{"op":"revoke","approvalId":"…"}`         | `{}`                                          |
| Observe   | `{"op":"observe"}`                         | `{image,width,height}` with plain JPEG base64 |
| Claim     | `{"op":"claim","leaseId":"…"}`             | `{expiresAt}` with an ISO 8601 timestamp      |
| Renew     | `{"op":"renew","leaseId":"…"}`             | `{expiresAt}` with an ISO 8601 timestamp      |
| Release   | `{"op":"release","leaseId":"…"}`           | `{}`                                          |
| Input     | `{"op":"input","leaseId":"…","input":{…}}` | `{}`                                          |

The CLI prints `{ok:true,result:…}` or `{ok:false,error:{code,message}}`. `lease_busy` means another lease is active and `lease_lost` means the supplied lease expired or was released. The lease lasts 30 seconds unless renewed. Input supports `click` with viewport `x` and `y`, `scroll` with `x`, `y`, `deltaX` and `deltaY`, `type` with `text`, and `key` with a named key such as `Enter`, `Tab`, `Backspace`, or `Space`.

The executor uses `kipivo-browser` with JSON on stdin. `{"op":"observe"}` returns a JPEG and a single-use `token`. `{"op":"act","token":"…","input":{…}}` takes the same inputs plus `{"type":"navigate","url":"https://example.com/"}`. An observation token expires after two minutes and is revoked whenever a human lease starts or ends. For a sensitive step the tool reports `{takeoverRequired:…}` when a visible form matches the detector. The executor can also request help explicitly with `{"op":"request_help","reason":"login"}`. The other reasons are `captcha`, `passkey`, and `payment`.

The privileged broker uses a private Chromium DevTools pipe and posts help to `/internal/sandbox/takeover` with the runner bearer. The public tool uses a filesystem Unix socket limited to the executor group. The administrator socket and enrollment state are root-only. The Chromium UID owns its persisted profile. The local Docker adapter relies on container isolation plus the separate Chromium UID because Docker's default security profile limits Chromium's native sandbox. Screen capture covers browser page content. Native authenticator prompts, OS dialogs, and a multi-tab desktop are outside the browser input interface.

Run the broker unit tests with `node --test infra/sandbox/*.test.mjs`. This command can be appended to the repository `check` script. Run `node infra/sandbox/test/smoke-browser.mjs` after building the image to exercise the Chromium broker, a fixture takeover request, and executor isolation with Docker.

The runner keeps attachment bytes in its private Run directory. The executor group can traverse to the read-only attachment directory of the current Run. Enrollment files and Run state stay owner-only.
