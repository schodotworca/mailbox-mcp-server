# Read-only panel connectivity check

The Fly secret is `AIM_PANEL_API_KEY` (raw key, no Bearer prefix). The runtime
factory reads it separately from configuration so it is never included in config
reports. No key file or credential is committed.

After building this branch, run in the application container:

```sh
node dist/aim/checkPanel.js
```

This explicit command makes one GET to the fixed panel quote-schema endpoint.
It does not start the mail server, write a quote, upload attachments, send mail,
or enable AIM. Success prints only connection status, schema version, field
count and whether phone is required. Failure exits with code 1 and a sanitized
error code. This is a connectivity check, not full contract validation.

The secret saved on Fly is not available on the developer's Mac. Local tests use
fake credentials and mocked responses; a successful production connection must
be verified separately after deploying the code. No deployment is performed by
this change.

Current requirements: phone will be optional after the panel correction;
attachments are excluded from AIM. A phoneRequired=true result indicates the
old panel requirement is still present, not that AIM should invent a phone.
