import { ref } from "vue";
import { defineStore } from "pinia";
import type { Media } from "@/domain/media";
import { applyReviewedMediaTitle, mediaTitleVariants } from "@/domain/media-titles";

const storageKey = "acgn-hub.media-titles.v1";
const maxTitleLength = 160;
interface TitleRecord { preferred?: string; suggested?: string; sourceTitles: string[] }

function validTitle(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= maxTitleLength && !/[\u0000-\u001f\u007f]/u.test(value);
}

function readTitles(): Map<string, TitleRecord> {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(data)) return new Map();
    const result = new Map<string, TitleRecord>();
    for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
      const [id, value] = entry;
      const sourceTitles = Array.isArray(value.sourceTitles) ? value.sourceTitles.filter(validTitle).slice(0, 12) : [];
      result.set(id, { sourceTitles,
        ...(validTitle(value.preferred) ? { preferred: value.preferred } : {}),
        ...(validTitle(value.suggested) && sourceTitles.includes(value.suggested) ? { suggested: value.suggested } : {}) });
    }
    return result;
  } catch { return new Map(); }
}

export const useMediaTitlesStore = defineStore("media-titles", () => {
  const records = ref(readTitles());

  function update(id: string, record: TitleRecord): void {
    const current = new Map(records.value);
    if (record.preferred || record.suggested || record.sourceTitles.length) current.set(id, record);
    else current.delete(id);
    window.localStorage.setItem(storageKey, JSON.stringify([...current]));
    records.value = current;
  }

  function recognized(media: Media): Media {
    const base = applyReviewedMediaTitle(media);
    const record = records.value.get(base.id);
    if (!record) return base;
    const title = (base === media ? record.suggested : undefined) ?? base.title;
    return { ...base, title, aliases: [...new Set([...mediaTitleVariants(base), ...record.sourceTitles, title])] };
  }

  function apply(media: Media): Media {
    const base = recognized(media);
    const preferred = records.value.get(media.id)?.preferred;
    return preferred && preferred !== base.title ? { ...base, title: preferred, aliases: mediaTitleVariants(base) } : base;
  }

  function displayTitle(media: Media): string { return apply(media).title; }

  function setPreferred(id: string, input: string): void {
    const title = input.trim();
    if (!validTitle(title)) throw new Error("请输入 1–160 字的显示名称");
    update(id, { sourceTitles: [], ...records.value.get(id), preferred: title });
  }

  function resetPreferred(id: string): void {
    const current = records.value.get(id);
    if (current?.preferred) update(id, { sourceTitles: current.sourceTitles, suggested: current.suggested });
  }

  function rememberSources(id: string, options: string[], suggested: string | undefined, completeComparison: boolean): void {
    const previous = records.value.get(id);
    if (!options.length && !previous) return;
    const nextSuggestion = suggested ?? (completeComparison ? undefined : previous?.suggested);
    const sourceTitles = [...new Set([...(suggested ? [suggested] : []), ...(previous?.suggested ? [previous.suggested] : []),
      ...options, ...(previous?.sourceTitles ?? [])].filter(validTitle))].slice(0, 12);
    const next = { preferred: previous?.preferred, sourceTitles, suggested: nextSuggestion };
    if (JSON.stringify(previous) !== JSON.stringify(next)) update(id, next);
  }

  return { apply, recognized, displayTitle, setPreferred, resetPreferred, rememberSources,
    hasPreferred: (id: string) => !!records.value.get(id)?.preferred };
});
