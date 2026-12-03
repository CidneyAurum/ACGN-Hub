<script setup lang="ts">
import { nextTick, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";

interface BackupResult { added: number; kept: number; unavailable?: number; ambiguous?: number; missingCatalogues?: number; legacySourceNames?: number;
  sections?: Array<{ name: string; summary: Omit<BackupResult, "sections"> }> }
interface ExportResult { text: string; count: number; omitted: number }
const props = defineProps<{
  name: string;
  description: string;
  fileName: string;
  maxBytes: number;
  exportBackup: () => ExportResult | Promise<ExportResult>;
  previewBackup: (text: string) => BackupResult | Promise<BackupResult>;
  importBackup: (text: string) => BackupResult | Promise<BackupResult>;
  qualifyTextLabels?: boolean;
  mergeExisting?: boolean;
}>();
const android = isAndroidRuntime();
const exportText = ref("");
const exportField = ref<HTMLTextAreaElement>();
const pasted = ref("");
const pending = ref<BackupResult & { text: string }>();
const importing = ref(false);
const exporting = ref(false);
const status = ref("");
const restored = ref<BackupResult>();
const error = ref("");
let selection = 0;

async function exportFile(): Promise<void> {
  if (exporting.value || importing.value) return;
  status.value = "";
  error.value = "";
  exportText.value = "";
  exporting.value = true;
  try {
    const backup = await props.exportBackup();
    if (!backup.count) {
      status.value = `没有可导出的${props.name}。` +
        describeOmitted(backup.omitted);
      return;
    }
    exportText.value = backup.text;
    const omitted = describeOmitted(backup.omitted);
    if (android) {
      await nextTick();
      exportField.value?.focus();
      exportField.value?.select();
    } else if (isTauriRuntime()) {
      const saved = await invoke<boolean>("save_local_backup", { content: backup.text });
      status.value = saved ? `已保存 ${backup.count} 个${props.name}。${omitted}` : "已取消保存，可复制备份文本。";
      return;
    } else {
      const url = URL.createObjectURL(new Blob([backup.text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = props.fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    status.value = `已准备 ${backup.count} 个${props.name}。${omitted}`;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : `无法导出${props.name}`;
  } finally {
    exporting.value = false;
  }
}

function describeOmitted(count: number): string {
  if (!count) return "";
  if (props.maxBytes > 2 * 1024 * 1024) return `已略过 ${count} 条当前无法迁移的记录。`;
  return props.mergeExisting ? `已略过 ${count} 条缺少有效绑定或无法迁移的记录。` : `${count} 个来源条目的 ID 无法安全迁移。`;
}

function clearPreview(): number {
  pending.value = undefined;
  restored.value = undefined;
  error.value = "";
  status.value = "";
  return ++selection;
}

async function preview(text: string, current: number): Promise<void> {
  try {
    const result = await props.previewBackup(text);
    if (selection === current) pending.value = { text, ...result };
  } catch (cause) {
    if (selection === current) error.value = cause instanceof Error ? cause.message : `无法读取${props.name}备份`;
  }
}

async function selectFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const current = clearPreview();
  try {
    if (file.size > props.maxBytes) throw new Error(`${props.name}备份超过 ${Math.round(props.maxBytes / (1024 * 1024))} MB`);
    const text = await file.text();
    if (selection === current) await preview(text, current);
  } catch (cause) {
    if (selection === current) error.value = cause instanceof Error ? cause.message : "无法读取备份文件";
  }
}

function previewPaste(): void {
  void preview(pasted.value, clearPreview());
}

function describeResult(action: string, result: BackupResult): string {
  const { added, kept, unavailable, ambiguous, missingCatalogues, legacySourceNames } = result;
  if (props.mergeExisting) {
    return `${action} ${added} 条${props.name}。` +
      (kept ? ` ${kept} 条已包含在本机记录中。` : "") +
      (unavailable ? ` 跳过 ${unavailable} 条缺少匹配来源绑定的记录。` : "") +
      (ambiguous ? ` 跳过 ${ambiguous} 条无法唯一匹配来源绑定的记录。` : "");
  }
  return `${action} ${added} 个${props.name}。` +
    (kept ? `已存在或重复的 ${kept} 条记录无需新增。` : "") +
    (unavailable ? `跳过 ${unavailable} 个缺少匹配来源配置的绑定。` : "") +
    (ambiguous ? `跳过 ${ambiguous} 个无法唯一确认来源或作品的绑定。` : "") +
    (missingCatalogues ? `跳过 ${missingCatalogues} 个缺少对应目录的来源作品名称。` : "") +
    (legacySourceNames ? `跳过 ${legacySourceNames} 个旧备份中的来源作品名称，旧记录缺少目录身份。` : "");
}

function describeSection(section: Omit<BackupResult, "sections">): string {
  const unavailable = (section.unavailable ?? 0) + (section.missingCatalogues ?? 0) + (section.legacySourceNames ?? 0);
  return `新增或合并 ${section.added} · 保留本机 ${section.kept}` +
    (unavailable ? ` · 缺少对应数据 ${unavailable}` : "") + (section.ambiguous ? ` · 冲突需核对 ${section.ambiguous}` : "");
}

async function importFile(): Promise<void> {
  if (!pending.value?.added || importing.value) return;
  error.value = "";
  importing.value = true;
  try {
    const result = await props.importBackup(pending.value.text);
    pending.value = undefined;
    restored.value = result;
    status.value = describeResult(props.mergeExisting ? "已恢复或合并" : "已导入", result);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : `无法导入${props.name}`;
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <details class="card local-backup-panel">
    <summary>{{ name }}备份</summary>
    <p class="muted">{{ description }}</p>
    <div class="task-actions backup-actions">
      <button class="ghost-button" type="button" :disabled="importing || exporting" @click="exportFile">导出{{ name }}</button>
      <label>选择{{ name }}备份文件<input type="file" accept=".json,application/json" :disabled="importing" @change="selectFile" /></label>
    </div>
    <label v-if="exportText" class="backup-field">可复制的{{ qualifyTextLabels ? name : '' }}备份文本
      <textarea ref="exportField" :value="exportText" readonly rows="4" spellcheck="false" />
    </label>
    <details>
      <summary>从备份文本导入{{ qualifyTextLabels ? name : '' }}</summary>
      <label class="backup-field">粘贴{{ qualifyTextLabels ? name : '' }}备份文本
        <textarea v-model="pasted" rows="4" spellcheck="false" :disabled="importing" @input="clearPreview" />
      </label>
      <button class="ghost-button" type="button" :disabled="!pasted.trim() || importing" @click="previewPaste">检查{{ qualifyTextLabels ? name : '' }}备份文本</button>
    </details>
    <div v-if="pending" class="backup-preview">
      <p role="status">{{ describeResult(mergeExisting ? '将恢复或合并' : '将新增', pending) }}</p>
      <button class="primary-button" type="button" :disabled="!pending.added || importing" @click="importFile">导入{{ name }}</button>
    </div>
    <p v-if="status" class="success-message" role="status">{{ status }}</p>
    <dl v-if="(pending || restored)?.sections?.length" class="backup-sections">
      <template v-for="section in (pending || restored)?.sections" :key="section.name">
        <dt>{{ section.name }}</dt><dd>{{ describeSection(section.summary) }}</dd>
      </template>
    </dl>
    <p v-if="error" class="error-message" role="alert">{{ error }}</p>
  </details>
</template>

<style scoped>
.local-backup-panel > * + * { margin-top: .75rem; }
summary { cursor: pointer; color: var(--ink-soft, #675383); }
.backup-actions { align-items: end; gap: .9rem; }
.backup-actions label, .backup-field { display: grid; gap: .3rem; min-width: 0; }
.backup-field { margin: .6rem 0; }
.backup-field textarea { font: inherit; width: 100%; resize: vertical; }
.backup-preview { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.backup-sections { display:grid; grid-template-columns:max-content minmax(0, 1fr); gap:.35rem .8rem; }
.backup-sections dd { margin:0; overflow-wrap:anywhere; }
</style>
