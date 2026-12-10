import { animeSubjectId, type AnimeEpisode } from "@/domain/anime-episodes";
import type { Media } from "@/domain/media";
import { BangumiProvider } from "./bangumi-provider";

const bangumi = new BangumiProvider();

export function loadAnimeEpisodes(media: Media): Promise<AnimeEpisode[]> {
  const subjectId = animeSubjectId(media);
  return subjectId ? bangumi.getAnimeEpisodes(subjectId) : Promise.resolve([]);
}
