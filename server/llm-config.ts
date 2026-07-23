import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type LlmSettingsInput = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey: boolean;
  timeoutMs: number;
};

export function llmSettingsView(environment: NodeJS.ProcessEnv = process.env) {
  const timeout = Number(environment.EXPOSURE_LLM_TIMEOUT_MS || 30000);
  const baseUrl = String(environment.EXPOSURE_LLM_BASE_URL || "");
  const model = String(environment.EXPOSURE_LLM_MODEL || "");
  return {
    provider: String(environment.EXPOSURE_LLM_PROVIDER || "OpenAI-compatible"),
    baseUrl,
    model,
    apiKeyConfigured: Boolean(environment.EXPOSURE_LLM_API_KEY),
    timeoutMs:
      Number.isInteger(timeout) && timeout >= 1000 && timeout <= 120000
        ? timeout
        : 30000,
    configured: Boolean(baseUrl && model),
  };
}

export async function saveLlmSettings(
  input: LlmSettingsInput,
  envPath: string,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const updates: Record<string, string> = {
    EXPOSURE_LLM_PROVIDER: input.provider,
    EXPOSURE_LLM_BASE_URL: input.baseUrl.replace(/\/$/, ""),
    EXPOSURE_LLM_MODEL: input.model,
    EXPOSURE_LLM_TIMEOUT_MS: String(input.timeoutMs),
  };
  if (input.clearApiKey) updates.EXPOSURE_LLM_API_KEY = "";
  else if (input.apiKey) updates.EXPOSURE_LLM_API_KEY = input.apiKey;

  let current = "";
  try {
    current = await readFile(envPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const pending = new Set(Object.keys(updates));
  const output: string[] = [];
  for (const line of current.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    const key = match?.[1];
    if (!key || !(key in updates)) {
      if (line || output.length) output.push(line);
      continue;
    }
    if (pending.has(key)) {
      output.push(`${key}=${JSON.stringify(updates[key])}`);
      pending.delete(key);
    }
  }
  while (output.at(-1) === "") output.pop();
  for (const key of pending)
    output.push(`${key}=${JSON.stringify(updates[key])}`);
  await mkdir(dirname(envPath), { recursive: true });
  const temporary = `${envPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${output.join("\n")}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, envPath);
  await chmod(envPath, 0o600);
  for (const [key, value] of Object.entries(updates)) environment[key] = value;
  return llmSettingsView(environment);
}
