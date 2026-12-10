import { invoke } from "@tauri-apps/api/core";
import { withRequestTimeout } from "@/infrastructure/metadata/abortable-request";
import { isTimeoutError } from "@/infrastructure/metadata/response-errors";
import { throwIfAborted } from "@/shared/abort-signals";
import { isTauriRuntime } from "@/shared/runtime";
import publicXifanKey from "./xifan-public-key.txt?raw";

interface CatalogueRequest {
  method?: "GET" | "POST";
  body?: string;
  signal?: AbortSignal;
}

function requestErrorText(cause: unknown): string {
  return typeof cause === "string" ? cause : cause instanceof Error ? cause.message : "";
}

export function isAnimeSourceTimeout(cause: unknown): boolean {
  return !(cause instanceof Error && cause.name === "AbortError") && isTimeoutError(cause);
}

async function requestSource(provider: string, url: string, method: "GET" | "POST", body: string | undefined, signal: AbortSignal): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("builtin_anime_source_request", { provider, url, method, body: body ?? null });
  }
  const headers = new Headers({ Accept: provider === "7sefun" || provider === "age" ? "text/html" : "application/json" });
  if (body) headers.set("Content-Type", "application/json");
  if (provider === "xfdmnext" && new URL(url).origin === "https://api.xifanacg.com") headers.set("apikey", publicXifanKey.trim());
  const response = await fetch(url, { method, body, headers, signal, credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error(`片源返回 HTTP ${response.status}。`);
  const text = await response.text();
  if (!text || text.length > 2 * 1024 * 1024) throw new Error("片源响应为空或过大。");
  return text;
}

export function fetchBuiltinAnimeSource(provider: string, url: string, { method = "GET", body, signal }: CatalogueRequest = {}): Promise<string> {
  return withRequestTimeout(13_000, signal, async (requestSignal) => {
    try {
      return await requestSource(provider, url, method, body, requestSignal);
    } catch (cause) {
      throwIfAborted(requestSignal);
      const transient = isAnimeSourceTimeout(cause) || cause instanceof TypeError || /^\[NETWORK_(?:CONNECT|READ)\]/.test(requestErrorText(cause));
      if (provider !== "7sefun" || method !== "GET" || body !== undefined || !transient) throw cause;
      return requestSource(provider, url, method, body, requestSignal);
    }
  });
}
