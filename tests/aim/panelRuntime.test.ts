import { describe, expect, it, vi } from "vitest";
import {
  checkPanelConnection,
  createPanelClient,
} from "../../src/aim/panelRuntime.js";

const secret = "test-only-key-" + "x".repeat(32);
const schema = {
  version: 1,
  fields: [{ key: "tel" }],
  requiredContact: ["name_", "tel"],
};
const mockFetch = (body: unknown, status = 200) =>
  vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe("AIM panel runtime", () => {
  it("reads the named secret and only GETs schema with writes disabled", async () => {
    const request = mockFetch(schema);
    const result = await checkPanelConnection(
      { AIM_PANEL_API_KEY: secret },
      request,
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "https://panel.holztreppenauspolen.de/v1/integrations/quote-schema",
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: expect.objectContaining({ Authorization: `Bearer ${secret}` }),
      }),
    );
    expect(result).toEqual({
      connected: true,
      schemaVersion: 1,
      fieldCount: 1,
      phoneRequired: true,
      writesPerformed: false,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("reports optional phone after the panel correction", async () => {
    expect(
      await checkPanelConnection(
        { AIM_PANEL_API_KEY: secret },
        mockFetch({ ...schema, requiredContact: ["name_"] }),
      ),
    ).toMatchObject({ phoneRequired: false });
  });
  it.each([
    undefined,
    "",
    "short",
    `Bearer ${secret}`,
    `${secret}\n`,
  ])("rejects malformed or missing secrets without network access", async key => {
    const request = mockFetch(schema);
    await expect(
      checkPanelConnection({ AIM_PANEL_API_KEY: key }, request),
    ).rejects.toMatchObject({ code: "KEY_MISSING_OR_INVALID" });
    expect(request).not.toHaveBeenCalled();
  });
  it("does not leak server responses or retry authentication failures", async () => {
    const request = mockFetch({ code: "UNAUTHORIZED", message: secret }, 401);
    await expect(
      checkPanelConnection({ AIM_PANEL_API_KEY: secret }, request),
    ).rejects.toThrow("UNAUTHORIZED");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("rejects an unexpected schema without echoing it", async () => {
    await expect(
      checkPanelConnection(
        { AIM_PANEL_API_KEY: secret },
        mockFetch({ version: 2, secret }),
      ),
    ).rejects.toThrow("INVALID_SCHEMA");
  });
  it("keeps panel writes disabled by default", async () => {
    const request = mockFetch(schema);
    await expect(
      createPanelClient({ AIM_PANEL_API_KEY: secret }, request).putQuote(
        "case-1",
        {},
        v => v,
      ),
    ).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(request).not.toHaveBeenCalled();
  });
});
