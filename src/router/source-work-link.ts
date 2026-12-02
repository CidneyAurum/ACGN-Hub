import { identifySourceWorkLink } from "@/infrastructure/sources/source-work-links";

export function sourceWorkResourceSearchLocation(value: string) {
  const workLink = identifySourceWorkLink(value);
  if (!workLink) return;
  const { type, provider, url } = workLink;
  return {
    path: "/resources",
    query: { type, provider, q: url, lookup: provider },
  };
}
