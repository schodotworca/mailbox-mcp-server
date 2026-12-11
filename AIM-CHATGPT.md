# AIM through ChatGPT — manual preview first

ChatGPT performs classification/extraction through the existing MCP connection.
No separate OpenAI API key is used. There is no autonomous daily worker in this
mode. The existing email tools, SMTP and Sent behavior are unchanged.

## Tools

- `aim_get_schema`: read the panel's current options/defaults. Reject incompatible
  schemas rather than guessing; telephone is optional.
- `aim_preview_quote`: provide 1–10 customer message references plus analysis.
  The service re-reads those messages, verifies exact evidence snippets and contact
  values, fills missing stair options from the panel schema, and returns the payload,
  defaults, missing contacts and warnings. Evidence IDs are `folder:uid`.
- `aim_save_quote`: separately approve a displayed preview using its ID. It uses
  the immutable server-held payload, not a new payload from ChatGPT. Preview TTL
  is 15 minutes; at most 20 previews are retained. Restart expires all previews.

Only previews are usable with the current default configuration. No attachment
content is fetched or uploaded. No automatic mail is sent by these tools.

## Write prerequisites (not configured by this change)

Before enabling writes, provision and verify a persistent Fly volume and set
`AIM_DATABASE_PATH` to an absolute database file on that volume. Do not use the
container's ephemeral root filesystem. Keep exactly one machine/coordinator for
this database, and arrange backups. Then explicitly configure `AIM_ENABLED=true`,
`AIM_DRY_RUN=false`, `AIM_PANEL_WRITES=true`. Existing defaults block every write.
The secret `AIM_PANEL_API_KEY` is already used by the panel client.

SQLite records message-to-case assignments and the payload operation before PUT.
Repeated successful operations return GET status; failed/started/unknown operations
are not replayed. An uncertain result requires reconciliation, not another PUT.
The panel may append duplicate notes on retries, so this protection is necessary.

For an update, include at least one original customer message from that case.
Sender alone does not identify a case. If the selection overlaps multiple saved
cases, writing is blocked. Completely disjoint message selections cannot yet be
matched automatically: ChatGPT must ask for the original correspondence. Do not
claim automatic threading or cross-folder/moved-message deduplication.

## Limits and validation

This version accepts customer plain text up to 10,000 characters per mail. Larger,
missing or incomplete bodies require review; they are not silently truncated to
produce a quote. Exact snippet verification is a consistency check, not proof
that AI interpreted the customer correctly. The user must review the preview.
No model output can choose the API endpoint, credentials, or SMTP recipient.

Railing compatibility mirrors panel commit fd530b4 `mailbox-schema.ts`. The API
currently describes dependencies as prose rather than structured constraints;
revisit this mapping whenever the panel changes its configurator rules.
The test schema fixture comes from that panel code, with telephone optional as
confirmed by the user's live schema check. It is not a recorded production response.

After an approved deployment, refresh the connected MCP tool list in ChatGPT.
First test: fetch schema, read a known customer email, ask for a preview, inspect
its defaults and contact. Do not enable writes until persistent state is configured.
Live quote creation and real-mail preview tests remain pending. Unit tests use
fake mail, mock panel and temporary SQLite databases, without external writes.
