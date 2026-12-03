import type { Media, MediaType } from "@/domain/media";
import type { ResourceItem } from "@/domain/resource";
import { resourceDedupeKey } from "@/domain/resource";
import { exactTitleKey, findReviewedSourceItem, mediaTitleVariants } from "@/domain/media-titles";
import { foldUnambiguousHanTitle, isHanTitleVariant } from "@/domain/han-title-variants";
import { isNovelWorkCatalogue, sourceAuthorEvidence, sourceAuthorsDisagree } from "@/domain/source-title-evidence";
import type { SourceConfig } from "@/domain/source";
import { matchesConfirmedSourceWork, supportsConfirmedSourceWork, type ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import type { SourceProvider, SourceSearchResult } from "./source-ports";
import { createSourceProvider } from "@/infrastructure/sources/create-source-provider";
import { sourcePlatformUnavailableReason, sourceSupportsType } from "@/infrastructure/sources/source-catalog";
import { parsePublicVideoInput } from "@/infrastructure/sources/public-video-source-provider";
import { lNovelWorkIdFromInput } from "@/infrastructure/sources/lnovel-links";
import { mangaDexWorkId } from "@/infrastructure/sources/mangadex-links";
import { identifySourceWorkLink, sourceMatchesWorkLink } from "@/infrastructure/sources/source-work-links";
import { normalizeSourceTitle, rankSourceCandidates, resourceTitleLabels, sourceCandidateAliases, sourceGlyphTitleKey, sourceSearchTerms, seasonNumber } from "@/infrastructure/sources/source-matching";
import { abortableRequest } from "@/infrastructure/metadata/abortable-request";
import { throwIfAborted } from "@/shared/abort-signals";

export interface ResourceDiscoveryInput {
  media?: Media;
  keyword: string;
  aliases?: string[];
  mediaType: MediaType;
  sources: SourceConfig[];
  confirmedSourceWorks?: readonly ConfirmedSourceWork[];
  ignoreCandidate?: (candidate: SourceCandidate) => boolean;
  page?: number;
  signalForSource?: (config: SourceConfig) => AbortSignal | undefined;
  onSourceResult?: (result: SourceSearchProgress) => void;
}

export interface SourceCandidate {
  candidate: SourceSearchResult;
  config: SourceConfig;
  provider: SourceProvider;
  score: number;
  warnings: string[];
}

export interface DiscoveredResource {
  resource: ResourceItem;
  config: SourceConfig;
  provider: SourceProvider;
  sourceItemTitle: string;
  score: number;
  warnings: string[];
}

export interface SourceFailure { config: SourceConfig; message: string }
export interface SourceSearchProgress {
  config: SourceConfig;
  candidates: SourceCandidate[];
  failure?: SourceFailure;
  page: number;
  hasMore: boolean;
  completed: number;
  total: number;
}
type ProviderFactory = (config: SourceConfig) => SourceProvider;

/** Search source works only. Chapters are loaded after a work is selected. */
export async function searchSourceCandidates(input: ResourceDiscoveryInput, factory: ProviderFactory = createSourceProvider): Promise<{
  candidates: SourceCandidate[]; failures: SourceFailure[]; searchedSources: number;
}> {
  if (!input.keyword.trim()) throw new Error("请输入作品名、来源作品 ID 或链接");
  const page = input.page ?? 1;
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("来源搜索页码无效");
  const workLink = identifySourceWorkLink(input.keyword);
  const sources = input.sources.filter((config) => config.enabled && (!workLink || sourceMatchesWorkLink(config, workLink)) &&
    sourceSupportsType(config, input.mediaType) && !sourcePlatformUnavailableReason(config));
  const aliases = [...new Set([...(input.aliases ?? []), input.media?.title, input.media?.originalTitle, ...(input.media?.aliases ?? [])].filter((value): value is string => Boolean(value)))];
  const terms = workLink ? [workLink.url] : sourceSearchTerms(input.keyword, aliases);
  let completed = 0;
  const pending = sources.map(async (config) => {
    const signal = input.signalForSource?.(config);
    try {
      throwIfAborted(signal);
      const provider = factory(config);
      const query = { keyword: terms[0], aliases: terms.slice(1), mediaType: input.mediaType,
        ...(input.page === undefined ? {} : { page }),
        ...(signal ? { signal } : {}),
        subjectId: input.media?.externalIds.find((id) => id.provider === "bangumi")?.value,
        episodeCount: expectedEpisodeCount(input.media) };
      const pageResult = await abortableRequest(async () => provider.searchPage
        ? provider.searchPage(query)
        : { items: page === 1 ? await provider.search(query) : [], hasMore: false }, signal);
      if (provider.searchPage && pageResult.items.length > 100) throw new Error("来源单页超过 100 个作品，请缩小检索词");
      const candidates = pageResult.items;
      const candidateLimit = provider.searchPage ? 100 : input.mediaType === "novel" ? 40 : 12;
      const ranked = rankSourceCandidates(candidates, input.keyword, aliases, !provider.searchPage && config.type === "rss" ? 80 : candidateLimit, {
        allowShortCjk: input.mediaType === "novel" || input.mediaType === "visual_novel",
        matchAuthors: input.mediaType === "novel",
        hanVariantsFor: (candidate) => !input.media ? "all" :
          sourceAuthorEvidence(input.media, candidate.raw) === "agree" ? "unambiguous" : undefined,
      });
      if (input.mediaType === "anime") {
        const expectedSeason = seasonNumber(input.media?.title ?? input.keyword) ?? 1;
        for (const item of ranked) {
          const season = seasonNumber(item.candidate.title);
          if (season && season !== expectedSeason) {
            item.score -= 50;
            item.warnings.push(`可能属于第 ${season} 季，当前作品为第 ${expectedSeason} 季`);
          }
          const rangeWarnings = resourceTitleLabels(item.candidate.title, input.media?.title ?? input.keyword, expectedEpisodeCount(input.media)).warnings.filter((warning) => warning.startsWith("集数"));
          if (rangeWarnings.length) { item.score -= 50; item.warnings.push(...rangeWarnings); }
        }
        ranked.sort((left, right) => right.score - left.score);
      }
      // Explicit source identities can bypass title ranking only when the
      // returned entry matches the requested work or BV page.
      const explicitVideoId = config.type === "public_video" ? publicVideoItemId(input.keyword) : undefined;
      const requestedWorkId = config.type === "mangadex" ? mangaDexWorkId(input.keyword, config.url)
        : config.type === "lnovel" ? lNovelWorkIdFromInput(input.keyword, config.url)?.toString() : undefined;
      const explicitIdentity = candidates.filter((candidate) => requestedWorkId
        ? candidate.sourceId === provider.id && candidate.sourceItemId.toLowerCase() === requestedWorkId
        : candidate.sourceItemId === input.keyword.trim());
      const direct = !["public_video", "mangadex", "lnovel"].includes(config.type) && /^(?:\d+|https?:\/\/\S+)$/i.test(input.keyword.trim());
      const selected = explicitVideoId
        ? candidates.filter((candidate) => publicVideoItemId(candidate.sourceItemId) === explicitVideoId)
          .slice(0, 12).map((candidate) => ({ candidate, score: 100, warnings: [] as string[] }))
        : requestedWorkId || explicitIdentity.length ? explicitIdentity.map((candidate) => ({ candidate, score: 100, warnings: [] as string[] }))
        : ranked.length || !direct ? ranked : candidates.slice(0, 12).map((candidate) => ({ candidate, score: 100, warnings: [] as string[] }));
      for (const item of selected) {
        const sourceWarnings = item.candidate.raw?.warnings;
        item.warnings = mergeWarnings(item.warnings, sourceWarnings);
      }
      return { config, provider, signal, hasMore: pageResult.hasMore && !requestedWorkId && !explicitIdentity.length,
        candidates: selected.slice(0, !provider.searchPage && config.type === "rss" ? 40 : candidateLimit).map((item) => ({ ...item, config, provider })) };
    } catch (cause) { return { config, signal, hasMore: false, message: errorText(cause) }; }
  });
  const results = await Promise.all(pending.map(async (pendingResult) => {
    const result = await pendingResult;
    if (result.signal?.aborted) return;
    input.onSourceResult?.({ config: result.config, candidates: result.candidates ?? [],
      ...(typeof result.message === "string" ? { failure: { config: result.config, message: result.message } } : {}),
      page, hasMore: result.hasMore, completed: ++completed, total: sources.length });
    return result;
  }));
  const finished = results.filter((result) => result !== undefined);
  return {
    candidates: finished.flatMap((result) => result.candidates ?? []),
    failures: finished.flatMap((result) => typeof result.message === "string" ? [{ config: result.config, message: result.message }] : []),
    searchedSources: sources.length,
  };
}

/** Metadata details use a bounded best match; direct search exposes all ranked works for confirmation. */
export async function discoverResources(input: ResourceDiscoveryInput, factory: ProviderFactory = createSourceProvider): Promise<{
  items: DiscoveredResource[]; failures: SourceFailure[]; searchFailures: SourceFailure[]; searchedSources: number;
  candidates: SourceCandidate[]; skippedUnverified: number; skippedAmbiguous: number;
}> {
  const media = input.media;
  const workLink = identifySourceWorkLink(input.keyword);
  const configuredBindings = input.confirmedSourceWorks ?? [];
  const confirmed = new Map<string, { config: SourceConfig; work: ConfirmedSourceWork }>();
  if (media?.type === input.mediaType && configuredBindings.length) {
    for (const config of input.sources) {
      if (!config.enabled || sourcePlatformUnavailableReason(config) || !supportsConfirmedSourceWork(media, config)
        || (workLink && !sourceMatchesWorkLink(config, workLink))) continue;
      const work = configuredBindings.find((binding) => binding.mediaId === media.id && matchesConfirmedSourceWork(binding, config));
      if (work) confirmed.set(config.id, { config, work });
    }
  }

  const searching = searchSourceCandidates(confirmed.size ? { ...input, sources: input.sources.filter((config) => !confirmed.has(config.id)) } : input, factory);
  const loadingConfirmed = Promise.all([...confirmed.values()].map(({ config, work }) =>
    loadConfirmedResources(config, work, input.mediaType, input.signalForSource?.(config), factory)));
  const searched = await searching;
  const groups = new Map<string, SourceCandidate[]>();
  const knownNames = new Set(media ? mediaTitleVariants(media).map(exactTitleKey) : []);
  // The query finds candidates; it does not establish identity for a work
  // the user already opened. Keep normal release/edition matching for known names.
  const customQuery = !knownNames.has(exactTitleKey(input.keyword));
  const searchable = searched.candidates.filter(({ candidate, config, provider }) => {
    if (!media) return true;
    const ambiguousGlyphMatch = isNovelWorkCatalogue(config.type) && hasAmbiguousGlyphMatch(knownNames, candidate);
    if (!customQuery && !ambiguousGlyphMatch) return true;
    const reviewedId = findReviewedSourceItem(media, provider.id);
    return (reviewedId !== undefined && candidate.sourceId === provider.id && candidate.sourceItemId === reviewedId)
      || matchesDetailWork(media, knownNames, candidate);
  });
  const accepted = searchable.filter((candidate) => !input.ignoreCandidate?.(candidate));
  const withheld = media?.type === "novel" ? disambiguateNovelMatches(media, accepted) : { conflicting: new Set<SourceCandidate>(), ambiguous: new Set<SourceCandidate>() };
  const candidates: SourceCandidate[] = [];
  for (const candidate of accepted) {
    if (withheld.conflicting.has(candidate) || withheld.ambiguous.has(candidate)) continue;
    candidates.push(candidate);
    const values = groups.get(candidate.config.id) ?? [];
    values.push(candidate); groups.set(candidate.config.id, values);
  }
  const items: DiscoveredResource[] = [];
  const failures = [...searched.failures];
  await Promise.all([...groups.values()].map(async (candidates) => {
    const isFeed = candidates[0].config.type === "rss";
    // For chapter-based book sources, do not silently discard a second exact
    // work match: different editions can have materially different chapter
    // ranges (for example an 18-chapter short edition versus a 60-chapter
    // complete edition). The user must see and choose the correct work.
    const bookChoices = candidates.filter((candidate) => candidate.score >= 80);
    const fallbackBooks = input.mediaType === "novel" ? candidates.filter((candidate) => !candidate.warnings.some((warning) => warning.includes("衍生篇"))) : candidates;
    const fileEditions = input.mediaType === "visual_novel" && candidates[0].config.type === "shinnku";
    const choices = fileEditions ? (bookChoices.length ? bookChoices : candidates.slice(0, 1)).slice(0, 8)
      : isFeed ? candidates.slice(0, 24) : input.mediaType === "manga" || input.mediaType === "novel"
      ? (bookChoices.length ? bookChoices : fallbackBooks.slice(0, 1)).slice(0, 12)
      : candidates.slice(0, 1);
    if (!choices.length && input.mediaType === "novel") failures.push({ config: candidates[0].config,
      message: "此来源目前只匹配到番外或衍生篇，未将它当作正篇。请从来源搜索中确认版本，或稍后重试。" });
    for (const choice of choices) {
      try {
        const resources = await choice.provider.listResources(choice.candidate.sourceItemId);
        for (const resource of resources.slice(0, isFeed ? 2 : 2000)) {
          const labels = input.mediaType === "anime" ? resourceTitleLabels(resource.title, input.media?.title ?? input.keyword, expectedEpisodeCount(input.media)) : { warnings: [] };
          const warnings = getResourceWarnings(resource, choice.warnings, labels.warnings);
          items.push({ config: choice.config, provider: choice.provider, sourceItemTitle: choice.candidate.title,
            score: choice.score, warnings, resource: withMatchMetadata(resource, choice.candidate.title, warnings, choice.score, labels) });
        }
        if (!resources.length && !isFeed) failures.push({ config: choice.config, message: input.mediaType === "visual_novel"
          ? `「${choice.candidate.title}」当前未找到发行或资源入口，请选择其它来源或版本。`
          : `「${choice.candidate.title}」当前没有可下载章节，请选择其它来源或作品。` });
      } catch (cause) { failures.push({ config: choice.config, message: errorText(cause) }); }
    }
  }));
  const confirmedResults = await loadingConfirmed;
  for (const { failure } of confirmedResults) if (failure) failures.push(failure);
  const seen = new Set<string>();
  const unique = [...confirmedResults.flatMap(({ items }) => items), ...items].filter(({ resource }) => {
    const key = resourceDedupeKey(resource);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  return { items: unique, failures, searchFailures: searched.failures, searchedSources: searched.searchedSources, candidates,
    skippedUnverified: searched.candidates.length - searchable.length + withheld.conflicting.size,
    skippedAmbiguous: withheld.ambiguous.size };
}

async function loadConfirmedResources(
  config: SourceConfig, work: ConfirmedSourceWork, mediaType: MediaType, signal: AbortSignal | undefined, factory: ProviderFactory,
): Promise<{ items: DiscoveredResource[]; failure?: SourceFailure }> {
  try {
    const result = await loadSourceItemResources({
      config, sourceItemId: work.sourceItemId, title: work.title, mediaType, confirmed: true, signal,
    }, factory);
    if (signal?.aborted) return { items: [] };
    if (!result.resources.length) return { items: [], failure: { config,
      message: `已确认的作品「${work.title}」没有可用资源。` } };
    return { items: result.resources.slice(0, 2000).map((resource) => ({
      config, provider: result.provider, resource, sourceItemTitle: work.title,
      warnings: getResourceWarnings(resource, result.warnings), score: 100,
    })) };
  } catch (cause) {
    if (signal?.aborted) return { items: [] };
    return { items: [], failure: { config, message: `已确认的作品「${work.title}」：${errorText(cause)}` } };
  }
}

function disambiguateNovelMatches(media: Media, candidates: SourceCandidate[]) {
  const conflicting = new Set<SourceCandidate>();
  const ambiguous = new Set<SourceCandidate>();
  const homonyms = new Map<string, Array<{ match: SourceCandidate; confidence: number }>>();
  const originalName = exactTitleKey(media.originalTitle ?? "");
  for (const match of candidates) {
    if (!isNovelWorkCatalogue(match.config.type)) continue;
    const { candidate, provider } = match;
    const reviewedId = findReviewedSourceItem(media, provider.id);
    if (reviewedId) {
      if (candidate.sourceId !== provider.id || candidate.sourceItemId !== reviewedId) conflicting.add(match);
      continue;
    }
    const author = sourceAuthorEvidence(media, candidate.raw);
    if (author === "conflict") { conflicting.add(match); continue; }
    const title = normalizeSourceTitle(foldUnambiguousHanTitle(candidate.title));
    const declaredOriginal = candidate.raw?.originalTitle;
    const sameOriginal = originalName && [candidate.title, ...(candidate.aliases ?? []), ...(typeof declaredOriginal === "string" ? [declaredOriginal] : [])]
      .some((name) => exactTitleKey(name) === originalName);
    const confidence = Number(author === "agree") + Number(Boolean(sameOriginal));
    const entries = homonyms.get(title) ?? [];
    entries.push({ match, confidence });
    homonyms.set(title, entries);
  }

  for (const entries of homonyms.values()) {
    if (entries.length < 2) continue;
    const groups = new Map<string, typeof entries>();
    for (const entry of entries) {
      const peers = groups.get(entry.match.config.id) ?? [];
      peers.push(entry);
      groups.set(entry.match.config.id, peers);
    }
    for (const peers of groups.values()) {
      if (peers.length < 2) continue;
      const strongest = Math.max(...peers.map(({ confidence }) => confidence));
      const preferred = peers.filter(({ confidence }) => confidence > 0 && confidence === strongest);
      for (const peer of peers) if (preferred.length !== 1 || peer !== preferred[0]) ambiguous.add(peer.match);
    }

    const eligible = entries.filter(({ match }) => !ambiguous.has(match));
    const disagree = (list: typeof entries) => list.some(({ match: left }, index) =>
      list.slice(index + 1).some(({ match: right }) => sourceAuthorsDisagree(left.candidate.raw, right.candidate.raw)));
    if (disagree(eligible)) {
      // Catalogue votes with different credited authors cannot both describe
      // this work. Keep only a set with independent metadata corroboration.
      const supported = eligible.filter(({ confidence }) => confidence > 0);
      if (disagree(supported)) supported.length = 0;
      for (const entry of eligible) if (!supported.includes(entry)) ambiguous.add(entry.match);
    }
  }
  return { conflicting, ambiguous };
}

function hasAmbiguousGlyphMatch(names: ReadonlySet<string>, candidate: SourceSearchResult): boolean {
  return [candidate.title, ...sourceCandidateAliases(candidate)].some((title) => {
    const key = exactTitleKey(title);
    const legacy = sourceGlyphTitleKey(key);
    return [...names].some((name) => name !== key && sourceGlyphTitleKey(name) === legacy &&
      !isHanTitleVariant(name, key, "unambiguous"));
  });
}

function matchesDetailWork(media: Media, names: ReadonlySet<string>, candidate: SourceSearchResult): boolean {
  const author = sourceAuthorEvidence(media, candidate.raw);
  if (author === "conflict") return false;
  const candidateTitles = [candidate.title, ...sourceCandidateAliases(candidate)];
  if (candidateTitles.some((name) => names.has(exactTitleKey(name)))) return true;
  if (author !== "agree") return false;
  if ([...names].some((name) => candidateTitles.some((candidateName) =>
    isHanTitleVariant(name, candidateName, "unambiguous")))) return true;
  const original = candidate.raw?.originalTitle;
  return typeof original === "string" && names.has(exactTitleKey(original));
}

/** A selected source work survives reload without another broad title search. */
export async function loadSourceItemResources(input: {
  config: SourceConfig; sourceItemId: string; title: string; mediaType?: MediaType; confirmed?: true; signal?: AbortSignal;
}, factory: ProviderFactory = createSourceProvider): Promise<{ provider: SourceProvider; resources: ResourceItem[]; warnings: string[] }> {
  const { signal, sourceItemId } = input;
  throwIfAborted(signal);
  const unavailable = sourcePlatformUnavailableReason(input.config);
  if (unavailable) throw new Error(unavailable);
  const provider = factory(input.config);
  const listResources = () => signal
    ? abortableRequest(() => provider.listResources(sourceItemId, signal), signal)
    : provider.listResources(sourceItemId);
  let resources = await listResources();
  if (!resources.length && !input.confirmed && !["mangadex", "copymanga", "rss", "lnovel"].includes(input.config.type)) {
    const candidates = await abortableRequest(() => provider.search({
      keyword: input.title, aliases: [], mediaType: provider.supportedTypes[0], ...(signal && { signal }),
    }), signal);
    if (candidates.some((candidate) => candidate.sourceItemId === sourceItemId)) resources = await listResources();
  }
  throwIfAborted(signal);
  if (input.confirmed && resources.some((item) => item.sourceId !== provider.id || item.sourceItemId !== sourceItemId)) {
    throw new Error("来源返回的资源与已确认的作品 ID 不匹配");
  }
  const warnings: string[] = [];
  if (!resources.length) warnings.push(provider.supportedTypes.includes("visual_novel")
    ? "当前作品未找到发行或资源入口。可换用其它来源，或打开官网确认发行状态。"
    : "当前作品没有可下载章节或附件。可换用其它来源，或检查该作品是否只提供站外阅读。");
  return { provider, warnings, resources: resources.map((resource) => {
    const labels = (input.mediaType ?? provider.supportedTypes[0]) === "anime" ? resourceTitleLabels(resource.title, input.title) : { warnings: [] };
    return withMatchMetadata(resource, input.title, labels.warnings, 100, labels);
  }) };
}

function withMatchMetadata(resource: ResourceItem, title: string, warnings: string[], score: number, labels: ReturnType<typeof resourceTitleLabels>): ResourceItem {
  return { ...resource, ...(labels.resolution && !resource.resolution ? { resolution: labels.resolution } : {}),
    metadata: { ...resource.metadata, sourceMatchTitle: title, sourceMatchScore: score, matchWarnings: getResourceWarnings(resource, warnings),
      ...(labels.seasonLabel ? { seasonLabel: labels.seasonLabel } : {}) } };
}

/** Keep warnings attached to the file that produced them, alongside match hints. */
export function getResourceWarnings(resource: Pick<ResourceItem, "metadata">, ...groups: unknown[]): string[] {
  return mergeWarnings(...groups, resource.metadata.warnings, resource.metadata.matchWarnings);
}

function mergeWarnings(...groups: unknown[]): string[] {
  return [...new Set(groups.flatMap((group) => Array.isArray(group)
    ? group.filter((value): value is string => typeof value === "string").map((value) => value.trim()).filter(Boolean)
    : []))];
}

function errorText(cause: unknown): string { return cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "来源读取失败，请稍后重试"; }

function publicVideoItemId(value: string): string | undefined {
  return parsePublicVideoInput(value)?.itemId;
}

function expectedEpisodeCount(media?: Media): number | undefined {
  const raw = media?.metadata.raw as { eps?: unknown } | undefined;
  return typeof raw?.eps === "number" && raw.eps > 0 ? raw.eps : undefined;
}
