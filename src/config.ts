import { homedir, platform } from "node:os";
import { join } from "node:path";

export interface IntermarcheConfig {
  chromePath?: string;
  chromeProfileDir: string;
  catalogId: string;
  pdvRef?: string;
  writesEnabled?: boolean;
  minIntervalMs: number;
  jitterMs: number;
  maxRetries: number;
  backoffBaseMs: number;
  cdpTimeoutMs: number;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!raw.trim() || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("Configuration numérique invalide : " + name);
  }
  return value;
}

function defaultChromePath(): string | undefined {
  if (platform() === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (platform() === "win32") return "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  return undefined;
}

export function loadConfig(): IntermarcheConfig {
  if (process.env.INTERMARCHE_CHROME_PORT !== undefined ||
      /^(false|0|no|off)$/i.test(process.env.INTERMARCHE_AUTO_LAUNCH ?? "") ||
      /^(true|1|yes|on)$/i.test(process.env.INTERMARCHE_HEADLESS ?? "")) {
    throw new Error("CDP réseau, navigateur externe et mode headless ne sont plus supportés.");
  }
  return {
    chromePath: process.env.INTERMARCHE_CHROME_PATH?.trim() || defaultChromePath(),
    chromeProfileDir: process.env.INTERMARCHE_CHROME_PROFILE_DIR?.trim() ||
      join(homedir(), ".mcp-intermarche-drive", "chrome-secure"),
    catalogId: process.env.INTERMARCHE_CATALOG_ID?.trim() || "641",
    pdvRef: process.env.INTERMARCHE_PDV_REF?.trim() || undefined,
    writesEnabled: process.env.INTERMARCHE_ENABLE_WRITES === "true",
    minIntervalMs: intEnv("INTERMARCHE_MIN_INTERVAL_MS", 1100, 1000, 60000),
    jitterMs: intEnv("INTERMARCHE_JITTER_MS", 500, 0, 5000),
    maxRetries: intEnv("INTERMARCHE_MAX_RETRIES", 2, 0, 2),
    backoffBaseMs: intEnv("INTERMARCHE_BACKOFF_BASE_MS", 1800, 1000, 60000),
    cdpTimeoutMs: intEnv("INTERMARCHE_CDP_TIMEOUT_MS", 30000, 5000, 120000),
  };
}
