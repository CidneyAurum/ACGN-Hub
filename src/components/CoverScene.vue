<script setup lang="ts">
import { ref, watch } from "vue";
import MediaPoster from "./MediaPoster.vue";
import { coverColors } from "@/shared/cover-color";

const props = defineProps<{ src?: string; detail?: boolean }>();
const emit = defineEmits<{ colors: [colors: Record<string, string>] }>();
const wide = ref(false);
const layer = ref("");
watch(() => props.src, () => {
  layer.value = "";
  wide.value = false;
  emit("colors", {});
});
function loaded(image: HTMLImageElement): void {
  wide.value = image.naturalWidth > image.naturalHeight * 1.2;
  layer.value = "url(" + JSON.stringify(image.currentSrc) + ")";
  if (props.detail) emit("colors", coverColors(image));
}
</script>

<template>
  <span class="cover-scene" :class="{ wide, detail }" aria-hidden="true">
    <span v-if="layer" class="scene-wash" :style="{ backgroundImage: layer }"></span>
    <MediaPoster :src="src" alt="" loading="eager" decorative :sample="detail" @ready="loaded" />
  </span>
</template>

<style scoped>
.cover-scene {
  position: absolute; inset: 0; overflow: hidden; pointer-events: none; isolation: isolate;
  background: radial-gradient(ellipse at 78% 8%, #665084 0%, #302845 50%, #19172d 100%);
}
.scene-wash {
  position: absolute; inset: -12%; background-size: cover; background-position: center 30%;
  filter: blur(28px) saturate(1.2); opacity: .85;
}
.cover-scene .media-poster {
  position: absolute; inset: 0 0 0 auto; width: 66%; height: 100%; background: transparent;
  mask-image: linear-gradient(90deg, transparent, #000 37%);
}
.cover-scene.wide .media-poster { width: 100%; mask-image: none; }
.cover-scene :deep(img) { object-position: center 28%; }
.cover-scene.wide :deep(img) { object-position: center; }
.cover-scene::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(90deg, #0c0a1cde, #0d0b21a8 33%, #100e2612 72%),
    linear-gradient(0deg, #0e0b2159, transparent 52%);
}
.cover-scene.detail {
  background: var(--bg);
  mask-image: linear-gradient(#000 65%, transparent 100%);
}
.detail::after {
  background: linear-gradient(90deg, rgba(var(--bg-rgb), .96) 2%, rgba(var(--bg-rgb), .85) 39%, rgba(var(--bg-rgb), .52) 62%, transparent 83%),
    linear-gradient(0deg, rgba(var(--bg-rgb), .72), transparent 60%);
}
@media (max-width: 700px) {
  .cover-scene .media-poster { width: 74%; }
  .cover-scene::after { background: linear-gradient(90deg, #0d0b20c9, #100c2587 40%, #110b2400 85%), linear-gradient(0deg, #100b245c, transparent 70%); }
  .cover-scene.detail { mask-image: linear-gradient(#000 46%, transparent 99%); }
  .detail .media-poster { width: 100%; mask-image: none; }
  .detail::after { background: linear-gradient(180deg, rgba(var(--bg-rgb), .85), transparent 27%, transparent 53%, var(--bg)); }
}
</style>
