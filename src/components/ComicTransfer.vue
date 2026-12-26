<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ sessionId: string; title: string }>();
const emit = defineEmits<{ close: [] }>();
const modal = ref<HTMLDialogElement>(), address = ref(""), error = ref("");
const link = ref<{ url: string; id: number }>(), busy = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let closed = false;
async function stop() {
  closed = true;
  clearTimeout(timer);
  const current = link.value;
  link.value = undefined;
  if (current) await invoke("stop_comic_transfer", { id: current.id }).catch(() => undefined);
}
async function start() {
  busy.value = true; error.value = "";
  try {
    const result = await invoke<{ url: string; id: number }>("start_comic_transfer", {
      sessionId: props.sessionId, address: address.value.trim(),
    });
    if (closed) { await invoke("stop_comic_transfer", { id: result.id }); return; }
    link.value = result;
    timer = setTimeout(() => { modal.value?.close(); }, 600000);
  } catch (cause) { error.value = String(cause); }
  finally { busy.value = false; }
}
onMounted(async () => {
  modal.value?.showModal();
  const ip = await invoke<string | null>("comic_lan_address").catch(() => null);
  if (ip && !address.value) address.value = ip;
});
onBeforeUnmount(stop);
</script>
<template>
  <dialog class="comic-transfer" ref="modal" aria-label="局域网传书" @close="emit('close')" @keydown.stop>
    <h2>局域网传书</h2>
    <strong>{{ title }}</strong>
    <p>仅在可信的家庭网络使用。通过明文 HTTP 发送当前漫画，知道链接的人均可下载。关闭窗口或满 10 分钟后停止。</p>
    <template v-if="link">
      <p>在同一网络的另一台设备上，用浏览器打开以下地址</p>
      <code>{{ link.url }}</code>
    </template>
    <label v-else>本机的局域网 IPv4 地址<input v-model="address" :disabled="busy" placeholder="例如 192.168.1.10" /></label>
    <p v-if="error" role="alert">{{ error }}</p>
    <footer><button autofocus type="button" @click="modal?.close()">{{ link ? "停止传书" : "取消" }}</button>
      <button v-if="!link" type="button" class="primary-button" :disabled="!address.trim() || busy" @click="start">生成临时链接</button></footer>
  </dialog>
</template>
<style scoped>
dialog { margin:auto; width:min(470px,94vw); border:1px solid var(--border); border-radius:16px; padding:22px; background:var(--surface); color:var(--text); overflow-wrap:anywhere }
dialog::backdrop { background:#171221a6 }
h2,p { margin:0 0 14px }
p { margin:12px 0; line-height:1.7 }
input,code { display:block; width:100%; background:var(--surface-2); padding:10px; border-radius:10px; border:1px solid var(--border); color:var(--text-strong); user-select:all }
footer { display:flex; gap:8px; margin-top:20px; justify-content:end }
</style>
