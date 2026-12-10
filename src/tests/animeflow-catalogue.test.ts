import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  animeFlowSources, listAnimeFlowEpisode, resolveAnimeFlowLink, searchAnimeFlow, type AnimeFlowEpisodeLink,
} from "@/infrastructure/video/animeflow-catalogue";
import { fetchBuiltinAnimeSource } from "@/infrastructure/video/builtin-anime-transport";

vi.mock("@/infrastructure/video/builtin-anime-transport", () => ({ fetchBuiltinAnimeSource: vi.fn() }));

const fetchSource = vi.mocked(fetchBuiltinAnimeSource);
const work = { id: "123", title: "番剧 第二季" };
const firstEpisode = "https://cdn.example.test/episodes/1.mp4";
const secondEpisode = "https://cdn.example.test/episodes/2.mp4?credit=a$b";
const sevenPage = "https://www.7sefun.top/vodplay/123-2-9.html";
const sevenEntry: AnimeFlowEpisodeLink = { label: "第 2 集", line: "七色 A 线", url: sevenPage, kind: "page", needsResolve: true };


beforeEach(() => fetchSource.mockReset());

describe("AnimeFlow built-in catalogue adapters", () => {
  it("lists the four bundled sources and returns distinct work identities for the caller to select", async () => {
    expect(animeFlowSources.map(({ id }) => id)).toEqual(["girigiri", "7sefun", "age", "xfdmnext"]);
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

  it("parses seven-color HTML work cards and episode lines without using URL positions as episode numbers", async () => {
    fetchSource.mockResolvedValueOnce(`<html><body>
      <a href="/voddetail/99.html">非搜索结果</a>
      <div class="anim video"><a href="/voddetail/123.html"><img alt="海报备用标题"></a><div class="video-by">番剧 &amp; 第二季</div></div>
      <div class="video anim"><a href="//unrelated.example.test/voddetail/124.html">站外链接</a></div>
    </body></html>`);
    await expect(searchAnimeFlow("7sefun", "番剧")).resolves.toEqual([
      { id: "123", title: "番剧 & 第二季", pageUrl: "https://www.7sefun.top/voddetail/123.html" },
    ]);
    fetchSource.mockResolvedValueOnce(`<div class="chat">
      <div class="chat-header anim">2 集<span class="chat-stream-bfq">七色 A 线</span></div>
      <div class="message-container vod-play-list-container">
        <span><a href="/vodplay/123-2-2.html">第 1 集</a></span>
        <span><a href="/vodplay/123-2-9.html">第 2 集</a></span>
        <span><a href="/vodplay/444-2-2.html">第 2 集</a></span>
        <span><a href="/vodplay/123-2-3.html">第 2 集预告</a></span>
      </div>
    </div>`);
    await expect(listAnimeFlowEpisode("7sefun", work, 2)).resolves.toEqual([sevenEntry]);
  });

  it("retries a seven-color search without spacing between CJK title characters when the full query yields no results", async () => {
    fetchSource.mockResolvedValueOnce("<p>没有相关作品</p>").mockResolvedValueOnce(`<div class="video anim">
      <a href="/voddetail/123.html">A New 番剧第二季</a>
    </div>`);
    await expect(searchAnimeFlow("7sefun", "A New 番剧 第二季")).resolves.toEqual([
      { id: "123", title: "A New 番剧第二季", pageUrl: "https://www.7sefun.top/voddetail/123.html" },
    ]);
    expect(fetchSource.mock.calls.map(([, url]) => new URL(url).searchParams.get("wd"))).toEqual(["A New 番剧 第二季", "A New 番剧第二季"]);
  });

  it("reads only the plain static player assignment and keeps the original watch page for protected or nonmedia entries", async () => {
    const raw = `btoa(${JSON.stringify(encodeURIComponent(secondEpisode))})`;
    const assignment = (url: string, points = 0) => `<script>var player_aaaa=${JSON.stringify({
      flag: "play", points, encrypt: 2, url: btoa(encodeURIComponent(url)), vod_data: { vod_name: "番剧 第二季" },
    })};</script>`;
    fetchSource.mockResolvedValueOnce(`<script>player_aaaa = ${raw};</script>${assignment(secondEpisode)}<script src="/script.js"></script>`);
    await expect(resolveAnimeFlowLink("7sefun", sevenEntry)).resolves.toEqual({
      label: sevenEntry.label, line: sevenEntry.line, url: secondEpisode, kind: "video",
    });
    for (const fixture of [assignment("https://example.test/watch.html"), assignment(secondEpisode, 8), assignment("https://127.0.0.1/video.mp4")]) {
      fetchSource.mockResolvedValueOnce(fixture);
      await expect(resolveAnimeFlowLink("7sefun", sevenEntry)).resolves.toEqual({
        label: sevenEntry.label, line: sevenEntry.line, url: sevenPage, kind: "page",
      });
    }
    await expect(resolveAnimeFlowLink("7sefun", { ...sevenEntry, url: "https://evil.example.test/vodplay/123-2-9.html" })).resolves.toBeUndefined();
    expect(fetchSource).toHaveBeenCalledTimes(4);
  });

  it("keeps ordinary seven-color media queries and does not replay signed media or resolve a player document", async () => {
    const sign = "https://groupvideo.photo.qq.com/episode.mp4?dis_k=example&dis_t=10";
    const website = "https://www.lmm21.com/player/watch-123.html";
    const plain = "https://cdn.example.test/episode.mp4?name=public";
    const assignment = (url: string) => '<script>var player_aaaa=' + JSON.stringify({
      flag: "play", points: 0, encrypt: 0, url,
    }) + ";</script>";
    fetchSource.mockResolvedValueOnce(assignment(plain)).mockResolvedValueOnce(assignment(sign))
      .mockResolvedValueOnce(assignment(website));

    await expect(resolveAnimeFlowLink("7sefun", sevenEntry)).resolves.toMatchObject({ kind: "video", url: plain });
    await expect(resolveAnimeFlowLink("7sefun", sevenEntry)).resolves.toMatchObject({ kind: "page", url: sevenPage });
    await expect(resolveAnimeFlowLink("7sefun", sevenEntry)).resolves.toMatchObject({ kind: "page", url: sevenPage });
    await expect(resolveAnimeFlowLink("7sefun", { ...sevenEntry, kind: "video", url: sign })).resolves.toBeUndefined();
    expect(fetchSource.mock.calls.map(([, url]) => url)).toEqual([sevenPage, sevenPage, sevenPage]);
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
    await expect(resolveAnimeFlowLink("age", entry)).resolves.toEqual(entry);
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
    await expect(listAnimeFlowEpisode("7sefun", work, 2, signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(resolveAnimeFlowLink("7sefun", sevenEntry, signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSource).not.toHaveBeenCalled();
  });
});
