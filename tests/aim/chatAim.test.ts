import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatAimService } from "../../src/aim/ChatAimService.js";
import { handleAimTool, createAimTools } from "../../src/tools/aimTools.js";
import { PanelError } from "../../src/aim/PanelClient.js";
import schema from "./fixtures/panel-schema-v1.json";
import type { AnalysisDraft } from "../../src/aim/quotePreview.js";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "aim-chat-"));
  dirs.push(dir);
  const env = {
    AIM_DATABASE_PATH: join(dir, "state.sqlite"),
    AIM_ENABLED: "true",
    AIM_DRY_RUN: "false",
    AIM_PANEL_WRITES: "true",
  };
  const email = {
    getEmail: vi
      .fn()
      .mockResolvedValue({
        id: "<mail1@example.com>",
        uid: 1,
        subject: "Treppe",
        from: [{ address: "anna@example.com" }],
        date: new Date("2026-12-10T12:00:00Z"),
        text: "Anna Müller 12345 Eiche",
        contentStatus: "complete",
        attachments: [],
      }),
  };
  const panel = {
    getSchema: vi.fn().mockResolvedValue(schema),
    putQuote: vi
      .fn()
      .mockResolvedValue({ result: "created", offerNumber: 123 }),
    getQuote: vi.fn().mockResolvedValue({ offerNumber: 123 }),
  };
  const service = new ChatAimService(email, panel, "office@example.com", env);
  const evidence = (value: string) => ({
    value,
    quote: value,
    messageId: "INBOX:1",
  });
  const analysis: AnalysisDraft = {
    classification: "quote",
    summary: "Zapytanie",
    fields: {
      name_: evidence("Anna"),
      surname_: evidence("Müller"),
      "e-mail": evidence("anna@example.com"),
      lieferort: evidence("12345"),
    },
  };
  return {
    service,
    email,
    panel,
    env,
    analysis,
    refs: [{ folder: "INBOX", uid: 1 }],
  };
}
describe("AIM through ChatGPT", () => {
  it("exposes read-only schema/preview and explicit write annotations", () =>
    expect(createAimTools().map(t => t.annotations?.readOnlyHint)).toEqual([
      true,
      true,
      false,
    ]));
  it("uses server-read evidence and never writes while preparing a preview", async () => {
    const s = setup();
    const p = await s.service.preview(s.refs, s.analysis);
    expect(p.action).toBe("prepare_quote");
    expect(s.email.getEmail).toHaveBeenCalledWith(1, "INBOX");
    expect(s.panel.putQuote).not.toHaveBeenCalled();
  });
  it("rejects invented evidence, missing approval and missing preview", async () => {
    const s = setup();
    s.analysis.fields.name_.value = "Fake";
    const p = await s.service.preview(s.refs, s.analysis);
    await expect(s.service.save(p.previewId, true)).rejects.toThrow(
      "PREVIEW_NOT_READY",
    );
    await expect(s.service.save(p.previewId, false)).rejects.toThrow(
      "USER_CONFIRMATION_REQUIRED",
    );
    await expect(s.service.save("nope", true)).rejects.toThrow(
      "PREVIEW_EXPIRED_RECREATE",
    );
    expect(s.panel.putQuote).not.toHaveBeenCalled();
  });
  it("writes a server-held approved payload once, including after process restart", async () => {
    const s = setup();
    const p = await s.service.preview(s.refs, s.analysis);
    p.payload.name_ = "Mutated outside service";
    await s.service.save(p.previewId, true);
    expect(s.panel.putQuote.mock.calls[0][1].name_).toBe("Anna");
    await s.service.save(p.previewId, true);
    const restarted = new ChatAimService(
      s.email,
      s.panel,
      "office@example.com",
      s.env,
    );
    const again = await restarted.preview(s.refs, s.analysis);
    await restarted.save(again.previewId, true);
    expect(s.panel.putQuote).toHaveBeenCalledTimes(1);
  });
  it("never retries an uncertain write after restart", async () => {
    const s = setup();
    s.panel.putQuote.mockRejectedValue(
      new PanelError("TIMEOUT", undefined, true),
    );
    const p = await s.service.preview(s.refs, s.analysis);
    await expect(s.service.save(p.previewId, true)).rejects.toThrow("TIMEOUT");
    const restarted = new ChatAimService(
      s.email,
      s.panel,
      "office@example.com",
      s.env,
    );
    const q = await restarted.preview(s.refs, s.analysis);
    await expect(restarted.save(q.previewId, true)).rejects.toThrow(
      "PREVIOUS_OPERATION_REQUIRES_RECONCILIATION",
    );
    expect(s.panel.putQuote).toHaveBeenCalledTimes(1);
  });
  it("blocks concurrent saves", async () => {
    const s = setup();
    const p = await s.service.preview(s.refs, s.analysis);
    const first = s.service.save(p.previewId, true);
    await expect(s.service.save(p.previewId, true)).rejects.toThrow("AIM_BUSY");
    await first;
  });
  it("honors the write switch even after creating a preview", async () => {
    const s = setup();
    const p = await s.service.preview(s.refs, s.analysis);
    s.env.AIM_PANEL_WRITES = "false";
    await expect(s.service.save(p.previewId, true)).rejects.toThrow(
      "WRITES_DISABLED",
    );
    expect(s.panel.putQuote).not.toHaveBeenCalled();
  });
  it("requires persistent database and schema unchanged since preview", async () => {
    const s = setup();
    const p = await s.service.preview(s.refs, s.analysis);
    s.env.AIM_DATABASE_PATH = "";
    await expect(s.service.save(p.previewId, true)).rejects.toThrow(
      "PERSISTENT_DATABASE_REQUIRED",
    );
    s.env.AIM_DATABASE_PATH = "/unused";
    s.panel.getSchema.mockResolvedValue({
      ...schema,
      fields: schema.fields.map(f =>
        f.key === "holzart" ? { ...f, default: "Eiche" } : f,
      ),
    });
    await expect(s.service.save(p.previewId, true)).rejects.toThrow(
      "SCHEMA_CHANGED_RECREATE_PREVIEW",
    );
  });
  it("sanitizes unexpected mail errors at the MCP boundary", async () => {
    const s = setup();
    s.email.getEmail.mockRejectedValue(new Error("secret and customer data"));
    const r = await handleAimTool(
      "aim_preview_quote",
      { messages: s.refs, analysis: s.analysis },
      s.service,
    );
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("secret and customer data");
  });
  it("expires previews and rejects our own sent messages", async () => {
    const s = setup();
    let now = 0;
    const service = new ChatAimService(
      s.email,
      s.panel,
      "office@example.com",
      s.env,
      () => now,
    );
    const p = await service.preview(s.refs, s.analysis);
    now = 16 * 60 * 1000;
    await expect(service.save(p.previewId, true)).rejects.toThrow(
      "PREVIEW_EXPIRED_RECREATE",
    );
    s.email.getEmail.mockResolvedValue({
      ...(await s.email.getEmail()),
      from: [{ address: "office@example.com" }],
    });
    await expect(service.preview(s.refs, s.analysis)).rejects.toThrow(
      "CUSTOMER_MESSAGES_ONLY",
    );
  });
});
