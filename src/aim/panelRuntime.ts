import { PanelClient, PanelError } from "./PanelClient.js";
import { loadAimConfig } from "./config.js";

/** Read the Fly secret only when making a request; never include it in config/report output. */
export function createPanelClient(
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
): PanelClient {
  return new PanelClient(
    () => {
      const key = env.AIM_PANEL_API_KEY;
      if (!key || key.length < 32 || /\s/.test(key)) {
        throw new PanelError("KEY_MISSING_OR_INVALID", undefined, false);
      }
      return key;
    },
    () => loadAimConfig(env),
    request,
  );
}

/** Explicit read-only diagnostic, including when AIM and writes are disabled. */
export async function checkPanelConnection(
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
) {
  const schema = await createPanelClient(env, request).getSchema();
  if (!schema || typeof schema !== "object") {
    throw new PanelError("INVALID_SCHEMA", 200, false);
  }
  const value = schema as Record<string, unknown>;
  const contacts = new Set([
    "surname_",
    "name_",
    "e-mail",
    "tel",
    "lieferort",
    "salutation",
  ]);
  if (
    value.version !== 1 ||
    !Array.isArray(value.fields) ||
    !Array.isArray(value.requiredContact) ||
    !value.requiredContact.every(
      field => typeof field === "string" && contacts.has(field),
    )
  ) {
    throw new PanelError("INVALID_SCHEMA", 200, false);
  }
  return {
    connected: true,
    schemaVersion: value.version,
    fieldCount: value.fields.length,
    phoneRequired: value.requiredContact.includes("tel"),
    // This checks connectivity only, not the complete business contract.
    writesPerformed: false,
  };
}
