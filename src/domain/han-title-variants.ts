import data from "./han-title-variants-data.json";
import { exactTitleKey } from "./media-titles";

const pairs: Readonly<Record<string, string>> = data.matches;
const unambiguous = new Set(data.unambiguous);
const han = /\p{Script=Han}/u;
const nonChineseScript = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
let traditionalBySimplified: Map<string, string> | undefined;

export type HanTitleVariantMode = "all" | "unambiguous";

/** Match only directly listed script variants. Preserve punctuation, words and edition markers. */
export function isHanTitleVariant(left: string, right: string, mode: HanTitleVariantMode = "all"): boolean {
  const first = exactTitleKey(left);
  const second = exactTitleKey(right);
  if (first === second || !han.test(first) || !han.test(second)
    || nonChineseScript.test(first) || nonChineseScript.test(second)) return false;
  const a = [...first];
  const b = [...second];
  return a.length === b.length && a.every((character, index) => {
    const other = b[index];
    return character === other || isPair(character, other, mode) || isPair(other, character, mode);
  });
}

/** Group one-to-one spellings when checking same-name catalogue entries. */
export function foldUnambiguousHanTitle(title: string): string {
  if (nonChineseScript.test(title)) return title;
  return title.replace(/\p{Script=Han}/gu, (character) => unambiguous.has(character) ? pairs[character] : character);
}

/** Produce one reversible alternative for catalogue retrieval. */
export function alternateHanTitle(title: string): string | undefined {
  if (!han.test(title) || nonChineseScript.test(title) || /:\/\/|\bwww\.|^magnet:/iu.test(title)) return undefined;
  traditionalBySimplified ??= new Map([...unambiguous].map((character) => [pairs[character], character]));
  const traditional = traditionalBySimplified;
  const toSimplified = foldUnambiguousHanTitle(title);
  const toTraditional = title.replace(/\p{Script=Han}/gu, (character) => traditional.get(character) ?? character);
  if (toSimplified !== title && toTraditional === title) return toSimplified;
  if (toTraditional !== title && toSimplified === title) return toTraditional;
}

function isPair(traditional: string, simplified: string, mode: HanTitleVariantMode): boolean {
  return (mode === "all" || unambiguous.has(traditional)) && (pairs[traditional]?.includes(simplified) ?? false);
}
