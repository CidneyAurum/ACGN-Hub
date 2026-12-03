import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import type { Media } from "@/domain/media";
import { applyReviewedMediaTitle, exactTitleKey, mediaTitleVariants, reviewedDisplayTitle } from "@/domain/media-titles";
import { isHanTitleVariant } from "@/domain/han-title-variants";
import { displayNamePreferenceKey, parseDisplayNameBackup, portableDisplayNameId, serializeDisplayNameBackup, validDisplayName } from "@/domain/display-name-backup";
import type { DisplayNamePreference } from "@/domain/display-name-backup";
import { displayNameCatalogue, displayNameCatalogueKey, displayNameKey, sourceDisplayNameFromKey, sourceDisplayNameKey, type SourceDisplayNameIdentity } from "@/domain/source-display-name";
import { repositoryStorageKeys, watchRepositoryChanges, withRepositoryWriteLock } from "@/shared/repository-changes";
import { useSourceConfigStore } from "./source-config";

const storageKey = repositoryStorageKeys["media-titles"];
export interface RejectedSourceCandidate { key: string; title: string; sourceName: string; sourceItemId?: string }
interface TitleRecord {
  preferred?: string;
  suggested?: string;
  sourceTitles: string[];
  suggestionSources?: string[];
  rejectedSources?: RejectedSourceCandidate[];
  rejectedTitles?: string[];
}
interface BackupResult { added: number; kept: number; missingCatalogues?: number; legacySourceNames?: number }
type TitleTarget = string | Pick<Media, "id" | "metadata">;
const titleKey = (target: TitleTarget): string => typeof target === "string" ? target : displayNameKey(target);

function sourceCandidateDecision(value: unknown): value is RejectedSourceCandidate {
  if (!value || typeof value !== "object") return false;
  const { key, title, sourceName, sourceItemId } = value as Partial<RejectedSourceCandidate>;
  return typeof key === "string" && key.length > 0 && key.length <= 2_048 && validDisplayName(title) && validDisplayName(sourceName) &&
    (sourceItemId === undefined || typeof sourceItemId === "string" && /^[\p{L}\p{N}._-]{1,160}$/u.test(sourceItemId));
}

function readTitles(strict = false): Map<string, TitleRecord> {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(data)) throw new Error("显示名称数据格式无效");
    const result = new Map<string, TitleRecord>();
    for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object" || Array.isArray(entry[1])) {
        if (strict) throw new Error("显示名称记录格式无效");
        continue;
      }
      const [id, value] = entry;
      if (strict && (result.has(id) || (value.preferred !== undefined && !validDisplayName(value.preferred)))) {
        throw new Error("显示名称记录无效");
      }
      const sourceTitles = Array.isArray(value.sourceTitles) ? value.sourceTitles.filter(validDisplayName).slice(0, 12) : [];
      const suggestionSources = Array.isArray(value.suggestionSources) ? value.suggestionSources.filter(validDisplayName).slice(0, 12) : [];
      const rejectedTitles = Array.isArray(value.rejectedTitles) ? value.rejectedTitles.filter(validDisplayName).slice(0, 40) : [];
      const rejectedSources = Array.isArray(value.rejectedSources) ? value.rejectedSources.filter(sourceCandidateDecision).slice(0, 300) : [];
      result.set(id, { sourceTitles,
        ...(validDisplayName(value.preferred) ? { preferred: value.preferred } : {}),
        ...(validDisplayName(value.suggested) && sourceTitles.includes(value.suggested) ? { suggested: value.suggested } : {}),
        ...(suggestionSources.length ? { suggestionSources } : {}),
        ...(rejectedTitles.length ? { rejectedTitles } : {}),
        ...(rejectedSources.length ? { rejectedSources } : {}) });
    }
    return result;
  } catch {
    if (strict) throw new Error("本机显示名称记录无法安全读取，原记录仍保留");
    return new Map();
  }
}

export const useMediaTitlesStore = defineStore("media-titles", () => {
  const sources = useSourceConfigStore();
  const records = ref(readTitles());
  const titleRevision = computed(() => JSON.stringify([...records.value]));

  function persist(current: Map<string, TitleRecord>): void {
    window.localStorage.setItem(storageKey, JSON.stringify([...current]));
    records.value = current;
  }

  function update(
    id: string, change: (previous: TitleRecord | undefined) => TitleRecord | undefined, isCurrent?: () => boolean,
  ): Promise<void> {
    return withRepositoryWriteLock("media-titles", async () => {
      if (isCurrent && !isCurrent()) return;
      const current = readTitles(true);
      const previous = current.get(id);
      const next = change(previous);
      if (JSON.stringify(next) === JSON.stringify(previous)) { records.value = current; return; }
      if (next && (next.preferred || next.suggested || next.sourceTitles.length || next.rejectedSources?.length || next.rejectedTitles?.length)) current.set(id, next);
      else current.delete(id);
      persist(current);
    });
  }

  function recognized(media: Media): Media {
    const base = applyReviewedMediaTitle(media);
    const record = records.value.get(displayNameKey(base));
    if (!record) return base;
    const title = (base === media ? record.suggested : undefined) ?? base.title;
    return { ...base, title, aliases: [...new Set([...mediaTitleVariants(base), ...record.sourceTitles, title])] };
  }

  function apply(media: Media): Media {
    const base = recognized(media);
    const preferred = records.value.get(displayNameKey(media))?.preferred;
    return preferred && preferred !== base.title ? { ...base, title: preferred, aliases: mediaTitleVariants(base) } : base;
  }

  function displayTitle(media: Media): string { return apply(media).title; }
  function displayTitleForId(id: string | undefined, fallback: string, source?: SourceDisplayNameIdentity): string {
    if (source) return records.value.get(sourceDisplayNameKey(source))?.preferred ?? fallback;
    if (!id) return fallback;
    const record = records.value.get(id);
    return record?.preferred ?? reviewedDisplayTitle(id) ?? record?.suggested ?? fallback;
  }

  function findMatchingMediaIds(keyword: string): string[] {
    const key = exactTitleKey(keyword);
    if (!key) return [];
    const exact: string[] = [];
    const variants: string[] = [];
    for (const [id, record] of records.value) {
      if (id.startsWith("source-name:")) continue;
      const options = record.preferred ? [record.preferred, ...record.sourceTitles] : record.sourceTitles;
      if (options.some((name) => exactTitleKey(name) === key)) exact.push(id);
      else if (options.some((name) => isHanTitleVariant(keyword, name))) variants.push(id);
    }
    return [...exact, ...variants];
  }

  async function setPreferred(target: TitleTarget, input: string): Promise<void> {
    const title = input.trim();
    if (!validDisplayName(title)) throw new Error("请输入 1–160 字的显示名称");
    await update(titleKey(target), (previous) => ({ sourceTitles: [], ...previous, preferred: title }));
  }

  function resetPreferred(target: TitleTarget): Promise<void> {
    return update(titleKey(target), (previous) => previous?.preferred ? { ...previous, preferred: undefined } : previous);
  }

  function rememberSources(id: string, options: string[], suggested: string | undefined, completeComparison: boolean,
    isCurrent?: () => boolean, sourcesForSuggestion: string[] = []): Promise<void> {
    return update(id, (previous) => {
      if (!options.length && !previous) return undefined;
      const rejectedKeys = new Set(previous?.rejectedTitles?.map(exactTitleKey));
      const allowed = (name: string) => validDisplayName(name) && !rejectedKeys.has(exactTitleKey(name));
      const nextSuggestion = completeComparison ? suggested : previous?.suggested;
      const sourceTitles = [...new Set([...(suggested ? [suggested] : []), ...(previous?.suggested ? [previous.suggested] : []),
        ...options, ...(previous?.sourceTitles ?? [])].filter(allowed))].slice(0, 12);
      const next = nextSuggestion && sourceTitles.includes(nextSuggestion) ? nextSuggestion : undefined;
      const suggestionSources = !next ? undefined : completeComparison
        ? [...new Set(sourcesForSuggestion.filter(validDisplayName))] : previous?.suggestionSources;
      return { ...previous, sourceTitles, suggested: next, suggestionSources };
    }, isCurrent);
  }

  function titleBasis(media: Media): { kind: "preferred" | "reviewed" | "suggested" | "catalogue"; sources: string[] } {
    const record = records.value.get(titleKey(media));
    if (record?.preferred) return { kind: "preferred", sources: [] };
    if (applyReviewedMediaTitle(media) !== media) return { kind: "reviewed", sources: [] };
    if (record?.suggested) return { kind: "suggested", sources: record.suggestionSources ?? [] };
    return { kind: "catalogue", sources: [] };
  }

  function ignoreSourceTitle(target: TitleTarget, title: string, ignore: boolean): Promise<void> {
    if (!validDisplayName(title)) throw new Error("来源名称无效");
    return update(titleKey(target), (previous) => {
      const current = previous ?? { sourceTitles: [] };
      const key = exactTitleKey(title);
      const rejectedTitles = (current.rejectedTitles ?? []).filter((name) => exactTitleKey(name) !== key);
      if (!ignore) return { ...current, rejectedTitles };
      if (rejectedTitles.length >= 40) throw new Error("已忽略 40 个译名，请先恢复不再需要忽略的记录");
      const removedSuggestion = current.suggested && exactTitleKey(current.suggested) === key;
      return { ...current, sourceTitles: current.sourceTitles.filter((name) => exactTitleKey(name) !== key),
        rejectedTitles: [...rejectedTitles, title],
        ...(removedSuggestion ? { suggested: undefined, suggestionSources: undefined } : {}) };
    });
  }

  function ignoreSourceCandidate(target: TitleTarget, candidate: RejectedSourceCandidate, ignore: boolean): Promise<void> {
    if (!sourceCandidateDecision(candidate)) throw new Error("来源候选记录无效");
    return update(titleKey(target), (previous) => {
      const current = previous ?? { sourceTitles: [] };
      const rejectedSources = (current.rejectedSources ?? []).filter(({ key }) => key !== candidate.key);
      if (!ignore) return { ...current, rejectedSources };
      if (rejectedSources.length >= 300) throw new Error("已忽略 300 个来源候选，请先恢复不再需要忽略的记录");
      const { key, title, sourceName, sourceItemId } = candidate;
      return { ...current, rejectedSources: [...rejectedSources, { key, title, sourceName, ...(sourceItemId ? { sourceItemId } : {}) }],
        sourceTitles: current.sourceTitles.filter((title) => exactTitleKey(title) !== exactTitleKey(candidate.title)),
        suggested: undefined, suggestionSources: undefined };
    });
  }

  function exportBackup(): { text: string; count: number; omitted: number } {
    const preferences: DisplayNamePreference[] = [];
    let omitted = 0;
    for (const [id, record] of readTitles(true)) {
      if (!record.preferred) continue;
      const source = sourceDisplayNameFromKey(id);
      if (portableDisplayNameId(id)) preferences.push({ id, title: record.preferred });
      else if (source) preferences.push({ source, title: record.preferred });
      else omitted++;
    }
    return { text: serializeDisplayNameBackup(preferences), count: preferences.length, omitted };
  }

  function prepareBackup(preferences: DisplayNamePreference[], catalogues: Set<string>) {
    const current = readTitles(true);
    const additions = new Map<string, string>();
    let kept = 0;
    let missingCatalogues = 0;
    let legacySourceNames = 0;
    for (const entry of preferences) {
      if ("source" in entry) {
        if (!catalogues.has(displayNameCatalogueKey(entry.source))) { missingCatalogues++; continue; }
      } else if (!portableDisplayNameId(entry.id)) { legacySourceNames++; continue; }
      const key = displayNamePreferenceKey(entry);
      if (current.get(key)?.preferred) kept++;
      else additions.set(key, entry.title);
    }
    const result: BackupResult = { added: additions.size, kept, ...(missingCatalogues ? { missingCatalogues } : {}),
      ...(legacySourceNames ? { legacySourceNames } : {}) };
    return { current, additions, result };
  }

  async function withBackupCatalogues<T>(preferences: DisplayNamePreference[], action: (catalogues: Set<string>) => T): Promise<T> {
    if (!preferences.some((entry) => "source" in entry)) return action(new Set());
    return sources.withCurrentConfigs(async (configs) => {
      const catalogues = await Promise.all(configs.map((config) => displayNameCatalogue(config)));
      return action(new Set(catalogues.flatMap((item) => item ? [displayNameCatalogueKey(item)] : [])));
    });
  }

  async function previewBackup(text: string): Promise<BackupResult> {
    const preferences = parseDisplayNameBackup(text);
    return withBackupCatalogues(preferences, (catalogues) => prepareBackup(preferences, catalogues).result);
  }

  async function importBackup(text: string): Promise<BackupResult> {
    const preferences = parseDisplayNameBackup(text);
    return withBackupCatalogues(preferences, (catalogues) => withRepositoryWriteLock("media-titles", async () => {
      const { current, additions, result } = prepareBackup(preferences, catalogues);
      for (const [key, title] of additions) current.set(key, { sourceTitles: [], ...current.get(key), preferred: title });
      if (additions.size) persist(current);
      else records.value = current;
      return result;
    }));
  }

  onScopeDispose(watchRepositoryChanges("media-titles", () => { records.value = readTitles(); }));

  return { apply, recognized, displayTitle, displayTitleForId, titleRevision, findMatchingMediaIds, setPreferred, resetPreferred, rememberSources, exportBackup, previewBackup, importBackup,
    titleBasis, ignoreSourceTitle, ignoreSourceCandidate,
    sourceTitleOptions: (target: TitleTarget) => records.value.get(titleKey(target))?.sourceTitles ?? [],
    ignoredSourceTitles: (target: TitleTarget) => records.value.get(titleKey(target))?.rejectedTitles ?? [],
    ignoredSourceCandidates: (target: TitleTarget) => records.value.get(titleKey(target))?.rejectedSources ?? [],
    hasPreferred: (target: TitleTarget) => !!records.value.get(titleKey(target))?.preferred };
});
