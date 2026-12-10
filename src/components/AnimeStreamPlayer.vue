<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type Hls from "hls.js";
import type { AnimeOnlineSource } from "@/domain/anime-online";
import { openOnlineStream, type OnlineStream } from "@/infrastructure/video/online-stream-service";
import MediaPoster from "./MediaPoster.vue";

const props = defineProps<{
  source?: AnimeOnlineSource;
  cover?: string;
  title: string;
  resume: number;
  rate: number;
  autoplay?: boolean;
}>();
const emit = defineEmits<{
  progress: [sourceId: string, seconds: number, duration: number, playing: boolean];
}>();

const video = ref<HTMLVideoElement>();
const opened = shallowRef<{ source: AnimeOnlineSource; stream: OnlineStream }>();
const loading = ref(false);
const buffering = ref(false);
const error = ref("");
const attempt = ref(0);
let loadId = 0;
let hls: Hls | undefined;
let startAttempted = false;

function release(): void {
  loadId++;
  hls?.destroy();
  hls = undefined;
  opened.value?.stream.close();
  opened.value = undefined;
  buffering.value = false;
  startAttempted = false;
}

function failure(cause: unknown): string {
  if (typeof cause === "string" && cause.length <= 240) return cause;
  if (cause instanceof Error && cause.message.length <= 240) return cause.message;
  return "此线路暂时无法播放。";
}

async function attachHls(stream: OnlineStream, request: number): Promise<void> {
  await nextTick();
  const element = video.value;
  if (!element || request !== loadId) return;
  const { default: HlsPlayer } = await import("hls.js");
  if (request !== loadId || video.value !== element) return;
  if (!HlsPlayer.isSupported()) {
    if (!element.canPlayType("application/vnd.apple.mpegurl")) throw new Error("当前 WebView 无法解码 HLS，请改选 MP4 或 WebM 线路。");
    element.src = stream.url;
    return;
  }
  const client = new HlsPlayer({ enableWorker: false, lowLatencyMode: false, maxBufferLength: 25 });
  hls = client;
  client.on(HlsPlayer.Events.MEDIA_ATTACHED, () => {
    if (loadId === request) client.loadSource(stream.url);
  });
  client.on(HlsPlayer.Events.ERROR, (_event, data) => {
    if (loadId === request && data.fatal) {
      error.value = "HLS 线路连接或解码失败。";
      client.stopLoad();
    }
  });
  client.attachMedia(element);
}

async function load(): Promise<void> {
  release();
  error.value = "";
  const source = props.source;
  const request = loadId;
  loading.value = Boolean(source);
  if (!source) return;
  try {
    const stream = await openOnlineStream(source);
    if (loadId !== request) { stream.close(); return; }
    buffering.value = true;
    opened.value = { source, stream };
    if (source.kind === "hls") await attachHls(stream, request);
  } catch (cause) {
    if (loadId === request) error.value = failure(cause);
  } finally {
    if (loadId === request) loading.value = false;
  }
}

function currentVideo(event: Event): HTMLVideoElement | undefined {
  return event.currentTarget === video.value && opened.value?.source.id === props.source?.id
    ? video.value
    : undefined;
}

function metadata(event: Event): void {
  const element = currentVideo(event);
  if (!element) return;
  element.playbackRate = props.rate;
  if (props.resume > 1 && Number.isFinite(element.duration) && props.resume < element.duration - 2) {
    element.currentTime = props.resume;
  }
}

function progress(event: Event): void {
  const element = currentVideo(event);
  const source = opened.value?.source;
  if (!element || !source || !Number.isFinite(element.currentTime)) return;
  emit("progress", source.id, element.currentTime, element.duration,
    (!element.paused || event.type === "ended") && !element.seeking);
}

function ready(event: Event): void {
  const element = currentVideo(event);
  if (!element) return;
  buffering.value = false;
  if (props.autoplay && !startAttempted) {
    startAttempted = true;
    if (element.paused) void element.play().catch(() => undefined);
  }
}

function waitForFrame(event: Event): void {
  const element = currentVideo(event);
  if (element && !element.paused) buffering.value = true;
}

function pause(event: Event): void {
  const element = currentVideo(event);
  if (element && element.readyState >= 2) buffering.value = false;
  progress(event);
}

function mediaError(event: Event): void {
  if (currentVideo(event)) error.value = "视频连接或解码失败。";
}

watch(() => props.rate, (rate) => { if (video.value) video.value.playbackRate = rate; });
watch([() => props.source?.id, () => props.source?.playbackUrl, attempt], () => void load(), { immediate: true });
onBeforeUnmount(release);
</script>

<template>
  <section class="stream-stage" aria-label="在线播放器" :aria-busy="!error && (loading || buffering)">
    <template v-if="opened && !error">
      <iframe v-if="opened.source.kind === 'embed'" :key="opened.source.id" :src="opened.stream.url" :title="title + ' · B 站播放器'"
        allow="autoplay; fullscreen; picture-in-picture" allowfullscreen
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
        referrerpolicy="strict-origin-when-cross-origin" @load="buffering = false" />
      <video v-else :key="opened.stream.url + ':' + attempt" ref="video"
        :src="opened.source.kind === 'direct' ? opened.stream.url : undefined"
        :aria-label="title" :autoplay="autoplay" controls playsinline preload="metadata"
        @loadedmetadata="metadata" @canplay="ready" @playing="ready" @waiting="waitForFrame"
        @timeupdate="progress" @pause="pause" @seeked="progress"
        @ended="progress" @error="mediaError">当前环境不支持内置视频播放。</video>
      <div v-if="buffering" class="stream-buffering" role="status">{{ opened.source.kind === 'embed' ? '正在打开 B 站播放器…' : '正在缓冲…' }}</div>
    </template>
    <div v-else class="stream-placeholder">
      <div v-if="cover" class="stream-backdrop" aria-hidden="true"><MediaPoster :src="cover" alt="" /></div>
      <div class="stream-shade" aria-hidden="true"></div>
      <div v-if="error" class="stream-overlay" role="alert">
        <strong>{{ error }}</strong>
        <div class="stream-error-actions">
          <button type="button" @click="attempt++">重试线路</button>
          <slot name="failure-actions" />
        </div>
      </div>
      <div v-else-if="loading" class="stream-overlay" role="status">正在连接播放线路…</div>
      <div v-else class="stream-overlay"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.stream-stage {
  position: relative;
  isolation: isolate;
  display: grid;
  width: 100%;
  min-height: 185px;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface-raised);
  color: var(--text-strong);
}
.stream-stage video, .stream-stage iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #080c12; }
.stream-placeholder { position: relative; display: grid; place-items: center; min-height: 185px; width: 100%; }
.stream-backdrop, .stream-shade { position: absolute; inset: -2px; pointer-events: none; }
.stream-backdrop { overflow: hidden; opacity: .48; filter: blur(15px); transform: scale(1.08); }
.stream-backdrop :deep(.media-poster) { height: 100%; aspect-ratio: auto; }
.stream-shade { background: linear-gradient(120deg, rgba(var(--surface-rgb), .93), rgba(var(--surface-rgb), .80) 60%, rgba(var(--surface-rgb), .94)); }
.stream-overlay { z-index: 1; display: grid; justify-items: center; gap: 12px; padding: 18px; text-align: center; }
.stream-overlay strong { font-size: 15px; overflow-wrap: anywhere; }
.stream-error-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 7px; }
.stream-overlay button, .stream-error-actions :slotted(button) { min-height: 40px; padding: 6px 13px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--surface); color: var(--text-strong); }
.stream-buffering { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; font-size: 13px; text-shadow: 0 1px 4px #000; background: #080c1229; pointer-events: none; }
</style>
