import { BrowserError, height, keys, reasons, width } from "./browser-wire.mjs";
import { openChrome } from "./chromium-transport.mjs";

// This fixed expression runs in an isolated world and returns only a reason string.
// It never reads field values, page text, cookies, or the accessibility tree.
const detectSensitiveForm = `(() => {
  const visible = (selector) => Array.from(document.querySelectorAll(selector)).some((node) => {
    const { width, height } = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return width > 0 && height > 0 && style.visibility === 'visible' && style.opacity !== '0';
  });
  if (visible('iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="challenges.cloudflare.com" i], input[name="captcha" i]')) return 'captcha';
  if (visible('input[autocomplete~="cc-number" i], input[autocomplete~="cc-csc" i], iframe[src*="stripe.com" i], iframe[src*="adyen.com" i], iframe[src*="braintreegateway.com" i]')) return 'payment';
  if (visible('input[autocomplete~="webauthn" i], button[aria-label*="passkey" i]')) return 'passkey';
  if (visible('input[type="password" i], input[autocomplete~="one-time-code" i]')) return 'login';
})()`;

export function createChromium() {
  let chrome;
  let activeSession;
  let target;
  let detached = false;

  function close() {
    chrome?.close();
    chrome = undefined;
    activeSession = undefined;
    target = undefined;
    detached = false;
  }

  function pageCommand(method, params) {
    return chrome.call(method, params, activeSession);
  }

  async function initialize() {
    if (chrome && !chrome.closed && !detached) return;
    close();
    chrome = openChrome();
    chrome.onEvent((event) => {
      if (
        event.method === "Target.detachedFromTarget" &&
        event.params.sessionId === activeSession
      ) {
        detached = true;
      }
      // Browser-owned alert and prompt UI is not part of the page image. A site may
      // use one to trap the page. Dismiss it without acting on behalf of either writer.
      if (event.method === "Page.javascriptDialogOpening" && event.sessionId === activeSession) {
        void pageCommand("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
      }
    });
    try {
      const { targetInfos } = await chrome.call("Target.getTargets");
      target = targetInfos.find((item) => item.type === "page")?.targetId;
      if (!target)
        ({ targetId: target } = await chrome.call("Target.createTarget", { url: "about:blank" }));
      ({ sessionId: activeSession } = await chrome.call("Target.attachToTarget", {
        targetId: target,
        flatten: true,
      }));
      await chrome.call("Browser.setDownloadBehavior", { behavior: "deny" });
      await pageCommand("Page.enable");
      await pageCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    } catch (error) {
      close();
      throw error;
    }
  }

  async function checkFrame(frameId) {
    const { executionContextId } = await pageCommand("Page.createIsolatedWorld", {
      frameId,
      worldName: "kipivo-sensitive-forms",
    });
    const { result, exceptionDetails } = await pageCommand("Runtime.evaluate", {
      expression: detectSensitiveForm,
      contextId: executionContextId,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error("Browser page changed during observation");
    return reasons.includes(result.value) ? result.value : undefined;
  }

  return {
    close,
    async snapshot() {
      await initialize();
      const { data: image } = await pageCommand("Page.captureScreenshot", {
        format: "jpeg",
        quality: 68,
        captureBeyondViewport: false,
        fromSurface: true,
      });
      if (typeof image !== "string" || image.length === 0 || image.length > 2_000_000) {
        throw new Error("Invalid Chromium image");
      }
      return { image, width, height };
    },
    async takeoverReason() {
      await initialize();
      const { frameTree } = await pageCommand("Page.getFrameTree");
      const top = await checkFrame(frameTree.frame.id);
      if (top) return top;
      // Cross-origin frames may have moved to their own Chromium target. The top-level
      // inspection also recognizes common challenge and payment frame origins.
      for (const { frame } of (frameTree.childFrames ?? []).slice(0, 6)) {
        const nested = await checkFrame(frame.id).catch(() => undefined);
        if (nested) return nested;
      }
    },
    async input(input) {
      await initialize();
      switch (input.type) {
        case "navigate": {
          const { errorText, isDownload } = await pageCommand("Page.navigate", { url: input.url });
          if (errorText || isDownload) {
            throw new BrowserError("navigation_failed", "The browser could not open the page.");
          }
          break;
        }
        case "click": {
          const { x, y } = input;
          const event = { x, y, button: "left", clickCount: 1 };
          await pageCommand("Input.dispatchMouseEvent", {
            ...event,
            type: "mousePressed",
            buttons: 1,
          });
          await pageCommand("Input.dispatchMouseEvent", {
            ...event,
            type: "mouseReleased",
            buttons: 0,
          });
          break;
        }
        case "scroll": {
          const { x, y, deltaX, deltaY } = input;
          await pageCommand("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x,
            y,
            deltaX,
            deltaY,
          });
          break;
        }
        case "key": {
          const [virtualKey] = keys[input.key];
          const text = input.key === "Space" ? " " : input.key === "Enter" ? "\r" : undefined;
          const event = {
            key: input.key === "Space" ? " " : input.key,
            code: input.key === "a" ? "KeyA" : input.key,
            windowsVirtualKeyCode: virtualKey,
            nativeVirtualKeyCode: virtualKey,
            modifiers: (input.ctrl ? 2 : 0) | (input.shift ? 8 : 0),
          };
          await pageCommand("Input.dispatchKeyEvent", {
            ...event,
            type: text ? "keyDown" : "rawKeyDown",
            text,
          });
          await pageCommand("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
          break;
        }
        case "type":
          await pageCommand("Input.insertText", { text: input.text });
          break;
      }
    },
  };
}
