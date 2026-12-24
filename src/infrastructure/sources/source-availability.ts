import type { SourceConfig } from "@/domain/source";
import { isAndroidRuntime } from "@/shared/runtime";

/** Describes adapter capabilities; this is deliberately not a health result. */
export function sourceDescription(config: SourceConfig): string {
  switch (config.type as string) {
    case "letmoe": return "一起萌公开游戏目录，按作品查看语言和版本；托管文件在点击下载时获取真实地址，网盘版本前往原站，机翻与人工翻译分别注明。";
    case "shinnku": return "原站游戏档案目录，支持匿名检索和内置 HTTP 文件下载；保留完整压缩包名与分卷，解压后再添加本地游戏。";
    case "itch_freeware": return "精选作者官网发布的免费完整游戏；搜索精选清单，按平台列出真实文件，开始下载或失败重试时自动刷新官网时效链接。";
    case "shionlib": return "公开的多版本游戏资源库，显示容量、汉化组与原站文件哈希；链接需要在原站完成验证后获取。";
    case "public_video": return isAndroidRuntime() ? "安卓端暂不支持公开投稿解析与 MP4 下载；请改用电脑版，或在安卓端使用 HTTP 文件直链。" : "公开投稿搜索与 MP4 下载；先核对时长、上传者和集数。仅游客可访问的视频，不读取浏览器账号或 Cookie。";
    case "nyaa":
    case "anime_garden": return "旧版动漫来源配置，现按 RSS / Atom 读取。请先确认地址是可读取的订阅链接，再检查连接。";
    case "rss": return isAndroidRuntime() ? "安卓端读取 RSS / Atom 并检索资源；仅 HTTP 文件直链可在应用内下载，磁力和种子请使用电脑版。" : "读取 RSS / Atom 附件；需手动关联作品。直链、磁力及种子以实际条目为准。";
    case "github_release": return "公开仓库的 Release 附件，适合项目资源；不会自动包含同名动漫作品。";
    case "mangadex": return "漫画作品与章节检索；按中文优先显示，桌面端下载为 CBZ。章节图片在下载时检查。";
    case "komiic": case "manhuagui": return "公开目录与图片章节，可在线阅读、对比单页和下载 CBZ。";
    case "mangabz": return "中文日漫补充；按原站页序下载为CBZ，使用原站图片。验证码、权限或缺页会明确停止。";
    case "copymanga": return config.token?.trim()
      ? "已保存登录凭据；具体 Token 有效性和章节权限仍需由站点验证。桌面端生成 CBZ。"
      : "支持公开检索；部分章节需要账号登录或 Token。桌面端生成 CBZ。";
    case "lnovel": return "中文轻小说目录、分卷与 TXT。首次加载目录最多等候 35 秒，之后复用缓存；也可用站点作品 ID / 链接直接检索。";
    case "wenku8_epub": return "中文轻小说分卷 EPUB，保留正文和插图；书名、作者或文库 ID 均可检索。公开目录会更新，下载需能访问 GitHub；已下架作品不生成下载链接。";
    case "author_novel": return "当前收录《空間魔導書與少年魔法師》一部，作者睡半夜怎麼三更，CC BY 4.0。提供固定版本的繁体中文全书 TXT，无插图。";
    case "archive": return "Internet Archive 公开条目；附件格式及可访问性取决于原始发布者。";
    case "kungal": return "Galgame 资源索引；站外资源可能需要单独访问，网页链接不等同于文件直链。";
    case "vndb_release": return "VNDB 官方发行记录，中文优先；区分试玩、完整版和补丁，打开对应官网或商店获取游戏。";
    case "jmcomic": return "可选本地 Python 桥接，需要桌面端和已安装的 jmcomic；生成 CBZ。";
    default: return "自定义来源；启用前请检查地址、来源类型和连接状态。";
  }
}
