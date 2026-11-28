import { afterEach, describe, expect, it, vi } from "vitest";
import { Aria2Client, FetchAria2Transport, createAria2Client, type Aria2RpcTransport } from "@/infrastructure/aria2/aria2-client";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function createTransport(result: unknown): Aria2RpcTransport {
  return { request: vi.fn().mockResolvedValue(result) };
}

describe("Aria2Client", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("adds a HTTP URI with a directory option", async () => {
    const transport = createTransport("0123456789abcdef");
    const client = new Aria2Client(transport, "http://127.0.0.1:6800/jsonrpc", "secret");
    await expect(client.add({ protocol: "http", url: "https://example.com/a.zip" }, { directory: "D:\\Incoming" })).resolves.toBe("0123456789abcdef");
    expect(transport.request).toHaveBeenCalledWith({
      endpoint: "http://127.0.0.1:6800/jsonrpc",
      secret: "secret",
      method: "aria2.addUri",
      params: [["https://example.com/a.zip"], expect.objectContaining({ dir: "D:\\Incoming", "check-certificate": "true", "user-agent": "ACGN-Hub/0.2", "max-tries": "5", "allow-overwrite": "false" })],
    });
  });

  it("applies the output filename to single-file HTTP downloads", async () => {
    const transport = createTransport("0123456789abcdef");
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await client.add({ protocol: "http", url: "https://example.com/book.epub" }, { directory: "D:\\Library", filename: "书名.epub" });
    const request = vi.mocked(transport.request).mock.calls[0][0];
    const options = request.params[1] as Record<string, string>;
    expect(options.out).toBe("书名.epub");
    // BitTorrent-specific options must stay gone together with the feature.
    expect(Object.keys(options).filter((key) => key.startsWith("bt-"))).toEqual([]);
    expect(options["enable-dht"]).toBeUndefined();
  });

  it("sets bounded per-file HTTP connections and smaller range granularity without changing BT jobs", async () => {
    const transport = createTransport("0123456789abcdef");
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    for (const connections of [undefined, 1, 2, 4, 8]) {
      await client.add({ protocol: "http", url: "https://example.com/large.zip" }, { directory: "D:\\Incoming", httpConnectionsPerServer: connections });
      const options = vi.mocked(transport.request).mock.calls.at(-1)![0].params[1];
      expect(options).toMatchObject({ split: String(connections ?? 8), "max-connection-per-server": String(connections ?? 8),
        "min-split-size": "8388608", "allow-overwrite": "false", "check-certificate": "true" });
    }
    await client.add({ protocol: "magnet", url: "magnet:?xt=urn:btih:" + "a".repeat(40) }, { directory: "D:\\Incoming", httpConnectionsPerServer: 4 });
    const options = vi.mocked(transport.request).mock.calls.at(-1)![0].params[1] as Record<string, string>;
    expect(options.split).toBeUndefined(); expect(options["min-split-size"]).toBeUndefined();
  });

  it.each([0, 9, 1.5, Number.NaN, Infinity])("rejects an invalid HTTP connection count %s before submitting a task", async (connections) => {
    const transport = createTransport("0123456789abcdef");
    await expect(new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc").add({ protocol: "http", url: "https://example.com/game.zip" },
      { directory: "D:\\Incoming", httpConnectionsPerServer: connections })).rejects.toThrow("连接数");
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("uses system DNS for new managed HTTP files without disabling IPv6 or changing external and BT jobs", async () => {
    const transport = createTransport("0123456789abcdef");
    for (const managed of [true, false]) {
      const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc", "secret", managed);
      for (const target of [
        { protocol: "http" as const, url: "https://example.com/archive.zip" },
        { protocol: "torrent" as const, url: "https://example.com/archive.torrent" },
        { protocol: "magnet" as const, url: "magnet:?xt=urn:btih:" + "a".repeat(40) },
      ]) {
        await client.add(target, { directory: "D:\\Incoming" });
        const options = vi.mocked(transport.request).mock.calls.at(-1)![0].params[1] as Record<string, string>;
        expect(options["async-dns"]).toBe(managed && target.protocol === "http" ? "false" : undefined);
        expect(options["disable-ipv6"]).toBeUndefined();
        expect(options["check-certificate"]).toBe("true");
      }
    }
  });

  it("reserves a cryptographic GID only for authenticated managed HTTPS file downloads", () => {
    const target = { protocol: "http" as const, url: "https://cdn.example.test/file.epub?signature=fixture" };
    const endpoint = "http://127.0.0.1:16800/jsonrpc";
    const transport = createTransport("OK");
    const client = new Aria2Client(transport, endpoint, "secret", true);
    const random = vi.fn((bytes: Uint8Array) => {
      expect(bytes.length).toBe(8);
      bytes.set([0x00, 0xab, 0x34, 0x08, 0x09, 0x00, 0xfa, 0xbc]);
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues: random });
    for (const candidate of [
      new Aria2Client(transport, endpoint, "secret"),
      new Aria2Client(transport, endpoint, undefined, true),
      new Aria2Client(transport, "http://localhost:16800/jsonrpc", "secret", true),
    ]) expect(candidate.reserveTaskId(target)).toBeUndefined();
    for (const url of ["http://cdn.example.test/file.epub", "https://user:pass@cdn.example.test/file.epub",
      "https://cdn.example.test/a.epub#fragment", "https://cdn.example.test/a%2eToRrEnT", "https://cdn.example.test/a.meta4"]) {
      expect(client.reserveTaskId({ protocol: "http", url })).toBeUndefined();
    }
    expect(client.reserveTaskId({ ...target, protocol: "torrent" })).toBeUndefined();
    expect(client.reserveTaskId(target)).toBe("00ab34080900fabc");
    expect(random).toHaveBeenCalledOnce();
    random.mockImplementation((bytes) => bytes);
    expect(client.reserveTaskId(target)).toBeUndefined();
    vi.stubGlobal("crypto", undefined);
    expect(client.reserveTaskId(target)).toBeUndefined();
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("submits the preselected GID and verifies the exact acknowledgement", async () => {
    const gid = "0056c8dc83450fc7";
    const transport = createTransport(gid);
    const target = { protocol: "http" as const, url: "https://cdn.example.test/book.epub" };
    const options = { directory: "D:\\Incoming", filename: "书名.epub", engineTaskId: gid };
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc", "secret", true);
    await expect(client.add(target, options)).resolves.toBe(gid);
    expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({ method: "aria2.addUri", managed: true,
      params: [[target.url], expect.objectContaining({ gid, out: "书名.epub", "check-certificate": "true",
        "follow-torrent": "false", "follow-metalink": "false", "auto-file-renaming": "false", "allow-overwrite": "false" })] }));
    vi.mocked(transport.request).mockResolvedValueOnce("0123456789abcdef");
    await expect(client.add(target, options)).rejects.toThrow("预留编号不一致");

    vi.mocked(transport.request).mockClear();
    await expect(client.add(target, { ...options, filename: undefined })).rejects.toThrow("固定文件名");
    await expect(client.add(target, { ...options, engineTaskId: "0000000000000000" })).rejects.toThrow("预留任务编号");
    await expect(client.add({ protocol: "torrent", url: "https://example.com/file.torrent" }, options)).rejects.toThrow("预留任务编号");
    await expect(new Aria2Client(transport, "http://127.0.0.1:6800/jsonrpc", "secret", true).add(target, options)).rejects.toThrow("内置 aria2");
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("reads a queued reserved HTTPS file directly and rejects another handle or a derived download", async () => {
    const gid = "0056c8dc83450fc7";
    const path = "D:/Incoming/book.epub";
    const waiting = { gid, status: "waiting", files: [{ path, selected: "true" }] };
    const transport = createTransport(waiting);
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc", "secret", true);
    await expect(client.inspectReservedTask(gid)).resolves.toMatchObject({ engineTaskId: gid, state: "downloading", stage: "queued_engine", files: [path] });
    expect(transport.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "aria2.tellStatus",
      params: [gid, expect.arrayContaining(["gid", "files", "followedBy", "following", "belongsTo", "bittorrent", "infoHash"])] }));

    const unrelated = "0123456789abcdef";
    const variants = [{ gid: unrelated }, { gid: undefined }, { followedBy: [unrelated] }, { following: unrelated }, { belongsTo: unrelated },
      { bittorrent: { mode: "single" } }, { infoHash: "0".repeat(40) }, { files: [] }, { files: [{ path, selected: "false" }] }, { files: [{ path }, { path: "other" }] }];
    for (const fields of variants) {
      vi.mocked(transport.request).mockResolvedValueOnce({ ...waiting, ...fields });
      await expect(client.inspectReservedTask(gid)).rejects.toThrow("身份不匹配");
    }
    expect(transport.request).toHaveBeenCalledTimes(1 + variants.length);
  });

  it("distinguishes only the exact reserved GID error from ambiguous or unauthorized responses", async () => {
    const gid = "0056c8dc83450fc7";
    const transport = createTransport("OK");
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc", "secret", true);
    const missing = `GID ${gid} is not found`;
    vi.mocked(transport.request).mockRejectedValueOnce(missing);
    await expect(client.inspectReservedTask(gid)).resolves.toBeUndefined();
    for (const message of ["Unauthorized", "GID 0123456789abcdef is not found", `${missing}.`, "No URI to download."]) {
      vi.mocked(transport.request).mockRejectedValueOnce(new Error(message));
      await expect(client.inspectReservedTask(gid)).rejects.toThrow(message);
    }
  });

  it("maps aria2 status values", async () => {
    const transport = createTransport({
      status: "active",
      totalLength: "1000",
      completedLength: "250",
      downloadSpeed: "50",
      files: [{ path: "D:\\Incoming\\a.zip" }],
    });
    const client = new Aria2Client(transport, "http://127.0.0.1:6800/jsonrpc");
    await expect(client.status("gid-1")).resolves.toEqual({
      state: "downloading",
      stage: "downloading",
      totalBytes: 1000,
      completedBytes: 250,
      speedBytesPerSecond: 50,
      files: ["D:\\Incoming\\a.zip"],
    });
  });

  it("waits for aria2 completion even when received bytes have reached the total", async () => {
    const transport = createTransport({
      status: "active",
      totalLength: "1000",
      completedLength: "1000",
      downloadSpeed: "0",
      files: [{ path: "D:\\Incoming\\a.zip" }],
    });
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("gid-1").then((status) => status.state)).resolves.toBe("downloading");
  });

  it("turns a missing engine GID into a recoverable migration status", async () => {
    const transport: Aria2RpcTransport = { request: vi.fn().mockRejectedValue(new Error("GID 42 not found")) };
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");

    await expect(client.status("42")).resolves.toMatchObject({
      state: "failed",
      errorCode: "ENGINE_TASK_NOT_FOUND",
      files: [],
    });
  });

  it("accepts magnet and torrent targets using the embedded BitTorrent engine", async () => {
    const transport = createTransport("0123456789abcdef");
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await expect(client.add(
      { protocol: "magnet", url: "magnet:?xt=urn:btih:" + "a".repeat(40) },
      { directory: "D:\\Incoming" },
    )).resolves.toBe("0123456789abcdef");
    await expect(client.add(
      { protocol: "torrent", url: "https://example.com/a.torrent" },
      { directory: "D:\\Incoming" },
    )).resolves.toBe("0123456789abcdef");
    expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({ params: expect.arrayContaining([expect.objectContaining({ "seed-time": "0", "follow-torrent": "mem", "bt-stop-timeout": "0", "max-download-limit": "0" })]) }));
  });

  it("follows a torrent metadata GID and returns the real content task handle", async () => {
    const transport: Aria2RpcTransport = { request: vi.fn().mockResolvedValueOnce({ status: "complete", totalLength: "500", completedLength: "500", followedBy: ["fedcba9876543210"] }).mockResolvedValueOnce({ status: "active", totalLength: "1000000", completedLength: "20000", files: [{ path: "D:\\Incoming\\episode.mkv" }] }) };
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("0123456789abcdef")).resolves.toMatchObject({ state: "downloading", engineTaskId: "fedcba9876543210", totalBytes: 1000000, files: ["D:\\Incoming\\episode.mkv"] });
  });

  it("surfaces aria2 error messages on failures", async () => {
    const transport = createTransport({
      status: "error",
      errorCode: "1",
      errorMessage: "URI 不可用",
      totalLength: "100",
      completedLength: "0",
      downloadSpeed: "0",
      files: [],
    });
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("gid-err")).resolves.toMatchObject({ state: "failed", error: "URI 不可用", errorCode: "1" });
  });

  it("keeps HTTP failure context while withholding credentials from download errors", async () => {
    const signed = "https://name:password@cdn.example.test/file.zip?X-Amz-Signature=fixture&token=private";
    const raw = "HTTP 403 for '" + signed + "' from https://cdn.example.test/help";
    const error = "HTTP 403 for 'https://cdn.example.test/file.zip' from https://cdn.example.test/help";
    const endpoint = "http://127.0.0.1:6800/jsonrpc";
    const client = new Aria2Client(createTransport({ status: "error", errorCode: "22", errorMessage: raw }), endpoint);
    await expect(client.status("0123456789abcdef")).resolves.toMatchObject({ state: "failed", errorCode: "22", error });

    for (const cause of [new Error(raw), raw]) {
      const transport: Aria2RpcTransport = { request: vi.fn().mockRejectedValue(cause) };
      const rejected = new Aria2Client(transport, endpoint);
      await expect(rejected.status("0123456789abcdef")).rejects.toThrow(error);
    }
  });

  it("recognizes a missing GID inside an HTTP 400 JSON-RPC response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: 1, message: "GID 0123456789abcdef is not found" } }), { status: 400 })));
    const client = new Aria2Client(new FetchAria2Transport(), "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("0123456789abcdef")).resolves.toMatchObject({ errorCode: "ENGINE_TASK_NOT_FOUND" });
  });

  it("keeps authentication errors distinct from missing download tasks", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 1, message: "Unauthorized" } }), { status: 400 })));
    const client = new Aria2Client(new FetchAria2Transport(), "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("0123456789abcdef")).rejects.toThrow("Unauthorized");
  });

  it("distinguishes torrent transfer, magnet metadata, waiting, peer discovery and verification", async () => {
    const cases = [
      { protocol: "torrent", response: { status: "active", totalLength: "500", completedLength: "250", files: [{ path: "D:\\Incoming\\episode.torrent" }] }, stage: "fetching_torrent" },
      { protocol: "magnet", response: { status: "active", totalLength: "0", completedLength: "0", infoHash: "a".repeat(40), connections: "2", bittorrent: {} }, stage: "fetching_metadata" },
      { protocol: "torrent", response: { status: "active", totalLength: "1000", completedLength: "0", downloadSpeed: "0", connections: "0", numSeeders: "0", bittorrent: { info: { name: "episode.mkv" } } }, stage: "connecting" },
      { protocol: "magnet", response: { status: "waiting", totalLength: "0" }, stage: "queued_engine" },
      { protocol: "torrent", response: { status: "active", totalLength: "1000", completedLength: "1000", verifiedLength: "250", verifyIntegrityPending: true, bittorrent: { info: { name: "episode.mkv" } } }, stage: "checking" },
      { protocol: "torrent", response: { status: "active", totalLength: "1000", completedLength: "500", downloadSpeed: "100", bittorrent: { info: { name: "episode.mkv" } } }, stage: "downloading" },
      { protocol: "torrent", response: { status: "complete", totalLength: "1000", completedLength: "1000", bittorrent: { info: { name: "episode.mkv" } } }, stage: "completed" },
    ] as const;
    for (const entry of cases) {
      const client = new Aria2Client(createTransport(entry.response), "http://127.0.0.1:16800/jsonrpc");
      await expect(client.status("0123456789abcdef", { protocol: entry.protocol })).resolves.toMatchObject({ stage: entry.stage });
    }
  });

  it("does not report an already-fetched torrent metadata file as a finished episode while the child is pending", async () => {
    const client = new Aria2Client(createTransport({ status: "complete", totalLength: "500", completedLength: "500", files: [{ path: "D:\\Incoming\\episode.torrent" }] }), "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("0123456789abcdef", { protocol: "torrent" })).resolves.toMatchObject({ state: "downloading", stage: "fetching_torrent" });
  });

  it("validates and exposes connected peers, seeders, hash and checked bytes without fabricating an empty swarm", async () => {
    const transport = createTransport({ status: "active", totalLength: "1000", completedLength: "500", connections: "3", numSeeders: "1", infoHash: "AB".repeat(20), verifiedLength: "100", verifyIntegrityPending: "true", bittorrent: { info: { name: "episode.mkv" }, mode: "single" } });
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await expect(client.status("0123456789abcdef", { protocol: "torrent" })).resolves.toMatchObject({ connections: 3, peers: 3, seeders: 1, infoHash: "ab".repeat(20), verifiedBytes: 100, verifyIntegrityPending: true, stage: "checking" });
    const keys = vi.mocked(transport.request).mock.calls[0][0].params[1];
    expect(keys).toEqual(expect.arrayContaining(["connections", "numSeeders", "bittorrent", "infoHash", "verifiedLength", "verifyIntegrityPending"]));
    const unknown = await new Aria2Client(createTransport({ status: "active" }), "http://127.0.0.1:16800/jsonrpc").status("0123456789abcdef", { protocol: "magnet" });
    expect(unknown.peers).toBeUndefined();
    expect(unknown.seeders).toBeUndefined();
  });

  it("rejects malformed diagnostic fields instead of coercing or persisting untrusted counts", async () => {
    for (const invalid of [{ connections: "-1" }, { numSeeders: "NaN" }, { infoHash: "" }, { verifiedLength: "9007199254740992" }, { verifyIntegrityPending: "yes" }, { bittorrent: { info: { name: 123 } } }]) {
      const client = new Aria2Client(createTransport({ status: "active", ...invalid }), "http://127.0.0.1:16800/jsonrpc");
      await expect(client.status("0123456789abcdef", { protocol: "torrent" })).rejects.toThrow("无效的下载状态");
    }
  });

  it("reads the current followedBy chain before pause, resume or cancel instead of controlling a completed parent", async () => {
    const parent = "0123456789abcdef";
    const child = "fedcba9876543210";
    for (const action of ["pause", "resume", "cancel"] as const) {
      const transport: Aria2RpcTransport = { request: vi.fn(async (request) => {
        if (request.method !== "aria2.tellStatus") return "OK";
        return request.params[0] === parent ? { status: "complete", followedBy: [child] }
          : { status: action === "resume" ? "paused" : "active", files: [{ path: "D:\\Incoming\\episode.mkv" }] };
      }) };
      const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
      await client[action](parent);
      const mutation = action === "cancel" ? "aria2.forceRemove" : action === "resume" ? "aria2.unpause" : "aria2.pause";
      expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({ method: mutation, params: [child] }));
      expect(transport.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: mutation, params: [parent] }));
    }
  });

  it("cancels only children derived from this GID and never selects unrelated downloads by directory", async () => {
    const parent = "0123456789abcdef";
    const children = ["1111111111111111", "2222222222222222"];
    const transport: Aria2RpcTransport = { request: vi.fn(async (request) => {
      if (request.method !== "aria2.tellStatus") return "OK";
      return request.params[0] === parent ? { status: "complete", followedBy: children }
        : { status: "active", files: [{ path: "D:\\Incoming\\shared-folder\\file.mkv" }] };
    }) };
    await new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc").cancel(parent);
    expect(vi.mocked(transport.request).mock.calls.filter(([request]) => request.method === "aria2.forceRemove").map(([request]) => request.params[0])).toEqual(children);
    expect(vi.mocked(transport.request).mock.calls.every(([request]) => ["aria2.tellStatus", "aria2.forceRemove"].includes(request.method))).toBe(true);
    const cycle = new Aria2Client(createTransport({ status: "complete", followedBy: [parent] }), "http://127.0.0.1:16800/jsonrpc");
    await expect(cycle.cancel(parent)).rejects.toThrow("派生任务链异常");
  });

  it("applies changed concurrency and an explicit zero speed limit to current content handles without touching global bandwidth", async () => {
    const parent = "0123456789abcdef";
    const child = "fedcba9876543210";
    const transport: Aria2RpcTransport = { request: vi.fn(async (request) => {
      if (request.method !== "aria2.tellStatus") return "OK";
      return request.params[0] === parent ? { status: "complete", followedBy: [child] } : { status: "paused", bittorrent: { info: { name: "episode.mkv" } } };
    }) };
    const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
    await client.applySettings({ maxConcurrentDownloads: 7, speedLimitBytesPerSecond: 0 }, [parent]);
    expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({ method: "aria2.changeGlobalOption", params: [{ "max-concurrent-downloads": "7" }] }));
    expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({ method: "aria2.changeOption", params: [child, { "max-download-limit": "0", "bt-stop-timeout": "0" }] }));
    expect(JSON.stringify(vi.mocked(transport.request).mock.calls)).not.toContain("max-overall-download-limit");
  });

  it("rechecks only the specific metadata changeOption race and still reports failures for a genuinely active task", async () => {
    const parent = "0123456789abcdef";
    const child = "fedcba9876543210";
    for (const outcome of ["child", "terminal", "active"] as const) {
      let parentReads = 0;
      const transport: Aria2RpcTransport = { request: vi.fn(async (request) => {
        if (request.method === "aria2.tellStatus") {
          if (request.params[0] === child) return { status: "active" };
          parentReads++;
          if (parentReads === 1 || outcome === "active") return { status: "active" };
          return { status: "complete", ...(outcome === "child" ? { followedBy: [child] } : {}) };
        }
        if (request.method === "aria2.changeOption" && request.params[0] === parent) throw new Error(`Cannot change option for GID#${parent}`);
        return "OK";
      }) };
      const client = new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc");
      const applying = client.applySettings({ maxConcurrentDownloads: 3, speedLimitBytesPerSecond: 0 }, [parent]);
      if (outcome === "active") await expect(applying).rejects.toThrow("Cannot change option");
      else await expect(applying).resolves.toBeUndefined();
      expect(parentReads).toBe(2);
      const changed = vi.mocked(transport.request).mock.calls.filter(([request]) => request.method === "aria2.changeOption").map(([request]) => request.params[0]);
      expect(changed).toEqual(outcome === "child" ? [parent, child] : [parent]);
    }
  });

  it("marks only the exact internal authenticated endpoint for native managed recovery", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    invoke.mockReset().mockResolvedValue({ version: "1.37.0" });
    await createAria2Client("http://127.0.0.1:16800/jsonrpc", "local-secret").probe();
    expect(invoke).toHaveBeenLastCalledWith("aria2_rpc", expect.objectContaining({ managed: true, endpoint: "http://127.0.0.1:16800/jsonrpc" }));
    await createAria2Client("http://127.0.0.1:6800/jsonrpc", "external-secret").probe();
    expect(invoke.mock.calls.at(-1)?.[1]).not.toHaveProperty("managed");
    await createAria2Client("http://127.0.0.1:16800/jsonrpc").probe();
    expect(invoke.mock.calls.at(-1)?.[1]).not.toHaveProperty("managed");
  });

  it("explains an empty aria2 error message while retaining the original code without claiming a timeout", async () => {
    const client = new Aria2Client(createTransport({ status: "error", errorCode: "7", errorMessage: "", totalLength: "416074928", completedLength: "0", connections: "0", numSeeders: "0" }), "http://127.0.0.1:16800/jsonrpc");
    const result = await client.status("0123456789abcdef", { protocol: "torrent" });
    expect(result).toMatchObject({ state: "failed", errorCode: "7", completedBytes: 0, peers: 0, seeders: 0 });
    expect(result.error).toContain("下载未完成");
    expect(result.error).not.toMatch(/timeout|超时/i);
  });
});
