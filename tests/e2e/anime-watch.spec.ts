import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { bangumiDetailsFixture } from "../../src/tests/fixtures/bangumi";
import { animeTitle, expect, openHome, searchAnime, publicVideoBvid, publicVideoTitle, publicVideoUrl, test } from "./fixtures";

const detailRoute = "/#/media/bangumi%3A12345";
const watchRoute = "/#/watch/bangumi%3A12345";
const streamOrigin = "https://fixture.example.test";
const primaryStream = streamOrigin + "/main.webm";
const alternativeStream = streamOrigin + "/alternative.webm";
const nextPrimaryStream = streamOrigin + "/next-main.webm";
const nextAlternativeStream = streamOrigin + "/next-alternative.webm";
const girigiriSearchUrl = "https://m3u8.girigirilove.com/api.php/Vod/get_list?**";
const girigiriDetailUrl = "https://m3u8.girigirilove.com/api.php/Vod/get_detail?**";
const episodeOptions = ["启程", "雨中的街道", "海边约定"];

test.beforeEach(async ({ page }) => {
  await page.route(girigiriSearchUrl, (route) => route.fulfill({ json: { code: 1, info: { rows: [] } } }));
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

async function mockGirigiriMainLine(page: Page, streams: string[]): Promise<void> {
  await page.route(girigiriSearchUrl, (route) => route.fulfill({
    json: { code: 1, info: { rows: [{ vod_id: 33, vod_name: animeTitle }] } },
  }));
  await page.route(girigiriDetailUrl, (route) => {
    expect(new URL(route.request().url()).searchParams.get("vod_id")).toBe("33");
    return route.fulfill({ json: { code: 1, info: {
      vod_id: 33,
      vod_play_from: "chs",
      vod_play_url: streams.map((stream, index) => "第" + (index + 1) + "集$" + stream).join("#"),
    } } });
  });
}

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
    lineMenu: page.locator("#watch-lines"),
    lineList: page.getByRole("list", { name: "可用线路", exact: true }),
    moreTrigger: page.getByRole("button", { name: "更多播放选项", exact: true }),
    episode: (number: number) => page.getByRole("button", { name: `第 ${number} 集 · ${episodeOptions[number - 1]}`, exact: true }),
  };
}

function sectionToggle(page: Page, name: string) {
  return watchControls(page).more.locator("summary").filter({ hasText: new RegExp("^" + name + "(?:\\s|$)") });
}

test("home opens details first and two Back actions leave the player and then the work", async ({ page }) => {
  await openHome(page);
  const origin = page.url();
  await page.locator(".spotlight-wish").click();
  await expect(page.locator(".spotlight-wish")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".spotlight-primary").click();
  await expect(page.locator(".subject-hero h1")).toHaveText(animeTitle);
  await page.getByRole("button", { name: /标记下一集/ }).click();
  await expect(page.locator(".subject-tracking")).toContainText("已看 1");
  await page.locator(".subject-watch-link").click();
  await expect(watchControls(page).episode(2)).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "下一集", exact: true }).click();
  await expect(page).toHaveURL(/episode=8003$/);
  await page.getByRole("link", { name: "返回作品详情" }).click();
  await expect(page).toHaveURL(/#\/media\/bangumi%3A12345$/);
  await expect(page.locator(".subject-breadcrumb button")).toHaveAttribute("title", "返回发现");
  await page.locator(".subject-breadcrumb button").click();
  await expect(page).toHaveURL(origin);
  await page.locator(".continue-preview").click();
  await expect(page).toHaveURL(/#\/media\/bangumi%3A12345$/);
  await page.locator(".episode-tile").first().click();
  await expect(page).toHaveURL(/episode=8001$/);
  await page.locator(".watch-back").click();
  await page.locator(".subject-breadcrumb button").click();
  await expect(page).toHaveURL(origin);
});

test("leaving playback preserves the search query on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await searchAnime(page);
  const search = page.url();
  await page.locator(".poster-results-grid").getByRole("link", { name: "查看" + animeTitle, exact: true }).click();
  await page.locator(".subject-watch-link").click();
  await page.locator(".watch-back").click();
  await page.locator(".subject-breadcrumb button").click();
  await expect(page).toHaveURL(search);
  await expect(page.locator(".poster-results-grid")).toContainText(animeTitle);
});

test("direct watch opens the parent once even after changing episodes", async ({ page }) => {
  await page.goto(watchRoute);
  await watchControls(page).episode(2).click();
  await expect(page).toHaveURL(/episode=8002$/);
  await page.locator(".watch-back").click();
  await expect(page).toHaveURL(/#\/media\/bangumi%3A12345$/);
  await page.getByRole("link", { name: "返回发现", exact: true }).click();
  await expect(page.locator(".discovery-page")).toBeVisible();
});

test("a combined stage uses Giri 02 and 12 for local episodes 1 and 11 without changing progress ids", async ({ page }) => {
  const requested = await mockDirectStreams(page);
  const title = "飙马野郎 JOJO的奇妙冒险 第二&第三赛段";
  await page.route("https://api.bgm.tv/v0/subjects/639938", (route) => route.fulfill({ json: {
    ...bangumiDetailsFixture, id: 639938, name_cn: title, date: "2026-09-25", eps: 11,
    name: "スティール・ボール・ラン ジョジョの奇妙な冒険 2nd & 3rd STAGE",
    infobox: [{ key: "别名", value: [{ v: "JoJo's Bizarre Adventure Part 7: Steel Ball Run 2nd-3rd STAGE" }, { v: "SBR" }] }],
  } }));
  const data = Array.from({ length: 11 }, (_, i) => ({
    id: 8801 + i, type: 0, subject_id: 639938, ep: i + 1, sort: i + 2,
    name: "旅途 " + (i + 1), name_cn: "旅途 " + (i + 1), airdate: "2024-01-01",
  }));
  await page.route("https://api.bgm.tv/v0/episodes?**", (route) => route.fulfill({ json: { data, total: 11, limit: 100, offset: 0 } }));
  const queries: string[] = [];
  await page.route(girigiriSearchUrl, (route) => {
    const query = new URL(route.request().url()).searchParams.get("vod_name")!;
    queries.push(query);
    const rows = query === "飙马野郎" ? [{ vod_id: 42, vod_name: "JOJO的奇妙冒险 飙马野郎", vod_year: "2026" }] : [];
    return route.fulfill({ json: { code: 1, info: { rows } } });
  });
  await page.route(girigiriDetailUrl, (route) => route.fulfill({ json: { code: 1, info: {
    vod_id: 42, vod_play_from: "cht$$$chs",
    vod_play_url: "02$" + alternativeStream + "$$$先行01$" + alternativeStream + "#02$" + primaryStream
      + "#11$" + nextAlternativeStream + "#12$" + nextPrimaryStream,
  } } }));
  await page.goto("/#/media/bangumi%3A639938");
  await page.locator(".episode-tile").first().click();
  const { video, lineTrigger, more, moreTrigger } = watchControls(page);
  await expect(video).toHaveAttribute("src", primaryStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect(lineTrigger).toContainText("简中");
  await expect(page.locator(".watch-heading")).toContainText("第 1 集 · 总第 2 集");
  await expect(page).toHaveURL(/episode=8801$/);
  await page.locator(".watch-episode").last().click();
  await expect(video).toHaveAttribute("src", nextPrimaryStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect(page).toHaveURL(/episode=8811$/);
  expect([...requested]).toEqual([primaryStream, nextPrimaryStream]);
  expect(queries).toEqual([title, "飙马野郎"]);
  await moreTrigger.click();
  await sectionToggle(page, "手动找源").click();
  await expect(more.getByRole("searchbox")).toHaveValue("飙马野郎");
  await expect(more.getByRole("spinbutton")).toHaveValue("12");
  await more.getByRole("button", { name: "本季 11" }).click();
  await expect(more.getByRole("spinbutton")).toHaveValue("11");
});

test("Giri failure offers a direct manual search and discards stale results after an edit", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route(girigiriSearchUrl, (r) => r.fulfill({ json: { code: 1001, msg: "参数错误" } }));
  await page.goto(watchRoute);
  const { player, more } = watchControls(page);
  await expect(player).toContainText("Giri 不接受这个搜索词");
  await player.getByRole("button", { name: "搜索片源" }).click();
  await mockGirigiriMainLine(page, [primaryStream, alternativeStream]);
  await more.getByRole("button", { name: "搜索作品", exact: true }).click();
  const choice = more.getByRole("button", { name: animeTitle, exact: true });
  await choice.click();
  await expect(more.getByRole("list", { name: "第 1 集的内置线路" })).toBeVisible();
  await more.getByRole("spinbutton").fill("2");
  await expect(more.getByRole("list", { name: "第 1 集的内置线路" })).toHaveCount(0);
  await choice.click();
  await expect(more.getByRole("list", { name: "第 2 集的内置线路" })).toBeVisible();
  await more.getByRole("searchbox").fill("修改名称");
  await expect(choice).toHaveCount(0);
  await expect(more.getByRole("list", { name: "第 2 集的内置线路" })).toHaveCount(0);
});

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
  const format = more.getByRole("combobox", { name: "播放格式", exact: true });
  await format.selectOption({ label: "HLS" });
  await expect(format).toHaveValue("hls");
  await format.selectOption({ label: "MP4 / WebM" });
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

test("searches Giri manually and opens the chosen episode video", async ({ page }) => {
  const requests = await mockDirectStreams(page);
  const { player, video, more, moreTrigger } = watchControls(page);
  await page.goto(watchRoute + "?episode=8002");
  await expect(player.getByText("没有找到可播放线路", { exact: true })).toBeVisible();
  await mockGirigiriMainLine(page, [primaryStream, alternativeStream]);

  await moreTrigger.click();
  await sectionToggle(page, "手动找源").click();
  await expect(more.getByRole("heading", { name: "Giri 片源", exact: true })).toBeVisible();
  await expect(more.getByRole("searchbox")).toBeVisible();
  await expect(more.getByRole("combobox", { name: "AnimeFlow 片源" })).toHaveCount(0);
  await more.getByRole("button", { name: "搜索作品", exact: true }).click();
  await more.getByRole("button", { name: animeTitle, exact: true }).click();

  const results = more.getByRole("list", { name: "第 2 集的内置线路", exact: true });
  const directLine = results.getByRole("button", { name: /第\s*2\s*集/ });
  await expect(directLine).toBeVisible();
  await expect(results.getByRole("link")).toHaveCount(0);
  await directLine.click();
  await expect(more).toBeHidden();
  await expect(video).toHaveAttribute("src", alternativeStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  expect([...requests]).toEqual([alternativeStream]);
  await expect(player.locator("iframe")).toHaveCount(0);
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
  await expect(page.getByRole("heading", { name: "Giri 片源", exact: true })).toHaveCount(0);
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

test("ignores a previous episode's late Giri response", async ({ page }) => {
  const streams = await mockDirectStreams(page);
  await mockGirigiriMainLine(page, [primaryStream, alternativeStream, nextPrimaryStream]);
  let detailRequests = 0;
  let releaseLate!: () => void;
  const lateReady = new Promise<void>((resolve) => { releaseLate = resolve; });
  await page.addInitScript((details) => {
    // A desktop catalogue request can complete after its caller is cancelled.
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => String(input).startsWith(details)
      ? originalFetch(input, { ...init, signal: undefined })
      : originalFetch(input, init);
  }, girigiriDetailUrl.split("**")[0]);
  await page.route(girigiriDetailUrl, async (route) => {
    const late = ++detailRequests === 2;
    if (late) await lateReady;
    await route.fulfill({
      headers: late ? { "x-test-late-detail": "true" } : {},
      json: { code: 1, info: {
        vod_id: 33,
        vod_play_from: "chs",
        vod_play_url: "第1集$" + primaryStream + "#第2集$" + alternativeStream + "#第3集$" + nextPrimaryStream,
      } },
    });
  });

  const { video, lineMenu, lineList, lineTrigger, episode } = watchControls(page);
  try {
    await page.goto(watchRoute);
    await expect(video).toHaveAttribute("src", primaryStream);
    await episode(2).click();
    await expect(episode(2)).toHaveAttribute("aria-current", "true");
    await expect.poll(() => detailRequests).toBe(2);

    await episode(3).click();
    await expect(episode(3)).toHaveAttribute("aria-current", "true");
    await expect(video).toHaveAttribute("src", nextPrimaryStream);
    await expect(video).toHaveJSProperty("videoWidth", 96);
    await lineTrigger.click();

    const oldResponse = page.waitForResponse((response) => response.headers()["x-test-late-detail"] === "true");
    releaseLate();
    expect(await (await oldResponse).finished()).toBeNull();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await expect(lineList.getByRole("button", { name: "girigiri · 简中", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(lineList.getByRole("button")).toHaveCount(1);
    await expect(lineMenu.getByRole("link")).toHaveCount(0);
    await expect(episode(3)).toHaveAttribute("aria-current", "true");
    await expect(video).toHaveAttribute("src", nextPrimaryStream);
    expect(streams.has(alternativeStream)).toBe(false);
  } finally {
    releaseLate();
  }
});

test("drops retired Seven Color lines and preferences without losing saved manual video", async ({ page }) => {
  const requestedStreams = await mockDirectStreams(page);
  await mockGirigiriMainLine(page, [primaryStream, nextPrimaryStream]);
  const legacyStream = streamOrigin + "/retired.webm";
  let retiredRequests = 0;
  await page.route((url) => /(?:^|\.)7sefun\.top$/i.test(url.hostname), (route) => {
    retiredRequests++;
    return route.abort();
  });
  await page.addInitScript(({ retired, manual }) => {
    const key = "acgn-hub.anime-online.v1";
    if (localStorage.getItem(key) !== null) return;
    const mediaId = "bangumi:12345";
    const legacyLine = { providerId: "7sefun", lineKey: '["7sefun","77","b线"]' };
    localStorage.setItem(key, JSON.stringify({
      sources: [
        { id: "old-seven", mediaId, episodeId: "8001", url: retired, kind: "direct", label: "七色 · B线",
          verifiedEpisode: true, catalogueLine: legacyLine },
        { id: "saved-manual", mediaId, episodeId: "8002", url: manual, kind: "direct", label: "已保存的手动线路",
          verifiedEpisode: false },
      ],
      selected: {
        [JSON.stringify([mediaId, "8001"])]: "old-seven",
        [JSON.stringify([mediaId, "8002"])]: "saved-manual",
      },
      preferred: { [mediaId]: legacyLine },
    }));
  }, { retired: legacyStream, manual: alternativeStream });

  const { player, video, lineTrigger, lineMenu, lineList, more, moreTrigger, episode } = watchControls(page);
  await page.goto(watchRoute);
  await expect(episode(1)).toHaveAttribute("aria-current", "true");
  await expect(video).toHaveAttribute("src", primaryStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
  await expect(player.locator("iframe")).toHaveCount(0);
  await expect(page.getByText("无法读取已保存的在线播放线路。", { exact: true })).toHaveCount(0);
  await lineTrigger.click();
  await expect(lineList.getByRole("button", { name: "girigiri · 简中", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(lineList.getByRole("button")).toHaveCount(1);
  await expect(lineMenu.getByRole("link")).toHaveCount(0);
  await lineTrigger.press("Escape");
  await expect(lineMenu).toBeHidden();

  await moreTrigger.click();
  await sectionToggle(page, "手动找源").click();
  await expect(more.getByRole("heading", { name: "Giri 片源", exact: true })).toBeVisible();
  await expect(more.getByRole("searchbox")).toBeVisible();
  await expect(more.getByRole("combobox", { name: "AnimeFlow 片源" })).toHaveCount(0);
  await more.getByRole("button", { name: "关闭", exact: true }).click();

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.anime-online.v1") ?? "null"));
  expect(stored.sources).toEqual(expect.arrayContaining([expect.objectContaining({ id: "saved-manual" })]));
  expect(stored.sources).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "old-seven" })]));
  expect(stored.selected[JSON.stringify(["bangumi:12345", "8001"])]).not.toBe("old-seven");
  expect(stored.preferred["bangumi:12345"]?.providerId).not.toBe("7sefun");

  await episode(2).click();
  await expect(episode(2)).toHaveAttribute("aria-current", "true");
  await expect(video).toHaveAttribute("src", alternativeStream);
  await expect(video).toHaveJSProperty("videoWidth", 96);
  expect(retiredRequests).toBe(0);
  expect(requestedStreams.has(legacyStream)).toBe(false);
});
