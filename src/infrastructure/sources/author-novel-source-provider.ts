import type { SourceHealth, SourceProvider, SourceSearchQuery, SourceSearchResult } from "@/application/source-ports";
import type { TextFetcher } from "@/application/feed-ports";
import type { DownloadTarget } from "@/domain/download";
import type { ResourceItem } from "@/domain/resource";
import type { MediaType } from "@/domain/media";
import { matchAuthorName } from "@/domain/author";
import { createTextFetcher } from "@/infrastructure/feeds/text-transport";
import { disposeAbortSignal, timeoutSignal } from "@/shared/abort-signals";
import { abortableRequest } from "@/infrastructure/metadata/abortable-request";
import { normalizeSourceTitle } from "./source-matching";

export const AUTHOR_NOVEL_SOURCE_URL = "https://huggingface.co/datasets/asd567557275/chinese_novel";
export const AUTHOR_NOVEL_SOURCE_NAME = "作者授权小说 · TXT";
const REVISION = "be27e745bf43ba34e18bd1f6fff1b42feaee1c40";
const RELEASE_CARD = `${AUTHOR_NOVEL_SOURCE_URL}/raw/${REVISION}/README.md`;
const BOOK_URL = `${AUTHOR_NOVEL_SOURCE_URL}/resolve/${REVISION}/%E5%85%A8%E6%9B%B8.txt`;
const BOOK_ID = "space-grimoire";
const BOOK_TITLE = "空間魔導書與少年魔法師";
const TITLE_ALIASES = ["空间魔导书与少年魔法师", "The Space Grimoire and the Young Mage"];
const AUTHOR = "睡半夜怎麼三更";
const LICENSE = "CC BY 4.0";
const LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
const CHAPTER_COUNT = 283;
const PART_COUNT = 10;
const BYTES = 5_253_226;
const BYLINE = `作者：${AUTHOR} · ${LICENSE}`;
const TEXT_NOTE = `全书 ${PART_COUNT} 篇、${CHAPTER_COUNT} 章（含间章），繁体中文 TXT，无插图。`;
const RELEASE_DATE = "2026-09-13T00:00:00.000Z";
const TITLES = new Set([BOOK_TITLE, ...TITLE_ALIASES].map(normalizeSourceTitle));

/** Explicitly licensed originals with reviewed, immutable file identities. */
export class AuthorNovelSourceProvider implements SourceProvider {
  readonly id = `author_novel:${AUTHOR_NOVEL_SOURCE_URL}`;
  readonly name = AUTHOR_NOVEL_SOURCE_NAME;
  readonly supportedTypes: MediaType[] = ["novel"];
  private readonly resourceId = `${this.id}:${BOOK_ID}:${REVISION}`;

  constructor(baseUrl = AUTHOR_NOVEL_SOURCE_URL, private readonly fetcher: TextFetcher = createTextFetcher()) {
    if (baseUrl.trim().replace(/\/$/, "") !== AUTHOR_NOVEL_SOURCE_URL) {
      throw new Error("作者授权小说仅接受已核验的原作者发行地址");
    }
  }

  async search(query: SourceSearchQuery): Promise<SourceSearchResult[]> {
    if (query.mediaType !== "novel" || (query.page ?? 1) !== 1 || !query.keyword.trim()) return [];
    const keyword = query.keyword.trim();
    const matchesDirect = keyword === BOOK_ID || keyword === BOOK_URL || keyword.replace(/\/$/, "") === AUTHOR_NOVEL_SOURCE_URL;
    const matchesTitle = [keyword, ...query.aliases].some((term) => TITLES.has(normalizeSourceTitle(term)));
    const matchesAuthor = matchAuthorName({ name: AUTHOR, aliases: [] }, keyword) === 100;
    if (!matchesDirect && !matchesTitle && !matchesAuthor) return [];
    return [{
      sourceId: this.id, sourceItemId: BOOK_ID, title: BOOK_TITLE, aliases: [...TITLE_ALIASES],
      raw: {
        authors: [AUTHOR], editionLabel: `作者原发 TXT · ${LICENSE}`, chapterCount: CHAPTER_COUNT, sourceUrl: AUTHOR_NOVEL_SOURCE_URL,
        warnings: ["当前精选仅收录一部作者授权作品。", TEXT_NOTE],
      },
    }];
  }

  async listResources(sourceItemId: string): Promise<ResourceItem[]> {
    if (sourceItemId !== BOOK_ID) return [];
    return [{
      id: this.resourceId, sourceId: this.id, sourceItemId, title: `${BOOK_TITLE} · 全书`,
      protocol: "http", targetUrl: BOOK_URL, language: "繁体中文", format: "TXT", sizeBytes: BYTES, createdAt: RELEASE_DATE,
      metadata: {
        downloadMode: "direct_file", resourceLabel: "作者授权 · 完整原文", seriesTitle: BOOK_TITLE, volumeTitle: "全书",
        chapterCount: CHAPTER_COUNT, partCount: PART_COUNT, authors: [AUTHOR], license: LICENSE, licenseUrl: LICENSE_URL,
        sourceUrl: AUTHOR_NOVEL_SOURCE_URL, sourceRevision: REVISION, contentNote: TEXT_NOTE, warnings: [BYLINE, TEXT_NOTE],
      },
    }];
  }

  async resolve(resourceId: string): Promise<DownloadTarget> {
    if (resourceId !== this.resourceId) throw new Error("当前作者授权作品没有此下载项");
    return { protocol: "http", url: BOOK_URL, filename: `${BOOK_TITLE} · 全书.txt` };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date().toISOString();
    const signal = timeoutSignal(10_000);
    try {
      const response = await abortableRequest(() => this.fetcher(RELEASE_CARD, { method: "GET", credentials: "omit", signal }), signal);
      if (response.status !== 200) return { ok: false, checkedAt, message: `作者发布说明返回 HTTP ${response.status}` };
      const text = await abortableRequest(() => response.text(), signal);
      if (!/^license:\s*cc-by-4\.0\s*$/im.test(text) || !text.includes(AUTHOR) || !text.includes(BOOK_TITLE)) {
        return { ok: false, checkedAt, message: "作者发布说明未包含预期的作品署名和许可" };
      }
      return { ok: true, checkedAt, message: "作者发布说明可读取，当前收录一部 TXT；正文请在下载时核验。" };
    } catch {
      return { ok: false, checkedAt, message: "暂时无法读取作者发布说明" };
    } finally {
      disposeAbortSignal(signal);
    }
  }
}
