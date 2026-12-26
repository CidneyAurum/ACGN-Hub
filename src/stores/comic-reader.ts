import { computed, onScopeDispose, shallowRef, ref } from "vue";
import { defineStore } from "pinia";
import { z } from "zod";
import { comicKey, imageFilters, type ComicPosition, type ComicLocation, type ComicWork } from "@/domain/comic-reader";

const key = "acgn-hub.comic-reader.v1";
const text = z.string().min(1).max(4096);
const page = z.number().int().min(1).max(100000);
const work = z.object({ configId: text, itemId: text, revision: text, title: text, source: text });
const position = z.object({ work, resourceId: text, chapter: text, page });
const note = z.object({
  edition: text, title: text, chapterId: z.string().max(4096), chapter: z.string().max(4096), page: page.or(z.literal(0)),
  body: z.string().max(12000), tags: z.string().max(256), status: z.enum(["", "想读", "在读", "读完", "搁置"]),
  rating: z.number().int().min(0).max(10), updated: z.string().datetime(),
});
export type ComicNote = z.infer<typeof note>;
export type NoteScope = "作品" | "章节" | "当前页";
export function noteAt(location: ComicLocation, scope: NoteScope): ComicNote {
  return { ...location, chapterId: scope === "作品" ? "" : location.chapterId,
    chapter: scope === "作品" ? "" : location.chapter, page: scope === "当前页" ? location.page : 0,
    body: "", tags: "", rating: 0, status: "", updated: new Date().toISOString() };
}
export function noteKey(n: ComicNote) { return JSON.stringify([n.edition, n.chapterId, n.page]); }
export function noteLabel(n: ComicNote) { return [n.title, n.chapter, n.page ? "第 " + n.page + " 页" : ""].filter(Boolean).join(" · "); }
export function noteMarkdown(notes: ComicNote[]) {
  return "# 漫画私人笔记\n\n" + notes.map((n) => "## " + noteLabel(n) + "\n\n" +
    [n.status, n.rating ? n.rating + "/10" : "", n.tags, n.updated.slice(0, 10)].filter(Boolean).join(" · ") +
    "\n\n" + n.body).join("\n\n---\n\n") + "\n";
}
const schema = z.object({
  version: z.literal(1), notes: z.array(note).max(10000), history: z.array(position).max(200),
  favorites: z.array(work).max(2000), filter: z.enum(["原图", "轻度增强", "高对比"]),
  mode: z.enum(["quality", "balanced", "speed"]), includeDex: z.boolean(),
  fitWidth: z.boolean().optional(), reverse: z.boolean().optional(),
  readingMode: z.enum(["continuous", "single"]).optional(),
});
type State = z.infer<typeof schema>;
export function mergeComicData(current: State, raw: string): State {
  const incoming = schema.parse(JSON.parse(raw));
  const append = <T>(local: T[], remote: T[], identity: (item: T) => string) => {
    const seen = new Set(local.map(identity));
    return local.concat(remote.filter((v) => {
      if (seen.has(identity(v))) return false;
      seen.add(identity(v)); return true;
    }));
  };
  return schema.parse({ ...current, notes: append(current.notes, incoming.notes, noteKey),
    history: append(current.history, incoming.history, (p) => comicKey(p.work)).slice(0, 200),
    favorites: append(current.favorites, incoming.favorites, comicKey) });
}

export const useComicReader = defineStore("comic-reader", () => {
  const error = ref("");
  const empty = (): State => ({ version: 1, notes: [], history: [], favorites: [], filter: "原图", mode: "balanced", includeDex: false });
  const state = shallowRef<State>(empty());
  let lastRaw: string | null | undefined;
  // A reader left open in another window must not restore old notes on its next page turn.
  function refresh(): boolean {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== lastRaw) {
        state.value = raw === null ? empty() : schema.parse(JSON.parse(raw));
        lastRaw = raw;
        error.value = "";
      }
      return true;
    } catch {
      error.value = "漫画阅读记录无法读取，已保留原数据并暂停写入。";
      return false;
    }
  }
  refresh();
  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null) refresh();
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("storage", sync);
    onScopeDispose(() => window.removeEventListener("storage", sync));
  }

  function commit(patch: Partial<State>): boolean {
    try {
      const next = schema.parse({ ...state.value, ...patch });
      const raw = JSON.stringify(next);
      if (localStorage.getItem(key) !== lastRaw) {
        error.value = "其他窗口刚更新了漫画记录，请重试。";
        return false;
      }
      localStorage.setItem(key, raw);
      lastRaw = raw;
      state.value = next;
      error.value = "";
      return true;
    } catch { error.value = "漫画记录未保存，请检查存储空间和输入长度。"; return false; }
  }
  function save(patch: Partial<Pick<State, "mode" | "includeDex" | "filter" | "fitWidth" | "reverse" | "readingMode">>): boolean {
    return refresh() && commit(patch);
  }
  function merge(raw: string) {
    return refresh() && commit(mergeComicData(state.value, raw));
  }
  function setFavorite(work: ComicWork, enabled: boolean) {
    if (!refresh()) return false;
    const rest = state.value.favorites.filter((w) => comicKey(w) !== comicKey(work));
    return commit({ favorites: enabled ? [work, ...rest] : rest });
  }
  function remember(p: ComicPosition, previous?: ComicWork) {
    if (!refresh()) return false;
    const id = comicKey(p.work);
    const history = [p, ...state.value.history.filter((h) => comicKey(h.work) !== id)].slice(0, 200);
    // Publish the new location and move the favorite in one write after the image decoded.
    if (previous && comicKey(previous) !== id && state.value.favorites.some((w) => comicKey(w) === comicKey(previous))) {
      const rest = state.value.favorites.filter((w) => comicKey(w) !== id && comicKey(w) !== comicKey(previous));
      return commit({ history, favorites: [p.work, ...rest] });
    }
    return commit({ history });
  }
  function updateNote(n: ComicNote, expected: ComicNote | undefined, remove = false) {
    if (!refresh()) return false;
    const id = noteKey(n);
    const current = state.value.notes.find((v) => noteKey(v) === id);
    if (JSON.stringify(current) !== JSON.stringify(expected)) {
      error.value = "这条笔记已在其他窗口更改。草稿仍在，请复制需要保留的内容后重新打开。";
      return false;
    }
    const notes = state.value.notes.filter((v) => noteKey(v) !== id);
    if (!remove) notes.unshift({ ...n, updated: new Date().toISOString() });
    return commit({ notes });
  }
  const filter = computed(() => imageFilters[state.value.filter]);
  return { state, filter, error, refresh, save, merge, remember, setFavorite, updateNote };
});
