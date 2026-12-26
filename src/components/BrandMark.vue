<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 36 });
</script>

<template>
  <svg class="brand-mark" viewBox="0 0 32 32" :width="size" :height="size" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="m10 3 5 5h2l5-5" />
    <rect x="2" y="8" width="28" height="21" rx="5" />
    <path d="M10 17h.1m11.8 0h.1m-9.5 4a5.3 5.3 0 0 0 7 0" />
  </svg>
</template>

<style scoped>
.brand-mark { flex: none; display: block; color: var(--accent); }
</style>
