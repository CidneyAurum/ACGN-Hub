import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { followedWorkSources, type FollowedSource } from "@/application/followed-work-sources";
import { loadSourceItemResources } from "@/application/resource-discovery";
import type { Media } from "@/domain/media";
import { workUpdateFailureMessage, workUpdateListing } from "@/domain/work-updates";
import { createWorkUpdateDigest, type DigestFinding, type WorkUpdateDigest } from "@/domain/work-update-digest";
import { withRequestTimeout } from "@/infrastructure/metadata/abortable-request";
import { createWorkUpdateProviderFactory } from "@/infrastructure/sources/create-work-update-provider";
import { anySignal, disposeAbortSignal } from "@/shared/abort-signals";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useSourceConfigStore } from "@/stores/source-config";
import { useWorkUpdatePreferencesStore } from "@/stores/work-update-preferences";
import { useWorkUpdatesStore } from "@/stores/work-updates";

interface CheckTarget { media: Media; source: FollowedSource; preferenceRevision: string; bindingRevision: string }

const parallelChecks = 3;
// A source can make several individually timed requests while reading its directory.
const sourceCheckTimeoutMs = 60_000;

export const useWorkUpdateCheckStore = defineStore("work-update-check", () => {
  const library = useMediaLibraryStore();
  const sources = useSourceConfigStore();
  const bindings = useConfirmedSourceWorksStore();
  const preferences = useWorkUpdatePreferencesStore();
  const updates = useWorkUpdatesStore();
  const status = ref<"idle" | "checking" | "finished" | "stopped">("idle");
  const checkingWorkId = ref("");
  const checked = ref(0);
  const total = ref(0);
  let active: AbortController | undefined;

  const followed = computed(() => followedWorkSources(library.items, sources.configs, bindings.listAll()));
  const activeFollowed = computed(() => followed.value.filter(({ media }) => !preferences.isPaused(media.id)));
  const pausedWorks = computed(() => library.items.filter(({ id }) => preferences.isPaused(id)));
  const canCheck = computed(() => preferences.readable);
  const targets = computed<CheckTarget[]>(() => canCheck.value ? activeFollowed.value.flatMap(({ media, sources }) => {
    const preferenceRevision = preferences.revision(media.id);
    return sources.map((source) => ({ media, source, preferenceRevision, bindingRevision: bindings.revisionFor(source.binding) }));
  }) : []);
  const byKey = computed(() => new Map(targets.value.map((target) => [target.source.key, target])));
  const visibleFailures = computed(() => followed.value.flatMap(({ sources }) => sources.flatMap(({ key }) => {
    const failure = updates.findFailure(key);
    return failure ? [{ key, ...failure }] : [];
  })));
  const failures = computed(() => Object.fromEntries(visibleFailures.value.map(({ key, message }) => [key, message])));
  const failureTimes = computed(() => Object.fromEntries(visibleFailures.value.map(({ key, failedAt }) => [key, failedAt])));
  const hasFailures = computed(() => visibleFailures.value.some(({ key }) => byKey.value.has(key)));
  const initializing = computed(() => library.loading || sources.loading);
  const loadError = computed(() => library.error || sources.error || bindings.error || preferences.error || updates.error);

  async function initialize(): Promise<void> {
    await Promise.all([library.initialize(), sources.initialize()]);
  }

  async function refreshInputs(): Promise<boolean> {
    await Promise.all([library.refresh(), sources.refresh()]);
    bindings.refresh();
    preferences.refresh();
    return !library.error && !sources.error && !bindings.error && preferences.readable;
  }

  function isCurrent(target: CheckTarget): boolean {
    const current = byKey.value.get(target.source.key);
    const config = target.source.config;
    return current?.media.type === target.media.type && current.preferenceRevision === target.preferenceRevision &&
      current.bindingRevision === target.bindingRevision && current.source.config.connectionRevision === config.connectionRevision &&
      current.source.config.url === config.url && current.source.config.token === config.token;
  }

  async function checkSource(target: CheckTarget, factory: ReturnType<typeof createWorkUpdateProviderFactory>, runSignal: AbortSignal,
    digest?: DigestFinding[]): Promise<void> {
    if (!isCurrent(target)) return;
    const { media, source } = target;
    const location = { mediaId: media.id, title: media.title, source: source.config.name };
    const changed = new AbortController();
    const signal = anySignal([runSignal, changed.signal]);
    const stopWatching = watch(() => isCurrent(target), (current) => { if (!current) changed.abort(); }, { flush: "sync" });
    const canCommit = async () => await refreshInputs() && isCurrent(target);
    let sequence: number | undefined;
    try {
      sequence = await updates.beginCheck(signal);
      if (sequence === undefined || signal.aborted) return;
      const { resources } = await withRequestTimeout(sourceCheckTimeoutMs, signal, (requestSignal) => loadSourceItemResources({
        config: source.config,
        sourceItemId: source.binding.sourceItemId,
        title: source.binding.title,
        mediaType: media.type,
        confirmed: true,
        signal: requestSignal,
      }, factory));
      if (signal.aborted) return;
      if (!resources.length) throw new Error("目录未返回可检查的章节或分卷。");
      await updates.record(source.key, workUpdateListing(source.binding, resources), sequence, signal, canCommit, digest && ((added) => {
        if (added.length) digest.push({ ...location, names: added.slice(0, 12).map(({ title }) => title.slice(0, 200)), added: added.length, failed: false });
      }));
    } catch (error) {
      if (signal.aborted || sequence === undefined) return;
      try {
        const committed = await updates.recordFailure(source.key, workUpdateFailureMessage(error), sequence, signal, canCommit);
        if (committed) digest?.push({ ...location, names: [], added: 0, failed: true });
      }
      catch { /* The updates store reports failures to persist the history. */ }
    } finally {
      stopWatching();
      disposeAbortSignal(signal);
    }
  }

  async function runCheck({ retryFailed, mediaId, sourceKey, digest }: {
    retryFailed?: boolean; mediaId?: string; sourceKey?: string; digest?: DigestFinding[];
  }): Promise<number | undefined> {
    if (active) return;
    const controller = new AbortController();
    active = controller;
    checkingWorkId.value = mediaId ?? "";
    status.value = "checking";
    checked.value = 0;
    total.value = 0;
    try {
      if (!await refreshInputs() || controller.signal.aborted) return;
      const queue = targets.value.filter(({ media, source }) =>
        (mediaId === undefined || media.id === mediaId) && (sourceKey === undefined || source.key === sourceKey) &&
        (!retryFailed || updates.findFailure(source.key)));
      total.value = queue.length;
      const factory = createWorkUpdateProviderFactory(controller.signal);
      const revoked = new Set<CheckTarget>();
      const stopWatchingQueue = watch(byKey, () => {
        for (const target of queue) if (!isCurrent(target)) revoked.add(target);
      }, { flush: "sync" });
      const worker = async () => {
        while (queue.length && !controller.signal.aborted) {
          const target = queue.shift()!;
          if (!revoked.has(target)) await checkSource(target, factory, controller.signal, digest);
          if (!controller.signal.aborted) checked.value++;
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(parallelChecks, queue.length) }, worker)); }
      finally { stopWatchingQueue(); }
      if (!controller.signal.aborted && active === controller && total.value) return checked.value;
    } finally {
      if (active === controller) {
        active = undefined;
        checkingWorkId.value = "";
        status.value = total.value ? "finished" : "idle";
      }
    }
  }

  async function check(retryFailed = false): Promise<void> {
    await runCheck({ retryFailed });
  }

  async function checkDigest(): Promise<WorkUpdateDigest | undefined> {
    if (active) return;
    const findings: DigestFinding[] = [];
    const completed = await runCheck({ digest: findings });
    if (completed !== undefined) return createWorkUpdateDigest(completed, findings, Date.now());
  }

  async function checkWork(mediaId: string): Promise<void> {
    if (mediaId) await runCheck({ mediaId });
  }

  async function retrySource(key: string): Promise<void> {
    const target = byKey.value.get(key);
    if (target && updates.findFailure(key)) await runCheck({ retryFailed: true, mediaId: target.media.id, sourceKey: key });
  }

  async function setWorkPaused(mediaId: string, paused: boolean): Promise<void> {
    await library.refresh();
    if (!library.error && library.isSaved(mediaId)) await preferences.setPaused(mediaId, paused);
  }

  function markActiveRead(keys: string[]): Promise<void> {
    return updates.markRead(keys, () => {
      preferences.refresh();
      return new Set(byKey.value.keys());
    });
  }

  function stop(): void {
    if (!active) return;
    active.abort();
    active = undefined;
    checkingWorkId.value = "";
    status.value = "stopped";
  }

  onScopeDispose(stop);
  return { followed, activeFollowed, pausedWorks, canCheck, checked, total, status, checkingWorkId, failures, failureTimes, hasFailures,
    initializing, loadError, initialize, isPaused: preferences.isPaused, setWorkPaused, markActiveRead, check, checkDigest, checkWork, retrySource, stop };
});
