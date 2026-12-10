import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_SETTINGS_KEY, loadSettings, saveSettings, saveThemePreference } from "@/shared/settings";
import { resolveAppTheme } from "@/shared/theme";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}

describe("settings", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the system for legacy or invalid themes and preserves other settings when changing appearance", () => {
    const storage = new MemoryStorage();
    const existing = { incomingDirectory: "D:\\Incoming", aria2Endpoint: "http://127.0.0.1:6800/jsonrpc", customField: "keep" };
    storage.setItem(APP_SETTINGS_KEY, JSON.stringify(existing));
    vi.stubGlobal("localStorage", storage);
    expect(resolveAppTheme(loadSettings().theme, true)).toBe("dark");
    saveThemePreference("light");
    expect(resolveAppTheme(loadSettings().theme, true)).toBe("light");
    expect(JSON.parse(storage.getItem(APP_SETTINGS_KEY)!)).toEqual({ ...existing, theme: "light" });

    storage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...existing, theme: "sepia" }));
    expect(loadSettings().theme).toBe("system");
    expect(resolveAppTheme(loadSettings().theme, false)).toBe("light");
  });

  it("loads bounded download scheduling settings", () => {
    const storage = new MemoryStorage();
    storage.setItem("acgn-hub.settings.v1", JSON.stringify({ maxConcurrentDownloads: 99, speedLimitBytesPerSecond: -1, pollIntervalMs: 100 }));
    vi.stubGlobal("localStorage", storage);

    expect(loadSettings()).toMatchObject({ maxConcurrentDownloads: 20, speedLimitBytesPerSecond: 0, pollIntervalMs: 1000 });
    expect(loadSettings().autoRenameDownloads).toBe(true);
  });

  it("persists the scheduling settings", () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const settings = loadSettings();
    settings.maxConcurrentDownloads = 5;
    settings.httpConnectionsPerServer = 3;
    settings.speedLimitBytesPerSecond = 1024;
    settings.pollIntervalMs = 5000;
    settings.autoRenameDownloads = false;
    saveSettings(settings);

    expect(loadSettings()).toMatchObject({ maxConcurrentDownloads: 5, httpConnectionsPerServer: 3, speedLimitBytesPerSecond: 1024, pollIntervalMs: 5000, autoRenameDownloads: false });
  });

  it("defaults HTTP connections for existing profiles and bounds malformed preferences", () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("localStorage", storage);
    expect(loadSettings().httpConnectionsPerServer).toBe(8);
    for (const [saved, expected] of [[99, 8], [0, 1], [4.4, 4], ["bad", 8], [null, 8]] as const) {
      storage.setItem("acgn-hub.settings.v1", JSON.stringify({ httpConnectionsPerServer: saved }));
      expect(loadSettings().httpConnectionsPerServer).toBe(expected);
    }
  });

  it("preserves a valid desktop HTTP preference while using Android's native engine", () => {
    const storage = new MemoryStorage();
    storage.setItem("acgn-hub.settings.v1", JSON.stringify({ httpConnectionsPerServer: 4 }));
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, dispatchEvent: vi.fn() });
    vi.stubGlobal("navigator", { userAgent: "Android" });
    const settings = loadSettings();
    expect(settings.httpDownloadEngine).toBe("mobile_http");
    expect(settings.httpConnectionsPerServer).toBe(4);
    saveSettings(settings);
    expect(loadSettings().httpConnectionsPerServer).toBe(4);
  });

  it("preserves a deliberately configured external aria2 port", () => {
    const storage = new MemoryStorage();
    storage.setItem("acgn-hub.settings.v1", JSON.stringify({ aria2Endpoint: "http://127.0.0.1:6800/jsonrpc" }));
    vi.stubGlobal("localStorage", storage);

    expect(loadSettings().aria2Endpoint).toBe("http://127.0.0.1:6800/jsonrpc");
  });

  it("preserves malformed settings including empty data instead of overwriting them", () => {
    const storage = new MemoryStorage();
    storage.setItem("acgn-hub.settings.v1", "");
    vi.stubGlobal("localStorage", storage);
    expect(() => loadSettings()).toThrow("原始数据已保留");
    expect(storage.getItem("acgn-hub.settings.v1")).toBe("");
  });
});
