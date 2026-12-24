import { XMLParser } from "fast-xml-parser";
interface HtmlNode { tag: string; attributes: Record<string, string>; children: HtmlNode[]; text: string }
const htmlParser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", htmlEntities: true,
  unpairedTags: ["img", "input", "meta", "link", "br", "hr", "source", "wbr"],
  stopNodes: ["*.script", "*.style"], trimValues: false, parseTagValue: false,
});

export function hasClass(node: HtmlNode, name: string): boolean { return (node.attributes.class || "").split(/\s+/).includes(name); }
export function descendants(node: HtmlNode): HtmlNode[] { return node.children.flatMap((child) => [child, ...descendants(child)]); }
export function find(node: HtmlNode, predicate: (node: HtmlNode) => boolean): HtmlNode | undefined { if (predicate(node)) return node; for (const child of node.children) { const result = find(child, predicate); if (result) return result; } return; }
export function content(node: HtmlNode): string { return node.text + node.children.map(content).join(" "); }
export function parseHtml(body: string): HtmlNode {
  const convert = (entries: Record<string, unknown>[], depth = 0): HtmlNode[] => {
    if (depth > 100) throw new Error("漫画页面嵌套过深");
    return entries.flatMap((entry) => Object.entries(entry).filter(([tag]) => tag !== ":@" && tag !== "#text" && !tag.startsWith("?") && !tag.startsWith("!")).map(([tag, children]) => {
      const values = Array.isArray(children) ? children as Record<string, unknown>[] : [];
      const text = values.filter((item) => typeof item["#text"] === "string").map((item) => item["#text"]).join("");
      const attributes = entry[":@"] as Record<string, string> | undefined;
      return { tag: tag.toLowerCase(), attributes: attributes || {}, text, children: convert(values, depth + 1) };
    }));
  };
  try { return { tag: "root", attributes: {}, text: "", children: convert(htmlParser.parse(body)) }; }
  catch { throw new Error("漫画页面格式无效，无法读取作品或章节目录"); }
}
