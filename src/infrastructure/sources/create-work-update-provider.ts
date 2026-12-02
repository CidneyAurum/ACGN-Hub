import type { SourceConfig } from "@/domain/source";
import { createJsonFetcher, type JsonFetcher } from "@/infrastructure/metadata/json-transport";
import { createSourceProvider } from "./create-source-provider";
import { LNovelSourceProvider } from "./lnovel-source-provider";
import { Wenku8EpubSourceProvider } from "./wenku8-source-provider";

/** Each manual refresh starts a new cache while sharing one directory load within the refresh. */
export function createWorkUpdateProviderFactory(runSignal?: AbortSignal) {
  const transport = createJsonFetcher();
  const fetcher: JsonFetcher = (url, options) => transport(url, { ...options, cache: "reload" });
  return (config: SourceConfig) => {
    if (config.type === "lnovel") return new LNovelSourceProvider(config.url, { fetcher });
    if (config.type === "wenku8_epub") return new Wenku8EpubSourceProvider(config.url, { fetcher, sharedCatalogSignal: runSignal });
    return createSourceProvider(config);
  };
}
