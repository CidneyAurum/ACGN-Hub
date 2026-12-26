import { comicWork, type ComicWork } from "@/domain/comic-reader";
import type { SourceConfig } from "@/domain/source";
import { createSourceProvider } from "../sources/create-source-provider";
import { normalizeSourceTitle } from "../sources/source-matching";

export function comicSources(configs: SourceConfig[]) {
  return configs.filter((config) => config.enabled && ["mangabz", "copymanga", "komiic", "manhuagui", "mangadex"].includes(config.type));
}

export async function findComics(config: SourceConfig, keyword: string, signal: AbortSignal) {
  const provider = createSourceProvider(config);
  const results = await provider.search({ keyword, signal, aliases: [], mediaType: "manga" });
  return results.map((r) => ({ ...comicWork(config, r.sourceItemId, r.title),
    cover: r.coverUrl, detail: String(r.raw?.editionLabel ?? (Array.isArray(r.raw?.authors) ? r.raw?.authors.join(" / ") : "")) }));
}

export function singleMatch(works: ComicWork[], title: string) {
  const exact = works.filter((w) => normalizeSourceTitle(w.title) === normalizeSourceTitle(title));
  return exact.length === 1 ? exact[0] : undefined;
}

export function comicError(cause: unknown) {
  if (cause instanceof TypeError && /fetch|network/i.test(cause.message)) return "连接失败，请检查网络后重试。";
  if (cause instanceof Error && cause.name !== "ZodError" && cause.message.length < 240 && !cause.message.includes("://")) return cause.message;
  if (typeof cause === "string" && cause.length < 200 && !cause.includes("://")) return cause;
  return "读取失败，请检查来源是否可访问或稍后再试。";
}
