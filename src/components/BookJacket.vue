<script setup lang="ts">
import { computed } from "vue";
import AppIcon from "./AppIcon.vue";
const props = defineProps<{ title: string; manga?: boolean }>();
const palettes = [
  ["#42366c", "#69559e", "#e4ccfa"],
  ["#173955", "#396e86", "#b8dfdf"],
  ["#543744", "#914f5e", "#f1c2a9"],
  ["#1c4449", "#44796a", "#c6deaa"],
];
// A typographic jacket for an entry with no cover. Never guess an illustration
// by title alone, since different editions frequently share a title.
const colors = computed(() => {
  const index = [...props.title].reduce((sum, c) => sum + c.charCodeAt(0), 0) % palettes.length;
  const [base, sky, ink] = palettes[index];
  return { "--jacket": base, "--sky": sky, "--ink": ink };
});
</script>

<template>
  <div class="book-jacket" :class="{ manga }" :style="colors" aria-hidden="true">
    <div class="frame">
      <AppIcon name="manga" :size="19" />
      <span>{{ title }}</span>
      <i></i>
    </div>
  </div>
</template>

<style scoped>
.book-jacket {
  position: relative; height: 100%; width: 100%; isolation: isolate; overflow: hidden; padding: 9% 7% 9% 12%;
  background: linear-gradient(90deg, #0908125c 1%, #ffffff12 4%, #1d132c73 6%, transparent 9%),
    radial-gradient(ellipse at 75% 20%, var(--sky), transparent 83%), var(--jacket);
  color: var(--ink);
}
.book-jacket::before, .book-jacket::after {
  content: ""; position: absolute; z-index: -1; width: 135%; aspect-ratio: 1; bottom: -65%; right: -42%;
  border: 1px solid currentColor; border-radius: 50%; box-shadow: 0 0 0 6px var(--jacket), 0 0 0 7px currentColor; opacity: .43;
}
.book-jacket::after { bottom: -73%; right: 11%; opacity: .6; }
.manga::before, .manga::after { border-radius: 4px; transform: rotate(-18deg); bottom: -60%; }
.frame { display: flex; align-items: center; justify-content: center; height: 100%; flex-direction: column; gap: 11%; border: 1px solid currentColor; }
.frame span {
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; text-align: center; overflow: hidden; padding-inline: 8%;
  font-family: "Songti SC", SimSun, serif; font-size: clamp(15px, 1.5vw, 23px); line-height: 1.4; color: #fff; overflow-wrap: anywhere;
}
.manga .frame span { font-family: inherit; font-weight: 700; }
.frame i { width: 6px; height: 6px; transform: rotate(45deg); background: currentColor; }
</style>
