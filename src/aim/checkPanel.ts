import { PanelError } from "./PanelClient.js";
import { checkPanelConnection } from "./panelRuntime.js";

try {
  console.log(JSON.stringify(await checkPanelConnection()));
} catch (error) {
  console.error(
    JSON.stringify({
      connected: false,
      code: error instanceof PanelError ? error.code : "CHECK_FAILED",
      status: error instanceof PanelError ? error.status : undefined,
    }),
  );
  process.exitCode = 1;
}
