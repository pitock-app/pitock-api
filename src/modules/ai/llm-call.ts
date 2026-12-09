import type { Clock } from "../../ports/clock.port.js";
import { LlmError, type LlmUsage } from "../../ports/llm.port.js";
import { AppError } from "../../shared/errors.js";
import { ExtractionFailure } from "../extraction/extraction-errors.js";
import { costUsd } from "../usage/pricing.js";
import type { UsageRepo } from "../usage/usage.repo.js";
import type { AiConfig } from "./ai-router.js";

/** Errore dell'AI router o del provider → errore HTTP pubblico (chat, estratti conto). */
export function llmErrorToAppError(err: unknown, keySource: AiConfig["keySource"] | null): unknown {
  if (err instanceof ExtractionFailure) {
    if (err.code === "USER_KEY_MISSING" || err.code === "USER_KEY_INVALID")
      return new AppError(err.code, err.message);
    if (err.code === "PLATFORM_QUOTA_EXCEEDED") return new AppError(err.code, err.message);
    return new AppError("SERVICE_UNAVAILABLE", err.message);
  }
  if (err instanceof LlmError) {
    if (err.kind === "unsupported_file") return new AppError("UNSUPPORTED_FILE_TYPE", err.message);
    if (keySource === "user" && err.kind === "auth")
      return new AppError("USER_KEY_INVALID", err.message);
    if (keySource === "user" && err.kind === "quota")
      return new AppError("USER_KEY_QUOTA", err.message);
    return new AppError("PROVIDER_UNAVAILABLE", err.message);
  }
  return err;
}

/**
 * Registra una chiamata in `llm_usage`. Best-effort: un errore del DB sul tracciamento
 * non deve far perdere il risultato all'utente.
 */
export async function recordLlmCall(
  d: { usage: UsageRepo; clock: Clock },
  userId: string,
  call: {
    operation: "chat" | "statement" | "categorize";
    config: AiConfig;
    started: Date;
    usage: LlmUsage | null;
    errorCode: string | null;
  },
) {
  const u = call.usage ?? { inputTokens: null, outputTokens: null, totalTokens: null };
  const latencyMs = Math.max(0, d.clock.now().getTime() - call.started.getTime());
  try {
    const price = await d.usage.findPrice(call.config.provider, call.config.model);
    await d.usage.insertMany(userId, [
      {
        operation: call.operation,
        provider: call.config.provider,
        model: call.config.model,
        keySource: call.config.keySource,
        ...u,
        costUsd: costUsd(price, u.inputTokens, u.outputTokens),
        latencyMs,
        success: call.errorCode === null,
        errorCode: call.errorCode,
        createdAt: call.started,
      },
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      JSON.stringify({ level: 50, msg: `${call.operation}: llm_usage non registrato`, message }),
    );
  }
}
