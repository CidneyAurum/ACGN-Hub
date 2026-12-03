import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import { digestIntervals, nextDigestCheck, type DigestInterval, type WorkUpdateDigest } from "@/domain/work-update-digest";
import { useWorkUpdateCheckStore } from "@/stores/work-update-check";

const scheduleKey = "acgn-hub.work-update-schedule.v1";
const digestKey = "acgn-hub.work-update-digest.v1";
const seenKey = "acgn-hub.work-update-digest-seen.v1";
const retryDelay = 60_000;

interface Schedule { interval: DigestInterval; since: number }

function stored(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); }
  catch { return null; }
}

function readSchedule(): Schedule {
  const value = stored(scheduleKey) as Partial<Schedule> | null;
  if (value && typeof value.interval === "number" && digestIntervals.includes(value.interval) && typeof value.since === "number" && Number.isFinite(value.since)) {
    return { interval: value.interval, since: value.since };
  }
  return { interval: 0, since: 0 };
}

function readDigest(): WorkUpdateDigest | undefined {
  const value = stored(digestKey) as Partial<WorkUpdateDigest> | null;
  if (!value || typeof value.checkedAt !== "number" || !Number.isFinite(value.checkedAt) || typeof value.checked !== "number" ||
      typeof value.added !== "number" || typeof value.failed !== "number" || !Array.isArray(value.findings) || value.findings.length > 60 ||
      !value.findings.every((item) => item && typeof item.mediaId === "string" && typeof item.title === "string" && typeof item.source === "string" &&
        typeof item.added === "number" && typeof item.failed === "boolean" && Array.isArray(item.names) && item.names.every((name) => typeof name === "string"))) return;
  return value as WorkUpdateDigest;
}

export const useWorkUpdateDigestStore = defineStore("work-update-digest", () => {
  const checks = useWorkUpdateCheckStore();
  const schedule = ref(readSchedule());
  const digest = ref(readDigest());
  const seen = ref(Number(stored(seenKey)) || 0);
  const running = ref(false);
  const error = ref("");
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = computed(() => nextDigestCheck(schedule.value.interval,
    Math.max(schedule.value.since, digest.value?.checkedAt ?? 0), Date.now()));
  const hasNotice = computed(() => !!digest.value && digest.value.checkedAt > seen.value && Boolean(digest.value.added || digest.value.failed));

  function arm(minimum = 0): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!started || next.value === undefined) return;
    timer = setTimeout(() => { void run(false); }, Math.max(minimum, next.value - Date.now(), 0));
  }

  function refresh(): void {
    schedule.value = readSchedule();
    digest.value = readDigest();
    seen.value = Number(stored(seenKey)) || 0;
  }

  async function run(manual = true): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = "";
    try {
      const check = async () => {
        refresh();
        if (!manual && (!started || next.value === undefined || next.value > Date.now() || !navigator.onLine)) return;
        if (checks.status === "checking") return;
        const result = await checks.checkDigest();
        if (!result) {
          if (manual && checks.status !== "stopped") error.value = checks.loadError || "没有可检查的绑定来源。";
          return;
        }
        localStorage.setItem(digestKey, JSON.stringify(result));
        digest.value = result;
      };
      if (navigator.locks) await navigator.locks.request(scheduleKey, { ifAvailable: true }, async (lock) => { if (lock) await check(); });
      else await check();
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "本次追更摘要无法保存。";
    } finally {
      running.value = false;
      arm(retryDelay);
    }
  }

  function setIntervalHours(interval: number): void {
    if (!digestIntervals.includes(interval as DigestInterval)) return;
    error.value = "";
    try {
      const value = { interval: interval as DigestInterval, since: Date.now() };
      localStorage.setItem(scheduleKey, JSON.stringify(value));
      schedule.value = value;
      arm();
    } catch { error.value = "无法保存自动检查设置。"; }
  }

  function dismiss(): void {
    if (!digest.value) return;
    seen.value = digest.value.checkedAt;
    try { localStorage.setItem(seenKey, JSON.stringify(seen.value)); }
    catch { /* Dismissal still applies to the current window. */ }
  }

  function onStorage(event: StorageEvent): void {
    if (event.storageArea !== localStorage || (event.key !== null && ![scheduleKey, digestKey, seenKey].includes(event.key))) return;
    refresh();
    arm();
  }

  function start(): void {
    if (started) return;
    started = true;
    refresh();
    window.addEventListener("storage", onStorage);
    arm();
  }

  function stop(): void {
    started = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
    window.removeEventListener("storage", onStorage);
  }

  onScopeDispose(stop);
  return { schedule, digest, next, hasNotice, running, error, run, setIntervalHours, dismiss, start, stop };
});
