import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { AnimeOnlineSource } from "@/domain/anime-online";
import { isTauriRuntime } from "@/shared/runtime";

export interface OnlineStream {
  url: string;
  close(): void;
}

export async function openOnlineStream(source: AnimeOnlineSource): Promise<OnlineStream> {
  if (source.kind === "embed" || !isTauriRuntime()) return { url: source.playbackUrl, close() {} };
  const kind = source.kind === "hls" ? "hls" : "file";
  const expectedPath = kind === "hls" ? "index.m3u8" : "video";
  const stream = await invoke<{ sessionId: string; path: string }>("prepare_online_stream", { url: source.playbackUrl, kind });
  if (!stream || typeof stream.sessionId !== "string" || !/^[a-z0-9-]{16,128}$/i.test(stream.sessionId) || stream.path !== expectedPath) {
    throw new Error("桌面端返回的播放会话无效。");
  }
  return {
    url: convertFileSrc(stream.sessionId, "acgn-stream").replace(/\/$/, "") + "/" + expectedPath,
    close() { void invoke("close_online_stream", { sessionId: stream.sessionId }).catch(() => undefined); },
  };
}
