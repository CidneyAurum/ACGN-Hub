import type { DownloadTask, DownloadTarget } from "@/domain/download";
import { createResourceRepository } from "@/infrastructure/database/create-resource-repository";
import { ItchFreewareSourceProvider } from "@/infrastructure/sources/itch-freeware-source-provider";
import { LetMoeSourceProvider } from "@/infrastructure/sources/letmoe-source-provider";
import { parseDownloadTarget } from "@/shared/validation";
import type { ResourceRepository } from "./resource-ports";

export function requiresFreshSourceTarget(task: DownloadTask): boolean {
  return task.resourceId?.startsWith("itch_freeware:") === true || task.resourceId?.startsWith("letmoe:") === true;
}

/** A stable source file identity is persisted; short-lived file signatures stay in the engine. */
export async function resolveSourceDownloadTarget(task: DownloadTask, dependencies?: {
  findResource: ResourceRepository["findById"];
  resolve(resourceId: string): Promise<DownloadTarget>;
}): Promise<DownloadTarget> {
  const { resourceId, mediaId } = task;
  if (!resourceId || !requiresFreshSourceTarget(task)) return parseDownloadTarget(task.sourceUrl);
  const resource = dependencies ? await dependencies.findResource(resourceId, mediaId)
    : await (await createResourceRepository()).findById(resourceId, mediaId);
  const letmoe = resourceId.startsWith("letmoe:");
  const expectedSource = letmoe ? "letmoe:https://www.letmoe.com" : "itch_freeware:https://itch.io";
  if (!resource || resource.id !== resourceId || resource.mediaId !== mediaId || resource.targetUrl !== task.sourceUrl
    || resource.metadata.needsFreshDownloadTarget !== true || resource.sourceId !== expectedSource
    || letmoe && (resource.metadata.downloadMode !== "direct_file" || resource.protocol !== "http")) {
    throw new Error("该文件的来源记录不可用，请回到作品页重新选择；未把网页交给下载器。");
  }
  const target = dependencies ? await dependencies.resolve(resource.id)
    : await (letmoe ? new LetMoeSourceProvider() : new ItchFreewareSourceProvider()).resolve(resource.id);
  if (target.protocol !== "http" || new URL(target.url).protocol !== "https:") throw new Error("来源未返回有效的 HTTPS 文件链接。");
  return target;
}
