import { defineStore } from "pinia";
import { parseConfirmedSourceBackup, planConfirmedSourceImport, serializeConfirmedSourceBackup } from "@/domain/confirmed-source-work-backup";
import { matchesConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { getCompletedDownloadOutputs } from "@/domain/download-output";
import { getLocalViewerKind, localViewerProgressKey, type LocalFileFingerprint, type LocalViewerKind, type ViewerProgressOwner } from "@/domain/local-viewer";
import { exportPortableReadingPositions, fileLeaf, parseProfileBackup, planLibraryRestore, portableBackupIdentifier, portableReadingIdentity, portableShelfRecords, serializeProfileBackup,
  type PortableReadingPosition, type ProfileBackupSections } from "@/domain/profile-backup";
import { parseReadingNotes, READING_NOTES_CHANGED, READING_NOTES_LIMIT, READING_NOTES_STORAGE_KEY, type ReadingNote } from "@/domain/reading-notes";
import { rememberRecentReading } from "@/domain/recent-reading";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";
import { loadSettings } from "@/shared/settings";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useDownloadStore } from "@/stores/download";
import { useLocalDownloadStore } from "@/stores/local-download";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useSourceConfigStore } from "@/stores/source-config";
import { useWorkUpdatesStore } from "@/stores/work-updates";

interface Output extends ViewerProgressOwner { path: string; allowedRoot: string; kind: LocalViewerKind }
type VerifiedOutput = Output & LocalFileFingerprint;
interface RestorablePosition { record: PortableReadingPosition; output: VerifiedOutput; key: string }
interface Summary { added: number; kept: number; unavailable?: number; ambiguous?: number; missingCatalogues?: number; legacySourceNames?: number }
interface SectionSummary { name: string; summary: Summary }

function summarize(sections: SectionSummary[]) {
  return {
    added: sections.reduce((sum, { summary }) => sum + summary.added, 0),
    kept: sections.reduce((sum, { summary }) => sum + summary.kept, 0),
    sections,
  };
}

function readingTarget(record: Pick<PortableReadingPosition, "collection" | "id" | "kind" | "contentSha256">, candidates: readonly VerifiedOutput[], name?: string) {
  const matching = candidates.filter((output) => output.kind === record.kind && output.contentSha256 === record.contentSha256);
  const owned = matching.filter((output) => output.collection === record.collection && output.id === record.id);
  const byName = (output: VerifiedOutput) => !!name && fileLeaf(output.path).toLowerCase() === name.toLowerCase();
  const named = owned.length > 1 ? owned.filter(byName) : owned;
  const choices = owned.length ? named.length ? named : owned : matching.filter(byName);
  return { output: choices.length === 1 ? choices[0] : undefined, ambiguous: choices.length > 1 };
}

export const useProfileBackupStore = defineStore("profile-backup", () => {
  const library = useMediaLibraryStore();
  const sources = useSourceConfigStore();
  const bindings = useConfirmedSourceWorksStore();
  const titles = useMediaTitlesStore();
  const updates = useWorkUpdatesStore();
  const downloads = useDownloadStore();
  const locals = useLocalDownloadStore();

  async function refresh(): Promise<void> {
    await Promise.all([library.refresh(), sources.refresh()]);
    bindings.refresh();
    if (library.error || sources.error || bindings.error) throw new Error(library.error || sources.error || bindings.error);
  }

  function validBindings(current = bindings.listAll()) {
    const byId = new Map(sources.configs.map((config) => [config.id, config]));
    return current.filter((binding) => { const config = byId.get(binding.configId); return config && matchesConfirmedSourceWork(binding, config); });
  }

  async function exportBackup() {
    await refresh();
    const bindingBackup = bindings.exportBackup();
    const portableBindings = parseConfirmedSourceBackup(bindingBackup.text).filter(({ configId }) => portableBackupIdentifier(configId, 300));
    const displayBackup = titles.exportBackup();
    const updateBackup = updates.exportBackup(validBindings(portableBindings));
    const positions = exportPortableReadingPositions(localStorage);
    const allNotes = parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY));
    const notes = allNotes.filter(({ id }) => portableBackupIdentifier(id));
    const portableLibrary = portableShelfRecords(library.items);
    const content = { library: portableLibrary, bindings: serializeConfirmedSourceBackup(portableBindings), displayNames: displayBackup.text,
      updates: updateBackup.text, positions, notes };
    return { text: serializeProfileBackup(content), count: portableLibrary.length + portableBindings.length + displayBackup.count + updateBackup.count +
      positions.length + notes.length,
    omitted: bindingBackup.count - portableBindings.length + library.items.length - portableLibrary.length + allNotes.length - notes.length +
      displayBackup.omitted + updateBackup.omitted };
  }

  async function existingOutputs(): Promise<Output[]> {
    locals.initialize();
    await downloads.initialize();
    const settings = loadSettings();
    const roots = [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean);
    const output: Output[] = [];
    for (const task of locals.tasks) {
      const path = locals.ownedOutputPath(task.id);
      const kind = path && getLocalViewerKind(path);
      if (task.stage === "completed" && path && kind && path === task.outputPath) output.push({ collection: "local", id: task.id, path, kind, allowedRoot: task.directory });
    }
    for (const task of downloads.tasks) {
      for (const file of getCompletedDownloadOutputs(task, roots)) {
        const kind = getLocalViewerKind(file.path);
        if (kind) output.push({ ...file, kind, collection: "engine", id: task.id });
      }
    }
    return output;
  }

  async function planReading(sections: ProfileBackupSections) {
    const positions: RestorablePosition[] = [];
    const notes: ReadingNote[] = [];
    const positionSummary = { added: 0, kept: 0, ambiguous: 0, unavailable: 0 };
    const noteSummary = { ...positionSummary };
    if (!sections.positions.length && !sections.notes.length) return { positions, notes, positionSummary, noteSummary };

    const ownerKey = ({ collection, id, kind }: Pick<Output, "collection" | "id" | "kind">) => JSON.stringify([collection, id, kind]);
    const owners = new Set([...sections.positions, ...sections.notes].map(ownerKey));
    const named = new Set(sections.positions.map(({ fileName }) => fileName.toLowerCase()));
    const outputs = (await existingOutputs()).filter((file) => owners.has(ownerKey(file)) || named.has(fileLeaf(file.path).toLowerCase()));
    const verified = await checkLocalMediaFiles(outputs, true);
    const candidates = outputs.flatMap((file, index) => verified?.[index] ? [{ ...file, ...verified[index]! }] : []);
    const byPosition = new Map<string, RestorablePosition[]>();
    const proven = new Map<string, VerifiedOutput>();
    for (const record of sections.positions) {
      const target = readingTarget(record, candidates, record.fileName);
      if (!target.output) { positionSummary[target.ambiguous ? "ambiguous" : "unavailable"]++; continue; }
      const { output } = target;
      proven.set(portableReadingIdentity(record), output);
      const key = localViewerProgressKey(output.path, output, output);
      if (localStorage.getItem(key) !== null) { positionSummary.kept++; continue; }
      const matches = byPosition.get(key) ?? [];
      matches.push({ record, output, key });
      byPosition.set(key, matches);
    }
    for (const group of byPosition.values()) {
      const direct = group.filter(({ record, output }) => record.collection === output.collection && record.id === output.id);
      const choices = direct.length ? direct : group;
      if (choices.some(({ record }) => record.value !== choices[0].record.value)) { positionSummary.ambiguous += group.length; continue; }
      positions.push(choices[0]);
      positionSummary.kept += group.length - 1;
    }
    const existing = parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY));
    const noteIds = new Set(existing.map(({ noteId }) => noteId));
    for (const note of sections.notes) {
      if (noteIds.has(note.noteId)) { noteSummary.kept++; continue; }
      if (noteIds.size >= READING_NOTES_LIMIT) { noteSummary.unavailable++; continue; }
      const target = readingTarget(note, candidates);
      const output = proven.get(portableReadingIdentity(note)) ?? target.output;
      if (!output) { noteSummary[target.ambiguous ? "ambiguous" : "unavailable"]++; continue; }
      notes.push({ ...note, id: output.id, collection: output.collection });
      noteIds.add(note.noteId);
    }
    positionSummary.added = positions.length;
    noteSummary.added = notes.length;
    return { positions, notes, positionSummary, noteSummary };
  }

  async function previewBackup(text: string) {
    const incoming = parseProfileBackup(text);
    await refresh();
    const restore = planConfirmedSourceImport(parseConfirmedSourceBackup(incoming.bindings), sources.configs, bindings.listAll());
    const [names, reading] = await Promise.all([titles.previewBackup(incoming.displayNames), planReading(incoming)]);
    return summarize([
      { name: "收藏及观看进度", summary: planLibraryRestore(incoming.library, library.items).summary },
      { name: "来源绑定", summary: restore.summary }, { name: "显示名称", summary: names },
      { name: "追更记录", summary: updates.previewBackup(incoming.updates, validBindings([...bindings.listAll(), ...restore.additions])) },
      { name: "阅读位置", summary: reading.positionSummary }, { name: "书签与笔记", summary: reading.noteSummary },
    ]);
  }

  async function importBackup(text: string) {
    const incoming = parseProfileBackup(text);
    await refresh();
    const reading = await planReading(incoming);
    const imported: SectionSummary[] = [];
    try {
      imported.push({ name: "收藏及观看进度", summary: await library.restoreBackup(incoming.library) });
      imported.push({ name: "来源绑定", summary: await bindings.importBackup(incoming.bindings) });
      imported.push({ name: "显示名称", summary: await titles.importBackup(incoming.displayNames) });
      imported.push({ name: "追更记录", summary: await updates.importBackup(incoming.updates, async () => { await refresh(); return validBindings(); }) });
      for (const { record, output, key } of reading.positions) {
        if (localStorage.getItem(key) !== null) { reading.positionSummary.kept++; reading.positionSummary.added--; continue; }
        localStorage.setItem(key, record.value);
        if (output.kind !== "video") rememberRecentReading(localStorage, { ...output, kind: output.kind,
          readAt: record.readAt ?? 0, chapter: record.chapter });
      }
      imported.push({ name: "阅读位置", summary: reading.positionSummary });
      const saveNotes = () => {
        const current = parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY));
        const existing = new Set(current.map(({ noteId }) => noteId));
        const fresh = reading.notes.filter(({ noteId }) => !existing.has(noteId));
        const available = fresh.slice(0, Math.max(0, READING_NOTES_LIMIT - current.length));
        if (available.length) {
          localStorage.setItem(READING_NOTES_STORAGE_KEY, JSON.stringify([...current, ...available]));
          window.dispatchEvent(new Event(READING_NOTES_CHANGED));
        }
        reading.noteSummary.kept += reading.notes.length - fresh.length;
        reading.noteSummary.unavailable += fresh.length - available.length;
        reading.noteSummary.added = available.length;
      };
      if (navigator.locks) await navigator.locks.request(READING_NOTES_STORAGE_KEY, saveNotes);
      else saveNotes();
      imported.push({ name: "书签与笔记", summary: reading.noteSummary });
      return summarize(imported);
    } catch (cause) {
      const done = imported.map(({ name }) => name).join("、");
      if (!done) throw cause;
      throw new Error(`已处理${done}。其余记录恢复中断，重新检查同一备份可补齐。${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  return { exportBackup, previewBackup, importBackup };
});
