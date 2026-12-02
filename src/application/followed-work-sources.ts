import { matchesConfirmedSourceWork, supportsConfirmedSourceWork, type ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import type { Media } from "@/domain/media";
import type { SourceConfig } from "@/domain/source";
import { workUpdateKey } from "@/domain/work-updates";
import { sourcePlatformUnavailableReason } from "@/infrastructure/sources/source-catalog";

export interface FollowedSource {
  key: string;
  config: SourceConfig;
  binding: ConfirmedSourceWork;
}

export function followedWorkSources(
  works: readonly Media[], configurations: readonly SourceConfig[], bindings: readonly ConfirmedSourceWork[],
): Array<{ media: Media; sources: FollowedSource[] }> {
  const configs = new Map(configurations.map((config) => [config.id, config]));
  const available = new Map(works.map((media) => [media.id, { media, sources: [] as FollowedSource[] }]));
  for (const binding of bindings) {
    const work = available.get(binding.mediaId);
    const config = configs.get(binding.configId);
    if (!work || !config?.enabled || sourcePlatformUnavailableReason(config) ||
      !supportsConfirmedSourceWork(work.media, config) || !matchesConfirmedSourceWork(binding, config)) continue;
    work.sources.push({ key: workUpdateKey(binding), config, binding });
  }
  return [...available.values()].filter((work) => work.sources.length > 0);
}
