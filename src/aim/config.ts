export interface AimConfig {
  enabled: boolean;
  dryRun: boolean;
  panelWrites: boolean;
  automaticMail: boolean;
  whatsapp: string;
  maxMessagesPerRun: number;
}

export function loadAimConfig(env: NodeJS.ProcessEnv = process.env): AimConfig {
  const flag = (key: string, fallback: boolean): boolean => {
    if (env[key] === undefined) return fallback;
    if (env[key] !== "true" && env[key] !== "false")
      throw new Error(`Invalid boolean configuration: ${key}`);
    return env[key] === "true";
  };
  const maxMessagesPerRun = Number(env.AIM_MAX_MESSAGES_PER_RUN ?? 50);
  if (
    !Number.isSafeInteger(maxMessagesPerRun) ||
    maxMessagesPerRun < 1 ||
    maxMessagesPerRun > 1000
  ) {
    throw new Error(
      "AIM_MAX_MESSAGES_PER_RUN must be an integer from 1 to 1000",
    );
  }
  const whatsapp = env.AIM_WHATSAPP ?? "+48 510 708 201";
  if (!/^\+[1-9][0-9 ]{6,25}$/.test(whatsapp))
    throw new Error("Invalid AIM_WHATSAPP");
  return {
    enabled: flag("AIM_ENABLED", false),
    dryRun: flag("AIM_DRY_RUN", true),
    panelWrites: flag("AIM_PANEL_WRITES", false),
    automaticMail: flag("AIM_AUTOMATIC_MAIL", false),
    whatsapp,
    maxMessagesPerRun,
  };
}

export function contactFooter(config: Pick<AimConfig, "whatsapp">): string {
  return `Mit freundlichen Grüßen\n\nIhr Team von Holztreppen aus Polen\nWhatsApp: ${config.whatsapp}\nwww.holztreppenauspolen.de`;
}
