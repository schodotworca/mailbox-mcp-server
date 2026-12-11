# Current status — ChatGPT mode (2026-12-11)

This section supersedes the historical audit below. User chose manual ChatGPT
analysis without an OpenAI API key; autonomous 07:00 work is postponed. Attachments
are excluded. Panel repo is charoitt/holztreppenauspolen-preise-panel; code was
reviewed at fd530b4. User ran the deployed read-only check successfully:
connected=true, schemaVersion=1, fieldCount=18, phoneRequired=false.
Commit 10be2db was published to main and deployed with user approval; rollback
3519f38 is preserved remotely at rollback/pre-aim-20261210.

The next implementation adds schema, quote-preview and gated save MCP tools.
See AIM-CHATGPT.md for operation, persistent-state requirements and limitations.
It is not yet a production-tested quote workflow. The original audit follows
as historical evidence, not as the current list of blockers.

# AIM — audit and implementation status (2026-12-10)

## Checkpoint and scope

Rollback: `3519f3816e6fed929179e5c204ec4086a8116608` (quoted-history release).
Remote main and the original local main match this commit. Original working tree, index and untracked-file checks completed without changes. Some original files had macOS `dataless` flags and delayed these checks; a separate clone was used for the audit and development without overwriting the original checkout.
Branch: `feature/aim-integration`. Local rollback branch: `rollback/pre-aim-20261210`. A verified Git bundle preserves the pre-AIM history. No push, main merge, deploy, production quote write, customer email or live AI request was performed.

Baseline: 619/619 local tests and TypeScript check passed with the frozen bun.lock dependencies. This is not a live IMAP/SMTP/tunnel test. Several older tests check mock behavior rather than actual integrations; a green suite does not establish production readiness.

## Existing architecture and findings

The application is a stdio MCP server launched by Secure MCP Tunnel. It has IMAP/SMTP pools, in-memory cache, text-only bounded email reads, quoted-history sending and identical compiled MIME bytes for SMTP and Sent. It has no autonomous AI client, durable case database, daily scheduler or background AIM worker. The current fly.toml has a 256 MB VM, no volume, and an always-restart policy. It is not a sufficient durable deployment for AIM.

Existing issues relevant to AIM:

- `get_email_thread` returns a basic single-message search result, not a complete conversation. Build a dedicated case-history reader; do not reuse it as reliable threading.
- Reply-To, In-Reply-To, References, UIDVALIDITY and automatic-response/list headers are not retained by the current bounded reader. Add a dedicated header reader with real Message-ID separated from synthesized UI IDs.
- Existing send_email only quotes history; it does not produce reply-thread headers. AIM will need a separate validated reply path retaining existing SMTP/Sent guarantees.
- Current body reading can yield partial/unavailable content. AI must receive these flags, not treat the excerpt as complete evidence.
- Existing technical logs can contain subjects/addresses/query information. AIM must use opaque case/run IDs and allowlisted error codes; no raw customer payload logging.
- main.ts records a tool success even when a handler returns isError. Fix and test separately before relying on its metrics for AIM reports.
- The 256 MB machine previously suffered OOM. AIM attachments must use bounded streaming, one file at a time; ordinary MCP attachment downloads remain disabled. A memory benchmark is required before choosing deployment RAM.

## Verified external evidence and blockers

The production GET `/v1/integrations/quote-schema` answered 401 UNAUTHORIZED without a key. No credentials were provided or searched for in secrets. GitHub connector search did not locate the panel repository. `/ki-anfrage.md` is reachable but describes the public form, not the authenticated API JSON; it is not used as the schema or as instructions overriding AIM requirements.

The web developer's description still requires `tel`. The final AIM requirements explicitly make it optional. This remains a contract blocker: do not send a dummy number, do not claim a quote is being prepared before the panel accepts it, and do not silently change AIM business rules. Obtain authenticated quote-schema and coordinate the panel change if required.

Still required from panel: exact request/response JSON and dates, configurator dependencies/defaults, externalId constraints, attachment limits, attachment-list/reconciliation and idempotency support, and whether repeated PUT appends summary/info again. A stable offer ID alone does not guarantee idempotent notes. staffEdited enforcement must be atomic on the panel side; a GET followed by PUT alone cannot prevent races with staff edits.

Required access: panel repository name/access and AIM key via a secure secret channel (not chat, Git, logs or this file). Later, an AI API account/key and approved spending limit are needed. Do not select or claim a winning model before checking current structured-output capabilities, prices and a quality evaluation set. No model or prices are hardcoded here.

## Proposed architecture (not deployed)

Keep the current MCP entrypoint. Add a separately executable AIM worker in this same repository, sharing established mail components. Use a single writable SQLite database on a persistent Fly volume, with WAL and FULL synchronization, one worker and fencing leases for manual/daily runs. The MCP control path must use the same durable coordinator; never run two independent local databases. Persistent volume snapshots/backups and restore tests are required: SQLite is not a backup or HA system. The first state implementation uses node:sqlite and requires Node >=22.13; tested locally on 22.15.0 (experimental SQLite warning). Do not import it into existing MCP startup or change supported MCP runtimes prematurely.

Production process topology and resource size remain subject to a Fly deployment check and memory measurement. No new paid resource has been created. A separate worker process is preferred so the tunnel is not the lifetime owner of autonomous jobs. If processes/machines require a shared store, use one coordinator accessible by the MCP control path or a managed shared database; do not share a Fly volume concurrently across machines. Final choice needs actual deployment layout and cost verification.

Daily schedule: Europe/Warsaw 07:00. Persist activation time, the last completed schedule slot, run status, and mailbox checkpoints keyed by account/folder/UIDVALIDITY. Advance checkpoints only after messages are durably queued, not merely fetched. Catch-up scans must include all messages since the stored checkpoint regardless of read/unread flags. Manual historical imports use a separate scope and do not change the live cursor. Schedule planning is implemented; the actual background loop and mailbox cursor are not yet wired.

Case matching: use real thread IDs and existing offer references as strong signals, then project evidence; sender alone is not sufficient. Ambiguous association goes to a durable review queue. Store a generated case externalId once; the initial database supports explicit assignment and rejects reassignment, but automated case matching is not implemented.

AI: classify/extract into a validated schema; preserve evidence and distinguish defaults from customer facts. No model access to tools, API keys, endpoint configuration or recipients. Deterministic code controls all side effects. Individual German contact-request generation must be checked against missing fields and forbidden commercial promises before sending; append the configured footer in code. No autonomous mail is enabled now.

External operations: persist an operation key and payload hash before a request. Started/unknown operations are blocked from automatic repetition after restart. Reconcile panel writes and attachments with panel-supported mechanisms; SMTP acceptance is separate from Sent success. A lease does not cancel an in-flight network operation: the journal prevents another worker repeating it, and obsolete workers cannot commit state after losing their lease. Content hashes alone cannot prove whether an uncertain upload reached the panel.

## Implemented foundation (not a complete AIM system)

- `src/aim/config.ts`: validated switches, disabled by default, dry-run default, independent panel/mail switches, message limit and deterministic configured WhatsApp footer.
- `src/aim/PanelClient.ts`: fixed production origin, redirects forbidden, bounded response size and timeout, sanitized errors and missingContact, no automatic retries, gated PUT with a required validation callback. Schema and results remain unknown until the real contract is verified. This is transport, not completed payload/configurator validation. No attachment POST yet.
- `src/aim/StateStore.ts`: persistent cases, explicit message associations, activation timestamp, fenced lease and durable operation state. Database restart and duplicate/uncertain-operation tests. Not yet connected to a worker or production volume.
- `src/aim/schedule.ts`: Warsaw daily-slot calculation and missed-slot planning, tested around summer/winter DST changes. Does not itself activate a timer or process mail.

These modules are intentionally not imported by main.ts. Therefore the ordinary mail tools continue unchanged and AIM cannot run on production by deploying these modules alone.

## Remaining acceptance work

Contract-dependent: schema adapter, payload validation/defaults/dependencies, actual PUT behavior and staffEdited tests, attachment idempotency and API integration.
Other implementation: full header/body/attachment reader, automatic case resolution and review queue, mailbox checkpoints/history imports, AI adapter/evaluations/token and budget reservations, constrained reply generation and reply-thread sender, background worker, MCP controls, reports, kill switches at the actual side-effect boundaries, end-to-end dry-run.
Current tests cover transport 401/404/413/415/422/5xx/timeouts and uncertain outcomes, policy gating, size bounds, restart persistence, duplicate operation rejection, case reassignment rejection, lease fencing, activation, DST and schedule catch-up planning. They do not prove all 30 acceptance scenarios. Live integration, real-mail dry-run and production activation remain pending and require the missing access and later explicit approval for production side effects.
