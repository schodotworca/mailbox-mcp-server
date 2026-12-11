/** Read-only preparation of a quote. No panel writes, SMTP or attachment access. */
export const CONTACT_KEYS = [
  "surname_",
  "name_",
  "e-mail",
  "lieferort",
  "tel",
  "salutation",
] as const;
const REQUIRED = ["surname_", "name_", "e-mail", "lieferort"];
const STAIR_KEYS = [
  "art_der_treppe",
  "stufen",
  "setzstufen",
  "brustungsgelandertyp",
  "holzcolor",
  "treppenhohe",
  "brustungsgelanderlange",
  "holzart",
  "form",
  "anzahl_der_treppen",
];
const KNOWN = new Set<string>([
  ...CONTACT_KEYS,
  ...STAIR_KEYS,
  "montagetermin",
  "info",
]);
interface Field {
  key: string;
  kind: "text" | "email" | "option" | "number";
  options?: string[];
  default?: string;
}
export interface QuoteSchema {
  version: 1;
  fields: Field[];
  requiredContact: string[];
}
export class PreviewError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 10000;

/** Fail closed when panel contract changes; never trust schema text as AI instructions. */
export function parseQuoteSchema(raw: unknown): QuoteSchema {
  const fail = (): never => {
    throw new PreviewError("INVALID_PANEL_SCHEMA");
  };
  if (
    !object(raw) ||
    raw.version !== 1 ||
    !Array.isArray(raw.fields) ||
    raw.fields.length !== KNOWN.size ||
    !Array.isArray(raw.requiredContact)
  )
    return fail();
  const seen = new Set<string>();
  const fields: Field[] = raw.fields.map((entry: unknown) => {
    if (
      !object(entry) ||
      typeof entry.key !== "string" ||
      !KNOWN.has(entry.key) ||
      seen.has(entry.key)
    )
      return fail();
    seen.add(entry.key);
    if (!["text", "email", "option", "number"].includes(String(entry.kind)))
      return fail();
    const field: Field = { key: entry.key, kind: entry.kind as Field["kind"] };
    if (field.kind === "option") {
      if (
        !Array.isArray(entry.options) ||
        !entry.options.length ||
        entry.options.length > 100 ||
        !entry.options.every(v => text(v) && v.length > 0) ||
        new Set(entry.options).size !== entry.options.length
      )
        return fail();
      field.options = [...entry.options];
    }
    if (entry.default !== undefined) {
      if (!text(entry.default) || !entry.default.length) return fail();
      field.default = entry.default;
      if (field.kind === "option" && !field.options!.includes(field.default))
        return fail();
      if (field.kind === "number" && !validNumber(field.default)) return fail();
    }
    if (STAIR_KEYS.includes(field.key) && field.default === undefined)
      return fail();
    const expectedKind =
      field.key === "e-mail"
        ? "email"
        : field.key === "brustungsgelanderlange"
          ? "number"
          : ["surname_", "name_", "lieferort", "tel", "info"].includes(
                field.key,
              )
            ? "text"
            : "option";
    if (field.kind !== expectedKind) return fail();
    return field;
  });
  if (
    new Set(raw.requiredContact).size !== raw.requiredContact.length ||
    !raw.requiredContact.every(
      v => typeof v === "string" && REQUIRED.includes(v),
    ) ||
    !REQUIRED.every(key => (raw.requiredContact as unknown[]).includes(key))
  )
    return fail();
  return { version: 1, fields, requiredContact: [...REQUIRED] };
}
function validNumber(v: string): boolean {
  return (
    /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v)) && Number(v) <= 1000
  );
}

export interface EvidenceValue {
  value: string;
  messageId: string;
  quote: string;
}
export interface PreviewMessage {
  id: string;
  /** Customer-provided text only. Do not mix employee signatures into this evidence. */
  text: string;
  from: string;
  receivedAt: string;
  complete: boolean;
  hasAttachments: boolean;
}
export interface AnalysisDraft {
  classification: "quote" | "other" | "review";
  fields: Record<string, EvidenceValue>;
  summary: string;
}

/** Mirrors panel fd530b4 mailbox-schema.ts dependency, until API exposes structured rules. */
function excludedRailing(a: Record<string, string>): boolean {
  const exclusions: Record<string, string[]> = {
    Kragarmtreppe: [
      "Glas mit Edelstahl",
      "Glas mit Holz",
      "Sicherheitsglas seitlich befestigt",
      "Standard Holz",
      "Vollholzgeländer",
      "Stahlstäbe",
    ],
    Faltwerktreppe: ["Standard Holz"],
    Mittelholmtreppe: [
      "Glas mit Holz",
      "Standard Holz",
      "Vollholzgeländer",
      "Stahlstäbe",
      "Sicherheitsglas eingelassen",
    ],
    Stahlwangentreppe: [
      "Glas mit Holz",
      "Standard Holz",
      "Vollholzgeländer",
      "Stahlstäbe",
    ],
    Faltwerkoptiktreppe: ["Sicherheitsglas eingelassen"],
  };
  const forbidden =
    a.art_der_treppe === "Holzwangentreppe" &&
    a.stufen === "Stufen Aufgesattelt"
      ? ["Sicherheitsglas eingelassen"]
      : (exclusions[a.art_der_treppe] ?? []);
  return forbidden.includes(a.brustungsgelandertyp);
}

export function prepareQuotePreview(
  rawSchema: unknown,
  draft: AnalysisDraft,
  messages: PreviewMessage[],
) {
  const schema = parseQuoteSchema(rawSchema);
  if (
    !messages.length ||
    messages.length > 50 ||
    new Set(messages.map(m => m.id)).size !== messages.length ||
    messages.some(
      m => !m.id || !text(m.text) || !Number.isFinite(Date.parse(m.receivedAt)),
    )
  )
    throw new PreviewError("INVALID_MESSAGES");
  if (
    !object(draft) ||
    !["quote", "other", "review"].includes(draft.classification) ||
    !object(draft.fields) ||
    !text(draft.summary)
  )
    throw new PreviewError("INVALID_ANALYSIS");
  const payload: Record<string, string> = {};
  const defaults: { field: string; reason: string; used: string }[] = [];
  const warnings: string[] = [];
  const unsupported: string[] = [];
  if (messages.some(m => !m.complete)) warnings.push("INCOMPLETE_MESSAGE_BODY");
  if (messages.some(m => m.hasAttachments))
    warnings.push("ATTACHMENTS_NOT_ANALYZED");
  for (const key of Object.keys(draft.fields))
    if (!KNOWN.has(key)) throw new PreviewError("UNKNOWN_ANALYSIS_FIELD");
  for (const field of schema.fields) {
    // Notes are assembled by code; model cannot override audit notes.
    if (field.key === "info") continue;
    const evidence = draft.fields[field.key];
    let candidate: string | undefined;
    if (evidence !== undefined) {
      if (
        !object(evidence) ||
        !text(evidence.value) ||
        !text(evidence.quote) ||
        !evidence.quote.trim() ||
        typeof evidence.messageId !== "string"
      )
        throw new PreviewError("INVALID_EVIDENCE");
      const message = messages.find(m => m.id === evidence.messageId);
      if (
        message &&
        (message.text.includes(evidence.quote) ||
          message.from === evidence.quote)
      ) {
        candidate = evidence.value.trim();
        // Contacts cannot be inferred/defaulted: their exact value must be in evidence.
        if (
          (CONTACT_KEYS as readonly string[]).includes(field.key) &&
          field.key !== "salutation" &&
          !evidence.quote.includes(candidate)
        )
          candidate = undefined;
      }
      if (candidate === undefined) unsupported.push(field.key);
    }
    const valid =
      candidate !== undefined &&
      candidate.length > 0 &&
      (field.kind === "option"
        ? field.options!.includes(candidate)
        : field.kind === "number"
          ? validNumber(candidate)
          : field.kind === "email"
            ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)
            : !/[\r\n]/.test(candidate));
    if (valid) payload[field.key] = candidate!;
    else if (field.default !== undefined) {
      payload[field.key] = field.default;
      defaults.push({
        field: field.key,
        reason: evidence === undefined ? "missing" : "invalid_or_unverified",
        used: field.default,
      });
    }
  }
  if (excludedRailing(payload)) {
    const fallback = schema.fields.find(f => f.key === "brustungsgelandertyp")!;
    if (fallback.default !== "Ohne geländer")
      throw new PreviewError("UNSUPPORTED_RAILING_DEFAULT");
    payload.brustungsgelandertyp = fallback.default;
    defaults.push({
      field: fallback.key,
      reason: "incompatible_with_stair_type",
      used: fallback.default,
    });
  }
  const missingContact = REQUIRED.filter(key => !payload[key]);
  payload.receivedAt = new Date(
    Math.min(...messages.map(m => Date.parse(m.receivedAt))),
  ).toISOString();
  payload.language = "de";
  payload.summary = draft.summary;
  payload.info = [
    ...defaults.map(
      d =>
        `AIM: ${d.field} = ${d.used} (${d.reason}; wartość domyślna, nie potwierdzenie klienta).`,
    ),
    ...(warnings.includes("ATTACHMENTS_NOT_ANALYZED")
      ? ["AIM: załączniki nie były pobierane ani analizowane."]
      : []),
    ...(warnings.includes("INCOMPLETE_MESSAGE_BODY")
      ? ["AIM: niepełna treść wiadomości — wymagana kontrola."]
      : []),
  ].join("\n");
  return {
    mode: "dry-run" as const,
    action:
      draft.classification === "other"
        ? "skip"
        : draft.classification === "review" ||
            warnings.includes("INCOMPLETE_MESSAGE_BODY") ||
            unsupported.length
          ? "review"
          : missingContact.length
            ? "request_contact"
            : "prepare_quote",
    payload,
    defaults,
    warnings,
    unsupported,
    missingContact,
    phoneMissing: !payload.tel,
    writesPerformed: false,
    emailsSent: 0,
  };
}
