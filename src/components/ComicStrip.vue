<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, watch } from "vue";
import { restoreStripTop, stripLayout, stripWindow, type StripLayout } from "@/domain/comic-strip";
import { useComicRequests } from "@/application/comic-requests";
import { comicError } from "@/infrastructure/manga/comic-catalogue";
import type { ComicWork } from "@/domain/comic-reader";
import type { MangaReaderChapter } from "@/domain/manga";
import type { PageImage } from "@/infrastructure/manga/comic-pages";

const props = defineProps<{
  work: ComicWork; chapter: MangaReaderChapter; label: string;
  start: number; initial: PageImage; filter: string; paused: boolean; hasNext: boolean;
}>();
const emit = defineEmits<{
  view: [page: number, image?: PageImage]; retry: [page: number]; next: [];
}>();
const requests = useComicRequests();
const strip = ref<HTMLElement>();
const layout = shallowRef<StripLayout>();
const visible = shallowRef<number[]>([]);
const active = ref(props.start);
const pictures = shallowReactive(new Map<number, PageImage>());
const failures = shallowReactive(new Map<number, string>());
const ratios = new Map<number, number>();
const pending = new Map<number, AbortController>();
const count = props.chapter.pageCount;
// The reader retains the last successfully viewed image for switching to single-page mode.
let retained = props.start;
pictures.set(retained, props.initial);
ratios.set(retained, props.initial.height / props.initial.width);

let stage: HTMLElement | undefined;
let observer: ResizeObserver | undefined;
let frame = 0;
let pendingTop: number | undefined;

function measure() {
  if (!stage || !stage.clientWidth) return;
  const before = layout.value;
  const after = stripLayout(count, Math.min(960, stage.clientWidth), stage.clientHeight, ratios);
  const top = before ? restoreStripTop(before, after, pendingTop ?? stage.scrollTop) : after.tops[retained];
  layout.value = after;
  pendingTop = top;
  void nextTick(() => {
    if (!stage || layout.value !== after) return;
    stage.scrollTop = pendingTop ?? top;
    pendingTop = undefined;
    update();
  });
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
}

function update() {
  if (!stage || !layout.value || props.paused || pendingTop !== undefined) return;
  const { current, pages } = stripWindow(layout.value, stage.scrollTop);
  const picture = pictures.get(current);
  if (current !== active.value || (picture && retained !== current)) {
    active.value = current;
    if (picture) retained = current;
    emit("view", current, picture);
  }
  for (const [number, job] of pending) {
    if (!pages.includes(number)) { job.abort(); pending.delete(number); }
  }
  for (const [number, loaded] of pictures) {
    if (number !== retained && !pages.includes(number)) { loaded.release(); pictures.delete(number); }
  }
  for (const number of pages) {
    if (pending.size >= 2) break;
    if (!pictures.has(number) && !pending.has(number) && !failures.has(number)) void load(number);
  }
  const ordered = pages.sort((a, b) => a - b);
  if (ordered.length !== visible.value.length || ordered.some((n, i) => n !== visible.value[i])) visible.value = ordered;
}

async function load(number: number) {
  const job = new AbortController();
  pending.set(number, job);
  try {
    const image = await requests.image(props.work, props.chapter, number, job.signal);
    if (job.signal.aborted || !stage) { image.release(); return; }
    pictures.set(number, image);
    const ratio = image.height / image.width;
    if (ratios.get(number) !== ratio) {
      ratios.set(number, ratio);
      measure();
    }
  } catch (cause) {
    if (!job.signal.aborted) failures.set(number, comicError(cause));
  } finally {
    if (pending.get(number) === job) {
      pending.delete(number);
      schedule();
    }
  }
}

function goTo(number: number) {
  if (!stage || !layout.value || number < 1 || number > count) return;
  if (pendingTop !== undefined) pendingTop = layout.value.tops[number];
  stage.scrollTop = layout.value.tops[number];
  update();
}
defineExpose({ goTo });
watch(() => props.paused, (paused) => { if (!paused) schedule(); });
onMounted(() => {
  stage = strip.value!.parentElement!;
  stage.addEventListener("scroll", schedule, { passive: true });
  observer = new ResizeObserver(() => {
    if (stage && (layout.value?.width !== Math.min(960, stage.clientWidth) || layout.value.viewport !== stage.clientHeight)) measure();
  });
  observer.observe(stage);
  measure();
});
onBeforeUnmount(() => {
  stage?.removeEventListener("scroll", schedule);
  stage = undefined;
  observer?.disconnect();
  cancelAnimationFrame(frame);
  for (const job of pending.values()) job.abort();
  pending.clear();
  for (const [number, loaded] of pictures) if (number !== retained) loaded.release();
});
</script>

<template>
  <div ref="strip" class="comic-strip" aria-label="连续漫画页" :style="layout && { height: layout.height + 'px', width: layout.width + 'px' }">
    <template v-if="layout">
      <section v-for="number in visible" :key="number" :data-page="number" :aria-current="active === number ? 'page' : undefined"
        :style="{ top: layout.tops[number] + 'px', height: layout.tops[number + 1] - layout.tops[number] + 'px' }">
        <img v-if="pictures.has(number)" :src="pictures.get(number)!.url" :style="{ filter }"
          :alt="label + ' 第 ' + number + ' 页'" draggable="false" decoding="async" />
        <div v-else-if="failures.has(number)" class="strip-message" role="alert" @click.stop>
          <span>第 {{ number }} 页未加载 · {{ failures.get(number) }}</span>
          <button :disabled="paused" @click="emit('retry', number)">重试这一页</button>
        </div>
        <div v-else class="strip-message">正在读取第 {{ number }} 页…</div>
      </section>
      <div v-if="visible.includes(count)" class="strip-end" :style="{ top: layout.tops[count + 1] + 'px' }" @click.stop>
        <span>本章共 {{ count }} 页</span>
        <button v-if="hasNext" :disabled="paused" @click="emit('next')">接着读下一章 →</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.comic-strip { position:relative; flex:none; overflow-anchor:none; color:#dddce8 }
section { position:absolute; inset-inline:0; background:#252631; overflow:hidden }
img { display:block; width:100%; height:100% }
.strip-message,.strip-end { display:flex; align-items:center; justify-content:center; gap:12px; font-size:14px; line-height:1.55 }
.strip-message { height:100%; flex-direction:column; text-align:center; padding:20px; overflow-wrap:anywhere }
.strip-end { position:absolute; inset-inline:0; height:64px; cursor:default }
</style>
