# ACGN Hub 验证记录

## 2026-12-26 · 0.5.12 动画返回与在线播放

- Windows 和 Android 使用同一份界面代码。类型检查、生产构建、1,352 项前端单元测试、312 项 Playwright 测试通过。Windows 原生测试 226 项通过，按项目默认设置跳过 5 项。
- 在两个平台的 0.5.11 中复现 Giri 查询失败。Android 15 模拟器还复现了从播放器连续点击两次左上角返回又进入播放器的问题。自动化测试使用固定目录及视频样本，覆盖首页、搜索、直接播放链接、切集后返回、同名不同年份、错误分季、过长别名、手动调整集号和旧请求迟到。
- Windows x64 主程序及 NSIS 安装包通过 Defender 静态扫描。便携 ZIP 的文件清单、CRC 和主程序哈希核对通过。使用解压后的正式程序和隔离资料库，从搜索和首页打开《飙马野郎 JOJO的奇妙冒险 第二&第三赛段》。本季第 1 集匹配片源 02，简中和繁中均能解码 1920×1080 视频并推进播放时间。切到第 11 集匹配 12，保留繁中选择。两次返回依次到详情和原页面，已看进度保持不变。没有运行安装程序。
- Android 使用原签名覆盖安装 0.5.11 至 0.5.12。Android 15 x86_64 模拟器中首次安装时间未变，已安装 APK 的 SHA-256 与发行文件相同。《学生会也有洞！》保留收藏、3/12 进度和浅色主题，首页点击进入详情并高亮第 4 集，可以实际播放。上述 JOJO 条目的第 1、2 集实际播放成功，切集后返回详情再回到首页。另测了系统返回键。
- Android 包名为 `local.acgnhub.mobile`，版本码 5012。验证原证书一致性、APK v2/v3 签名、16 KiB 对齐及 ZIP CRC。arm64-v8a 和 x86_64 两份原生库与构建输出逐一核对哈希。没有测试 ARM64 实体机。第三方目录及播放地址可能随时变化。

## 2026-12-26 · 0.5.11 双端界面与作品详情

- 在同一份 0.5.11 源码上通过类型检查和生产构建。前端单元测试 1,345 项、Playwright 界面回归 307 项全部通过。Windows 原生测试 226 项通过，5 项依赖外部样本或在线服务的测试按项目默认设置跳过。
- 界面回归包括长篇动画定位、未放送剧集、切换译本后筛选范围、带插图 EPUB 的下载预览、同路径文件替换后的进度隔离，以及 48 轮混合操作。网络和本地文件边界在自动化测试中使用固定样本。
- Windows x64 主程序与 NSIS 安装包通过 Defender 静态扫描。验证便携 ZIP 的成员与哈希，从 ZIP 解压启动主程序，在已有测试资料库中核对三部在看作品，打开详情后确认选集与续播进度一致。没有执行安装程序。
- 在 Android 15 x86_64 模拟器安装 0.5.10 正式版并收藏一部动画、标记看完 3 集。直接覆盖安装 0.5.11 后首次安装时间保持不变，已装 APK 的 SHA-256 与发布文件一致，详情页保留收藏、3/12 进度并高亮第 4 集。切换明暗主题后系统栏同步变化。
- 用隔离测试数据验证了漫画按分话筛选及轻小说卷册目录。当时《葬送的芙莉莲》的 162 条记录可筛出 147 话，《文学少女》能列出 18 个 EPUB 卷册。在线目录、可读性和下载结果取决于来源。
- Android 包名为 `local.acgnhub.mobile`，版本码 5011。arm64-v8a 与 x86_64 均完成构建。验证 APK 签名 v2/v3、旧版证书一致性、16 KiB 对齐和 ZIP CRC。未使用 ARM64 实体机测试。

## 2026-12-26 Android 0.5.10 漫画筛选、换源和目录校验

- 在两套隔离的 Android 15 x86_64 模拟器环境验证。第一套保留原有书架，先装候选包再装最终包。第二套从正式版 0.5.7 直接覆盖升级到待发布的 0.5.10，首次安装时间不变。两次升级均比较了升级前后导出的漫画记录，直接升级前后 JSON 逐字节相同，保留 4 条历史、1 个收藏和 2 条笔记。设备已安装 APK 的 SHA-256 与发布文件一致。
- 在《孤独摇滚！》的 MangaDex 目录中复现数字 5 误匹配 13.5、50.5 等特别篇。修复后在同一个 122 项目录中分别输入 5、0、13.5，每次只返回对应话数。特别篇支持按编号筛选，跨源对应仍需核对。空筛选结果不能跳转到无关章节。
- 从英文第 0 话点「找中文」，热辣漫画与 Komiic 未收录同号章节，点「预览首话」并确认后打开了 Komiic 第 01 话第 4 页的简中正文。在 12 页章节中尝试第 13 页时可重新选择起始页，超范围输入无法确认。取消换源后保留原页。热辣漫画曾返回一次无效响应，单独重试后恢复。
- 实测导入四页 CBZ、重复导入、全屏连续滚动、在线章节下载打包及飞行模式离线阅读。原生 HTTP 下载首次遇到上游 503，重试后完成。再次提交相同链接和不同链接的同名文件均未覆盖原件，重启后原任务保持完成状态。
- 前端单元测试 1,340 项、漫画及移动端相关界面回归 131 项通过。主机端 Rust 原生测试 225 项通过，另 5 项默认跳过。包括原来失败的目录联接测试及新增的安卓私有目录复用、拒绝子目录重定向和文件冲突用例。
- 包名 local.acgnhub.mobile，版本码 5010。ARM64 和 x86_64 均完成构建及 16 KiB 对齐检查，APK 签名 v2/v3、ZIP CRC 与升级证书核验通过。没有测试 ARM64 实体机。

## 2026-12-26 Windows 0.5.9 目录联接与换源

- 在系统默认临时目录重现 0.5.8 的三个失败。对同一测试目录尝试新建随机名称文件，经联接路径写入时报文件已存在，经实际路径写入成功。下载记录、文件整理、漫画临时目录与输出现在先核对实际目录再创建缺失路径。没有修改 TEMP、TMP 或系统安全设置。
- 0.5.9 在原临时目录运行原生测试，224 项通过，0 项失败，5 项按默认设置忽略。原来失败的三个用例均保留原断言。另对六个目录相关用例执行一轮串行和两轮并行复测，全部通过。新增用例覆盖 CBZ 打包、拒绝写出到库外、拒绝清理联接指向的其他目录以及下载控制目录被替换为联接的情况。
- 使用 Windows 主程序在原失败用例的目录联接下创建多层中文路径，回读内容正确。尝试第二次写入同名文件时拒绝覆盖，原内容保持不变。
- 界面修复前，分别复现了筛选后阅读按钮仍可打开隐藏章节、较短版本反复重试缺失页、取消换源后目录消失三个问题。修复后新增的四个界面用例通过，包括在只收录部分中文话数时启用其他中文源并取消预览。测试共通过 1,332 项前端单元测试和 300 项浏览器回归。
- 通过实际 Windows 客户端联网验证 MangaDex 目录优先简中，MangaBZ 前两页可以打开。《孤独摇滚！》英文第 0 话找不到同号中文章节时可以预览 Komiic 第 01 话。切换前可校验起始页，第 13 页超出 12 页版本时可改选页码。预览和取消不会覆盖原有的第 4 页进度。测试期间有一次外站搜索暂时不可用，后续书名检索和作品链接均能正常打开。
- 从空目录解压便携包，实测滚轮上下阅读、退出后恢复到 Komiic 第 4 页。另用 0.5.8 隔离测试资料的副本验证了升级和续读。正式包通过归档 CRC 和内容哈希核对。主程序和 NSIS 安装包通过 Defender 扫描。仅运行了主程序和便携版，未执行 NSIS 安装。

## 2026-12-26 Windows 0.5.8 中文漫画阅读

- Windows x64 正式构建在独立资料目录中联网实测。通过左侧「更多工具 → 漫画阅读」进入。启用热辣漫画、Komiic 和 MangaDex 后，聚合结果中两个中文源都排在 MangaDex 前面。「仅中文源」只显示这两个来源和本地漫画。
- MangaDex 多语言样本共 108 个目录项，其中简中 2 项、繁中 6 项。默认高亮简中，依次切换繁中、英文、简中后实际打开第 76.1 话，首图为 1114 × 1600。
- 《孤独摇滚！》的 MangaDex 目录共 122 个可读项，测试时只有英文，目录显示「阅读英文版」及查找中文入口。从第 1 话点「找中文」，启用 Komiic 后自动匹配《孤獨搖滾》第 01 话，核对第 4 页的简体中文对白。英文第 0 话没有同号中文章节，界面提示手选，选中第 01 话并确认后换源成功。
- 便携 ZIP 解压到新的空目录运行，不额外指定资料路径。重复上述第 1 话的换源操作，用滚轮从第 4 页到第 5 页再返回，完全退出进程并重新启动。通过历史记录恢复到 Komiic 第 01 话第 4 页。MangaBZ 另用《久保同學不放過我》验证连接、151 项目录及第 1 话前两页。
- 前端通过 1,332 项单元测试、295 项全量浏览器测试。增加桌面版目录查找中文版及聚合排序用例后，漫画阅读专项 19 项全部通过，包含原有 18 项。Windows 原生测试在项目独立的临时目录通过 222 项，5 项默认忽略。
- 环境限制。原生测试首次使用系统临时目录时，3 个涉及 Windows 目录联接的用例报文件已存在，单独运行也能复现。使用同一测试程序、仅将临时目录设在项目内后，3 项和完整测试集均通过。没有修改用户的系统临时目录设置。建议将便携包解压到普通可写目录。
- Defender 对主程序与 NSIS 安装包扫描通过。便携包经过 CRC、逐项 SHA-256 和文件清单核验，未打包测试数据。实际运行了主程序和解压后的便携程序，未向测试机安装 NSIS 包。各来源的语言和章节数量以实时目录为准。

## 2026-12-26 Android 0.5.7 漫画书架

- 使用独立 Android 15 x86_64 模拟器。先安装 0.5.6 正式包，修改主题和限速，覆盖安装 0.5.7 候选包后仍保留原设置。后续签名包沿用相同数据目录和签名证书。ARM64 进行了编译和包内检查，未在实体机上运行。
- 联网抽查 MangaDex 的《孤独摇滚！》。该作品当时返回 0 个可读中文章节，英文第 1 话共 11 页。点「找中文」后，热辣漫画和 Komiic 都能匹配《孤獨搖滾》第 1 话，分别打开两站第 4 页核对了简体中文对白。两个中文版本各有 12 页。不同版本的扉页和插页会影响页码对应关系。
- MangaBZ 检查连接通过，搜索「久保同学」后读取到 151 个目录项。实测第 1 话首图、上下滚动和跳到第 19 页。中文阅读器在第 4、5 页交界处旋转屏幕后仍指向第 5 页，向上滚动返回第 4 页。安卓返回键先关闭换源弹窗，再回到目录。
- 实测下载一话生成 CBZ，在飞行模式下从「本地漫画」重新打开并续读。系统文件选择器导入三页漫画、拒绝空归档和伪装成图片的内容，重复导入可识别。实测导出 Markdown、备份 JSON、再次合并及补充一条不同的笔记，保留原笔记。
- 局域网传书在隔离模拟器内用自制漫画做了回读，收到的文件与原件逐字节一致，停止后无法继续取件。没有测试两台实体设备互传。站点可用性和翻译情况为测试时的实际结果，Komiic 有一次取图超时，重试后恢复。
- 验证通过 1,332 项 Vitest 单元测试、124 项 Playwright 相关回归、41 项 Rust 原生专项测试。Rust 另有 1 项需指定外部 EPUB 的用例按默认设置跳过。Android 构建执行了前端类型检查和生产构建。

## 2026-12-03 书架、阅读与资料管理开发版

- 漫画和轻小说作品页按已确认的来源版本显示卷章和本地状态。卷号只依据明确的目录线索。跨版本补卷先确认，译名和来源候选可按作品忽略与恢复，失效绑定可重新选择。
- Windows 本地书架支持选择或拖入 TXT、EPUB、CBZ 和目录。导入前预览作品名、卷章和版本，文件留在原位置。找回功能核对已有指纹的本地书籍登记，仅接受唯一匹配，并保留原任务与阅读位置。
- 阅读器支持查看大文件校验进度和取消打开，添加多个书签、编辑批注、导出 Markdown。书库中可分批搜索已登记的 TXT、EPUB 正文及批注，打开结果时重新核对文件身份。
- 追更摘要可由用户发起，也可设置 Windows 应用运行期间的检查频率。第一次检查建立基线。完整资料备份可预览新增、保留及冲突，恢复阅读位置和笔记前会核对已登记的本地文件。媒体文件、路径和来源凭据需单独保管。

`npm run verify` 通过 1,230 项前端单测、类型检查和生产构建。Chromium 全量回归 259 项通过，包含跨版本补卷确认、本地书架找回、备份恢复预览、手动与定时追更。Windows Rust 回归 209 项通过，4 项默认忽略。最终 Windows 开发构建使用隔离资料库运行，实际保存批注、从离线搜索结果打开段落，并在 768 MiB 文件的原生校验期间观察到进度后取消。原阅读进度的同大小、同修改时间替换测试再次通过。

## 2026-12-03 阅读进度与跨卷检查

阅读进度按任务和完整文件内容的 SHA-256 区分。路径、大小和修改时间相同的替换文件会从头打开，以相同路径和时间放回原文件后可继续使用它自己的进度。旧版记录通过大小和修改时间识别文件，升级后继续保存在资料库中，自动续读从新版重新记录。改名和整理只有在移动前后的内容校验值相同时才接续进度。

自动续卷在倒计时前校验下一卷，打开时再核对一次内容。缺少明确版本的同名异目录、TXT 与 EPUB，或者同一成品由多条下载登记时，均需手动选卷。多作品下载包中明确属于不同作品的文件各自独立成组。

- Windows 原生测试 207 项通过，4 项默认忽略。TXT、EPUB、CBZ 和视频均测试了保持原大小及修改时间的文件替换。最终桌面构建另用隔离资料库实际替换 TXT，验证旧首页入口被拒绝、新文件从第一章打开，以及新进度能恢复到对应段落。
- 前端单测 1,213 项、Chromium 全量回归 252 项通过。阅读器及整卷下载预览的 38 项专项覆盖了下一卷在倒计时期间被替换、视频任务进度隔离及闲置标签页保护。全量浏览器回归使用 Vite 开发模块并关闭跟踪文件写入，生产功能由 Windows 候选程序实测。用 Vite 生产预览运行依赖开发模块的模拟测试时，抽查的同名分卷和系统播放器两项在 0.5.4 基线也会失败。

## 2026-12-02 主分支源码

| 检查 | 结果与范围 |
| --- | --- |
| `npm run verify` | 1204 项前端单测、应用类型检查和生产构建通过 |
| `npx vue-tsc --noEmit -p tests/e2e/tsconfig.json` | E2E 类型检查通过 |
| `npm run test:e2e -- --workers 2 --retries 0` | Chromium 全量 249 项通过，覆盖作品识别、来源绑定、批量下载、追更和阅读恢复 |
| `cargo test --lib --locked --offline --jobs 2 -- --test-threads=2` | Windows 原生库 205 项通过，4 项默认忽略。在 `src-tauri` 运行 |
| Windows 便携测试 | 使用隔离资料库验证资源表升级、同名章节和分卷保存、来源版本隔离，以及改变字号与行宽后从首页恢复同一 TXT 段落。真实程序正常退出，SQLite 完整性通过 |

本次测试涵盖固定目录响应和本地样本。Android 实机和安装包升级沿用各发行版本的独立验证记录。0.5.4 发行时的文件指纹依赖大小和修改时间，同一任务中保持这两项不变的替换文件可能沿用旧进度。

## 最新增量：0.5.3 插图 EPUB 与官方免费游戏

本轮补充可按卷下载的 Wenku8 EPUB、应用内图文阅读及三部作者官方免费视觉小说，修复来源类型保存、LNovel 结果截断、虚假搜索别名和重复下载关联覆盖。[0.5.3 下载与使用](docs/releases/v0.5.3-usage.md)，[轻小说来源核查](docs/research/novel-sources-v053.md)，[Galgame 来源核查](docs/research/galgame-sources-v053.md)。

| 检查 | 结果与范围 |
| --- | --- |
| 前端与类型 | `.work/v053-evidence/unit.log`：**74 文件 / 796 通过**；类型检查通过 |
| Rust | `rust.log`：**138 通过、4 默认忽略**；`rust-real-epub.log` 另显式运行 **2 项真实 EPUB 测试通过** |
| 浏览器 | `browser-final.log` 完整 **107 项通过**；最后的 EPUB 重复关联修复后，`source-guard-final.log` **9 项来源流程通过**，包括 Wenku8 第三项重复保护。两轮有重叠，不相加为完整数量 |
| EPUB 来源 | 生产适配器核查书名、作者、分卷和质量；完整下载两卷样本并检查 ZIP、目录和插图。下架《无职转生》正篇只展示原因，不生成下载或用蛇足篇替换；目录可读不等同于全部附件可用 |
| 官方免费游戏 | 三位作者九个平台文件可读取并冷恢复地址；两份官方 Windows 完整包 CRC 通过。匿名免费入口、稳定资源身份、开始及重试时刷新时效地址，不提供付费附件或试玩本体替代 |
| Windows 最终成品 | `windows-native.json`：EXE **26,276,352 字节**，SHA256 `A30ED3FC5FA0B6795C4730B90241226929F0C0BCE6CC8A73E4DE7D61518652C5`；setup **7,430,598 字节**，`445D6E0BF4C876BE87974150F4113D69F343325A7531476A217D251B0AB152D1`。两项最终扫描退出 0、无新增检测；setup 未实际安装 |
| Windows 实际流程 | 本轮早期构建正常界面下载《文学少女》首卷 EPUB（2,856,332 字节）和 missed messages. ZIP（29,447,313 字节），均完整 CRC 通过。最终 EXE 用 UIAutomation 重新确认版本、6 个完成记录、EPUB 封面 / 13 章目录 / 正文 / 进度、旧 TXT 及 39 页 CBZ 第 2 页。最终未重下上述文件，游戏未执行 |
| Android 最终身份 | `apk-verification.json` 与 `android-native.json`：**55,718,470 字节**，SHA256 `67B468B030C217A3742ABFE663DDFDF4281CE67B89CF538502711C908E6D99EF`；`local.acgnhub.mobile`、0.5.3 / 5003、min26 / target36、arm64-v8a + x86_64；v2 / v3 签名、CRC、16 KiB ELF / ZIP 对齐通过，沿用证书，无资料或私钥 |
| Android 候选完整流程 | `candidate-native.json` 对应候选 APK `4847AF8EEA1C35075D73CF9B20DBB5D664AA02F909F087DBE8C8C0C4670E659A`：0.5.2 升级保留、EPUB 第 1 / 2 卷批量下载、插图 / 目录 / 全屏自动接续、重启进度，以及官方 Windows 游戏 ZIP 下载和分享选择器取消。该候选不作为最终发布 APK |
| Android 最终复验 | 最终 APK 单独覆盖安装，保留 4 收藏 / 5 既有成品，TXT 第二章、CBZ 第 2 / 39 页、EPUB 第 2 卷位置正常。通过正常界面重新检索并下载 EPUB 第 3 卷约 3.2 MB，插图、目录、正文和全屏可用，最终 6 个完成任务，TXT 与 EPUB 分组独立。既有游戏完成记录保留，最终未重新下载游戏 |
| Android 范围 | 原生交互使用 ADB / UIAutomator，API 35 / Android 15 **x86_64 模拟器**，无 CDP / 注入，crash buffer 空。未验证实体手机、ARM64 运行、所有 WebView 或持续后台下载；分享选择器只打开并取消，无发送 |
| 资料与入口 | `data-preservation.json`：原用户 9 张表、3 个媒体及旧 EXE 与本轮基线保持，数据库完整性 ok。桌面入口指向 `START-ACGN-0.5.3.cmd`，保留原 `release/v0.3.2/Data`；原资料库未用于本轮运行验收。应用与独立模拟器均已关闭 |

发布附件提供四产物综合清单及 SHA-256；Windows 便携包只含程序、启动标记、说明及第三方声明，Android 私钥与本地源文件不进入附件。发布回读在打包上传后另存本机 `.work/v053-evidence/`，不将上游实物或审计私有内容上传仓库。

APK 内容 SHA-256 与签名证书指纹分别记录；证书仍为 `40C95E2A527E537C9DA136667095B982F9402A969953D8F8C0D1A64BE34744A8`。原生边界保持在实际样本范围内，不把来源目录数量、归档完整性或模拟器运行泛化为全部作品、游戏运行及实体手机通过。

## 最新增量：0.5.2 流程与生命周期（正式发布与附件回验完成）

本版源码回归、最终双端原生样本、资料保留、打包和GitHub9附件实际回读完成，[0.5.2 已正式发布](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.5.2)。本轮修复本地并发与请求生命周期，不做网络重构或处理节点限制。

| 检查 | 当前结果与边界 |
| --- | --- |
| 全量单测 | `.work/v052-evidence/unit-final.json`：71文件 / **743通过、0失败、success=true** |
| 最终完整浏览器 | `.work/v052-evidence/browser-delivery.json`：**102通过、0失败 / 跳过 / flaky**，退出0；包含最后部分结果停止等待的选择锁修复。先前 `browser-final.json` 101项为前一阶段，不混记 |
| Rust / 类型 | `windows-native-tests.log`：**118通过 / 2默认忽略 / 0失败**；Vue和E2E类型检查均退出0 |
| 初始化红绿 | `store-before.log` 两项失败，慢list未返回时已upsert；修复后 `store-after.log` 为3文件 / 16项通过，读取完成前不写、收藏 / 来源新状态保持 |
| JSON红绿 | 本轮重新红灯2项：无signal的10秒IPC仍pending，读取TLS string误转无效JSON；修复后 `.work/json-lifecycle-final.json` 7文件 / 68项通过，类型检查退出0，含超时夹紧、caller取消原因与fallback资源清理 |
| 资源与句柄 | 新浏览器场景覆盖查询变化撤销旧结果、慢保存改词不导航和重复选择；管理器单测覆盖不经poll直接resume、确切missing重建、取消及权限 / 损坏不重建 |
| 最终APK | **54,972,998字节**，SHA256 `F446795A6F3A78480DE3B115B852014F9D2ABB617817A2F58DAC681FFB08F437`；0.5.2 / 5002、min26 / target36、双64位ABI，签名 / CRC /16KiB对齐通过，证书沿用，无用户资料 / 私钥 |
| Android原生 | `android-native.json` 22证据范围内通过：API35 x86_64升级保留收藏1，设置显示13来源 / 1启用；LNovel88→99无旧选择→88进入20卷，新卷1 10 / 10、第二章全屏正文、`verified-export-chooser.*` 真实选择器取消，普通reader重开第二章；同PID4197 HOT124ms、无该PID崩溃。句柄删除 / 慢IO / 双击及停止等待竞态为自动测试范围，不冒充原生实测 |
| Windows原生 | `windows-native.json`：EXE **25,972,224字节**、`DA6A55FB0250AED1652114D2BE35B9844FFE18467826CFB1459840DC1A4C286A`；setup **7,314,564字节**、`7C5DBB58991E19F473D2B2588BF6328D2125C31A1F5BB7913F4B7306F48A5819`，构建扫描 / UIAutomation TXT+CBZ / 正常退出0通过，无新增检测；未重下原文件、未安装setup |
| 资料保留 | `data-preservation.json` 最后 `2026-11-02T04:20:33Z` passed，9表 / 3媒体 / 26旧EXE含0.5.1保持，完整性ok |
| 便携 / 入口 | `portable.json`：**9,689,818字节**，SHA256 `CAF17C235FFEAB5365432465EE447307AC9C60411851C2721CE4D2E198BD7D78`，12白名单CRC / 哈希，无Data；四产物清单 / 校验齐全。桌面0.5.2沿用canonical032Data、旧快捷方式备份，测试模拟器 / Windows已关闭 |
| GitHub回验 | `.work/v052-evidence/github-published-verification.json` 于 `2026-11-02T04:19:46Z` **passed=true**，公开仓库、非草稿；9附件实际下载大小 / SHA256 / API摘要一致、12ZIP CRC / 成员哈希、APK回执 / 签名身份与两套校验通过，无Data |
| 正式身份 | 发布 `2026-11-02T04:19:44Z`，`v0.5.2`固定 `bea390067db29b62807920cc50752090be9d72d6`，核验当时HEAD / main / tag一致；随后main仅补发布文档回执，不移动tag、不改源码、包内指南或附件 |
| 最终汇总 | `verification-final.json` 8项 **allChecksPassed=true**；`downloaded-apk-verification.json` 对实际下载APK用SDK重验v2 / v3签名与16KiB对齐通过，SHA256仍为 `F44679…8F437`。测试应用和模拟器均已结束，无测试进程残留 |

详见[0.5.2 修复记录](docs/research/bugfixes-v052.md)及[使用指南](docs/releases/v0.5.2-usage.md)。JSON取消结束前端等待，native剩余工作仍由其超时约束，未宣称强行终止所有系统请求。

## 最新增量：0.5.1 兼容与错误修复（正式发布与附件回验完成）

本轮缺陷复现、源码修复、完整回归、双端原生样本、打包及GitHub附件实际回读完成，[0.5.1 已正式发布](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.5.1)。反馈手机的蜜柑失败缺少设备型号、WebView及手机浏览器结果，不能确认根因或声称实体手机已修复。

| 检查 | 当前证据及范围 |
| --- | --- |
| 全量前端单测 | `.work/v051-evidence/unit-final.json`：68 文件 / **714 通过、0 失败、success=true** |
| Rust | `.work/v051-evidence/native-tests.log`：**118 通过、2 默认忽略、0 失败**；Windows 主机运行，不代替 Android 设备 |
| 完整浏览器 | `.work/v051-evidence/browser-final.json`：**99 / 99 通过**，退出 0；本轮兼容、阅读、来源检查定向结果另存，不与全量相加 |
| 旧 WebView 失败与修复 | 删除 `structuredClone` 的元数据 / 作者单测在成功 HTTP 后 TypeError 失败，修复后兼容相关 154 项通过；浏览器同时删除 clone / hasOwn / at / AbortSignal 新 API，2 项完整流程通过，见 `.work/legacy-webview/final-results.json` |
| 阅读器失败与修复 | 短末章目录退前章、短横末页页码退前页、全屏后重开丢位置均有失败 trace；修复后完整 19 项通过，见 `.work/reader-audit/final-results.json`，native / WebView fallback 及接续取消分别覆盖 |
| 来源检查 | `.work/v051-evidence/source-management-fixed.json`：3 项通过，慢检查期间停用 / 改地址不被旧结果覆盖；浏览器无法细分的 Failed to fetch 保留通用网络失败 |
| HTTP / 下载边界 | 本轮单测覆盖范围长度 / 实体标识、发布与取消恢复、已完成后暂停取消保护和诊断字段；最终 APK 新建 `pg11.txt` HTTP 下载完成、正文内读、全屏 / 旋转与系统选择器取消已实测，不代表穷举所有服务器 |
| 最终 APK | `apk-verification.json`：**54,977,094 字节**，SHA256 `119035B60D558102E342D103A6B6302BBA6A28EA3124F37357DC6E7A018F87A9`，0.5.1 / 5001、min26 / target36、arm64-v8a + x86_64；签名 v2 / v3、CRC、16 KiB 对齐通过、证书沿用，无用户数据 / 密钥 |
| Android 原生 | `android-native.json` 范围内通过：API 35 x86_64 覆盖升级保留 14 来源 / 1 启用；蜜柑 RSS100、真实 httpbin403、`pg11.txt` 170.2KB 完成 / 正文内读 / 全屏旋转后内容可读 / chooser取消。浏览器按钮启动成功，XML无正文故不称页面加载通过；横屏不额外声称布局尺寸测量。最终PID4189返回后台后HOT重开、无该PID崩溃记录；本机透明出口不证明反馈5G或旧WebView实体通过 |
| 最终 Windows | `windows-native.json`：EXE **25,972,224 字节**、SHA256 `FDDF5A077F1CF1F242D360DC8A317FE19811C2273336482F57A3233FDA799A0A`；setup **7,315,624 字节**、`98F375449D5DA6A3AFCCAE8603013F0AF93E5EDA2C04CE24CEB640E66C23FE39`。扫描 / UIAutomation TXT+CBZ 全屏出入与已有进度、正常退出通过，无新增检测。未重下原文件或安装 NSIS，短末章仅自动回归 |
| 本地包 / 入口 | 便携 ZIP **9,689,891 字节**，SHA256 `63FE6156A89C89F8561940E110BBD8277C9A6B0D0454FB7F5DCC4A398C22C0C5`；12 白名单成员 CRC / 哈希通过，四产物清单 / 校验齐全。桌面入口更新0.5.1，原Data沿用、旧快捷方式备份 |
| 资料保留 | `.work/v051-evidence/data-preservation.json` 最后 `2026-11-02T03:13:28Z` 为 **passed=true**；9表、3媒体、24旧EXE（含0.5.0）保持、数据库完整性ok |
| GitHub回验 | `github-published-verification.json` 于 `2026-11-02T03:12:41Z` 为 **passed=true**，公开仓库、`isDraft=false`；9附件实际下载大小 / SHA256 / API digest一致、12 ZIP成员CRC / 哈希、APK回执 / 签名身份与两套校验通过，无用户Data |
| 正式版本身份 | 发布 `2026-11-02T03:12:39Z`，标签 `v0.5.1` 固定提交 `20c78dd094a61a6af4eaa187895844cb28ed99b2`，核验当时HEAD / main / tag相同；之后main只补发布文档回执，不移动tag、不改源码或发布附件 |
| 最终汇总 | `.work/v051-evidence/verification-final.json` 的8项 **allChecksPassed=true**；`downloaded-apk-verification.json` 用SDK对下载回读APK重验签名v2 / v3与对齐通过，SHA256仍为 `119035…F87A9`。测试应用、原生进程和模拟器均已退出，无残留 |

缺失 API 已确定复现并修复，不证明它就是反馈手机的根因。Windows 透明路由环境的 HTTP 200 不能外推手机运营商网络，Chromium 87 构建目标也不是所有厂商 WebView 的实体支持证明。详细红绿和类别边界见[0.5.1 专项](docs/research/bugfixes-v051.md)，使用步骤见[本版指南](docs/releases/v0.5.1-usage.md)。

## 最新增量：0.5.0 Windows / Android（正式发布与附件回验完成）

最终 Windows EXE / NSIS、便携 ZIP 和 Android APK 已完成打包、静态检查、原生样本与 GitHub 附件实际下载回验，[0.5.0 已正式发布](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.5.0)。综合清单、桌面入口与原用户资料复核通过，测试模拟器及本项目测试进程已退出。各阶段只按自身文件身份记录，不把旧候选下载移记到最终包。

| 检查 | 当前证据与范围 |
| --- | --- |
| 前端单测 | 最终 `.work/v050-evidence/unit-delivery.json` 为 **65 文件 / 670 项通过，0 失败，success=true**。此前 666 / 669 项报告另存，不相加；嵌套 suite 不当作文件数 |
| 类型检查 | 上一冻结阶段类型检查退出 **0**；执行会话 99882。类型检查不代替生产打包与原生运行 |
| Rust 回归 | 最终 `.work/v050-evidence/native-delivery.log` 为 **109 通过 / 2 默认忽略 / 0 失败**，覆盖等价私有目录边界、自动整理及平台不支持入口。Windows 主机执行不等于 Android 设备运行 |
| 完整浏览器交互 | 最近完整运行 **91 项通过，0 失败、0 跳过、0 flaky**；`.work/v050-evidence/browser-frozen.json`，退出 0。其后最后补充仅为任务可选状态与管理器测试，没有布局变化，未宣称最终 670 项源码重新跑过整轮浏览器；早期失败及各阶段记录保留、不相加 |
| Android 双 ABI 构建 | 最终 `apk-delivery-verification.json` 对应 `ACGN-Hub-0.5.0-android-delivery.apk`，**54,866,502 字节**，SHA256 `2F8A9B9D0241561A8ABFBA88010E8EB6F734C551F924729EF02B25EFAC5D6E48`；包名 `local.acgnhub.mobile`、0.5.0 / 5000、minSdk 26 / targetSdk 36，arm64-v8a + x86_64。v2 / v3 签名、CRC、16 KiB ZIP / ELF 对齐通过，无私钥、用户资料及 Windows 可执行文件 |
| 保存修复前 APK 身份 | `.work/android-v050/apk-final2-verification.json` 对应 `ACGN-Hub-0.5.0-android-candidate-final2.apk`，**54,796,870 字节**，SHA256 `04B8F26CA0AD6ADD21DB4A1BB17E7FBC6A648B92B21A181EDB2796E2FA9F0E2D`；包名 `local.acgnhub.mobile`，版本名 0.5.0、versionCode 5000、minSdk 26、targetSdk 36。该候选不能当作保存修复后的最终 APK |
| 保存修复前 APK 静态校验 | 上述候选的 v2 / v3 签名、ZIP CRC、16 KiB ZIP 对齐通过；两种 ELF 的 PT_LOAD 对齐均为 16,384，无签名材料、用户资料或 Windows 可执行文件。其原生保存失败后已修复，最终包另有独立校验，不移用旧候选结论 |
| 最终 Android HTTP | 独立 API 35 模拟器新建 Gutenberg `pg10.txt` 约 4.2 MB 任务，64 KiB/s 传输到约 2.3 MB 暂停，`am force-stop` 后冷启动仍暂停，继续至完成。阅读按钮实际加载正文，系统选择器打开并取消、无发送；见 `delivery-http-new-progress/paused/after-resume`、`delivery-paused-visible`、`delivery-completion-actions`、`delivery-http-export`、`delivery-http-text-loaded` 的 XML。旧 `pg2600` 完成属于此前阶段，不混记 |
| 最终 Android 小说 / 进度 | 最终包重新下载《文学少女》第二卷 **12 / 12** 并内读，上一卷 / 下一卷实际切换；第一卷恢复第二章 / 滚动，已有第 34 话 21 页 CBZ 恢复第 3 页，后两项为读取阶段成品，未在最终包重下漫画。见 `delivery-volume2-*`、`delivery-series-*`、`delivery-literary-restored.xml`、`delivery-manga-restored.xml` |
| 最终 Android 系统返回 | 首页系统返回进入后台后 PID 10317 保留，再打开成功、无崩溃，见 `delivery-back-background.json` / `.xml`。不据此承诺杀进程后的后台传输 |
| 最终 Android 独立汇总 | `.work/v050-evidence/android-delivery-native.json` 的 `passedWithinDocumentedScope=true`，汇集 25 份证据的 XML、截图 / 哈希与当前进程检查；执行 ABI 为 x86_64，ARM64 仅完成构建及静态检查。首卷正文恢复到第二章，但可见章节选择器仍标第一章，按实际正文位置描述，不声称该标签同步已验通过 |
| Android 后续阶段样本 | `90F7EB…` 完整下载《文学少女》首卷、MangaBZ 第 34 话 21 页 CBZ，并实际全屏长滚、按钮至第 2 页、触屏至第 3 页。`ECDB6E…` 覆盖升级保留两任务 / 进度，TXT 和 CBZ 选择器均打开取消，无发送，横屏 / 全屏及热恢复另有记录。这些阶段包与最终 `2F8A9B…` 分开，完整身份见 [Android 记录](docs/research/android-v050.md) |
| 最终 Windows 构建与扫描 | EXE **25,907,200 字节**，SHA256 `3C5AF9EBB6B993A5B824FC858BEDEE0FDAF97AFEC081B388D10F8FF89B2A4D24`；NSIS **7,301,383 字节**，SHA256 `1516002E1E38EA46FC063D35E24C55A609A45F054EB0030AE353A47B9E481F64`。`.work/security-audit/v050-delivery-final.json` 两项扫描退出 0、未发现威胁、防护开启、无新增事件、扫描前后哈希保持；NSIS 未实际安装 |
| Windows 实际小说流程 | 独立资料库正常 UI 已显示首页真实封面、检索 LNovel 88《文学少女》、下载两卷 TXT 并在应用内阅读。首卷 242,459 字节 / 83,192 字符，第二卷 342,612 字节 / 118,813 字符，均与已有完整样本 SHA256 一致；见 `.work/v050-evidence/windows-novel-outputs.json` 及对应首页、检索、两卷阅读回执 |
| Windows 实际漫画与重启 | 独立资料库完成《葬送的芙莉莲》一话 **39 页 CBZ**，9,357,847 字节、ZIP CRC 通过，SHA256 `2738AB0F7A1E2851C34D5B2F6ECEA78C517E377B0D6122F55ED5CE24629E9773`；见 `windows-comic-outputs.json` 与阅读截图。正常重启后的下载与小说阅读界面分别有 `windows-restart-downloads.json`、`windows-reader-restored.json`，全屏界面有 `windows-reader-fullscreen.json`，不将快照泛化为所有交互的自动断言 |
| Windows 阶段正常程序复验 | `windows-release-native-final.json` 对应 `6F8270F7B71E8944A8306956C83FF4BA8FBDB2D635F4663E0EB7A39E958D86B5`：UIAutomation 确认 4 项完成记录、小说章节 / 章内滚动和漫画第 2 页重启恢复，两次正常退出 0、无新增检测、未重下成品。该阶段与后续最终 `3C5AF9…` 分开，不因回执名 `final` 混为最终身份 |
| 最终 Windows 原生 | `windows-delivery-native.json` 对应最终 `3C5AF9…` 程序：UIAutomation 读取隔离资料库 4 项已有完成记录，39 页漫画图像可读且恢复第 2 页，小说 7 章可读且恢复第二章 / 章内滚动。未重新下载既有成品、未启动原用户资料库；正常退出 0、进程结束、无新增检测 |
| 原用户数据保留 | `.work/v050-evidence/data-preservation.json` 最后 `2026-11-02T00:58:47Z`，**allPreserved=true**、数据库完整性 **ok**；原 **9 表、3 媒体、22 旧 EXE** 与基线保持，不记录私有值、不沿用旧版结果 |
| 便携 ZIP / 综合清单 | `portable-delivery.json`：**9,670,512 字节**，SHA256 `8E504D7C7A0DA396CEE04BC804811D72944D821173E39FA2AA609D3BD4D4490F`；12 白名单成员、CRC / 逐项哈希通过，无用户 Data / 媒体。`RELEASE-ASSETS.json` 和 `CHECKSUMS-SHA256.txt` 已覆盖四产物，Windows 自身 `VERSION.json` / `SHA256SUMS.txt` 保留 |
| 桌面入口 | `desktop-shortcut-delivery.json` 记录入口切至 `START-ACGN-0.5.0.cmd`、新版图标并继续沿用原 `release/v0.3.2/Data`；旧快捷方式已备份 |
| GitHub 附件回验 | `.work/v050-evidence/github-published-verification.json` 于 `2026-11-02T00:59:50Z` 为 **passed=true**；9 附件大小 / SHA256 / GitHub API digest 与实际下载一致，12 ZIP 成员 CRC / 逐项哈希、两套校验及 APK 静态回执 / 签名身份通过，无用户 Data |
| 正式发布身份 | 公开仓库、`isDraft=false`、正式发布 `2026-11-02T00:59:48Z`。标签 `v0.5.0` 固定 `ffcbdc6c9b90d58a899aaf3d21a673237b2f4701`，回验当时 main / tag / HEAD 一致；随后 main 仅补发布文档回执，标签和附件保持 |
| 最终汇总 | `.work/v050-evidence/verification-final.json` 为 **allChecksPassed=true**，聚合单测、Rust、浏览器、Windows、Android、数据保留、GitHub 与便携包 8 项，保持各自适用范围。实际下载回读的 APK 又经 SDK 签名 / 对齐核验，`github-downloaded-apk-verification.json` 的 SHA256 同 `2F8A9B…`，v2 / v3 通过 |

APK SHA256 标识文件内容，签名证书 SHA256 指纹为 `40C95E2A527E537C9DA136667095B982F9402A969953D8F8C0D1A64BE34744A8`，二者分别记录。私钥和口令不进入公开证据或发布附件。本地 `.work` 回执不随源码上传；公开构建方法与验证边界见 [Android 0.5.0 记录](docs/research/android-v050.md)。

发布资产清单已由 `scripts/create-crossplatform-manifest.py` 生成，远端回验完成。原生样本限本机 Windows 与独立 Android API 35 模拟器，未测实体手机、全部 API 26+、ARM64 物理设备或 16 KiB 页面设备。选择器仅打开并取消，无对外发送或公共目录保存验证；持续后台下载、完整 Galgame 安装运行和 NSIS 实际安装均未验收。

## 最新增量：0.4.0 来源可靠性与便携迁移

| 检查 | 实际结果 |
| --- | --- |
| 工程与浏览器 | 前端类型和 E2E 类型检查通过；Vitest 62 文件 / 647 项、Playwright 83 项、Rust 96 项通过 / 2 项默认忽略。最后导航及简介修复另有 2 项浏览器、51 项相关单测通过；完整回归与最后定向回归分别记录 |
| 小说首页 | 正常桌面冷资料库显示真实推荐与封面；首 8 条分批、本页补齐、第二批失败保留结果和缓存时间由定向单测 / 浏览器回归覆盖 |
| 正篇检索 | 正常桌面输入“无职转生”，正篇 2013 排在蛇足篇 4325 前；索引未缓存和衍生版本均有提示，不自动用番外替代正篇 |
| 正篇正文边界 | 本轮源接口先后返回 408 / 500，首章公开错误标记已下架；繁体站返回不完整内容，未接入假回退，也未取得正篇完整首卷。见[专项记录](docs/research/lnovel-main-series-v040.md) |
| 原生 TXT / 内读 | 《文学少女》首卷 242,459 字节 / 83,192 字符，10 个目录项、阅读器 7 章节；第二卷 342,612 字节 / 118,813 字符，12 个目录项、阅读器 10 章节。两卷均正常 UI 下载与打开，第二卷由最终 E146CE… 程序在新目录实际生成 |
| 物理便携迁移 | 完整关闭并移动到含 `%20`、中文的新目录；最终程序直接使用相邻 Data，收藏和下载保留，首卷字节不变且恢复第一章阅读位置，未创建错误的百分号解码目录 |
| 导航 | 最终程序从小说详情返回后仍为小说、原 LNovel 来源及原检索词，重新搜索得到同一作品；原有 `<br>` 简介按纯文本显示 |
| Galgame | 真红原文合集、KUN / Shionlib / VNDB 定向 141 项通过；真实目录、3 个归档的 64 字节文件头与容量、捆绑 aria2 HEAD 通过；最终桌面确认 CLANNAD 多版本候选。未完成下载或运行游戏；后续被切换的详情页排除出文件目录验收 |
| 数据保留 | 原用户数据库 9 表逐表行数 / 内容哈希及完整性保持；3 个原媒体、23 个旧 EXE 哈希保持；未启动原用户资料库。桌面入口切至新版并沿用原 Data |
| 构建与打包 | 最终 EXE `E146CE109A20B2F29C69EA1A49C64851CAEFC8D863C227252D3270CDC51B0D40`；NSIS `59C5AB8E2CEA331CE0AB330F192D35DADB88C19004D6EC085E3F7113D7425745`；均扫描通过。11 项白名单便携 ZIP CRC / 每项哈希通过，不含用户 Data |
| 运行范围 | 全程 UIAutomation，无 CDP / 注入；两次正式桌面正常退出，无新增防护检测；安装包未实际安装，物理 exFAT 尚未验证 |

本地回执：`.work/v040-evidence/{engineering-verification,native-workflow,preservation-after,portable-archive}.json`；源实测见 `.work/gal-v040/` 与 `.work/novel-sources-v040/`。这些资料不随公开源码或便携包上传。2E97DF… 的首页 / 第一卷流程与最终 E146CE… 的迁移、第二卷和返回导航分别保留，不把前者冒充最终构建重下。

生产打包使用 `scripts/package-verified-release.ps1`；白名单 ZIP 使用 `python scripts/create-portable-archive.py release/v0.4.0`。迁移、升级和来源能力见[0.4.0 使用说明](docs/releases/v0.4.0-usage.md)。

## 最新增量：0.3.9 暖色电视图标

| 检查 | 实际结果 |
| --- | --- |
| 图标生成 | 16／24／32／48／64／128／256 像素 ICO、透明角与不透明屏幕、SVG 副本一致；`.work/brand-icons-tv-v039/verification.json` |
| 真实程序图标 | 从发布 exe 提取 32 像素图标，545 个全不透明像素与生成源的 RGB 最大差值为 0；`.work/v039-evidence/embedded-icon-verification.json` |
| 类型检查／生产构建 | 通过，桌面打包完成 |
| 浏览器定向流程 | 一个已有首页显示与详情流程通过；`.work/e2e/v039-brand-final/.last-run.json` |
| 原生视觉验收 | 最终 exe 的窗口与侧栏显示暖色小电视；隔离资料、Windows UIAutomation、无调试注入、程序已关闭；`.work/v039-evidence/native-verification.json` |
| 静态扫描 | exe `128C4E83FB46C35A77E90653BCAC8C0BD2C35137F9360F0792AEE58A0F1C16C9`，NSIS `851E05901FE48E97562E1170B236EC2D590D7EA3603BBC8F8A287D629A1120B0` 均通过；NSIS 未安装 |
| 数据保留 | 原 9 表／3 媒体／18 个旧 exe 保持，DB 完整性 ok；`.work/v039-evidence/data-preservation.json` |
| 桌面与便携包 | 桌面指向 START-ACGN-0.3.9.cmd 与新 exe 图标；ZIP 9,541,561 字节、10 条目 CRC 及逐项 hash 通过，不含用户资料 |

本轮只修改品牌资产、资源缓存标识、版本与交付文件，没有将 0.3.8 的 604 单测／80 浏览器等历史记录计作本次重新执行。发布路径：[私有 GitHub 0.3.9](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.3.9)。

## 最新增量：0.3.8 Galgame 完整资源整合

| 验证 | 结果与范围 |
| --- | --- |
| 全量单测 | 61 文件／604 项通过，`.work/v038-final-vitest.json` |
| 完整浏览器回归 | 80 项通过，`.work/e2e/v038-full-results/.last-run.json` |
| 最后 Galgame 回归 | 13 项通过，`.work/e2e/v038-final-galgame/.last-run.json` |
| Rust | 86 通过、2 默认忽略、0 失败；新增 JSON 来源使用相同代理边界 |
| 最终原生验收 | `.work/v038-evidence/native-verification.json` 全部通过；Windows UIAutomation、隔离测试资料，无 CDP、脚本注入或 Cookie 读取 |
| 实际数据传输 | 真红 ATRI 总长 3,781,414,904 字节，初候选收到 14,516,224；最终程序重启后继续到 22,020,096，并暂停；7z 魔数正确、独立版本目录、文件名正确。人为限速 256 KiB/s，不用于评价源站速度，未完整下载或运行 |
| 实际独立目录 | 最终 ShionLib 千恋万花显示官方中文与汉化组两个版本；源站哈希明确标注未校验本地文件；两源联合查询实际 7 候选；ATRI 修正为 3 候选，无 trial 误命中 |
| 最终静态扫描 | exe `6298FC5235A0A8FEC584703AE98D7D3ADD34BA61689C50E01B3D9AD2AC56E255`；NSIS `C997C9D294B818D61329F0090B51BCA4E60DA989470A2FD5DF5BEAC99129B48A`；`.work/security-audit/v038-release-final-scan.json`，NSIS 未实际安装 |
| 用户资料保留 | 9 表／3 媒体文件／16 旧程序保持，DB 完整性 ok；`.work/v038-evidence/data-preservation.json` |
| 桌面入口 | `START-ACGN-0.3.8.cmd` 使用原 `release/v0.3.2/Data`，图标取新 exe；`.work/v038-evidence/shortcut-verification.json` |
| 便携包 | 9,578,019 字节、10 条目白名单、CRC 及逐项 hash 通过，不含用户资料和游戏档案；`.work/v038-evidence/delivery-assets.json` |

最终程序与初候选身份、公开来源协议及限制详见 [0.3.8 交付记录](docs/research/galgame-v038-delivery.md)。发布地址为 [私有 GitHub 0.3.8](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.3.8)，最终远端及回验回执保存在本机 `.work/v038-evidence/`。

## 最新增量：0.3.7 Galgame 发现与资源

最终程序 SHA256 `C461B9EB29B7327271FB4F6B85A54529E389588F84889B71BF8955EE7924D781`，NSIS 为 `C729E4A6A586687DEB2897EAC5C5290E51A457746AA9EABA6E450BA8FD09953F`。最终程序以隔离测试资料完成 Windows UIAutomation 原生验收，未读取浏览器 Cookie，未使用 CDP／注入脚本或修改防护。安装包未实际安装。

| 验证 | 结果与证据 |
| --- | --- |
| 类型检查及生产构建 | 通过，桌面打包内含相同生产前端 |
| Vitest | 58 文件／487 项通过，`.work/v037-final2-vitest.json` |
| Rust | 86 通过／2 默认忽略／0 失败，未修改原生下载与阅读实现 |
| 完整浏览器 | 74 项通过，`.work/e2e/v037-final-full-results/.last-run.json` |
| 最后上下文修复回归 | 12 项通过，`.work/e2e/v037-final-context-results/.last-run.json`；覆盖 Galgame、来源导航、共用官网发行版本保留和直链任务的中文名称 |
| 实际原生来源 | 最终 exe 重启后恢复已保存来源作品，ATRI 58 条／安卓 28 条，CLANNAD 官方 32 条／中文 1 条；不再有动画跨季误提示，无外链批量下载按钮。`.work/v037-evidence/native-verification.json` |
| 静态扫描 | 最终 exe、NSIS 均通过；`.work/security-audit/v037-context-final-scan.json`；最终原生 session 无新增检测 |
| 原用户数据 | 9 个数据库表、3 个媒体文件、14 个旧 exe 保持，DB 完整性 ok；`.work/v037-evidence/data-preservation.json` |
| 桌面入口 | 指向 `START-ACGN-0.3.7.cmd`，图标取新 exe，继续使用原 `release/v0.3.2/Data`；`.work/v037-evidence/shortcut-verification.json` |
| 便携 ZIP | 9,565,661 字节，10 条目白名单、CRC 和逐项 hash 通过；不含用户资料。`.work/v037-evidence/delivery-assets.json` |

官方试玩／免费标记、具体语言和版本已按公开接口核对。原厂 LZH 仅检查 HEAD、Range、文件长度和文件头；没有将有限字节请求当作完整游戏下载。KUN 网盘的权限、存活与速度没有逐个验证。更多范围见 [0.3.7 交付记录](docs/research/galgame-v037-delivery.md)；源码与包上传至 [私有 0.3.7 发布页](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.3.7)。

## 最新增量：0.3.6 本地观看与统一作者搜索（验收及正式发布完成）

本轮最终交互为“同一搜索框输入作品名或作者名，直接看作品”，没有人物卡或预先选择模式。CBZ连续/单页阅读、全屏完整控件、TXT章节阅读、按作品目录及已下载同版接续已实现。最终正式程序的正常桌面、重启、数据保留和快捷方式已验收；[GitHub 0.3.6正式发布](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.3.6)及最终汇总已完成。下表区分工程测试、此前候选与最终程序；详细范围见[本轮记录](docs/research/local-viewing-v036.md)。

| 验证 | 当前证据与范围 |
| --- | --- |
| 全量Vitest | `.work/v036-unified-final-vitest.json`实际记录57个文件、450通过/0失败、success=true；覆盖作者姓名、来源版本、原生观看服务、章节解析及分组等，不代替真实桌面 |
| Rust | 本轮86通过/0失败/2默认忽略；包括归档读取/页序/边界、会话及视频Range等。默认忽略项不计为已运行通过 |
| 完整浏览器回归 | 67/67通过、4.1分钟，`.work/e2e/v036-unified-full-results/.last-run.json`为passed、failedTests=[]；固定响应覆盖不代表真实来源均可用 |
| 统一搜索缓存 | 初次缓存专项7项通过，`.work/e2e/v036-unified-cache-results/.last-run.json`为passed；最后空缓存/作者/历史返回7项定向回归22.1秒全部通过，`.work/e2e/v036-unified-empty-cache-results/.last-run.json`为passed |
| 官方作者API实查 | `.work/author-provider-live-smoke.json`：真实搜索入间人间取得人物6207，关联动画含安达与岛村/电波女与青春男，小说含说谎的男孩与坏掉的女孩；不把真实API结果当最终GUI已经通过 |
| 已修原生失败 | 初次本地页图失败对应1058…候选：整条`convertFileSrc`编码令路由`/page/`变为`%2F`；已改为只转换会话token再追加真实路由，测试替身同时采用官方整参数编码语义，旧失败保留 |
| 此前候选正常桌面 | `.work/v03-evidence/normal-v036-delivery/launch.json`为6D1B96886C123B210BF034EDA11461C1E238A580CA2C6E57EE02DA8709830438、PID38516、原032Data、无CDP/注入、防护开启；真实安达17页、连续滚动、全屏鼠标翻到第2页、返回恢复第2页已有截图/UIA |
| 候选证据限制 | 6D1B…仍含被用户否定的人物卡界面；`author-related-works`截图仅保留为历史，不作为最终统一搜索交互验收。该候选的扫描与运行不能移记到最终95D19A…程序 |
| 最终构建及扫描 | exe25,553,408字节，SHA256 `95D19AA77908C3E9056F5DE4E134D3C4D5BA8B7F5346165A78E342CD613403F4`；NSIS7,223,620字节，SHA256 `D0AFD2DD201473604821C2C18404205945F747DBC84665C3B003681BA1324A29`；`.work/security-audit/v036-unified-final-scan.json`两项退出0、防护开启、无新增检测，已打包，NSIS未安装 |
| 最终正常桌面身份 | `.work/v03-evidence/normal-v036-unified/launch.json`为正式`release/v0.3.6`同95D19A…、PID5620、2026-10-31T02:50:19Z启动、原032Data、无CDP/注入、防护开启；本次正常桌面复验使用该文件，没有移记旧候选证据 |
| 统一输入直接作品 | 最终session的`author-direct-work-results.json`/`.png`记录入间人间直接显示3部动画作品；`author-novel-results.json`/`.png`显示16项小说结果，其中1项标题相关、15项作者关联，不称16项全是作者作品。没有人物卡 |
| 漫画版本及第60话 | 同session的`manga-two-source-editions.json`和`manga-edition-chapter60.json`/`.png`实际查看不同来源版本、柚原もけ版75条目录及第60话22页信息；这是目录核验，没有重新下载全卷 |
| 最终漫画与正常重启 | `final-fullscreen-mouse-next.json`/`.png`实际全屏鼠标翻到第2页，`comic-continuous-final.png`显示连续阅读，`resume-page2-final.json`记录返回恢复第2页。PID5620正常退出0后，`normal-v036-restart/launch.json`记录同正式exe/原Data重启PID62636，`restart-resume-page2.json`/`.png`仍显示第2页；status无新增检测。用户已关闭GUI，不重开 |
| 数据与文件保留 | `.work/v036-evidence/data-preservation.json`为passed，DB完整性ok；10个来源ID保留，用户并行使用期间3条配置发生修改，保留当前值、不回滚也不称全表字节不变。原2任务/3资源/1作品/1外部ID/0本地索引保持，选版核验新增1作品（现2）；3个媒体payload（含CBZ）hash及12个旧exe不变 |
| 快捷方式 | `.work/v036-evidence/shortcut-verification.json`为passed：桌面入口指向START-ACGN-0.3.6.cmd与036exe图标，仍用原032Data；程序/安装包/清单已打包 |
| 便携ZIP | `.work/v036-evidence/delivery-assets.json`：`ACGN-Hub-0.3.6-windows-x64.zip`为9,556,150字节，SHA256 `8C1E8267F5D27DF0D451F9C21FCFE7CEE1DCBBC3C1AE9E2881F2D90ECEFDCD58`；10条目CRC及逐项hash通过、不含用户Data。VERSION附最终原生证据路径，exe/NSIS哈希保持上表 |
| 资产实际下载回验 | `.work/v036-evidence/github-draft-verification.json`为草稿阶段的实际下载passed回执：7资产大小/SHA256/API digest全部一致，下载ZIP10条目白名单/CRC/每项hash/noData、VERSION/SHA9项及外层6项校验通过；保留该阶段isDraft=true历史事实 |
| 私有源码及正式发布 | [正式发布远端核验](.work/v036-evidence/github-published-verification.json)为passed，仓库private=true、isDraft=false、非预发布，7资产远端metadata与上述实际下载hash一致；正式`v0.3.6`标签固定`427bbe48e646169e8aad8da63f8352abd2e01ac5`，发布核验时main/tag一致，后续main仅补发布文档回执 |
| 最终汇总 | [verification-final.json](.work/v036-evidence/verification-final.json)已实际生成、allChecksPassed=true，聚合450unit/86Rust（另2忽略）/67完整E2E/最后7项、最终正常桌面漫画与直接作品搜索/第60话目录/重启、数据、快捷方式、ZIP和GitHub；报告scopeLimits保留TXT/接续/视频的实际验证边界 |

旧用户文件不自动移动或重打包；阅读只读原始内容。漫画/小说接续只使用同作品同版、归属有效且已完成的文件；自动倒计时只在实际阅读到末尾且内容加载成功后触发。TXT阅读及自动接续主要通过固定响应场景验证，不称原生全卷下载与接续已实测。内置视频的模拟控件测试不证明本机所有编解码/字幕均可用，NSIS未实际安装。0.3.5及更早验收保持原日期、构建哈希和适用范围。

## 历史增量：0.3.5 真实书籍发现与流程修复（验收与正式发布完成）

已完成最终源码全量回归、构建、扫描、本地清单、真实35分钟漫画热门自动刷新、正式便携程序重启/正常退出、桌面入口、7附件实际下载回验及正式发布远端核验。最终汇总已实际生成并通过。不同候选的正常桌面证据分开标明；[本轮完整说明](docs/research/discovery-and-fixes-v035.md)保存接口依据、完整身份及验证范围。

| 项目 | 当前范围/待填结果 |
| --- | --- |
| 书籍发现与分类专项 | 16项书籍provider和9项Bangumi分类回归已有通过回执；真实六组合公开请求见 `.work/book-discovery-provider-live.json`，不是全站可用率 |
| 下载文件打开专项 | helper6项通过；原2项打开E2E加旧A/新B成品归属回归通过。首轮测试误拦.vue CSS失败与修正回执分别保留；模拟测试不代替系统播放器实际播放 |
| 其它专项 | 首页/书籍8项E2E、缓存13项、评分34项、catalog14项、来源管理2项E2E已有回执，最终完整套件另行52/52通过 |
| 本地记录P1与精确来源 | 存储失败保成品、取消A→新B复用路径、实时ownedOutputPath及同类型RSS的sourceId精确选择均已纳入最终390项unit/52项E2E；不宣称真实桌面满盘测试 |
| 全量TypeScript / Vitest | 源码及E2E TypeScript退出0；51文件/390通过/0失败，[Vitest回执](.work/v035-vitest-stable.json)及[计数汇总](.work/v03-evidence/normal-discovery-v035/automated-checks.json) |
| 全量Rust | 74通过/0失败/2默认忽略，直接调用退出0。首次stderr/Tee包装层错误返回1后直接调用复核，未抹去包装失败；[日志](.work/v035-rust-tests.log)及计数汇总分别保留 |
| 完整浏览器E2E | 52/52通过，2.3分钟、单worker，含一个48轮固定响应混合压力场景；[完整日志](.work/e2e/v035-release-final.log)、[报告](.work/e2e/v035-release-final-report/index.html)。该压力场景不是35分钟原生计时观察 |
| 最后文案校对 | KUN公开v1匿名目录提示澄清后，相关18项unit与7项来源E2E通过，17.3秒；[文案回归](.work/e2e/v035-wording-final.log)，没有功能改动 |
| 最终产物/扫描 | exe25,170,944字节，SHA256 `7F00CED820F1758FA35DC09858805E9AAC32EB9017FF24CD84DF40087809E7A1`；NSIS7,094,473字节，SHA256 `7494F6EE693AEBAD55D174DEE2339A426C0B87CB8CC4D11EEEF7809BA7E7FA1C`。两项[最终扫描](.work/security-audit/v035-release-final-scan.json)退出0、防护开启、无新增事件；NSIS未安装 |
| 最终正常桌面 | 最终7F00…/PID32412、原032Data、UIA-only；[启动身份](.work/v03-evidence/normal-discovery-v035-final/launch.json)，真实文学少女热门24部/8.5分、漫画21部，[最终小说截图](.work/v03-evidence/normal-discovery-v035-final/light-novel-loaded-final.png) |
| 前一候选桌面边界 | 84F8458C…候选的漫画21→45分页、付丧堂7高分9.1/详情/来源建议、精确类别参数、2条下载记录及MKV打开命令成功记录于 `.work/v03-evidence/normal-discovery-v035`。观察到OpenWith，不能称已播放；这些操作不混作最终7F00…的全部验收 |
| 真实35分钟自动刷新 | **passed=true**，elapsed2101.92865秒，71样本全部valid；UTC17:48:58.344→18:24:02.916，同PID32412/漫画/热门保持，页脚01:48:20→02:18:39自动前进1819秒，无失败或helper干预，keepAwakeReleased=true。[唯一观察汇总](.work/v03-evidence/normal-discovery-v035-final/refresh-observation-20261030T174858324Z-1dfb4e2b/summary.json)、[结束截图](.work/v03-evidence/normal-discovery-v035-final/passive-timer-final.png)；该次status无新增检测 |
| 数据保留与本地清单 | 最终正式程序重启后再次只读核对：10来源/2任务/1作品/2资源/1外部ID/0本地索引共6表原样、DB完整性ok，MP4/MKV内容hash及旧10个exe保持；[18:26:39Z回执](.work/v03-evidence/normal-discovery-v035/data-preservation.json)。release/v0.3.5已带notice5小文本并列清单/校验 |
| 便携ZIP | 已生成 `ACGN-Hub-0.3.5-windows-x64.zip`，9,389,201字节，SHA256 `EEE43144C524E075F543326753412E87F9295110699A2069A41411384CA32EC4`；10条目CRC通过、全部内部文件hash匹配、不含用户Data，[交付资产核验](.work/v03-evidence/normal-discovery-v035-final/delivery-assets.json)，已在正式Release发布 |
| 私有源码与标签 | 验证文档提交 `c989cb23fc227a98cfa844338a1b23a6984b2d57` 已推main；annotated tag v0.3.5 peeled同一提交，发布核验时main/tag一致，仓库private=true。标签固定，后续main文档回执不改生产代码 |
| 正式Release附件 | 7资产已实际下载，大小/SHA256全部匹配，下载ZIP的10条目CRC与内容白名单通过，无Data/媒体；[下载回验](.work/v03-evidence/normal-discovery-v035-final/github-draft-verification.json)及[正式发布核验](.work/v03-evidence/normal-discovery-v035-final/github-published-verification.json)均passed=true。isDraft=false，非prerelease，正式时间18:30:35Z |
| 正式便携程序重启 | [restart-verification.json](.work/v03-evidence/normal-discovery-v035-final/restart-verification.json) passed=true：release/v0.3.5/ACGN-Hub-0.3.5.exe同7F00…、原032Data、PID54160；UIA实际两完成记录/文件名/打开按钮，文学少女与链锯人精选/排序/封面墙正常、首屏封面已目视加载；正常退出0，关闭前后无新增检测、防护开、无CDP/注入。未做成品播放测试 |
| 桌面快捷方式 | [shortcut-verification.json](.work/v03-evidence/normal-discovery-v035-final/shortcut-verification.json) passed=true：桌面ACGN Hub.lnk指向START-ACGN-0.3.5.cmd，图标取035exe；原032Data不变、旧lnk已备份 |
| 正式发布与最终汇总 | [v0.3.5正式发布](https://github.com/CidneyAurum/ACGN-Hub/releases/tag/v0.3.5)已完成；[verification-final.json](.work/v03-evidence/normal-discovery-v035-final/verification-final.json)于18:30:48Z实际生成，allChecksPassed=true，完整聚合工程/扫描/长观察/重启/桌面/数据/ZIP/GitHub，不改变各项原验证边界 |

书籍源5项实际审计已完成，见[审计报告](docs/research/source-audit-v035-books.md)：中文漫画两个来源实际页图及繁中对白、LNovel正文、IA准确版本公开TXT均有证据；MangaDex原作《葬送的芙莉莲》当前feed为空，独立同人的成功图片没有记为原作成功。旧版本的整章下载、改名和BT证据保持原日期与文件身份。

## 历史增量：0.3.4 成品自动命名（发布验收完成）

本轮用户要求在下载完成后将文件改成可读名称。源码已实现默认开启的 aria2 单文件完成命名、同目录修改且保留扩展名；不能确定作品/集数时保留原名，多文件逐项预览，qBittorrent 不直接改名。命名独立状态不会将已完成下载改为失败。

| 验证 | 当前证据与范围 |
| --- | --- |
| 源码 TypeScript | `npm run typecheck` 退出0；完成命名 UI 与现有源码合约一致 |
| E2E TypeScript | `npx tsc --noEmit -p tests/e2e/tsconfig.json` 退出0 |
| 命名专项 | 修正固定样本后3/3通过，10.6秒；`.work/e2e/v034-naming-target-retry.log` |
| 完整浏览器回归 | 29/29通过，1.3分钟，单worker；[完整日志](.work/e2e/v034-naming-full.log)、[HTML报告](.work/e2e/v034-naming-full-report/index.html)，`.last-run.json`为passed/failedTests=[] |
| 首次专项失败 | 2过1失败；命名失败样本的files误沿用另一个原路径，因此原名搜索正确匹配两条；只改测试数据，首轮`.work/e2e/v034-naming-target.log`及失败trace保留 |
| 完整前端测试 | Vitest46文件/282项通过，单worker，15:49:24，18.26秒 |
| 完整Rust测试 | 73通过、0失败、2默认忽略；Windows junction实测通过，file symlink创建遇权限1314，仅验证防御分支 |
| 最终构建/扫描 | exe25,304,576字节，SHA256 `4CB9F77A28718A0EB307BC49BD3B5F24ACC0B63D74DEC7292FDC76AFD9D592FA`；NSIS7,021,828字节，SHA256 `1114406E109DF155FBD98E98EB08D8FA72D5F0CE27F4C6D9BBBDFBD6D88BA0FA`；[本轮扫描](.work/security-audit/v034-naming-final-scan.json)两项退出0、无新检测，未实际安装NSIS |
| 实际文件命名 | 原文件同目录改为“学生会也有洞！ - 第01话 [简中] [HEVC].mp4”，416,074,928字节，SHA256保持 `429D0C803E3772100CA04D4253D17E13793A161C0DBF035DF670D61E97C6B2FB`；[after.json](.work/v03-evidence/normal-naming-v034/after.json)，397/397片[复核通过](.work/v03-evidence/normal-naming-v034/piece-verification.json) |
| 数据库与重启 | 命名相关路径及记录一致，其余字段保持，0待恢复journal；无原本存在的本地索引行，mappedLocalIndexRows=0；首次正常关闭后以发布exe重启，完成记录/原名/现名及updated_at不变，[restart.json](.work/v03-evidence/normal-naming-v034/restart.json) |
| 防护与发布 | PID26224和重启PID40864均仅UIA，未用CDP/注入；Defender开启，08:14:22Z及08:16:49Z无新增检测，后者进程存活；release/v0.3.4及桌面升级入口已就绪，沿用原032Data |

浏览器覆盖默认设置持久化、可靠单集名称预览、手动编辑与固定扩展、多文件选择第02话不套第01话、未关联保留原名、qBittorrent提示、原名搜索、冲突命名仍为下载完成。新命名最终证据集中在[0.3.4验证](docs/research/download-naming-v034.md)；下述0.3.0–0.3.3记录作为各自构建的历史证据保留。

自动检查计数回执：[automated-checks.json](.work/v03-evidence/normal-naming-v034/automated-checks.json)。本轮数据库改名前在线备份已保留。首次同名确认误标restart的JSON已标invalid并单独保存，不作为重启证明；首轮打包版本标签错误亦未执行/扫描/发布。真实改名与重启均按0.3.4本轮文件身份记录，详细证据见[命名验证](docs/research/download-naming-v034.md)。

最终[汇总证据](.work/v03-evidence/normal-naming-v034/verification-final.json)allChecksPassed=true：10条来源配置、1条作品、1条资源及0条本地文件索引保持，数据库integrity_check=ok，交付4个文件逐一匹配清单。08:16:49Z存活观察后，发布程序于08:17:11Z正常退出code0；较旧0.3.3实例也于随后正常退出，不能声称整个验收期间没有旧实例。[最终运行记录](.work/v03-evidence/normal-naming-v034/final-runtime.json)明确正常退出，不要求保持运行或重开已关闭窗口。

**最新高清结果：** 用户要求更高清后，已实际取得同一投稿的 1920×1080 整集，297,193,506 字节、1772.2秒，首中末解码通过，SHA256 `C82BD498A17F5F64C494CF49E531B402EA48CF92FC5C923D4CDC009F112AF3ED`。旧360p是实现档位，不是本次投稿的匿名上限。高清成品、源码策略、测试及与旧App记录的区别见 [高清验证](docs/research/hd-quality-verification.md)。

记录日期：2026-10-29，更新至2026-10-30，Windows x64。最终交付为1EC07C构建：正常重启读取完成记录、显示实际1080p资源、打开本地浏览器预览，防护开启且观察窗口无新增检测。A68D的真实整集下载/解码/重启、漫画整章及取消证据保留；高清整集为另一次独立工具下载，不能混记为新构建整集重下。最终身份与边界见第8节。

## 1. 已验证的实际目标成品

作品身份为 Bangumi TV `554779`《学生会也有洞！ / 生徒会にも穴はある！》，别名《脑洞学生会！》。来源是普通公开投稿 `BV1UqHi6uEie`，没有使用 Cookie 或登录。

本次 App 正常 UI 完成的文件：

```text
D:\ACGN\.work\normal-video-profile\Files\Library\Anime\「脑洞学生会！」第1话【中文字幕】\「脑洞学生会！」第1话【中文字幕】.mp4
```

| 检查 | 结果 |
| --- | --- |
| 完整文件大小 | 73,446,668 字节 |
| 时长 | 1,772.2 秒 |
| 视频 | H.264，640 × 360，约 23.98 fps |
| 音频 | AAC，48 kHz，双声道 |
| 抽样解码 | 0、886.1、1767.2 秒附近均 exit 0、无错误 |
| SHA-256 | `0F7B9B2721536BF5A1E186A8C45803D0482CD9BA14015B932E196B609E41B5B7` |

本次成品检查记录为 [app-video-verified.json](.work/v03-evidence/normal-resume/app-video-verified.json)，完成页面见 [app-video-completed.png](.work/v03-evidence/normal-resume/app-video-completed.png)。最终 A68D 构建的正常 UI 实际下载、音视频合并和输出发布已通过，运行身份与流程见第 5 节。

此前独立 yt-dlp + FFmpeg 成品另存于 `D:\ACGN\Library\Anime\脑洞学生会\脑洞学生会 - 第01话.mp4`，原始证据为 [requested-public-video-verified.json](.work/v03-evidence/requested-public-video-verified.json)；该独立文件发布后也经只读 SHA-256 复核。两份成品字节数和 SHA-256 一致。此次新增的 App 成功证据覆盖正常 GUI 下载，不是保存种子、目录响应、25 秒片段或其它动画，也没有用独立 CLI 文件代替。

## 2. 公开投稿桥接的工程检查

新增正式能力：普通公开 BV 投稿 inspect / download / cancel，前端接入进度与结果；来源关键词结果包含上传者、时长及片段/合集警示。

- Python 语法检查通过；固定匿名选项本地断言通过：不读取 Cookie/浏览器账户/netrc，1 MiB HTTP 分段，25 秒 socket timeout，5 次重试。
- 历史A68D固定360p；用户高清反馈后取消该限制，优先公开可读取的AVC/M4A（默认上限1080p）。当前inspect对所选流读取检查，返回实际画质；1080p成品另有高清验证，不将列表当作下载承诺。
- 注册原生命令后 `cargo check --lib --offline` 通过。
- 使用仓库 MSVC / Windows SDK 环境，`cargo test --lib --locked public_video::tests --offline` **3 / 3** 通过：普通 BV/分P白名单、取消仅作用指定注册任务、MP4 冲突保护与无覆盖发布。
- 该轮前端 typecheck 及公开投稿 provider / discovery 专项 **18 项**通过。
- A68D阶段工程快照：41文件/204项Vitest、37项Rust通过（1项忽略）、Python9格式+4恢复，17浏览器场景跨运行覆盖。当前高清阶段检查为205项Vitest、39项Rust通过（1项忽略）、Python10格式+4恢复；高清专项与最终原生检查见第8节，不把浏览器模拟结果当公网成品。
- 下载页 MP4/CBZ/TXT 合并统计、筛选、空态和实际百分比，以及窄范围原生媒体打开命令已纳入回归；正常 UI 下载/完成现另有真实证据，视频打开行为仍需单独核验。

证据：[public-video-bridge-local-checks.json](.work/v03-evidence/public-video-bridge-local-checks.json)。这些检查没有再次联网下载整集，没有启动被拦截 GUI，也不证明安全软件检测是误报。

恢复检查见 [public-video-recovery-checks.json](.work/v03-evidence/public-video-recovery-checks.json)：实际使用 yt-dlp 在本机 loopback HTTP 服务验证 Range 续传，没有公网请求、GUI 或整集重下。设置 `continuedl=true`，最多 3 次外层恢复（首次加恢复共 4 轮），总原生处理上限 1800 秒；403/412/429 再解析次数为 0。这证明局部恢复机制，不证明目标公网整集完成。

续传修正后的程序、NSIS 与对应静态扫描已落盘，文件身份见第 3 节；新的 normal-resume 已完成公网目标整集，成品通过解码，见第 5 节。不能沿用较早构建的静态结果，也不能将本机工程回归替代这份公网生产证据。最新 Rust/Python 工程回执为 [native-final-checks.json](.work/v03-evidence/native-final-checks.json)。

最终前端回执见 [frontend-final-checks.json](.work/v03-evidence/frontend-final-checks.json)：`npx playwright test` 退出 1，17 项中 16 项通过；唯一失败项为发现页放送表/封面点击流程的全局 `Test timeout of 30000ms exceeded`。随后仅筛选该项重跑，产品、测试、固定响应与超时设置均未改，单项耗时 11.0 秒并退出 0。该记录保留整套超时事实，不把最新 `.last-run.json` 的单项成功当作完整 17/17 回执；未独立证明超时根因。浏览器的站外请求和原生视频边界采用固定响应，不能证明真实站点或公网下载完成。

## 3. 已知安全拦截与生产验证边界

在原生漫画下载诊断中，Defender Operational 的 1116 / 1117 事件与同一程序、PID 和时间对应：检测为 `Behavior:Win32/LummaStealer.CER!MTB`，随后对测试 `acgn-hub.exe` 执行删除处置。进程退出不能继续当作 Rust 普通异常或整章下载成功。

- 已停止重复启动被拦截 GUI；未关闭防护、增加排除或改名规避。
- aria2 官方发行物、yt-dlp / imageio-ffmpeg 官方 wheel 与本机对应代码/二进制已核对；Cargo 缓存也有完整性检查。
- 来源和字节一致不等于行为安全审查完成，不能据此直接判定误报。
- 2026-10-29 23:34 的本次发布文件 Defender 自定义扫描退出码 **0**，输出“found no threats”，检查窗口内没有新增检测事件。扫描未执行应用。
- 随后一次正常窗口、独立资料库、防护开启、无 CDP 的漫画 UI 下载流程通过；最终续传构建也另有公开投稿整集正常 UI 下载与解码成功证据，见第 5 节。单项流程不能代替所有功能或长期运行结论。

本次静态扫描对应文件如下；源码或构建变化后不能沿用这一文件的结果。

| 项目 | 值 |
| --- | --- |
| 路径 | `src-tauri/target/release/acgn-hub.exe` |
| 版本 / 大小 | 0.3.0 / 24,498,176 字节 |
| 构建文件时间 | 2026-10-29 23:33:31（UTC+8） |
| SHA-256 | `5AA70E23439B24CD736A8F86E05A89C63B165BFBAEEDAD480802F843BE9305A4` |
| 扫描窗口 | 2026-10-29 23:34:03–23:34:05（UTC+8） |

原始扫描证据为 [v030-custom-scan.json](.work/security-audit/v030-custom-scan.json)。历史拦截、组件摘要和已知边界见 [security-interception.md](docs/research/security-interception.md)。正常 UI 漫画通过不抹去历史拦截，也不能直接判定误报。

### 续传修正后的程序与安装包静态扫描

2026-10-30 00:30:42–00:30:52（UTC+8），对新程序和 NSIS 安装包分别执行 Defender 自定义静态扫描，两项均退出 **0**、报告未发现威胁，检查窗口内没有新增检测事件。扫描没有执行应用或安装 NSIS。

| 文件 | 大小 | SHA-256 |
| --- | --- | --- |
| `src-tauri/target/release/acgn-hub.exe`，0.3.0，00:30:23 构建 | 24,588,288 字节 | `A68D22165AF939500684E5E0F429CD30722B60AFF9A73523C857F33E98A3C2EA` |
| `src-tauri/target/release/bundle/nsis/ACGN Hub_0.3.0_x64-setup.exe`，00:30:22 构建 | 6,850,346 字节 | `C8ED03D00DEFA923D7D04516A55ADDC4F2B3F1B4F14D7FF7D0A738B916FEC48D` |

证据：[v030-recovery-bundle-scan.json](.work/security-audit/v030-recovery-bundle-scan.json)。这两份文件与上表较早程序、先前正常漫画/视频 UI 运行各有独立身份；本次静态扫描不证明整集下载或安装流程完成，也不构成历史行为检测为误报的结论。

## 4. 用户目标的来源边界

| 路径 | 已确认的实际结果 | 没有据此声称 |
| --- | --- | --- |
| B 站公开投稿 URL | 独立工具和最终 App 正常 UI 均完成目标整集；成品解码通过，真实取消另有证据 | 匿名关键词自动搜通、1080p 可下载或所有投稿都可下载 |
| B 站匿名关键词搜索 | 同机 API 412，官网 200 为验证码页，没有有效搜索结果 | 自动关键词检索已搜通 |
| 蜜柑 / AcgnX | 目标 EP01–04 的真实 BT 目录；Mikan 4064 与 Bangumi 554779 已核对 | Torrent 的 HTTP URL 是视频直链 |
| 真实目标 BT 任务 | 本轮记录 error 7，下载 0 字节，0 连接 / 种子 | BT 内容已完成传输 |
| CopyManga 原作 | 准确 path `naoodngxueshenghui`，233 章；第 1 话 17 页已在正常 UI 下载并生成 CBZ，见第 5 节 | 所有章节/来源或最终新构建均已验收 |
| Archive 的目标别名检索 | CM/PV 与 25.04 秒 Media History，未找到目标正片 HTTP | 片段可替代目标视频 |
| 官方配信站 | 找到对应官方观看页面 | 页面 URL 可作为 MP4、或可以绕登录/DRM下载 |

目标来源参数在 [requested-title-resource.json](.work/real-workflow/requested-title-resource.json)；失败 BT 记录在 [requested-episode-download.json](.work/v03-evidence/requested-episode-download.json)。[目标来源核对](docs/research/naodong-student-council-sources.md)描述的是当时目录查验，不覆盖随后公开投稿成品成功的结果。

对《葬送的芙莉莲》的真实只读检查曾修复来源匹配和 Archive 截断顺序，不能拿另一部作品的链接代替用户当前目标。

## 5. 0.3 已记录的界面与原生局部流程

### 正常 UI 的目标漫画整章成品

在 fresh `.work/normal-ui-profile` 中正常启动窗口（PID 53276），不使用 CDP、远程调试或注入，实际操作“搜索脑洞学生会 → 选择原作 → 读取 233 章节 → 第 1 话 → 下载 17 页 → 生成 CBZ”。成品 **3,957,320 字节**，SHA-256 为 `4001481CBFCCF44E5B1B73F18FDB5E255086A5FFB4ED3A914365A0E12102ECFB`；ZIP CRC 与全部 17 页 PIL 解码通过。

截至 23:43:19，进程仍存活，检查窗口内没有新增 Defender 1116/1117 事件。证据：[chapter-verified.json](.work/v03-evidence/normal-ui/chapter-verified.json)、[manga-completed.png](.work/v03-evidence/normal-ui/manga-completed.png)。这一结果对应当时测试构建和流程，不能推广为之后重建的公开投稿下载或全部 App 功能已通过。

### 正常 UI 的公开投稿解析与真实取消

2026-10-30，正常窗口、无 CDP 的独立资料库中，完整投稿 URL 可匿名解析到目标第 1 话、29:32 时长与上传者，显示游客 360p 后开始实际 MP4 下载。约 1% 时执行取消，自有 Python PID 34108 退出，清理本次临时目录，没有留下最终 MP4；主程序存活，该检查窗口无新增 Defender 事件。证据：[取消前子进程](.work/v03-evidence/normal-video/children-before-cancel.json)、[取消后子进程](.work/v03-evidence/normal-video/children-after-cancel.json)、[video-cancelled.png](.work/v03-evidence/normal-video/video-cancelled.png)。

该次视频 UI 运行身份由 [launch.json](.work/v03-evidence/normal-video/launch.json)记录：SHA-256 `876AA86A9ECB18A5B9B885E1A901CE891D1472F3FB47EE9B14D5393B4E3E84A8`、PID 53620，防病毒和实时防护开启，无远程调试/CDP/脚本注入；它与第 3 节较早静态扫描文件的哈希不同，不能混用扫描身份。

第二次整集 App 下载在约 **40%** 时失败，错误为分段读取不完整（`3372 bytes read / 1035103 more expected`），5 次重试后放弃，**没有产生成品**。证据：[video-network-failure.png](.work/v03-evidence/normal-video/video-network-failure.png)。截至 2026-10-30 00:12:55，PID 53620 持续存活、没有新增 Defender 事件，之后正常关闭。这次失败属于已记录的网络传输失败，不能写成整集通过，也不能与早前安全软件处置混为一谈。

同任务内保留暂存分段、有限网络续传与 URL 刷新已实现并通过上述本机恢复检查，不对 403/412/429 自动再解析；UI 已接续传说明。新构建已完成并静态扫描，normal-resume 公网目标整集也已完成，详见下节。BV 号曾被应用相似度过滤的问题已修并加回归；不把修复或模拟边界测试当实际传输完成。

另有 [cleanup-after-failure.json](.work/v03-evidence/normal-video/cleanup-after-failure.json)确认旧失败流程结束后，包含隐藏项的剩余文件与自有 stage 数均为 0；[runtime.log](.work/normal-video-profile/Logs/runtime.log)保留正常关闭记录，不能将这次关闭误记为外部异常终止。

匿名关键词检索是另一个未通过的边界：[bilibili-anonymous-search-20261030.json](.work/security-audit/bilibili-anonymous-search-20261030.json)记录同机官方 API HTTP 412，普通 User-Agent / Referer 仍为 412；官网 HTML HTTP 200，但标题为验证码页、BVID 数量为 0、没有搜索结果。没有发送 Cookie、登录、处理验证码或指纹模拟，不能宣称自动关键词检索可用。

### 最终构建正常 UI 的目标整集 MP4

2026-10-30 00:32:19 正常启动最终 A68D 构建，PID **35708**，复用隔离的 `.work/normal-video-profile`，未使用 CDP、远程调试或注入，防病毒与实时防护均开启。[launch.json](.work/v03-evidence/normal-resume/launch.json)的 SHA-256 与第 3 节续传程序静态扫描身份一致。

实际使用“下载页粘完整 BV URL → 自动转到公开投稿来源 → 确认目标候选 → 29:32 / 游客 360p → 下载”流程，最终显示完成并发布 MP4。文件 **73,446,668 字节、1,772.2 秒**，H.264 **640 × 360**、AAC 48 kHz 双声道；0、886.1、1767.2 秒附近抽样解码均退出 0、无错误。SHA-256 为 `0F7B9B2721536BF5A1E186A8C45803D0482CD9BA14015B932E196B609E41B5B7`，与先前独立成品一致。证据：[app-video-verified.json](.work/v03-evidence/normal-resume/app-video-verified.json)、[完成页面](.work/v03-evidence/normal-resume/app-video-completed.png)、[准确候选](.work/v03-evidence/normal-resume/final-bv-candidate.png)。

截至 **00:42:26**，[status.json](.work/v03-evidence/normal-resume/status.json)记录主程序仍存活、检查窗口内没有新增 Defender 1116/1117 事件。这份正常 UI 成功结果保留先前网络失败与 CDP 诊断拦截事实，不能据此把行为检测认定为误报。此次整集成功也不证明运行中必然触发过外层恢复，恢复本身另有本机 Range 回归证据。

### A68D 正常重启后的完成记录

下载运行正常关闭后，同一 A68D 程序于 **08:02:53** 复用该隔离资料库正常启动（PID **60352**），仍无 CDP、远程调试或注入且防护开启。[重启身份](.work/v03-evidence/normal-restart/launch.json)与上述程序一致；进入下载页完成筛选后，目标 MP4 仍显示已完成 **100%**、1 个完成任务、原输出路径，文件 SHA-256 仍为 `0F7B…B5B7`。证据：[completion-after-restart.png](.work/v03-evidence/normal-restart/completion-after-restart.png)。

截至 **08:07:56**，[重启状态](.work/v03-evidence/normal-restart/status.json)为存活、无新增 Defender 事件；随后正常关闭，[runtime.log](.work/normal-video-profile/Logs/runtime.log)中 PID 60352 保留 close requested、destroyed、exit 与 event loop returned code 0。点击“打开文件”没有界面错误，但播放器未出现，因此打开行为尚未通过。当前针对 Windows 规范化路径兼容问题作最小修正，后续构建需对应新的文件身份、扫描及打开验证；不重下整集，不将 A68D 的下载证据改记为新构建实际重下。

### 较早的局部界面检查

[.work/v03-evidence/results.json](.work/v03-evidence/results.json)记录了重做阶段 5 项局部通过：真实放送表/封面解码、作品封面点击与在看进度重载、CopyManga 精确原作章节、HTTP 字节校验、内置 BT 父子 GID 与本地 WebSeed。

这些结果发生在当前最终桥接加入前，且本地 WebSeed 并非目标公网种子；不代表当前发布构建的全部生产流程已通过。图片、真实源目录和目标视频成品各有不同范围，不能只汇总一个“passed”就得出全应用可用。

## 6. 历史回归与数据保护

旧 0.2 阶段曾记录 152 项 Vitest、25 项 Rust、8 条固定响应界面流程与 1 条启动恢复专项，以及隔离资料库中的 SQLite/事务/整理/Range 续传等检查。这些是历史回归证据，**没有作为 0.3 本轮最终验收重新计数**。旧 `release/` 中的 0.2 程序、安装包及其旧 SHA-256 不再列为当前交付物。

数据保护实现继续保留：SQLite 不静默切换存储；旧记录先预览再导入并跳过冲突；原文保留；活动任务暂停；输出文件不覆盖；清理仅作用本次拥有的临时目录。全量工程测试与安装包验收结果需与最终构建另行对应。

## 7. 本轮验收范围与待验证项

本轮最终范围为本机便携式程序真实完成目标整集、校验成品解码，并正常重启确认任务记录。NSIS 仅打包与静态扫描，未实际安装；不将改动现有安装或注册表列为本轮必须完成项。

1. 最终续传构建的公开投稿 MP4 正常 UI 下载已完成，对应第 3 节文件身份及扫描、第 5 节成品证据，不覆盖已经记录的正常 UI 漫画结果。
2. 防护开启且无 CDP 的正常 UI 准确候选 → 游客画质说明 → MP4 成品与完成页面已通过；匿名关键词搜索仍受 412/验证码限制。
3. App整集/解码与A68D重启记录已通过；历史默认Xmp未响应，最终MP4改为本地浏览器预览，已观察到窗口、正确时长和播放控件。约1%时真实取消已通过；恢复与输出冲突另有工程证据。
4. 小说 TXT、其它来源/章节和后续构建的运行边界继续单列，不因本轮便携式程序单项通过而宣称全部通过；目标漫画一次正常 UI 整章/CBZ 已单独通过。
5. NSIS 安装行为未验证，仅保留打包及静态扫描结果，不把未执行的安装测试写成已通过。

## 8. 最终高清交付构建

- 程序SHA256：`1EC07CE74907FD14CE301F02906EF6D18823F27F00CFB37A5F0144231E95608B`，24,613,376字节。
- 安装包SHA256：`B37C1C04748C99A3ABDCA672E8DEE45FEF67B22B289C4F63B95A3E3E809A73B6`，6,855,001字节。未实际安装。
- [最终静态扫描](.work/security-audit/v030-hd-preview-final-scan.json)两个文件均未检出；[正常启动身份](.work/v03-evidence/normal-hd-preview/launch.json)对应同一程序，PID23660，无远程调试/注入，防护开启。
- 正常启动后完成记录保留；点击打开文件后实际出现Edge本地预览窗口，UIA读取时长1772.2026秒与播放/暂停控件。[预览证据](.work/v03-evidence/normal-hd-preview/playback-verified.json)中的进度值为0，不将此说成已经播放过若干秒。
- [资源页截图](.work/v03-evidence/normal-hd-preview/actual-1080p-resource.png)及[辅助功能快照](.work/v03-evidence/normal-hd-preview/last-accessibility.json)实际显示1080p；本次没有再次通过App重下整集。
- [运行状态](.work/v03-evidence/normal-hd-preview/status.json)为存活、无新增1116/1117，随后正常退出，runtime.log保留对应PID的exit code0。
- 高清成品为297,193,506字节、1920×1080、29:32，首中末解码通过，另有[高清本地浏览器预览](.work/quality-research/hd-browser-preview.json)读取正确时长。[完整高清验证](docs/research/hd-quality-verification.md)区分文件与应用检查。
- 当前检查：41文件/205项Vitest；39项Rust通过、1项外网probe忽略；Python格式10项与恢复4项通过。高清相关浏览器3项通过，画质后缀后专项MP4流程通过；历史17场景跨运行覆盖按原始记录保留。
- 交付文件及校验和在[release/v0.3.0](release/v0.3.0/使用说明.md)，不带用户DB、测试profiles或媒体。关键词匿名搜索412/验证码、其它来源覆盖和未安装NSIS限制保留。

## 9. 0.3.1 新增漫画源交付

- 新增 MangaBZ（中文日漫）、WeebCentral（英文漫画）、快看官方公开免费章节，默认停用；保留已有来源和凭据，v17只补充缺失预设。旧localStorage来源仍非空/损坏时自动补充会跳过，可在来源管理手动添加预设。
- 第一份 `D01B3468…ECE2BD` 构建在正常UI完成 MangaBZ《葬送的芙莉蓮》第1话39页和快看《怦然心动》第1话151片，CBZ分别9,357,847和20,870,265字节，ZIP CRC与全部页面解码通过。快看全部宽1280。
- 同次真实UI发现WeebCentral正常详情页的Cloudflare被动脚本被误判为挑战。已修复，补全新provider和真挑战拒绝回归；没有执行脚本或绕验证。
- 最终程序SHA256为 `8DABCBD80AF334490F5C81357EACE124AE5A1A82F1685F3C7A6671A2BC568BA5`，24,626,176字节；安装包 `C40897ED1CB0932EDAA68F335A71979D921D5B44258002704BF501EDFC5E06D3`，6,866,323字节。两项重新[静态扫描](.work/security-audit/v031-manga-corrected-scan.json)通过；NSIS未实际安装。
- 最终构建通过正常UI搜索Frieren、准确选择→147章→第1章→39页CBZ，17,029,892字节，全部解码通过，实际页高1600、宽1067–2133。按真实JPEG命名，修复URL标PNG的问题。
- 同一最终构建再次正常重启，三份完成记录保留。11:04:49（UTC+8）进程存活且无新增Defender事件，随后正常关闭。无CDP、远程调试、注入，防护保持开启；不据此认定历史行为检测为误报或所有功能均通过。
- 最终源码45文件/258项Vitest通过；Rust45通过、1外网probe忽略；完整浏览器21通过，Weeb修复后定向4通过。浏览器首轮测试假设失败及真实Weeb失败分别保留，不用fixture结果替代公网成品。
- [三章成品与构建汇总](.work/v03-evidence/normal-manga-v031/verification-final.json)、[重启截图](.work/v03-evidence/normal-manga-v031-restart/three-records-after-restart.png)、[详细来源验证](docs/research/manga-sources-v031.md)。交付为[release/v0.3.1](release/v0.3.1/使用说明.md)，不带用户资料；旧0.3.0两产物实际hash仍与其manifest一致。

## 10. 0.3.2 季度首页与两源撤下

按用户追加要求撤下WeebCentral、快看，保留其它来源。首页从独立的季度首播目录加载作品，支持本地季度自动跟随、往季切换与返回、分页及同季缓存；继续保留每周放送表。官方接口实测单次上限20，正式provider聚合20+4为界面一页24，避免按24偏移却只取得20而跳项。

- 最终程序 `DE8827C7B2164B27A1ABA57E69F8BAF3CA37B91ED466DAF10DF844834DBA9CDB`，24,618,496字节；NSIS `D9FF94A9F0CFC38D9D3F18E2B5BEE5D80C3A29C2FDCEECD8A7A752B8496C46A8`，6,860,091字节。两项[重新静态扫描](.work/security-audit/v032-season-final-scan.json)通过，未实际安装NSIS。
- 最终构建正常UI实测秋季24/158→加载到48，夏季24/252及回本季，真实封面随选季更换；没有使用旧周历或跨季缓存冒充季度作品。
- 以独立旧测试资料库副本验证升级，来源12→10，仅指定2项删除，其余完整配置hash不变；全部非来源SQLite记录hash不变。旧3份完成任务可见，成品文件现存hash与逐页校验记录一致；没有重新下载或删除媒体。
- 无CDP/远程调试/注入，防护开启，12:14:53（UTC+8）进程存活且无新增检测，随后正常退出。源配置清理发生于来源store初始化，不能把尚未打开来源时的原DB计数误记为迁移完成。
- 44文件/241项Vitest通过，Rust45通过/1外网probe忽略；相关6项界面回归通过，跨年自动更新使用模拟时钟，未改系统时间。首轮测试旧文案/HMR失败与修正后回执分开保留。
- 最终冻结代码完整Playwright23/23一次通过（49.5秒），无失败/跳过，独立[完整回执](.work/e2e/v032-full.log)和[HTML报告](.work/e2e/v032-full-report/index.html)保留。
- [详细行为与证据](docs/research/season-discovery-v032.md)、[逐项校验](.work/v03-evidence/normal-season-v032/verification-final.json)。[release/v0.3.2](release/v0.3.2/使用说明.md)独立交付，旧0.3.0和0.3.1的发布文件hash仍保持一致。

## 11. 0.3.3 原用户蜜柑BT任务完成

用户原任务`a083f62b-c2f3-43a4-b786-5791216e8e2d`先前错误7、0字节。修复零速硬停、DHT引导、引擎/GID恢复、设置同步和状态诊断后，继续真实定位到Tracker顺序：原36个tier串行等待，已验证可用者位于第8/9。正式native仅对公开Mikan种子限时探测原Tracker并优先阳性，私有/失败/无结果保持原设置，不复制NDM项目代码或程序。

- 原任务已通过正式UI实际完成416,074,928字节，1920×1080 HEVC Main10+AAC、1420.04秒。**397片SHA1全部匹配原torrent**，首中末音视频解码均无错误；成品SHA256 `429D0C803E3772100CA04D4253D17E13793A161C0DBF035DF670D61E97C6B2FB`。
- 217,792,512字节处正常UI暂停、退出，最终构建重启显示207.8MiB，继续后保留原文件分片并完成。正式发布exe重启也保留完成记录。没有换任务ID、source URL或目录，DB仍只有原1条下载记录。
- 最终程序24,811,520字节，SHA256 `11E35E1BC939EFCF99DF54E3BF79AFCF8B9828DEEB2CEFCA7A517C7432DD9767`；安装包6,926,462字节，`88160BCDEFE63562F584557A78F927D5BB90F1FAB978F8665A22AAEE80F39E04`，未实际安装。两项[最终扫描](.work/security-audit/v033-bt-resume-final-scan.json)通过。
- 最终正常UI无CDP/注入，防护开启，15:10:59与发布重启15:12:39（UTC+8）均存活且无新增检测/处置事件；不据此抹去历史拦截或判断误报。
- Vitest44文件/263通过；Rust62通过、2默认忽略（本地真实metadata审计另显式通过）；完整浏览器26通过，最终两窄修后另有BT专项3通过。并行检查曾内存分配失败，已记录并以受限并发顺序完成最终检查，不能把失败算通过。
- [最终逐项证据](.work/v03-evidence/normal-bt-v033-final/verification-final.json)、[详细报告](docs/research/bt-download-v033.md)、[完成截图](.work/v03-evidence/normal-bt-v033-release/completed-after-release-restart.png)。桌面已更新至0.3.3并沿用原Data，用户任务/设置/文件及旧发布产物保留。

## 漫画阅读与跨源对比

验证基线为 GitHub 的 `2b3435d`。使用独立 Windows 配置目录，未访问原有书库。功能入口和数据范围见[漫画阅读](docs/comic-reader.md)。

- `npm run verify` 通过类型检查、1,297 项单元测试和生产构建。
- Playwright 的 comic-reader、manga-versions、manga-sources、mangadex-direct-work、local-book-shelf、local-viewer、mobile-layout、theme 和 resource-navigation-regressions 共 73 项通过。覆盖同号的卷与话、对比位置不覆盖进度、切换来源后笔记隔离、单独启用来源、备份合并与手机布局。
- Windows 桌面程序用「久保同学」实测 Komiic 和热辣漫画。Komiic 返回 151 条分话及分卷记录，第 1 话前两页解码尺寸为 923 × 1300 和 1835 × 1285。重新加载后，从书架和作品详情都能恢复到第 2 页，保留页笔记。联网比较第一次热辣漫画请求失败，复测两源同为 923 × 1300，确认后切到热辣漫画。漫画柜 HTTPS 握手未成功，MangaDex 公网测试返回 HTML。漫画柜数据表解析和 MangaDex 目录选择使用固定样本验证。
- 合成两页图片 ZIP 能打开，普通文本 ZIP 不登记。传书在回环连接上核对了 GET、HEAD 及错误路径，没有向真实手机发送文件。
- `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- --test-threads=2` 在 Windows 通过 217 项，忽略 5 项。3 项目录别名用例在基线和修改后都失败，包括 `private_directory_alias_normalizes_new_and_restored_records_without_allowing_child_links`、`private_root_alias_download_publishes_to_canonical_path` 和 `organize_accepts_private_root_alias_and_rejects_outside_library_ancestor`。未改动这些用例或相关路径校验。

## 漫画书架与阅读交互复测

在 `ab9f2f3` 基础上检查了漫画书架、跨源对比、笔记和本地阅读。Windows 实测使用独立的应用数据目录。

- `npm run typecheck` 和 `npm run build` 通过。Vitest 共 99 个文件、1,311 项测试通过。Windows 桌面端使用 `cargo build --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --locked --offline` 构建。
- 漫画、书架、阅读器、来源切换、备份和下载相关的 114 项浏览器测试通过。首次三进程运行时 Chrome 在加载一个页面时报告 `ERR_NO_BUFFER_SPACE`，两进程完整复跑通过。修正原生取图失败的页码后，另复跑漫画阅读与来源配置两组 22 项，全部通过。
- `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- manga cbz local_viewer --test-threads=2` 通过 34 项。依赖外部 EPUB 样本的 1 项按原设置跳过。本轮未复跑无关的全量原生测试。
- 复现并修复了跨范围笔记草稿丢失、清空跳页框回到第一页、改变对比页码后残留旧图、章节简繁与补零检索不匹配。另验证了打开笔记时暂停自动接续、替换文件后阻止旧笔记跳转、配置变更后拒绝使用旧来源，以及取消翻页后丢弃延迟响应。
- 使用 750 个独立的模拟 CBZ 成品，计时范围为取已排序的本地任务并逐条核对文件归属。Windows 本机单次观察从约 745 ms 降至约 20 ms，不包含实际文件读取、页面渲染和网络耗时。
- 实际搜索「久保同学」，在 Komiic 的 151 条卷话目录中筛选、翻页并重载页面，验证第 2 页续读、反向翻页偏好、笔记跳转与详情页入口。Komiic 和热辣漫画完成同页比较及换源，关闭后目录跟随切换。漫画柜本次能读取第 1 话第 1 页，并跳到第 19 页。另验证了两页图片 ZIP 和普通文本 ZIP 的识别。
- MangaBZ 的 39 页固定样本从第 36 页开始读取，连读第 37 页仅请求一次图片地址列表。完整下载仍校验 39 页并按序打包。公网实测时，MangaBZ 曾能返回作品和章节，但图片服务器 HTTPS 握手失败，复测时搜索也遇到握手失败。MangaDex 搜索返回 HTML，本机未验证这两个来源的在线阅读。

## 2026-12-26 漫画连接与连续阅读

基线为 `6e44da8`。联网检查使用隔离的 Windows 配置目录，未读写既有资料库，未改动系统代理、DNS 或证书验证。下表为本次实测结果，站点随后的可用性可能变化。

| 来源 | 搜索和目录 | 最终 Windows 程序实读 |
| --- | --- | --- |
| MangaBZ | 「久保同学」找到《久保同學不放過我》，151 条目录记录 | 第 1 话共 19 页。向下滚到第 2 页再向上回到第 1 页，切换单页及连续模式，跳转并重开第 19 页。首页为 923 × 1300，末页为 891 × 1280。 |
| MangaDex | 搜索「孤独摇滚」，122 条可读记录 | 《孤独摇滚！》第 1 卷第 1 话英文版（Aoi Ichigo）共 11 页。上下滚动、模式切换和末页续读均成功。首页为 1354 × 1920，末页为 800 × 951。 |

- 原版在同一网络使用浏览器标识请求 MangaDex API，得到 200 HTML 验证页。使用实际应用名称、版本和项目地址后得到 200 JSON。封面和页图请求也使用应用标识。另测「久保同学」返回的 5 条中、日、英目录记录均为零页，客户端提示该作品没有可读页图。
- 旧版 MangaBZ 的间歇性握手错误在本次基线测试时没有复现。新版分别选用主域名和 www，在两种配置下均能检索、加载目录、跳页和续读。自动切换使用固定响应模拟 DNS、连接、握手、超时与读取失败，不在拒绝访问、限流、原站验证或用户取消时改用其他入口。图片服务器仍由原站指定。
- `npm run build` 和 `npm test` 通过，Vitest 100 个文件共 1,329 项。Playwright 相关回归 117 项通过，覆盖滚轮、80 页跳读、手机横竖屏、模式持久化、失败页重试和恢复进度。Windows 原生定向测试 `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- network manga cbz media_images --test-threads=2` 通过 18 项、按设置跳过 1 项。
