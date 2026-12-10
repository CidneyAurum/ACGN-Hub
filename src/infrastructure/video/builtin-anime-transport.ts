import { invoke } from "@tauri-apps/api/core";
import { withRequestTimeout } from "@/infrastructure/metadata/abortable-request";
import { isTimeoutError } from "@/infrastructure/metadata/response-errors";
import { isTauriRuntime } from "@/shared/runtime";
import type { AnimeFlowSourceId } from "./animeflow-catalogue";
import publicXifanKey from "./xifan-public-key.txt?raw";

interface CatalogueRequest {
  method?: "GET" | "POST";
  body?: string;
  signal?: AbortSignal;
}

export function isAnimeSourceTimeout(cause: unknown): boolean {
  return !(cause instanceof Error && cause.name === "AbortError") && isTimeoutError(cause);
}

export function fetchBuiltinAnimeSource(provider: AnimeFlowSourceId, url: string, { method = "GET", body, signal }: CatalogueRequest = {}): Promise<string> {
  return withRequestTimeout(13_000, signal, async (requestSignal) => {
    if (isTauriRuntime()) {
      return invoke<string>("builtin_anime_source_request", { provider, url, method, body: body ?? null });
    }
    const headers = new Headers({ Accept: provider === "age" ? "text/html" : "application/json" });
    if (body) headers.set("Content-Type", "application/json");
    if (provider === "xfdmnext" && new URL(url).origin === "https://api.xifanacg.com") headers.set("apikey", publicXifanKey.trim());
    const response = await fetch(url, { method, body, headers, signal: requestSignal, credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error(`片源返回 HTTP ${response.status}。`);
    const text = await response.text();
    if (!text || text.length > 2 * 1024 * 1024) throw new Error("片源响应为空或过大。");
    return text;
  });
}
