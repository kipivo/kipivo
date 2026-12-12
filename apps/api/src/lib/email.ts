export interface EmailDeliveryMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailDeliveryPort {
  readonly mode: "resend" | "dev_outbox";
  send(message: EmailDeliveryMessage): Promise<{ delivered: boolean; id?: string }>;
}

export class DevOutboxEmailDelivery implements EmailDeliveryPort {
  readonly mode = "dev_outbox" as const;
  readonly sent: EmailDeliveryMessage[] = [];

  async send(message: EmailDeliveryMessage): Promise<{ delivered: boolean; id?: string }> {
    this.sent.push(message);
    return { delivered: true, id: `dev_mail_${this.sent.length}` };
  }
}

export class ResendEmailDelivery implements EmailDeliveryPort {
  readonly mode = "resend" as const;
  readonly #apiKey: string;
  readonly #from: string;
  readonly #fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; from: string; fetchImpl?: typeof fetch }) {
    this.#apiKey = options.apiKey;
    this.#from = options.from;
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async send(message: EmailDeliveryMessage): Promise<{ delivered: boolean; id?: string }> {
    const res = await this.#fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.#from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
    });
    if (!res.ok) {
      throw new Error(`Resend API error: HTTP ${res.status}`);
    }
    const data = (await res.json()) as { id?: string };
    return { delivered: true, ...(data.id ? { id: data.id } : {}) };
  }
}
