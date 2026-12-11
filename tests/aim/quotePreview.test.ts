import { describe, expect, it } from "vitest";
import schema from "./fixtures/panel-schema-v1.json";
import {
  parseQuoteSchema,
  prepareQuotePreview,
  type AnalysisDraft,
  type PreviewMessage,
} from "../../src/aim/quotePreview.js";
const messages: PreviewMessage[] = [
  {
    id: "m1",
    text: "Anna Müller 12345 Eiche",
    from: "anna@example.com",
    receivedAt: "2026-12-10T12:00:00Z",
    complete: true,
    hasAttachments: false,
  },
];
const value = (v: string, quote = v) => ({ value: v, quote, messageId: "m1" });
const draft = (): AnalysisDraft => ({
  classification: "quote",
  summary: "Zapytanie o schody",
  fields: {
    name_: value("Anna"),
    surname_: value("Müller"),
    "e-mail": value("anna@example.com"),
    lieferort: value("12345"),
    holzart: value("Eiche"),
  },
});
describe("AIM quote preview", () => {
  it("validates the verified panel field contract with optional phone", () =>
    expect(parseQuoteSchema(schema).fields).toHaveLength(18));
  it("rejects obsolete required phone rather than inventing contact", () =>
    expect(() =>
      parseQuoteSchema({
        ...schema,
        requiredContact: [...schema.requiredContact, "tel"],
      }),
    ).toThrow("INVALID_PANEL_SCHEMA"));
  it("rejects schema with a missing stair default", () =>
    expect(() =>
      parseQuoteSchema({
        ...schema,
        fields: schema.fields.map(f =>
          f.key === "holzart" ? { ...f, default: undefined } : f,
        ),
      }),
    ).toThrow());
  it("prepares complete contact without phone using documented defaults", () => {
    const result = prepareQuotePreview(schema, draft(), messages);
    expect(result).toMatchObject({
      action: "prepare_quote",
      phoneMissing: true,
      missingContact: [],
      writesPerformed: false,
      emailsSent: 0,
      payload: {
        holzart: "Eiche",
        form: "Gerade",
        receivedAt: "2026-12-10T12:00:00.000Z",
      },
    });
    expect(result.payload.tel).toBeUndefined();
    expect(result.payload.info).toContain("wartość domyślna");
  });
  it.each([
    "name_",
    "surname_",
    "lieferort",
    "e-mail",
  ])("blocks missing contact %s", key => {
    const d = draft();
    delete d.fields[key];
    expect(prepareQuotePreview(schema, d, messages)).toMatchObject({
      action: "request_contact",
      missingContact: [key],
    });
  });
  it("does not accept fabricated contact evidence", () => {
    const d = draft();
    d.fields.name_ = value("Eva", "Anna");
    expect(prepareQuotePreview(schema, d, messages)).toMatchObject({
      action: "review",
      unsupported: ["name_"],
      missingContact: ["name_"],
    });
  });
  it("defaults an unsupported configurator choice and records it", () => {
    const d = draft();
    d.fields.holzart = value("Titan", "Eiche");
    expect(prepareQuotePreview(schema, d, messages)).toMatchObject({
      payload: { holzart: "Buche" },
      defaults: expect.arrayContaining([
        { field: "holzart", reason: "invalid_or_unverified", used: "Buche" },
      ]),
    });
  });
  it("flags ignored attachments without fetching them", () =>
    expect(
      prepareQuotePreview(schema, draft(), [
        { ...messages[0], hasAttachments: true },
      ]),
    ).toMatchObject({ warnings: ["ATTACHMENTS_NOT_ANALYZED"] }));
  it("does not treat an incomplete body as a complete quote", () =>
    expect(
      prepareQuotePreview(schema, draft(), [
        { ...messages[0], complete: false },
      ]).action,
    ).toBe("review"));
  it("accepts contact supplemented in a later message and keeps original received date", () => {
    const d = draft();
    d.fields.tel = { value: "123456789", quote: "123456789", messageId: "m2" };
    const r = prepareQuotePreview(schema, d, [
      {
        ...messages[0],
        id: "m2",
        text: "123456789",
        receivedAt: "2026-12-11T12:00:00Z",
      },
      ...messages,
    ]);
    expect(r).toMatchObject({
      phoneMissing: false,
      payload: {
        tel: "123456789",
        receivedAt: messages[0].receivedAt.replace("Z", ".000Z"),
      },
    });
  });
  it("skips non-quote correspondence", () =>
    expect(
      prepareQuotePreview(
        schema,
        { ...draft(), classification: "other" },
        messages,
      ).action,
    ).toBe("skip"));
  it("rejects model-selected recipients and unknown commands", () => {
    const d = draft();
    d.fields.recipient = value("attacker@example.com");
    expect(() => prepareQuotePreview(schema, d, messages)).toThrow(
      "UNKNOWN_ANALYSIS_FIELD",
    );
  });
  it("applies the verified railing compatibility rule", () => {
    const d = draft();
    d.fields.art_der_treppe = value("Kragarmtreppe", "Eiche");
    d.fields.brustungsgelandertyp = value("Standard Holz", "Eiche");
    expect(
      prepareQuotePreview(schema, d, messages).payload.brustungsgelandertyp,
    ).toBe("Ohne geländer");
  });
});
