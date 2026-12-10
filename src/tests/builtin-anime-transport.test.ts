import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBuiltinAnimeSource, isAnimeSourceTimeout } from "@/infrastructure/video/builtin-anime-transport";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/shared/runtime", () => ({ isTauriRuntime: () => true }));

const request = vi.mocked(invoke);
const searchUrl = "https://www.7sefun.top/vodsearch/-------------.html?wd=anime";
const timeout = "[NETWORK_TIMEOUT] 请求超时（www.7sefun.top）";

beforeEach(() => { request.mockReset(); });

describe("built-in anime catalogue requests", () => {
  it("retries a transient native Seven Color GET once and returns the recovered catalogue", async () => {
    request.mockRejectedValueOnce(timeout).mockResolvedValueOnce("<main>片源</main>");
    await expect(fetchBuiltinAnimeSource("7sefun", searchUrl)).resolves.toBe("<main>片源</main>");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
  });

  it("returns the timeout after the one retry is exhausted", async () => {
    request.mockRejectedValue(timeout);
    await expect(fetchBuiltinAnimeSource("7sefun", searchUrl)).rejects.toBe(timeout);
    expect(request).toHaveBeenCalledTimes(2);
    expect(isAnimeSourceTimeout(timeout)).toBe(true);
  });

  it.each([["7sefun", "片源返回 HTTP 403。"], ["girigiri", timeout]])(
    "leaves a non-retryable response from %s to the caller", async (provider, failure) => {
      request.mockRejectedValueOnce(failure);
      await expect(fetchBuiltinAnimeSource(provider, searchUrl)).rejects.toBe(failure);
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("skips the retry when the caller changes episode", async () => {
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      throw timeout;
    });
    await expect(fetchBuiltinAnimeSource("7sefun", searchUrl, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(isAnimeSourceTimeout(controller.signal.reason)).toBe(false);
  });
});
