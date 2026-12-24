import type { SourceProvider } from "@/application/source-ports";
import type { SourceConfig } from "@/domain/source";
import { RssSourceProvider } from "@/infrastructure/feeds/rss-source-provider";
import { GithubReleaseSourceProvider } from "./github-release-provider";
import { KUNGalgameSourceProvider } from "./kungal-source-provider";
import { ShinnkuSourceProvider } from "./shinnku-source-provider";
import { ShionlibSourceProvider } from "./shionlib-source-provider";
import { LetMoeSourceProvider } from "./letmoe-source-provider";
import { VndbReleaseSourceProvider } from "./vndb-release-source-provider";
import { CopyMangaSourceProvider } from "./copymanga-source-provider";
import { JmComicSourceProvider } from "./jmcomic-source-provider";
import { MangaDexSourceProvider } from "./mangadex-source-provider";
import { PublicComicSource } from "./public-comic-source";
import { MangabzSourceProvider } from "./mangabz-source-provider";
import { InternetArchiveSourceProvider } from "./internet-archive-source-provider";
import { LNovelSourceProvider } from "./lnovel-source-provider";
import { Wenku8EpubSourceProvider } from "./wenku8-source-provider";
import { AuthorNovelSourceProvider } from "./author-novel-source-provider";
import { ItchFreewareSourceProvider } from "./itch-freeware-source-provider";
import { PublicVideoSourceProvider } from "./public-video-source-provider";
import type { ResourceItem } from "@/domain/resource";

export function createSourceProvider(config: SourceConfig, storedResources: ResourceItem[] = []): SourceProvider {
  let provider: SourceProvider & { restoreResource?: (resource: ResourceItem) => void };
  switch (config.type as string) {
    case "public_video": provider = new PublicVideoSourceProvider(config.url); break;
    case "github_release": provider = new GithubReleaseSourceProvider(config.url); break;
    case "kungal": provider = new KUNGalgameSourceProvider(config.url); break;
    case "shinnku": provider = new ShinnkuSourceProvider(config.url); break;
    case "shionlib": provider = new ShionlibSourceProvider(config.url); break;
    case "letmoe": provider = new LetMoeSourceProvider(config.url); break;
    case "vndb_release": provider = new VndbReleaseSourceProvider({ apiUrl: config.url }); break;
    case "copymanga":
      provider = new CopyMangaSourceProvider(config.url, {
        token: config.token, ...(config.url === "https://api.2024manga.com" ? { timeoutMs: 16_000 } : {}),
      });
      break;
    case "jmcomic": provider = new JmComicSourceProvider(); break;
    case "mangadex": provider = new MangaDexSourceProvider(config.url); break;
    case "manhuagui": case "komiic": provider = new PublicComicSource(config); break;
    case "mangabz": provider = new MangabzSourceProvider(config.url); break;
    case "archive": provider = new InternetArchiveSourceProvider(config.url); break;
    case "lnovel": provider = new LNovelSourceProvider(config.url); break;
    case "wenku8_epub": provider = new Wenku8EpubSourceProvider(config.url); break;
    case "author_novel": provider = new AuthorNovelSourceProvider(config.url); break;
    case "itch_freeware": provider = new ItchFreewareSourceProvider(config.url); break;
    case "rss":
    case "nyaa":
    case "anime_garden": provider = new RssSourceProvider(config.url); break;
    default: throw new Error(`来源类型 ${String(config.type)} 当前不受支持，请检查来源配置`);
  }
  for (const resource of storedResources) provider.restoreResource?.(resource);
  return provider;
}
