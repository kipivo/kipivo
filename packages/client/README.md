# Client SDK

- Import `createTransport` from `@kipivo/client` for typed oRPC calls or SSE streams via host-injected `fetch`. `baseUrl` is the control-plane origin. Cookie mode sends `credentials: "include"`; Bearer mode invokes `getToken` on each request.
- Import `useKipivoClient` and domain hooks from `@kipivo/client/react`. Pass a referentially stable SDK configuration beneath TanStack's `QueryClientProvider` with an isolated query cache per login session. `createKipivoClient` can also wrap an existing `QueryClient` directly.
- Subscribe to a workspace and specific authorized run IDs with `useRealtime`. The server allows up to 32 topics per connection (including the workspace). Wrap AppState or browser visibility events in `onForeground(refresh)` returning a cleanup function. Active queries refresh on connect/foreground, and run events resume from the last cached `seq`.
- Hosts must provide standard Fetch request/response primitives and streaming `Response.body` support. SSE parsing uses `ReadableStream` and `TextDecoder`; polyfill missing standard APIs in the host runtime if needed.
- The console `CommandBar` callback receives project, executor, model, and prompt. Against a real control plane, call `tasks.create` first and pass the returned `taskId` to `runs.create`; if the second call fails, retain `taskId` to retry run creation independently.
