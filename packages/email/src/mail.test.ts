import { afterEach, expect, test, vi } from "vitest";
import { createMailer, deliveryDiagnostic } from "./index";
import { loadEmailEnv } from "./env";

const settings = {
  RESEND_API_KEY: crypto.randomUUID(),
  RESEND_FROM: "accounts@example.invalid",
};

const smtp = vi.hoisted(() => {
  const sendMail = vi.fn();
  return { sendMail, createTransport: vi.fn(() => ({ sendMail })) };
});
vi.mock("nodemailer", () => ({ default: { createTransport: smtp.createTransport } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each([
  ["email-verification", "验证邮箱"],
  ["forget-password", "重置密码"],
] as const)("Resend delivers %s via one authenticated request", async (purpose, action) => {
  const request = vi.fn(async (_url: string, _options: RequestInit) =>
    Response.json({ id: crypto.randomUUID() }),
  );
  vi.stubGlobal("fetch", request);
  const mailer = createMailer(loadEmailEnv(settings))!;
  const recipient = "test@example.invalid";
  await mailer(recipient, "123456", purpose);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0]!;
  expect(url).toBe("https://api.resend.com/emails");
  expect(options.method).toBe("POST");
  expect(options.redirect).toBe("error");
  expect(options.signal).toBeInstanceOf(AbortSignal);
  const headers = new Headers(options.headers);
  expect(headers.get("Authorization") === "Bearer " + settings.RESEND_API_KEY).toBe(true);
  expect(headers.get("User-Agent")).toBeTruthy();
  expect(headers.get("Content-Type")).toBe("application/json");
  const message = JSON.parse(String(options.body));
  expect(message.from).toBe(settings.RESEND_FROM);
  expect(message.to).toEqual([recipient]);
  expect(message.subject).toContain(action);
  expect(message.text.includes("123456") && message.text.includes("5 分钟")).toBe(true);
  expect(String(options.body).includes(settings.RESEND_API_KEY)).toBe(false);
});

test.each([401, 429, 503, 200, 0])(
  "Resend rejects an invalid receipt or delivery failure (%i) without exposing details",
  async (status) => {
    const request = vi.fn(async () => {
      if (!status) throw new Error(settings.RESEND_API_KEY);
      return Response.json({ message: settings.RESEND_API_KEY }, { status });
    });
    vi.stubGlobal("fetch", request);
    const mailer = createMailer(loadEmailEnv(settings))!;
    await expect(mailer("test@example.invalid", "123456", "forget-password")).rejects.toThrow(
      /^Resend delivery failed$/,
    );
    expect(request).toHaveBeenCalledTimes(1);
  },
);

test("disabled delivery leaves email codes unavailable", () => {
  expect(createMailer(loadEmailEnv({}))).toBeUndefined();
});

test.each([465, 587])("SMTP enforces TLS on port %i and hides relay errors", async (port) => {
  const mailer = createMailer(
    loadEmailEnv({
      SMTP_HOST: "smtp.example.invalid",
      SMTP_PORT: String(port),
      SMTP_FROM: settings.RESEND_FROM,
    }),
  )!;
  expect(smtp.createTransport).toHaveBeenCalledWith(
    expect.objectContaining({
      port,
      secure: port === 465,
      requireTLS: true,
      disableUrlAccess: true,
      disableFileAccess: true,
    }),
  );
  const recipient = "test@example.invalid";
  smtp.sendMail.mockRejectedValueOnce(new Error("Rejected " + recipient));
  await expect(mailer(recipient, "123456", "forget-password")).rejects.toThrow(
    /^SMTP delivery failed$/,
  );
  expect(smtp.sendMail).toHaveBeenCalledTimes(1);
});

test("SMTP plaintext requires explicit local opt-in and never permits credentials", () => {
  const local = { SMTP_HOST: "127.0.0.1", SMTP_FROM: settings.RESEND_FROM, SMTP_PORT: "1025" };
  expect(loadEmailEnv(local)).toMatchObject({ requireTLS: true });
  const optIn = { ...local, SMTP_ALLOW_PLAINTEXT_LOCAL: "true" };
  createMailer(loadEmailEnv(optIn));
  expect(smtp.createTransport).toHaveBeenCalledWith(
    expect.objectContaining({ secure: false, requireTLS: false }),
  );
  for (const override of [
    { SMTP_HOST: "smtp.example.invalid" },
    { SMTP_PORT: "465" },
    { SMTP_USER: "test", SMTP_PASSWORD: crypto.randomUUID() },
    { SMTP_ALLOW_PLAINTEXT_LOCAL: "typo" },
  ]) {
    expect(() => loadEmailEnv({ ...optIn, ...override })).toThrow("SMTP_ALLOW_PLAINTEXT_LOCAL");
  }
});

test("delivery diagnostics only include known error codes and status numbers", async () => {
  const send = createMailer(
    loadEmailEnv({ SMTP_HOST: "smtp.invalid", SMTP_FROM: settings.RESEND_FROM }),
  )!;
  const recipient = "example@example.invalid";
  const unsafe = recipient + crypto.randomUUID();
  smtp.sendMail.mockRejectedValueOnce({ code: "EAUTH", responseCode: 535, response: unsafe });
  expect(await send(recipient, "123456", "forget-password").catch(deliveryDiagnostic)).toEqual({
    provider: "SMTP",
    reason: "EAUTH",
    status: 535,
  });
  smtp.sendMail.mockRejectedValueOnce({ code: unsafe, responseCode: 123456 });
  expect(await send(recipient, "123456", "forget-password").catch(deliveryDiagnostic)).toEqual({
    provider: "SMTP",
    reason: "smtp",
  });
  vi.stubGlobal("fetch", async () => new Response(unsafe, { status: 429 }));
  const resend = createMailer(loadEmailEnv(settings))!;
  expect(await resend(recipient, "123456", "forget-password").catch(deliveryDiagnostic)).toEqual({
    provider: "Resend",
    reason: "http",
    status: 429,
  });
  expect(deliveryDiagnostic(new Error(unsafe))).toEqual({ reason: "unknown" });
});
