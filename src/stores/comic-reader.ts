import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { z } from "zod";
import { comicKey, imageFilters, type ComicPosition, type ComicLocation } from "@/domain/comic-reader";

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
  const state = ref<State>({ version: 1, notes: [], history: [], favorites: [], filter: "原图", mode: "balanced", includeDex: false });
  let readable = true;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) state.value = schema.parse(JSON.parse(saved));
  } catch { readable = false; error.value = "漫画阅读记录无法读取，已保留原数据并暂停写入。"; }
  function save(patch: Partial<State>): boolean {
    if (!readable) return false;
    try {
      const next = schema.parse({ ...state.value, ...patch });
      localStorage.setItem(key, JSON.stringify(next));
      state.value = next;
      error.value = "";
      return true;
    } catch { error.value = "漫画记录未保存，请检查存储空间和输入长度。"; return false; }
  }
  function remember(p: ComicPosition) {
    save({ history: [p, ...state.value.history.filter((h) => comicKey(h.work) !== comicKey(p.work))].slice(0, 200) });
  }
  function updateNote(n: ComicNote, remove = false) {
    const notes = state.value.notes.filter((v) => noteKey(v) !== noteKey(n));
    if (!remove) notes.unshift({ ...n, updated: new Date().toISOString() });
    return save({ notes });
  }
  const filter = computed(() => imageFilters[state.value.filter]);
  return { state, filter, error, save, remember, updateNote };
});
