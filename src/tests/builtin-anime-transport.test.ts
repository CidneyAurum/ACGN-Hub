import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBuiltinAnimeSource, isAnimeSourceTimeout } from "@/infrastructure/video/builtin-anime-transport";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/shared/runtime", () => ({ isTauriRuntime: () => true }));

const request = vi.mocked(invoke);
const giriSearch = "https://m3u8.girigirilove.com/api.php/Vod/get_list?vod_name=anime&offset=0&limit=24";
const ageSearch = "https://www.agedm.io/search?query=anime";
const timeout = "[NETWORK_TIMEOUT] 请求超时（m3u8.girigirilove.com）";

beforeEach(() => { request.mockReset(); });

describe("built-in anime catalogue requests", () => {
  it.each([
    ["girigiri", giriSearch, timeout, true],
    ["age", ageSearch, "片源返回 HTTP 403。", false],
  ] as const)("propagates the native %s result and identifies timeouts", async (provider, url, failure, timedOut) => {
    request.mockRejectedValueOnce(failure);
    await expect(fetchBuiltinAnimeSource(provider, url)).rejects.toBe(failure);
    expect(request).toHaveBeenCalledExactlyOnceWith("builtin_anime_source_request", { provider, url, method: "GET", body: null });
    expect(isAnimeSourceTimeout(failure)).toBe(timedOut);
  });

  it("keeps caller cancellation distinct from a native timeout", async () => {
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      throw timeout;
    });
    await expect(fetchBuiltinAnimeSource("girigiri", giriSearch, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(isAnimeSourceTimeout(controller.signal.reason)).toBe(false);
  });
});
