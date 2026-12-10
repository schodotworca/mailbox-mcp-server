import type { AimConfig } from "./config.js";

const ORIGIN = "https://panel.holztreppenauspolen.de";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ERROR_CODES = new Set([
  "UNAUTHORIZED",
  "QUOTE_REQUEST_NOT_FOUND",
  "CONTACT_INCOMPLETE",
  "INVALID_EXTERNAL_ID",
  "FILE_TOO_LARGE",
  "FILE_TYPE_NOT_ALLOWED",
  "TOO_MANY_FILES",
  "NO_FILES",
]);
const CONTACT_FIELDS = new Set([
  "surname_",
  "name_",
  "e-mail",
  "lieferort",
  "tel",
  "salutation",
]);

export class PanelError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number | undefined,
    public readonly outcomeUnknown: boolean,
    public readonly missingContact: string[] = [],
  ) {
    // Never echo panel response bodies, headers, payloads or credentials into errors.
    super(
      `AIM panel error: ${code}${status ? ` (HTTP ${status})` : ""}${outcomeUnknown ? "; outcome unknown, reconcile before retry" : ""}`,
    );
    this.name = "PanelError";
  }
}

/** Transport only. Real quote/schema validators must be supplied after contract verification. */
export class PanelClient {
  constructor(
    private readonly key: () => string | undefined,
    private readonly policy: () => Pick<
      AimConfig,
      "enabled" | "dryRun" | "panelWrites"
    >,
    private readonly request: typeof fetch = fetch,
    private readonly timeoutMs = 10000,
  ) {}

  getSchema(): Promise<unknown> {
    return this.call("GET", "/v1/integrations/quote-schema");
  }
  getQuote(externalId: string): Promise<unknown> {
    return this.call("GET", this.quotePath(externalId));
  }
  async putQuote(
    externalId: string,
    payload: unknown,
    validate: (value: unknown) => unknown,
  ): Promise<unknown> {
    const policy = this.policy();
    if (!policy.enabled || policy.dryRun || !policy.panelWrites)
      throw new PanelError("WRITES_DISABLED", undefined, false);
    // Validator has no default: unverified API contracts must not silently pass.
    const validated = validate(payload);
    return this.call("PUT", this.quotePath(externalId), validated);
  }
  private quotePath(externalId: string): string {
    // This is a conservative transport constraint, not a guessed panel contract.
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(externalId))
      throw new PanelError("INVALID_EXTERNAL_ID", undefined, false);
    return `/v1/integrations/quote-requests/${encodeURIComponent(externalId)}`;
  }
  private async call(
    method: "GET" | "PUT",
    path: string,
    payload?: unknown,
  ): Promise<unknown> {
    const key = this.key();
    if (!key || /[\r\n]/.test(key))
      throw new PanelError("KEY_MISSING_OR_INVALID", undefined, false);
    const body = method === "PUT" ? JSON.stringify(payload) : undefined;
    if (method === "PUT" && body === undefined)
      throw new PanelError("INVALID_PAYLOAD", undefined, false);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    let status: number | undefined;
    try {
      const response = await this.request(`${ORIGIN}${path}`, {
        method,
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body,
      });
      status = response.status;
      if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
        await response.body?.cancel();
        throw new PanelError("RESPONSE_TOO_LARGE", status, method === "PUT");
      }
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
              await reader.cancel();
              throw new PanelError(
                "RESPONSE_TOO_LARGE",
                status,
                method === "PUT",
              );
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      let data: unknown;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new PanelError("INVALID_RESPONSE", status, method === "PUT");
      }
      if (!response.ok) {
        const record =
          data && typeof data === "object"
            ? (data as Record<string, unknown>)
            : {};
        const code =
          typeof record.code === "string" && ERROR_CODES.has(record.code)
            ? record.code
            : "HTTP_ERROR";
        const missing = Array.isArray(record.missingContact)
          ? record.missingContact.filter(
              (f): f is string =>
                typeof f === "string" && CONTACT_FIELDS.has(f),
            )
          : [];
        throw new PanelError(
          code,
          status,
          method === "PUT" && status >= 500,
          missing,
        );
      }
      if (
        !(method === "GET" ? status === 200 : status === 200 || status === 201)
      ) {
        throw new PanelError("UNEXPECTED_STATUS", status, method === "PUT");
      }
      return data;
    } catch (error) {
      if (error instanceof PanelError) throw error;
      throw new PanelError(
        controller.signal.aborted ? "TIMEOUT" : "TRANSPORT_ERROR",
        status,
        method === "PUT",
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
