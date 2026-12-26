import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  animeFlowSources, GiriKeywordError, listAnimeFlowEpisode, searchAnimeFlow,
} from "@/infrastructure/video/animeflow-catalogue";
import { fetchBuiltinAnimeSource } from "@/infrastructure/video/builtin-anime-transport";

vi.mock("@/infrastructure/video/builtin-anime-transport", () => ({ fetchBuiltinAnimeSource: vi.fn() }));

const fetchSource = vi.mocked(fetchBuiltinAnimeSource);
const work = { id: "123", title: "番剧 第二季" };
const firstEpisode = "https://cdn.example.test/episodes/1.mp4";
const secondEpisode = "https://cdn.example.test/episodes/2.mp4?credit=a$b";

beforeEach(() => fetchSource.mockReset());

describe("AnimeFlow built-in catalogue adapters", () => {
  it("lists the three bundled sources and returns distinct work identities for the caller to select", async () => {
    expect(animeFlowSources.map(({ id }) => id)).toEqual(["girigiri", "age", "xfdmnext"]);
    fetchSource.mockResolvedValue(JSON.stringify({ code: 1, info: { rows: [
      { vod_id: 123, vod_name: "番剧 第二季" },
      { vod_id: 24, vod_name: "番剧" },
      { vod_id: 39, vod_name: "番剧 总集篇" },
      { vod_id: "javascript:alert(1)", vod_name: "非法 ID" },
    ] } }));
    const signal = new AbortController().signal;
    await expect(searchAnimeFlow("girigiri", "番剧 & 第2季", signal)).resolves.toEqual([
      work, { id: "24", title: "番剧" }, { id: "39", title: "番剧 总集篇" },
    ]);
    const [sourceId, url, options] = fetchSource.mock.calls[0];
    expect(sourceId).toBe("girigiri");
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ vod_name: "番剧 & 第2季", offset: "0", limit: "24" });
    expect(options?.signal).toBe(signal);
  });

  it("limits Giri searches to 50 Unicode characters without splitting a surrogate pair", async () => {
    const keyword = "a".repeat(49) + "🌟 longer title";
    fetchSource.mockResolvedValueOnce(JSON.stringify({ code: 1, info: { rows: [
      { vod_id: 11, vod_name: keyword, vod_year: "2026" },
    ] } }));
    await expect(searchAnimeFlow("girigiri", keyword)).resolves.toEqual([{ id: "11", title: keyword, year: 2026 }]);
    expect(new URL(fetchSource.mock.calls[0][1]).searchParams.get("vod_name")).toBe("a".repeat(49) + "🌟");
    fetchSource.mockResolvedValueOnce(JSON.stringify({ code: 1001, msg: "参数错误" }));
    await expect(searchAnimeFlow("girigiri", keyword)).rejects.toBeInstanceOf(GiriKeywordError);
  });

  it("uses the explicit girigiri episode label and keeps direct and HLS lines with their original URLs", async () => {
    const hls = "https://cdn.example.test/hls/master.m3u8?expires=123";
    fetchSource.mockResolvedValue(JSON.stringify({ code: 1, info: {
      vod_id: 123, vod_play_from: "chs$$$cht$$$不明确",
      vod_play_url: `01$${firstEpisode}#SP02$${firstEpisode}#02$${secondEpisode}$$$第２話$${hls}$$$02$${hls}#02$${secondEpisode}`,
    } }));
    await expect(listAnimeFlowEpisode("girigiri", work, 2)).resolves.toEqual([
      { label: "02", line: "chs", url: secondEpisode, kind: "video" },
      { label: "第２話", line: "cht", url: hls, kind: "video" },
    ]);
    expect(fetchSource).toHaveBeenCalledWith("girigiri", "https://m3u8.girigirilove.com/api.php/Vod/get_detail?vod_id=123", expect.any(Object));
    await expect(listAnimeFlowEpisode("girigiri", work, 3)).resolves.toEqual([]);
    await expect(listAnimeFlowEpisode("girigiri", { ...work, id: "999" }, 2)).resolves.toEqual([]);
  });

  it("uses the AGE catalogue and exact episode labels for outbound watch pages", async () => {
    fetchSource.mockResolvedValueOnce(`<main><div id="cata_video_list"><div><div><h5><a href="/detail/123"><em>番剧</em> 第二季</a></h5></div></div></div></main>`);
    await expect(searchAnimeFlow("age", "番剧")).resolves.toEqual([{ ...work, pageUrl: "https://www.agedm.io/detail/123" }]);
    fetchSource.mockResolvedValueOnce(`<ul class="nav nav-pills"><li><button data-bs-target="#remote">线路 A</button></li></ul>
      <div class="tab-content"><div id="remote"><ul>
        <li><a href="/play/123?playid=1_9">第2话</a></li>
        <li><a href="/play/123?playid=1_2">SP02</a></li>
        <li><a href="/play/444?playid=1_2">第2话</a></li>
      </ul></div></div>`);
    const [entry] = await listAnimeFlowEpisode("age", work, 2);
    expect(entry).toEqual({ label: "第2话", line: "线路 A", url: "https://www.agedm.io/play/123?playid=1_9", kind: "page" });
    expect(fetchSource).toHaveBeenCalledTimes(2);
  });

  it("requests the xfdmnext RPCs with bounded fields and returns only an explicitly numbered main episode", async () => {
    fetchSource.mockResolvedValueOnce(JSON.stringify([{ id: 123, title: "番剧 第二季" }]));
    await expect(searchAnimeFlow("xfdmnext", "番剧")).resolves.toEqual([work]);
    expect(fetchSource).toHaveBeenNthCalledWith(1, "xfdmnext", "https://api.xifanacg.com/rest/v1/rpc/search_animes", expect.objectContaining({
      method: "POST", body: JSON.stringify({ search_term: "番剧", page_number: 1, items_per_page: 24 }),
    }));
    const episodes = [{ id: 98, kind: "special", episode_number: 2, title: "特别篇" },
      { id: 99, kind: "main", episode_number: 2, title: "正片" }, { id: 100, kind: "main", episode_number: 1, title: "第1集" }];
    fetchSource.mockResolvedValueOnce(JSON.stringify({ anime: { id: 123 }, sources: [{ name: "主线 A", episodes }, { name: "主线 B", episodes }] }));
    await expect(listAnimeFlowEpisode("xfdmnext", work, 2)).resolves.toEqual([
      { label: "正片", line: "原站播放", url: "https://next.xifanacg.com/anime/123/play/99", kind: "page" },
    ]);
    expect(fetchSource).toHaveBeenNthCalledWith(2, "xfdmnext", "https://api.xifanacg.com/rest/v1/rpc/get_anime_detail", expect.objectContaining({
      method: "POST", body: JSON.stringify({ p_id: 123 }),
    }));
  });

  it("rejects cancellation before issuing any request", async () => {
    const signal = AbortSignal.abort();
    await expect(searchAnimeFlow("girigiri", "番剧", signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(listAnimeFlowEpisode("age", work, 2, signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSource).not.toHaveBeenCalled();
  });
});
