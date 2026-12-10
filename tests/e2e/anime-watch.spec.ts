import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { animeTitle, expect, publicVideoBvid, publicVideoTitle, publicVideoUrl, test } from "./fixtures";

const detailRoute = "/#/media/bangumi%3A12345";
const watchRoute = "/#/watch/bangumi%3A12345";
const streamOrigin = "https://fixture.example.test";
const primaryStream = streamOrigin + "/main.webm";
const alternativeStream = streamOrigin + "/alternative.webm";
const nextPrimaryStream = streamOrigin + "/next-main.webm";
const nextAlternativeStream = streamOrigin + "/next-alternative.webm";
const girigiriSearchUrl = "https://m3u8.girigirilove.com/api.php/Vod/get_list?**";
const girigiriDetailUrl = "https://m3u8.girigirilove.com/api.php/Vod/get_detail?**";
const sevenSearchUrl = "https://www.7sefun.top/vodsearch/-------------.html?**";
const episodeOptions = ["启程", "雨中的街道", "海边约定"];

test.beforeEach(async ({ page }) => {
  await page.route(girigiriSearchUrl, (route) => route.fulfill({ json: { code: 1, info: { rows: [] } } }));
  await page.route(sevenSearchUrl, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: "<main></main>" }));
  await page.route("https://api.bgm.tv/v0/episodes?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("subject_id")).toBe("12345");
    expect(params.get("type")).toBe("0");
    const data = episodeOptions.map((name, index) => ({
      id: 8001 + index, type: 0, subject_id: 12345, ep: index + 1, sort: index + 1,
      name, name_cn: name, airdate: "2023-09-29",
    }));
    return route.fulfill({ json: { data, total: data.length, limit: 100, offset: 0 } });
  });
});

async function mockDirectStreams(page: Page): Promise<Set<string>> {
  const movie = await readFile(new URL("./fixtures/anime-playback.webm", import.meta.url));
  const requests = new Set<string>();
  await page.route("https://fixture.example.test/*.webm", (route) => {
    const request = route.request();
    requests.add(request.url());
    const range = request.headers().range?.match(/^bytes=(\d+)-(\d*)$/);
    const headers: Record<string, string> = { "content-type": "video/webm", "accept-ranges": "bytes" };
    if (!range) return route.fulfill({ status: 200, headers, body: movie });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), movie.length - 1) : movie.length - 1;
    if (start > end) return route.fulfill({ status: 416, headers: { ...headers, "content-range": "bytes */" + movie.length } });
    headers["content-range"] = `bytes ${start}-${end}/${movie.length}`;
    return route.fulfill({ status: 206, headers, body: movie.subarray(start, end + 1) });
  });
  return requests;
}

function watchControls(page: Page) {
  const player = page.getByRole("region", { name: "在线播放器" });
  const more = page.getByRole("dialog", { name: "更多播放选项" });
  return {
    player, more, video: player.locator("video"),
    lineTrigger: page.getByRole("button", { name: "切换线路", exact: true }),
    lineList: page.getByRole("list", { name: "可用线路", exact: true }),
    moreTrigger: page.getByRole("button", { name: "更多播放选项", exact: true }),
    episode: (number: number) => page.getByRole("button", { name: `第 ${number} 集 · ${episodeOptions[number - 1]}`, exact: true }),
  };
}

function sectionToggle(page: Page, name: string) {
  return watchControls(page).more.locator("summary").filter({ hasText: new RegExp("^" + name + "(?:\\s|$)") });
}

test("plays HTTPS video in app and restores the episode and chosen line on a narrow screen", async ({ page }) => {
  const requests = await mockDirectStreams(page);
  const { player, video, more, lineTrigger, lineList, moreTrigger, episode } = watchControls(page);
  await page.goto(detailRoute);
  await page.getByRole("link", { name: "在线观看", exact: true }).click();
  await expect(page).toHaveURL(/#\/watch\/bangumi(?:%3A|:)12345/i);
  await expect(page.getByRole("heading", { name: animeTitle, exact: true })).toBeVisible();
  await expect(episode(1)).toHaveAttribute("aria-current", "true");
  await expect(player.getByText("没有找到可播放线路", { exact: true })).toBeVisible();

  const addLine = async (address: string, label: string) => {
    await more.getByRole("textbox", { name: "播放地址" }).fill(address);
    await more.getByRole("textbox", { name: "线路名称" }).fill(label);
    await more.getByRole("button", { name: "保存并打开线路" }).click();
    await expect(more).toBeHidden();
    await expect(video).toHaveAttribute("src", address);
  };

  await player.getByRole("button", { name: "添加地址", exact: true }).click();
  await addLine(primaryStream, "主线路");
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(96);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  await page.getByRole("combobox", { name: "播放速度" }).selectOption("1.5");
  await expect(video).toHaveJSProperty("playbackRate", 1.5);

  await moreTrigger.click();
  await sectionToggle(page, "添加地址").click();
  await addLine(alternativeStream, "备用线路");
  await lineTrigger.click();
  await expect(lineList.getByRole("button", { name: "备用线路", exact: true })).toHaveAttribute("aria-pressed", "true");
  await lineList.getByRole("button", { name: "主线路", exact: true }).click();
  await expect(lineList).toBeHidden();
  await expect(video).toHaveAttribute("src", primaryStream);
  await expect.poll(() => Array.from(requests).sort()).toEqual([alternativeStream, primaryStream]);

  await page.setViewportSize({ width: 320, height: 760 });
  await episode(2).click();
  await expect(page).toHaveURL(/episode=8002/);
  await expect(player.getByText("没有找到可播放线路", { exact: true })).toBeVisible();
  await expect(video).toHaveCount(0);
  await page.getByRole("button", { name: "上一集", exact: true }).click();
  await expect(page).toHaveURL(/episode=8001/);
  await expect(video).toHaveAttribute("src", primaryStream);

  await page.reload();
  await expect(episode(1)).toHaveAttribute("aria-current", "true");
  await expect(video).toHaveAttribute("src", primaryStream);
  await lineTrigger.click();
  await expect(lineList.getByRole("button", { name: "主线路", exact: true })).toHaveAttribute("aria-pressed", "true");
  await moreTrigger.click();
  await sectionToggle(page, "已保存线路").click();
  await more.getByRole("button", { name: "移除线路 主线路", exact: true }).click();
  await expect(more.getByText("主线路", { exact: true })).toHaveCount(0);
  await more.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(video).toHaveAttribute("src", alternativeStream);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("opens a public submission in the embedded player and leaves it outside automatic progress", async ({ page, mockNetwork }) => {
  const { player, more, moreTrigger } = watchControls(page);
  await page.route("https://player.bilibili.com/player.html?**", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: "<main>固定公开投稿播放器</main>" }));
  await page.goto(watchRoute + "?episode=8002");
  await moreTrigger.click();
  await sectionToggle(page, "B 站搜索").click();
  await more.getByRole("button", { name: "搜索", exact: true }).click();
  await more.getByRole("button", { name: new RegExp(publicVideoTitle) }).click();
  await expect(more).toBeHidden();

  const iframe = player.locator("iframe");
  await expect(iframe).toHaveAttribute("src", "https://player.bilibili.com/player.html?bvid=" + publicVideoBvid + "&page=1&autoplay=0");
  await expect(iframe.contentFrame().getByText("固定公开投稿播放器")).toBeVisible();
  await expect(page.getByRole("link", { name: /^在 B 站打开/ })).toHaveAttribute("href", publicVideoUrl);
  await expect(page.getByRole("button", { name: "标为已看", exact: true })).toHaveAttribute("aria-pressed", "false");
  await moreTrigger.click();
  await sectionToggle(page, "已保存线路").click();
  await expect(more.getByText(/B 站公开投稿.*当前/)).toBeVisible();
  await expect(more.getByRole("button", { name: "确认为本集正片", exact: true })).toHaveCount(0);
  expect(mockNetwork.sourceCalls).toContain("/x/web-interface/search/type");
});

test("opens linked resources from the detail page and keeps unassigned video separate from episodes", async ({ page }) => {
  await mockDirectStreams(page);
  await page.addInitScript(({ preview, episode }) => {
    const resource = (id: string, title: string, targetUrl: string, number?: number) => ({
      id, title, targetUrl, episode: number, mediaId: "bangumi:12345", sourceId: "manual",
      sourceItemId: "bangumi:12345", protocol: "http", metadata: {}, createdAt: "2026-12-09T00:00:00Z",
    });
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([
      resource("preview", "作品预告", preview), resource("episode-two", "第二集正片", episode, 2),
    ]));
  }, { preview: primaryStream, episode: alternativeStream });

  await page.goto(detailRoute);
  const player = page.getByRole("region", { name: "在线播放器" });
  const preview = page.getByRole("article").filter({ hasText: "作品预告" });
  await preview.getByRole("button", { name: "在线播放", exact: true }).click();
  await expect(page).toHaveURL(/episode=unassigned/);
  await expect(player.locator("video")).toHaveAttribute("src", primaryStream);
  await expect(page.getByRole("button", { name: "标为已看" })).toHaveCount(0);
  await page.reload();
  await expect(player.locator("video")).toHaveAttribute("src", primaryStream);

  await page.getByRole("link", { name: /作品详情/ }).click();
  const episode = page.getByRole("article").filter({ hasText: "第二集正片" });
  await episode.getByRole("button", { name: "在线播放", exact: true }).click();
  await expect(page).toHaveURL(/episode=8002/);
  await expect(player.locator("video")).toHaveAttribute("src", alternativeStream);
  await expect(page.getByRole("button", { name: "标为已看" })).toBeVisible();
});

test("keeps manual AnimeFlow search in more options and plays the selected episode result", async ({ page }) => {
  await mockDirectStreams(page);
  let manualSearch = false;
  await page.route(girigiriSearchUrl, (route) => {
    if (!manualSearch) return route.fallback();
    expect(new URL(route.request().url()).searchParams.get("vod_name")).toBe(animeTitle);
    return route.fulfill({ json: { code: 1, info: { rows: [{ vod_id: 33, vod_name: animeTitle }] } } });
  });
  await page.route(girigiriDetailUrl, (route) => {
    expect(new URL(route.request().url()).searchParams.get("vod_id")).toBe("33");
    return route.fulfill({ json: { code: 1, info: {
      vod_id: 33,
      vod_play_from: "简中线路",
      vod_play_url: "第1集$" + primaryStream + "#第2集$" + alternativeStream,
    } } });
  });

  const { player, video, more, moreTrigger } = watchControls(page);
  await page.goto(watchRoute + "?episode=8002");
  await expect(player.getByText("没有找到可播放线路", { exact: true })).toBeVisible();
  await moreTrigger.click();
  await sectionToggle(page, "手动找源").click();
  const catalogue = more.getByRole("region", { name: "AnimeFlow 内置片源" });
  await expect(catalogue.getByRole("option")).toHaveCount(4);
  await catalogue.getByText("AniCh 片源状态").click();
  await expect(catalogue.getByText("AniCh 的服务端拒绝匿名请求。")).toBeVisible();
  manualSearch = true;
  await catalogue.getByRole("button", { name: "搜索作品" }).click();
  await catalogue.getByRole("button", { name: animeTitle, exact: true }).click();
  await catalogue.getByRole("button", { name: /简中线路.*第2集/ }).click();
  await expect(more).toBeHidden();
  await expect(video).toHaveAttribute("src", alternativeStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect(page.getByRole("button", { name: "标为已看", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("automatically starts the first episode, then remembers an explicit source line for episode two", async ({ page }) => {
  const requestedStreams = await mockDirectStreams(page);
  const searchedTitles: string[] = [];
  await page.route(girigiriSearchUrl, (route) => {
    searchedTitles.push(new URL(route.request().url()).searchParams.get("vod_name") ?? "");
    return route.fulfill({ json: { code: 1, info: { rows: [
      { vod_id: 22, vod_name: animeTitle + " 第二季" },
      { vod_id: 33, vod_name: animeTitle + "！" },
      { vod_id: 44, vod_name: animeTitle + " 总集篇" },
    ] } } });
  });
  await page.route(girigiriDetailUrl, (route) => {
    expect(new URL(route.request().url()).searchParams.get("vod_id")).toBe("33");
    return route.fulfill({ json: { code: 1, info: {
      vod_id: 33,
      vod_play_from: "chs$$$cht",
      vod_play_url: `第1集$${primaryStream}#第2集$${nextPrimaryStream}$$$第1集$${alternativeStream}#第2集$${nextAlternativeStream}`,
    } } });
  });

  const { video, more, moreTrigger, lineTrigger, lineList, episode } = watchControls(page);
  await page.goto(detailRoute);
  await page.getByRole("link", { name: "在线观看", exact: true }).click();
  await expect(episode(1)).toHaveAttribute("aria-current", "true");
  await expect(episode(2)).toBeVisible();
  await expect(video).toHaveAttribute("src", primaryStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
  await expect(page.getByRole("searchbox", { name: "AnimeFlow 作品名称" })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "搜索 B 站公开投稿" })).toHaveCount(0);
  await moreTrigger.click();
  await expect(more.locator("details[open]")).toHaveCount(0);
  await more.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(more).toBeHidden();

  await expect(lineTrigger).toContainText("girigiri · 简中");
  await lineTrigger.click();
  await expect(lineList.getByRole("button", { name: "girigiri · 简中", exact: true })).toHaveAttribute("aria-pressed", "true");
  const traditionalLine = lineList.getByRole("button", { name: "girigiri · 繁中", exact: true });
  await expect(traditionalLine).toHaveAttribute("aria-pressed", "false");
  await traditionalLine.click();
  await expect(lineList).toBeHidden();
  await expect(video).toHaveAttribute("src", alternativeStream);
  await expect(episode(1)).toHaveAttribute("aria-current", "true");

  await episode(2).click();
  await expect(page).toHaveURL(/episode=8002/);
  await expect(episode(2)).toHaveAttribute("aria-current", "true");
  await expect(lineTrigger).toContainText("girigiri · 繁中");
  await expect(video).toHaveAttribute("src", nextAlternativeStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect.poll(() => [...requestedStreams].sort()).toEqual([alternativeStream, primaryStream, nextAlternativeStream].sort());
  expect(searchedTitles).toEqual([animeTitle]);
  await expect(page.getByRole("button", { name: "标为已看", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("uses the public backup catalogue when the primary source has no match", async ({ page }) => {
  const requestedStreams = await mockDirectStreams(page);
  await page.route(sevenSearchUrl, (route) => {
    expect(new URL(route.request().url()).searchParams.get("wd")).toBe(animeTitle);
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <div class="video anim"><a class="video-by" href="/voddetail/77.html">${animeTitle}！</a></div>` });
  });
  await page.route("https://www.7sefun.top/voddetail/77.html", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<div class="chat">
      <div class="chat-header"><span class="chat-stream-bfq">B线</span></div>
      <div class="vod-play-list-container">
        <a href="/vodplay/77-1-3.html">第 1 集</a>
        <a href="/vodplay/77-1-12.html">第 2 集</a>
      </div>
    </div>`,
  }));
  await page.route("https://www.7sefun.top/vodplay/77-1-12.html", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: "<script>var player_aaaa=" + JSON.stringify({ flag: "play", points: 0, encrypt: 0, url: nextAlternativeStream }) + ";</script>",
  }));

  const { video, lineTrigger, lineList, episode } = watchControls(page);
  await page.goto(watchRoute + "?episode=8002");
  await expect(episode(2)).toHaveAttribute("aria-current", "true");
  await expect(video).toHaveAttribute("src", nextAlternativeStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect(lineTrigger).toContainText("七色 · B线");
  await lineTrigger.click();
  await expect(lineList.getByRole("button", { name: "七色 · B线", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect([...requestedStreams]).toEqual([nextAlternativeStream]);
});
