<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { digestIntervals } from "@/domain/work-update-digest";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { useWorkUpdateCheckStore } from "@/stores/work-update-check";
import { useWorkUpdateDigestStore } from "@/stores/work-update-digest";

const props = defineProps<{ mode: "notice" | "panel" }>();
const route = useRoute();
const scans = useWorkUpdateCheckStore();
const store = useWorkUpdateDigestStore();
const supported = isTauriRuntime() && !isAndroidRuntime();
const showNotice = computed(() => supported && store.hasNotice && route.path !== "/updates" && !route.path.startsWith("/viewer/"));
const time = (value: number) => new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

onMounted(() => { if (props.mode === "notice" && supported) store.start(); });
onUnmounted(() => { if (props.mode === "notice" && supported) store.stop(); });
</script>

<template>
  <aside v-if="mode === 'notice' && showNotice && store.digest" class="digest-notice" role="status">
    <strong>追更摘要</strong>
    <span>{{ store.digest.added }} 条新增 · {{ store.digest.failed }} 个来源失败</span>
    <RouterLink to="/updates#update-digest" @click="store.dismiss">查看摘要</RouterLink>
    <button type="button" class="ghost-button" @click="store.dismiss">关闭提醒</button>
  </aside>
  <section v-else-if="mode === 'panel' && supported" id="update-digest" class="card digest-panel" aria-labelledby="digest-title">
    <div class="digest-heading">
      <div><h2 id="digest-title">追更摘要</h2><p>应用运行时检查已启用的作品来源。</p></div>
      <label>自动检查频率
        <select :value="store.schedule.interval" @change="store.setIntervalHours(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="hours in digestIntervals" :key="hours" :value="hours">{{ hours ? `每 ${hours} 小时` : '关闭' }}</option>
        </select>
      </label>
      <button class="ghost-button" type="button" :disabled="store.running || scans.status === 'checking' || !scans.activeFollowed.length" @click="store.run()">检查并生成摘要</button>
    </div>
    <p v-if="store.next" class="muted">下次检查 {{ time(store.next) }}</p>
    <p v-if="store.error" role="alert" class="error-message">{{ store.error }}</p>
    <template v-if="store.digest">
      <p role="status">{{ time(store.digest.checkedAt) }} 检查 {{ store.digest.checked }} 个来源，发现 {{ store.digest.added }} 条更新，{{ store.digest.failed }} 个来源失败。</p>
      <ul v-if="store.digest.findings.length" class="digest-list">
        <li v-for="(item, index) in store.digest.findings" :key="index">
          <RouterLink :to="{ path: '/updates', query: { work: item.mediaId } }">{{ item.title }}</RouterLink>
          <span>{{ item.source }} · {{ item.failed ? '检查失败' : `${item.added} 条新增` }}</span>
          <small v-if="item.names.length">{{ item.names.join('、') }}{{ item.added > item.names.length ? '…' : '' }}</small>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.digest-notice { display:flex; align-items:center; flex-wrap:wrap; gap:.7rem; margin-bottom:1rem; padding:.65rem .85rem; border:1px solid var(--border, #e9e2ee); background:var(--surface, #fff); border-radius:.7rem; }
.digest-notice a { margin-left:auto; }
.digest-panel { margin-bottom:1rem; }
.digest-heading { display:flex; align-items:end; flex-wrap:wrap; gap:1rem; }
.digest-heading > div { flex:1; min-width:10rem; }
.digest-heading h2 { margin:0; font-size:1.15rem; }
.digest-heading p { margin:.3rem 0 0; }
.digest-heading label { display:grid; gap:.25rem; }
.digest-list { list-style:none; padding:0; }
.digest-list li { display:grid; grid-template-columns:minmax(7rem, 1fr) 1fr; gap:.2rem .65rem; padding:.55rem 0; border-top:1px solid var(--border, #e9e2ee); }
.digest-list small { grid-column:1 / -1; overflow-wrap:anywhere; }
</style>
