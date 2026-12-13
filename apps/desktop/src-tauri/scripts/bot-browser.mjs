// One helper per signed-in account and Bot. Its only control channel is the
// desktop's private stdio pair. Chromium has a separate pair and no debug port.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const assert = (ok) => {
  if (!ok) throw new Error("Browser action denied");
};
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
])
  blocked.addSubnet(address, prefix);
for (const [address, prefix] of [
  ["::", 96],

  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
])
  blocked.addSubnet(address, prefix, "ipv6");

export function website(raw) {
  assert(typeof raw === "string" && raw.length <= 2048);
  const url = new URL(raw);
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
      !isIP(url.hostname) &&
      !/\.(?:local|localhost|internal|home|lan|test|onion)$/i.test(url.hostname),
  );
  return url;
}

export function publicAddress(address) {
  const family = isIP(address);
  return (
    family !== 0 &&
    !address.toLowerCase().startsWith("::ffff:") &&
    !blocked.check(address, family === 4 ? "ipv4" : "ipv6")
  );
}

async function resolver(url) {
  const addresses = await lookup(url.hostname, { all: true });
  assert(addresses.length > 0 && addresses.every(({ address }) => publicAddress(address)));
  const pinned = addresses.find(({ family }) => family === 4) ?? addresses[0];
  const address = pinned.family === 4 ? pinned.address : "[" + pinned.address + "]";
  return "MAP " + url.hostname + " " + address + ", MAP * ~NOTFOUND";
}

function executable() {
  const browser = [
    process.env.KIPIVO_CHROMIUM_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].find((path) => path && resolve(path) === path && existsSync(path));
  assert(browser);
  return browser;
}

function chrome(profile, headless, rules) {
  const child = spawn(
    executable(),
    [
      "--user-data-dir=" + profile,
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-notifications",
      "--disable-component-update",
      "--disable-features=AutofillServerCommunication,PasswordManagerOnboarding",
      "--disable-session-crashed-bubble",
      "--host-resolver-rules=" + rules,
      "--disable-quic",
      "--window-size=1120,800",
      ...(headless ? ["--headless=new"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const input = child.stdio[3],
    output = child.stdio[4];
  const waiting = new Map();
  let seq = 0,
    data = "",
    ended = false;
  const end = () => {
    ended = true;
    for (const { reject } of waiting.values()) reject(new Error("Browser disconnected"));
    waiting.clear();
  };
  input.on("error", end);
  output.on("error", end);
  output.on("end", end);
  child.on("error", end);
  child.on("exit", end);
  function send(method, params = {}, sessionId) {
    assert(!ended);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("Browser timeout"));
      }, 10000);
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }
  const api = {
    send,
    get ended() {
      return ended;
    },
    event: () => {},
    async close() {
      if (!ended) await send("Browser.close").catch(() => {});
      for (
        let count = 0;
        count < 40 && child.exitCode === null && child.signalCode === null;
        count++
      )
        await delay(50);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      end();
    },
  };
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    data += chunk;
    if (data.length > 24 * 1024 * 1024) {
      child.kill();
      end();
      return;
    }
    while (data.includes("\0")) {
      const index = data.indexOf("\0"),
        packet = JSON.parse(data.slice(0, index));
      data = data.slice(index + 1);
      if (!packet.id) {
        api.event(packet);
        continue;
      }
      const item = waiting.get(packet.id);
      if (packet.error) item?.reject(new Error("Browser command failed"));
      else item?.resolve(packet.result);
      waiting.delete(packet.id);
    }
  });
  return api;
}

// Return useful selectors without form values. Selecting one in the desktop only
// populates an input; a separate, digest-bound approval is still mandatory.
function visibleContent() {
  const controls = [];
  for (const element of document.querySelectorAll(
    'a[href],button,input[type="text"],input:not([type]),input[type="search"],textarea',
  )) {
    if (controls.length === 24) break;
    if (
      !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      element.matches(":disabled,[aria-disabled=true],[inert]") ||
      !element.getClientRects().length
    )
      continue;
    const label = (
      element.getAttribute("aria-label") ||
      element.placeholder ||
      element.innerText ||
      element.name ||
      ""
    )
      .trim()
      .slice(0, 72);
    if (!label || /password|token|secret|验证码|密码/i.test(label)) continue;
    const parts = [];
    let node = element;
    while (node && parts.length < 10) {
      if (node.id && /^[a-zA-Z][a-zA-Z0-9_-]{0,64}$/.test(node.id)) {
        parts.unshift("#" + node.id);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const siblings = Array.from(node.parentElement?.children ?? []).filter(
        (child) => child.tagName === node.tagName,
      );
      parts.unshift(
        siblings.length > 1 ? tag + ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")" : tag,
      );
      node = node.parentElement;
    }
    const selector = parts.join(" > ");
    if (selector.length <= 300 && document.querySelectorAll(selector).length === 1)
      controls.push({ selector, label });
  }
  return { text: (document.body?.innerText || "").slice(0, 12000), controls };
}

// Runs in an isolated world. Selectors and form data are serialized arguments,
// never evaluated as page code. Keep the exact DOM node alive only until approval.
function inspectElement(action, selector, value, approved) {
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) throw new Error();
  const el = matches[0];
  if (
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
    el.matches(":disabled,[aria-disabled=true],[inert]") ||
    !el.getClientRects().length
  )
    throw new Error();
  const label = [
    el.id,
    el.name,
    el.placeholder,
    el.autocomplete,
    el.getAttribute("aria-label"),
  ].join(" ");
  let target;
  if (action === "fill") {
    if (
      !(el.matches("textarea,input") && ["text", "search", "textarea"].includes(el.type)) ||
      el.readOnly ||
      /password|passwd|one.time|otp|token|credit|card|cc-|security|secret|cvv|pin|密码|验证码|银行卡/i.test(
        label,
      )
    )
      throw new Error();
    target = el.tagName + " " + label;
  } else {
    if (
      !el.matches("a[href],button,input[type=button],input[type=submit]") ||
      el.hasAttribute("download") ||
      (el.target && el.target !== "_self")
    )
      throw new Error();
    const destination =
      el.href ||
      (el.formAction && el.hasAttribute("formaction") && el.formAction) ||
      el.form?.action;
    if (destination && new URL(destination).origin !== location.origin) throw new Error();
    if (el.form?.querySelector("input[type=file],input[type=password]")) throw new Error();
    target = [
      el.tagName,
      el.innerText || el.getAttribute("aria-label") || el.id,
      el.formMethod || el.form?.method,
      destination,
    ]
      .filter(Boolean)
      .join(" ");
    if (el.form && el.type === "submit") {
      const method = (el.getAttribute("formmethod") || el.form.method).toUpperCase();
      const encoding = el.getAttribute("formenctype") || el.form.enctype;
      if (
        !["GET", "POST"].includes(method) ||
        encoding !== "application/x-www-form-urlencoded" ||
        el.form.elements.length > 20 ||
        (el.form.target && el.form.target !== "_self")
      )
        throw new Error();
      const data = new URLSearchParams();
      for (const field of el.form.elements) {
        if (field.disabled || !field.name || (field !== el && field.type === "submit")) continue;
        if (
          field !== el &&
          (!["text", "search", "textarea"].includes(field.type) ||
            !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
            /token|secret|password|otp|code|card|cvv|pin|cc-|密码|验证码/i.test(
              [field.name, field.id, field.autocomplete, field.placeholder].join(" "),
            ))
        )
          throw new Error();
        data.append(field.name, field.value);
      }
      target = JSON.stringify({ target, method, url: destination, body: data.toString() });
    }
  }
  if (target.length > 1024 || /[\u202a-\u202e\u2066-\u2069]/.test(target)) throw new Error();
  if (approved === null) {
    globalThis.__approvedNode = el;
    return target;
  }
  if (approved !== target || globalThis.__approvedNode !== el) throw new Error();
  delete globalThis.__approvedNode;
  if (action === "click") el.click();
  else {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}

async function connect(profile, destination, options) {
  const { origin } = destination;
  const rules = options.fixture ? "MAP * ~NOTFOUND" : await resolver(destination);
  const pipe = chrome(profile, options.headless, rules);
  const session = { pipe, origin, paused: false, manual: false };
  try {
    const { targetInfos } = await pipe.send("Target.getTargets");
    const page = targetInfos.find((t) => t.type === "page" && t.url === "about:blank");
    assert(page);
    const { sessionId } = await pipe.send("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    });
    const send = (session.send = (method, params) => pipe.send(method, params, sessionId));
    const intercept = async (packet) => {
      const { method, params } = packet;
      if (
        method === "Target.targetCreated" &&
        params.targetInfo.type === "page" &&
        params.targetInfo.targetId !== page.targetId
      ) {
        await pipe.send("Target.closeTarget", { targetId: params.targetInfo.targetId });
      }
      if (packet.sessionId !== sessionId) return;
      if (method === "Page.javascriptDialogOpening")
        await send("Page.handleJavaScriptDialog", { accept: false });
      if (method === "Fetch.authRequired") {
        await send("Fetch.continueWithAuth", {
          requestId: params.requestId,
          authChallengeResponse: { response: "CancelAuth" },
        });
      }
      if (method !== "Fetch.requestPaused") return;
      const { requestId, request } = params;
      let permitted = false;
      try {
        const target = website(request.url);
        permitted =
          target.origin === origin && (session.manual || ["GET", "HEAD"].includes(request.method));
        if (
          request.method === "POST" &&
          session.submit &&
          session.submit.expires > Date.now() &&
          request.url === session.submit.url &&
          request.postData === session.submit.body
        ) {
          permitted = target.origin === origin;
          session.submit = undefined;
        }
      } catch {}
      if (!permitted)
        return send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
      if (options.fixture)
        return send("Fetch.fulfillRequest", {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
          body: Buffer.from(options.fixture).toString("base64"),
        });
      await send("Fetch.continueRequest", { requestId });
    };
    pipe.event = (packet) => {
      void intercept(packet).catch(() => {});
    };
    await pipe.send("Target.setDiscoverTargets", { discover: true });
    await pipe.send("Browser.setDownloadBehavior", { behavior: "deny" });
    await pipe.send("Browser.grantPermissions", { origin, permissions: [] });
    await send("Page.enable");
    await send("Page.setInterceptFileChooserDialog", { enabled: true });
    await send("Network.enable");
    await send("Network.setBypassServiceWorker", { bypass: true });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }], handleAuthRequests: true });
    return session;
  } catch (error) {
    await pipe.close();
    throw error;
  }
}

async function current(session) {
  const { frameTree } = await session.send("Page.getFrameTree");
  const { id, url, loaderId } = frameTree.frame;
  assert(website(url).origin === session.origin);
  return { id, url, loaderId };
}
async function evaluate(session, frame, expression) {
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: frame.id,
    worldName: "kipivo-bot-browser",
  });
  const response = await session.send("Runtime.evaluate", {
    expression,
    contextId: executionContextId,
    returnByValue: true,
    timeout: 2000,
  });
  assert(!response.exceptionDetails);
  return response.result.value;
}

export function controller(profile, options = {}) {
  let session, pending;
  const marker = join(profile, ".kipivo-isolated-browser");
  const owned = () =>
    !lstatSync(profile).isSymbolicLink() &&
    !lstatSync(marker).isSymbolicLink() &&
    readFileSync(marker, "utf8") === "kipivo-browser";
  async function close() {
    if (session) await session.pipe.close();
    session = pending = undefined;
  }
  async function operation(request) {
    const { action, url, selector, value, approvalDigest } = request;
    assert(
      [
        "open",
        "read",
        "screenshot",
        "fill",
        "click",
        "pause",
        "takeover",
        "resume",
        "close",
        "clear",
      ].includes(action),
    );
    const previous = pending;
    pending = undefined;
    if (session?.pipe.ended) await close();
    const element = action === "fill" || action === "click";
    if (element) assert(typeof selector === "string" && selector.trim() && selector.length <= 300);
    if (action === "fill") assert(typeof value === "string" && value.length <= 2000);
    if (action === "clear") assert(!session);
    if (!["open", "clear", "close"].includes(action)) assert(session);
    if (session?.paused) assert(["close", "resume", "takeover"].includes(action));
    const destination = action === "open" ? website(url) : undefined;
    const frame =
      session && !["close", "pause", "takeover"].includes(action)
        ? await current(session)
        : undefined;
    const preview = {
      action,
      url: destination?.href ?? frame?.url ?? session?.origin,
      selector,
      value,
    };
    const inspect = (approved) =>
      evaluate(
        session,
        frame,
        "(" +
          inspectElement.toString() +
          ")(..." +
          JSON.stringify([action, selector, value, approved]) +
          ")",
      );
    if (!approvalDigest) {
      if (element) preview.target = await inspect(null);
      const nonce = randomBytes(24).toString("hex");
      const digest = hash([nonce, preview, frame, profile]);
      pending = { digest, nonce, preview, expires: Date.now() + 60_000 };
      return { preview: { ...preview, digest } };
    }
    assert(previous && previous.expires > Date.now() && approvalDigest === previous.digest);
    preview.target = previous.preview.target;
    assert(hash([previous.nonce, preview, frame, profile]) === approvalDigest);
    if (action === "clear") {
      if (existsSync(profile)) {
        assert(owned());
        rmSync(profile, { recursive: true });
      }
      return { closed: true };
    }
    if (action === "close") {
      await close();
      return { closed: true };
    }
    if (destination) {
      if (session && session.origin !== destination.origin) await close();
      if (!session) {
        if (!existsSync(profile)) {
          mkdirSync(profile, { recursive: true, mode: 0o700 });
          writeFileSync(marker, "kipivo-browser", { flag: "wx", mode: 0o600 });
          mkdirSync(join(profile, "Default"), { mode: 0o700 });
          writeFileSync(
            join(profile, "Default", "Preferences"),
            JSON.stringify({
              credentials_enable_service: false,
              profile: { password_manager_enabled: false },
              autofill: { credit_card_enabled: false, profile_enabled: false },
              signin: { allowed: false },
            }),
            { flag: "wx", mode: 0o600 },
          );
        }
        assert(owned());
        session = await connect(profile, destination, options);
      }
      const navigation = await session.send("Page.navigate", { url: destination.href });
      if (navigation.errorText) {
        await close();
        throw new Error("Navigation blocked");
      }
      return { url: destination.href, paused: false };
    }
    if (action === "pause" || action === "takeover") {
      session.paused = true;
      session.manual = action === "takeover";
      session.submit = undefined;
      if (action === "takeover") await session.send("Page.bringToFront");
      return { url: preview.url, paused: true };
    }
    if (action === "resume") {
      session.paused = false;
      session.manual = false;
    }
    const response = { url: preview.url, paused: session.paused };
    if (element) {
      session.submit = undefined;
      if (action === "click" && preview.target.startsWith("{")) {
        const form = JSON.parse(preview.target);
        if (form.method === "POST")
          session.submit = { url: form.url, body: form.body, expires: Date.now() + 2000 };
      }
      try {
        await inspect(preview.target);
      } catch (error) {
        session.submit = undefined;
        throw error;
      }
    }
    if (action === "read")
      Object.assign(
        response,
        await evaluate(session, frame, "(" + visibleContent.toString() + ")()"),
      );
    if (action === "screenshot") {
      const result = await session.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
      assert(result.data.length < 6 * 1024 * 1024);
      response.screenshotBase64 = result.data;
    }
    if (action === "read" || action === "screenshot")
      assert(hash(await current(session)) === hash(frame));
    return response;
  }
  return { operation, close };
}

export async function serve() {
  const agent = controller(process.argv[1]);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    try {
      const result = await agent.operation(JSON.parse(line));
      process.stdout.write(JSON.stringify(result) + "\n");
    } catch {
      process.stdout.write('{"error":true}\n');
    }
  }
  await agent.close();
}
