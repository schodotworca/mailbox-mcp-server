import { createHash, randomUUID } from "node:crypto";
import type { EmailService } from "../services/EmailService.js";
import type { PanelClient } from "./PanelClient.js";
import { PanelError } from "./PanelClient.js";
import { loadAimConfig } from "./config.js";
import {
  parseQuoteSchema,
  prepareQuotePreview,
  PreviewError,
  type AnalysisDraft,
  type PreviewMessage,
} from "./quotePreview.js";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Preview = ReturnType<typeof prepareQuotePreview>;
interface SavedPreview {
  preview: Preview;
  sources: string[];
  schemaHash: string;
  expires: number;
}

/** ChatGPT supplies analysis, but evidence is re-read from mailbox.org by code. */
export class ChatAimService {
  private previews = new Map<string, SavedPreview>();
  private busy = false;
  constructor(
    private email: Pick<EmailService, "getEmail">,
    private panel: Pick<PanelClient, "getSchema" | "putQuote" | "getQuote">,
    private account: string,
    private env: NodeJS.ProcessEnv = process.env,
    private now: () => number = Date.now,
  ) {}
  async schema() {
    return parseQuoteSchema(await this.panel.getSchema());
  }
  async preview(
    refs: { uid: number; folder: string }[],
    analysis: AnalysisDraft,
  ) {
    if (
      !Array.isArray(refs) ||
      !refs.length ||
      refs.length > 10 ||
      refs.some(
        r =>
          !r ||
          !Number.isSafeInteger(r.uid) ||
          r.uid < 1 ||
          typeof r.folder !== "string" ||
          !r.folder ||
          r.folder.length > 200,
      )
    )
      throw new PreviewError("INVALID_MAIL_REFERENCES");
    if (new Set(refs.map(r => JSON.stringify(r))).size !== refs.length)
      throw new PreviewError("DUPLICATE_MAIL_REFERENCES");
    if (this.busy) throw new PreviewError("AIM_BUSY");
    this.busy = true;
    try {
      const schema = await this.schema();
      const messages: PreviewMessage[] = [];
      const sources: string[] = [];
      for (const ref of refs) {
        const mail = await this.email.getEmail(ref.uid, ref.folder);
        if (!mail) throw new PreviewError("SOURCE_EMAIL_NOT_FOUND");
        if (!mail.text || mail.text.length > 10000)
          throw new PreviewError("SOURCE_TEXT_UNAVAILABLE_OR_TOO_LARGE");
        if (
          mail.from.length !== 1 ||
          mail.from[0].address.toLowerCase() === this.account.toLowerCase()
        )
          throw new PreviewError("CUSTOMER_MESSAGES_ONLY");
        // Include message metadata as well as UID to avoid treating a reused UID as the same mail.
        sources.push(
          hash([
            this.account,
            ref.folder,
            ref.uid,
            mail.id,
            mail.date.toISOString(),
          ]),
        );
        messages.push({
          id: `${ref.folder}:${ref.uid}`,
          text: mail.text,
          from: mail.from[0].address,
          receivedAt: mail.date.toISOString(),
          complete: mail.contentStatus === "complete",
          hasAttachments: !!mail.attachments?.length,
        });
      }
      const preview = prepareQuotePreview(schema, analysis, messages);
      for (const [id, p] of this.previews)
        if (p.expires <= this.now()) this.previews.delete(id);
      if (this.previews.size >= 20)
        this.previews.delete(this.previews.keys().next().value!);
      const previewId = randomUUID();
      this.previews.set(previewId, {
        preview,
        sources,
        schemaHash: hash(schema),
        expires: this.now() + 15 * 60 * 1000,
      });
      return {
        previewId,
        ...structuredClone(preview),
        saveEnabled:
          !!this.env.AIM_DATABASE_PATH &&
          loadAimConfig(this.env).enabled &&
          !loadAimConfig(this.env).dryRun &&
          loadAimConfig(this.env).panelWrites,
      };
    } finally {
      this.busy = false;
    }
  }
  async save(previewId: string, confirmed: boolean) {
    if (confirmed !== true)
      throw new PreviewError("USER_CONFIRMATION_REQUIRED");
    const stored = this.previews.get(previewId);
    if (!stored || stored.expires <= this.now())
      throw new PreviewError("PREVIEW_EXPIRED_RECREATE");
    if (stored.preview.action !== "prepare_quote")
      throw new PreviewError("PREVIEW_NOT_READY");
    const policy = loadAimConfig(this.env);
    if (!policy.enabled || policy.dryRun || !policy.panelWrites)
      throw new PreviewError("WRITES_DISABLED");
    if (!this.env.AIM_DATABASE_PATH)
      throw new PreviewError("PERSISTENT_DATABASE_REQUIRED");
    if (this.busy) throw new PreviewError("AIM_BUSY");
    this.busy = true;
    try {
      if (hash(await this.schema()) !== stored.schemaHash)
        throw new PreviewError("SCHEMA_CHANGED_RECREATE_PREVIEW");
      // Lazy import keeps node:sqlite out of existing MCP startup.
      const { StateStore } = await import("./StateStore.js");
      const db = new StateStore(this.env.AIM_DATABASE_PATH);
      const lease = db.acquireLease(60000);
      if (!lease) {
        db.close();
        throw new PreviewError("AIM_BUSY");
      }
      try {
        const cases = new Set(
          stored.sources
            .map(s => db.caseForMessage(s))
            .filter((s): s is string => !!s),
        );
        if (cases.size > 1)
          throw new PreviewError("MULTIPLE_CASES_REQUIRE_REVIEW");
        const externalId = [...cases][0] ?? db.createCase(lease);
        for (const source of stored.sources)
          db.assignMessage(lease, source, externalId);
        const digest = hash(stored.preview.payload);
        const operation = `chat-panel:${externalId}:${digest}`;
        if (!db.beginOperation(lease, operation, externalId, "panel", digest)) {
          if (db.operationState(operation) === "succeeded")
            return {
              result: "already_saved",
              externalId,
              quote: await this.panel.getQuote(externalId),
            };
          throw new PreviewError("PREVIOUS_OPERATION_REQUIRES_RECONCILIATION");
        }
        try {
          const response = await this.panel.putQuote(
            externalId,
            stored.preview.payload,
            v => v,
          );
          db.finishOperation(lease, operation, "succeeded");
          return { result: "saved", externalId, quote: response };
        } catch (error) {
          db.finishOperation(
            lease,
            operation,
            error instanceof PanelError && !error.outcomeUnknown
              ? "failed"
              : "unknown",
          );
          throw error;
        }
      } finally {
        db.releaseLease(lease);
        db.close();
      }
    } finally {
      this.busy = false;
    }
  }
}
