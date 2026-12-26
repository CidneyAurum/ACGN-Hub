import { isHanTitleVariant } from "@/domain/han-title-variants";
import { comicWork, type ComicWork } from "@/domain/comic-reader";
import type { SourceConfig } from "@/domain/source";
import { createSourceProvider } from "../sources/create-source-provider";
import { normalizeSourceTitle } from "../sources/source-matching";

export function comicSources(configs: SourceConfig[]) {
  return configs.filter((config) => config.enabled && ["mangabz", "copymanga", "komiic", "manhuagui", "mangadex"].includes(config.type))
    .sort((a, b) => Number(a.type === "mangadex") - Number(b.type === "mangadex"));
}

export async function findComics(config: SourceConfig, keyword: string, signal: AbortSignal) {
  const provider = createSourceProvider(config);
  // A Chinese index may omit terminal punctuation in a translated title.
  if (config.type !== "mangadex" && /\p{Script=Han}/u.test(keyword)) {
    keyword = keyword.trim().replace(/[!！?？。]+$/u, "").trimEnd();
  }
  const results = await provider.search({ keyword, signal, aliases: [], mediaType: "manga" });
  return results.map((r) => ({ ...comicWork(config, r.sourceItemId, String(r.raw?.chineseTitle || r.title)),
    cover: r.coverUrl, detail: String(r.raw?.editionLabel ?? (Array.isArray(r.raw?.authors) ? r.raw?.authors.join(" / ") : "")) }));
}

export function comicTitleIncludes(title: string, normalizedQuery: string) {
  const name = normalizeSourceTitle(title);
  if (name.includes(normalizedQuery)) return true;
  if (!/\p{Script=Han}/u.test(normalizedQuery)) return false;
  // Local filenames may include an episode number after the translated title.
  for (let i = 0; i + normalizedQuery.length <= name.length; i++) {
    if (isHanTitleVariant(name.slice(i, i + normalizedQuery.length), normalizedQuery)) return true;
  }
  return false;
}

export function singleMatch(works: ComicWork[], title: string) {
  const key = normalizeSourceTitle(title);
  if (!key) return;
  const exact = works.filter((w) => {
    const candidate = normalizeSourceTitle(w.title);
    return candidate === key || isHanTitleVariant(candidate, key);
  });
  return exact.length === 1 ? exact[0] : undefined;
}

export function comicError(cause: unknown) {
  if (cause instanceof Error && (cause.name === "TimeoutError" || /signal timed out/i.test(cause.message))) {
    return "来源响应超时，请重试或切换来源。";
  }
  if (cause instanceof TypeError && /fetch|network/i.test(cause.message)) return "连接失败，请检查网络后重试。";
  if (cause instanceof Error && cause.name !== "ZodError" && cause.message.length < 240 && !cause.message.includes("://")) return cause.message;
  if (typeof cause === "string" && cause.length < 200 && !cause.includes("://")) return cause;
  return "读取失败，请检查来源是否可访问或稍后再试。";
}
