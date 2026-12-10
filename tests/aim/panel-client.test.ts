import { describe, expect, it, vi } from "vitest";
import { PanelClient } from "../../src/aim/PanelClient.js";
import { contactFooter, loadAimConfig } from "../../src/aim/config.js";
const enabled = { enabled: true, dryRun: false, panelWrites: true };
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const client = (request: ReturnType<typeof vi.fn>, policy = enabled) =>
  new PanelClient(
    () => "test-secret",
    () => policy,
    request as typeof fetch,
  );
describe("AIM panel transport", () => {
  it("defaults to disabled, dry-run, no mail and no panel writes", () => {
    expect(loadAimConfig({})).toMatchObject({
      enabled: false,
      dryRun: true,
      panelWrites: false,
      automaticMail: false,
    });
    expect(contactFooter(loadAimConfig({}))).toContain(
      "WhatsApp: +48 510 708 201",
    );
    expect(() => loadAimConfig({ AIM_ENABLED: "yes" })).toThrow();
  });
  it("fetches schema without guessing its shape and never follows redirects", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(response({ unverified: "schema" }));
    expect(await client(request).getSchema()).toEqual({ unverified: "schema" });
    expect(request).toHaveBeenCalledWith(
      "https://panel.holztreppenauspolen.de/v1/integrations/quote-schema",
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
  });
  it.each([
    { ...enabled, enabled: false },
    { ...enabled, dryRun: true },
    { ...enabled, panelWrites: false },
  ])("blocks writes under policy %j", async policy => {
    const request = vi.fn();
    await expect(
      client(request, policy).putQuote("case-1", {}, v => v),
    ).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(request).not.toHaveBeenCalled();
  });
  it("stops on missing credentials, invalid identifiers or failed validation", async () => {
    const request = vi.fn();
    await expect(
      new PanelClient(
        () => undefined,
        () => enabled,
        request as typeof fetch,
      ).getSchema(),
    ).rejects.toMatchObject({ code: "KEY_MISSING_OR_INVALID" });
    expect(() => client(request).getQuote("../other")).toThrow();
    await expect(
      client(request).putQuote("case-1", {}, () => {
        throw new Error("invalid");
      }),
    ).rejects.toThrow("invalid");
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    200, 201,
  ])("sends validated PUT once and accepts %s", async status => {
    const request = vi
      .fn()
      .mockResolvedValue(response({ result: "ok" }, status));
    await client(request).putQuote("case-1", { unsafe: true }, () => ({
      validated: true,
    }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1].body).toBe('{"validated":true}');
  });
  it.each([
    [401, "UNAUTHORIZED"],
    [404, "QUOTE_REQUEST_NOT_FOUND"],
    [422, "CONTACT_INCOMPLETE"],
    [413, "FILE_TOO_LARGE"],
    [415, "FILE_TYPE_NOT_ALLOWED"],
    [422, "INVALID_EXTERNAL_ID"],
    [422, "TOO_MANY_FILES"],
    [422, "NO_FILES"],
  ])("handles HTTP %s / %s without retry", async (status, code) => {
    const request = vi
      .fn()
      .mockResolvedValue(
        response(
          {
            code,
            missingContact: ["tel", "secret data"],
            message: "test-secret",
          },
          status as number,
        ),
      );
    await expect(
      client(request).putQuote("case-1", {}, v => v),
    ).rejects.toMatchObject({
      code,
      missingContact: ["tel"],
      outcomeUnknown: false,
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("does not leak transport errors or repeat an uncertain PUT", async () => {
    const request = vi
      .fn()
      .mockRejectedValue(new Error("test-secret and customer data"));
    const error = await client(request)
      .putQuote("case-1", {}, v => v)
      .catch(e => e);
    expect(error.outcomeUnknown).toBe(true);
    expect(error.message).not.toContain("test-secret");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("marks server failure and malformed success as unknown write outcomes", async () => {
    await expect(
      client(vi.fn().mockResolvedValue(response({}, 503))).putQuote(
        "case-1",
        {},
        v => v,
      ),
    ).rejects.toMatchObject({ outcomeUnknown: true });
    await expect(
      client(vi.fn().mockResolvedValue(new Response("broken"))).putQuote(
        "case-1",
        {},
        v => v,
      ),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", outcomeUnknown: true });
  });
  it("bounds response bytes without trusting Content-Length", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(new Response("x".repeat(2 * 1024 * 1024 + 1)));
    await expect(client(request).getSchema()).rejects.toMatchObject({
      code: "RESPONSE_TOO_LARGE",
    });
  });
  it("aborts a stalled request without retrying", async () => {
    const request = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        ),
    );
    await expect(
      new PanelClient(
        () => "test",
        () => enabled,
        request as typeof fetch,
        5,
      ).putQuote("case-1", {}, v => v),
    ).rejects.toMatchObject({ code: "TIMEOUT", outcomeUnknown: true });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
