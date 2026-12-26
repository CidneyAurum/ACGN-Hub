<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { loadMediaImage } from "@/infrastructure/media/image-loader";

const props = defineProps<{ title: string; src?: string }>();
const image = ref("");
const color = computed(() => {
  const palette = ["#8070b2", "#487987", "#af6e80", "#56669f", "#a76b47", "#677c5e"];
  let seed = 0;
  for (const char of props.title) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  return palette[seed % palette.length];
});
watch(() => props.src, async (url, _, cleanup) => {
  image.value = "";
  if (!url || !/^https?:\/\//i.test(url)) return;
  let active = true;
  cleanup(() => { active = false; });
  try {
    const loaded = await loadMediaImage(url);
    if (active) image.value = loaded;
  } catch { /* The illustrated spine remains usable offline. */ }
}, { immediate: true });
</script>
<template>
  <span class="comic-cover" aria-hidden="true" :style="{ backgroundColor: color }">
    <svg viewBox="0 0 60 82" fill="none">
      <path d="M5 0v82" stroke="#fff" opacity=".35" />
      <circle cx="43" cy="20" r="10" fill="#fff8da" opacity=".9" />
      <path d="M7 55l14-22 5 6 8-13 26 34v22H7z" fill="#fff" opacity=".32" />
      <path d="M7 61q17-1 30-13t23-10v44H7" fill="#202036" opacity=".25" />
      <path d="M7 69q13-9 29-7t24-8v28H7" fill="#fffcf1" opacity=".24" />
      <path d="M13 18h6m-3-3v6m10-9h3m-1.5-1.5v3" stroke="#fff" />
    </svg>
    <img v-if="image" :src="image" loading="lazy" alt="" referrerpolicy="no-referrer" @error="image = ''" />
  </span>
</template>
<style scoped>
.comic-cover { width:55px; aspect-ratio:60/82; flex:none; position:relative; overflow:hidden; display:block; border-radius:4px 7px 7px 4px; box-shadow:0 3px 7px #34264a20 }
.comic-cover svg,.comic-cover img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover }
.comic-cover::after { content:""; position:absolute; inset:0; background:linear-gradient(90deg,#0d09232b,transparent 6%,#fff2 8%,transparent 11%); border-radius:inherit; border:1px solid #20153515 }
</style>
