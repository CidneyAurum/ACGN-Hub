export interface NovelBlock { id: string; text: string; heading: boolean; chapterIndex?: number; imageIndex?: number }
export interface NovelChapter { id: string; title: string; blockIndex: number }
export interface ParsedNovel { blocks: NovelBlock[]; chapters: NovelChapter[]; structured: boolean }

/** Native EPUB parser returns plain text and image indices, never executable markup. */
export interface EpubDocument {
  blocks: Array<{ text: string; heading: boolean; imageIndex?: number }>;
  chapters: Array<{ title: string; blockIndex: number }>;
  imageCount: number;
}

export function parseEpubDocument(document: EpubDocument): ParsedNovel {
  const blocks: NovelBlock[] = document.blocks.map((block, index) => ({ ...block, id: `novel-block-${index}` }));
  const chapters = document.chapters.map((chapter, index) => {
    const block = blocks[chapter.blockIndex];
    block.chapterIndex = index;
    return { id: block.id, title: chapter.title, blockIndex: chapter.blockIndex };
  });
  return { blocks, chapters, structured: chapters.length > 0 };
}

const HEADING = /^(?:(?:第[零〇一二三四五六七八九十百千万萬两兩\d]+[章节節卷回幕部篇话話]|序章|序言|前言|楔子|引子|终章|終章|尾声|尾聲|后记|後記|结语|結語|番外|附录|附錄|[间間]章(?:之[一二三四五六七八九十\d]+)?)(?:[\s　:：、.．-].{0,70})?|prologue|epilogue)$/i;
const ROMAN_NUMERAL = /^M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i;

function englishChapter(line: string): { number: string; subtitle: string } | undefined {
  if (line.length > 90) return;
  const match = /^chapter\s+(\d+|[ivxlcdm]+)(?:\s*[.:–—-]\s*(.{0,70})|\s+(.{1,70}))?$/i.exec(line);
  if (!match) return;
  const number = match[1].toUpperCase();
  if (!/^\d/.test(number) && (!ROMAN_NUMERAL.test(number) || (match[3] && /^[a-z]/.test(match[3])))) return;
  return { number, subtitle: (match[2] ?? match[3] ?? "").trim() };
}

// Suppress a printed table entry only after finding its corresponding body
// heading. The table stays readable, and a sentence following a bare chapter
// number is never consumed as a subtitle just because it fits on one line.
function printedChapterLines(lines: string[]) {
  const tableRows = new Set<number>();
  const splitTitles = new Set<number>();
  const entries = new Map<string, { line: number; subtitle: string }>();
  let collecting = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^(?:table of )?contents:?$/i.test(line)) {
      collecting = true;
      entries.clear();
    } else if (line && (collecting || entries.size)) {
      const chapter = englishChapter(line);
      if (collecting && chapter?.subtitle && !entries.has(chapter.number)) {
        entries.set(chapter.number, { line: i, subtitle: chapter.subtitle });
        continue;
      }
      collecting = false;
      if (!chapter) continue;
      const entry = entries.get(chapter.number);
      if (!entry) continue;
      tableRows.add(entry.line);
      if (!chapter.subtitle && lines[i + 1]?.trim().toLowerCase() === entry.subtitle.toLowerCase()) splitTitles.add(i);
      entries.delete(chapter.number);
    }
  }
  return { tableRows, splitTitles };
}

/** Split plain UTF-8 text only. A bounded block list keeps long books usable. */
export function parseNovelText(text: string): ParsedNovel {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  return parseNovelLines(lines, 1, printedChapterLines(lines));
}

function parseNovelLines(lines: string[], minBodyLines: number, contents: ReturnType<typeof printedChapterLines>): ParsedNovel {
  const blocks: NovelBlock[] = [];
  const chapters: NovelChapter[] = [];
  const MAX_BLOCKS = 12_000;
  const MAX_CHAPTERS = 1_000;
  let pending: string[] = [];
  let pendingLength = 0;
  let bodyLines = 0;
  let paragraphBreak = false;
  let index = 0;
  const flush = () => {
    if (!pending.length) return;
    const value = pending.join("\n"); pending = []; pendingLength = 0;
    bodyLines = 0; paragraphBreak = false;
    blocks.push({ id: `novel-block-${index++}`, text: value, heading: false });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (blocks.length > MAX_BLOCKS) break;
    const trimmed = line.trim();
    const heading = trimmed.length <= 90 && chapters.length < MAX_CHAPTERS && !contents.tableRows.has(i)
      && (HEADING.test(trimmed) || englishChapter(trimmed));
    if (heading) {
      flush();
      const id = `novel-block-${index++}`;
      const chapterIndex = chapters.length;
      const title = contents.splitTitles.has(i) ? trimmed + " " + lines[++i].trim() : trimmed;
      chapters.push({ id, title, blockIndex: blocks.length });
      blocks.push({ id, text: title, heading: true, chapterIndex });
    } else if (!trimmed) {
      if (bodyLines >= minBodyLines) flush();
      else if (bodyLines) paragraphBreak = true;
    } else {
      if (pendingLength > 2_000 && bodyLines >= minBodyLines) flush();
      if (paragraphBreak) pending.push("");
      paragraphBreak = false;
      pending.push(line); pendingLength += line.length;
      bodyLines++;
    }
  }
  flush();
  if (blocks.length > MAX_BLOCKS) {
    // Only regroup a book whose original paragraphs actually exceed the limit.
    // Each heading needs space for itself and can end one short body block.
    const bodyLineBudget = MAX_BLOCKS - 2 * MAX_CHAPTERS - 1;
    return parseNovelLines(lines, Math.ceil(lines.length / bodyLineBudget), contents);
  }
  return { blocks, chapters, structured: chapters.length > 0 };
}

export function canAutoContinueReading(input: { enabled: boolean; interacted: boolean; ready: boolean; atEnd: boolean; hasNext: boolean; cancelled: boolean }): boolean {
  return input.enabled && input.interacted && input.ready && input.atEnd && input.hasNext && !input.cancelled;
}
