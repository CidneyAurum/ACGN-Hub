import { computed, ref } from "vue";
import type { SourceConfig } from "@/domain/source";
import { useSourceConfigStore } from "@/stores/source-config";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import { comicError, comicSources } from "@/infrastructure/manga/comic-catalogue";

export function useComicSources() {
  const sources = useSourceConfigStore();
  const enabled = computed(() => comicSources(sources.enabledConfigs));
  const adding = ref(""), problem = ref("");
  const available = computed(() => DEFAULT_RESOURCE_SOURCE_CONFIGS.flatMap((preset) => {
    if (!["builtin:komiic", "builtin:manhuagui", "builtin:hot-manga", "builtin:mangadex"].includes(preset.id)) return [];
    const saved = sources.configs.find((c) => c.id === preset.id || c.url === preset.url);
    return saved?.enabled ? [] : [saved ?? preset];
  }));
  async function enable(config: SourceConfig) {
    if (adding.value) return;
    adding.value = config.id;
    problem.value = "";
    try {
      if (sources.configs.some((c) => c.id === config.id)) await sources.patch(config, { enabled: true });
      else await sources.save({ ...config, enabled: true, updatedAt: new Date().toISOString() });
    } catch (cause) { problem.value = comicError(cause); }
    finally { adding.value = ""; }
  }
  const chinese = computed(() => enabled.value.filter((c) => c.type !== "mangadex"));
  const suggestion = computed(() => available.value.find((c) => c.type === "komiic")
    ?? available.value.find((c) => c.type !== "mangadex"));
  return { enabled, available, adding, enable, problem, chinese, suggestion };
}
