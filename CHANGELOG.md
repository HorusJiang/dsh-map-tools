# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

## [0.8.1] - 2026-12-26

### Changed

- 插件详情改用中文简介，安装包附带新版 README 引用的横幅和路线卡片图片。
- 更新 Cordis、Schemastery、Vite 和 Node 类型依赖，升级官网部署组件。

- 插件图标、配置页和官网统一使用朱红色「径」印记。官网和中英文使用说明新增插件页搜索安装指引及北京路线示例。

## [0.8.0] - 2026-12-25

### Changed

- 修复免费路线分段指引，把出发、掉头、转弯、途经点和到达按 OSRM 动作转换为中文，避免把所有路段都写成 continue。

- 免费路线改用 FOSSGIS 分模式服务，校验路段模式、途经点段数，共享限速。高德和免费源明确坐标来源，不混用受偏移影响的坐标。缺少轨迹时不绘制虚构的道路。
- 路线卡按需展开高德免 Key 重新规划，支持同起终点多模式切换。设置页可测试 Web 服务 Key，POI 按数据可用性补充营业时间、评分和人均。
- 七个工具允许宿主并行调度。增加同请求合并、取消与超时处理、离线比较脚本和真实路线健康检查。

### Fixed

- **同一回合里出现两条一模一样的路线**（0.7.4 实机观察：用户报告"第一条路线和第二条
  路线是一样的"）。模型为比较方案会把**同样的起终点连算两次**，第二次只多带了
  `alternatives: true`，两次返回的几何逐字节相同；卡片按时间顺序逐条渲染，于是并排
  画了两张同样的地图，还白占一个限额。现在卡片按**几何指纹**去重（无几何的老日志退
  回"起终点 + 距离 + 耗时"），保留最先出现的那条，并在卡片底部注明「另有 N 次重复
  调用（起终点与结果都相同，已合并）」——把差额讲清楚，而不是悄悄少画一条。判据是
  **完全一致**，所以走法不同的备选路线不会被误合并。
- **`alternatives: true` 是空转的，备选方案从未返回过**。高德 v5 **本来就会**一次返回
  多条 `paths`（实测北京一条 9 公里的路线也给 3 条），而旧代码固定取 `paths[0]`、其余
  直接丢弃；参数还只影响缓存之外的调用。于是模型问"有没有别的走法"时只能把同样的起
  终点再算一遍——这正是上一条重复地图卡的来源。现在 `alternatives: true` 会把
  `paths[1..]` 作为「另有 N 条备选方案（距离 / 耗时）」写进模型可见文本；不传该参数时
  行为不变（备选整个键缺失，而不是空数组）。
- **`waypoints` 让整次调用失败**。旧代码把 `args.waypoints` 原样塞进返回值，却没在输出
  schema 里声明这个字段，而 schema 是 `additionalProperties: false` —— 整次调用以
  `"value.waypoints" is not a declared property` 失败，用户一条路线都拿不到，只在过程
  区看到一行英文错误（实测那次"宕昌 → 扎尕那（经岷县）"）。
- **途经点从未真正发给高德**。旧代码只做了一次字符串回显，`clients.amap.route()` 的
  选项里根本没有途经点——模型传了"经岷县"，拿到的仍是起终点直达路线，而它无从发现
  （可见文本里连回显都没有）。现在途经点会真正进 `waypoints` 入参（**复数是 v5 的参
  数名**，实测单数 `waypoint` 被高德静默忽略），并在可见文本里回显「途经点：…」。
  真实 API 复验：宕昌 → 扎尕那 直达 237.7 km，经岷县 262.3 km。
- **途经点参数不参与缓存键**，先算直达、再算经停会命中前者的缓存，用户看到一条"没经过
  想去的地方"的路线。现在带途经点的调用单独成键。

### Changed

- **回合尾部地图卡的上限 3 → 4**。实测那次"宕昌 → 扎尕那"一回合里模型连算了 5 条
  （含一次完全重复的调用），用户真正问的全程路线排在第 1 位，而「宕昌 → 迭部县城」
  「迭部 → 扎尕那」两段核对路线会连同公交方案把后面的名额占满。"只显示了三条"的
  第二重原因就在这里：去重之后仍有余量时才轮到上限说话。
- **`waypoints` 传地名时给出可操作的中文错误**（建议先用 `map_geocode` 换坐标），而不是
  静默丢掉。高德 v5 的 `waypoints` 只接受 `lng,lat`，而被悄悄丢掉的途经点会让用户拿到
  一条"没经过想去的地方"的路线。

### Changed（依赖）

本次包含 v0.7.4 发布后合入的依赖更新。

- **`@deepseek-ai/schemastery` 3.18.5 → 3.19.0**（minor，#37）。核心变化是传递依赖
  `@deepseek-ai/cosmokit` 从 1.8.6 升到 1.9.0。有两点值得记下，避免下次升级重踩：
  一是 3.19.0 把 cosmokit 定为 `~1.9.0`，**旧版本不会被自动带上来**，升级后如果只
  跑单测是发现不了的（`smoke` / `check-runtime` 会报 `Cannot find package
  '@deepseek-ai/cosmokit'`，因为它们真的会加载构建产物）；二是它属于 `dependencies`，
  会进发布产物，用户装到的 0.7.4 里仍是 3.18.5。
- **`@deepseek-ai/cordis` 的范围从 `^4.0.2` 收紧到 `~4.0.5`**（#37）。这是**修隐患**，
  不是升级：`^4.0.2` 会在下一次 `pnpm install` 时解析到 4.1.0，而 4.1.0 移除了
  `Context` 上的服务类型声明，本插件依赖 `dsh-tools` / `dsh-settings` 对 `Context` 的
  模块增强（`ctx.tools`、`ctx.settings`）。实测在 4.1.0 下 `tsc` 直接报 9 处
  `TS2339: Property 'tools' does not exist on type 'Context'`——**不改任何代码就编译
  失败**。锁成 `~4.0.5` 把上界压在 4.0.x；等上游两个包适配 4.1 后再放开。
  注意 `peerDependencies` 里的 cordis 仍是 `^4.0.2`（那是给使用者声明的兼容范围，
  与本仓构建期约束是两件事，不要一起改）。
- **`vite` 8.3.4 → 8.4.1、`@types/node` 26.6.5 → 26.6.11**（#36）、
  **`vitest` 5.0.4 → 5.1.2**（#28）、**`actions/setup-node` 7.1.0 → 7.2.0**（#35）。
  纯工具链推进，不影响发布产物。

### Fixed（脚本，未单独发版）

- **`scripts/integration.mjs` 在配过 key 的机器上必然失败**（#33）。它断言的是零 key
  路径（`provider === 'osrm'`），但 `buildClients` 的优先级是"配置文件 → schema 默认
  值"，任何开发者本机存在 `~/.dsh-map-tools/config.json` 时都会盖掉脚本传入的
  `provider: 'osm'`，于是实际走了高德、断言必然失败。现在用脚本文档化的
  `DSH_MAP_TOOLS_CONFIG` 指向一个不存在的路径来隔离本机状态（`readConfig` 对 ENOENT
  返回 `{}`）。
- **`scripts/install-hooks.mjs` 生成的 pre-commit 钩子在含中文的仓库路径下必然失败**
  （#33）。它把仓库**绝对路径**写进钩子文件，而仓库位于 `…/代码与插件/…` 时，`sh` 在
  Windows 上按系统 locale 解释那行 UTF-8 路径，中文变乱码，`git commit` 直接以
  `MODULE_NOT_FOUND` 失败——报错与"密钥检查"毫无关系，极易被误判成守卫本身坏了。
  改为相对路径（git 执行钩子前会把工作目录切到仓库根）。

## [0.7.4] - 2026-12-05

### Fixed

- **`map_poi_search` 必然失败（issue #20）。** 高德 v5 对"没有值"的字段返回的是**空数组
  `[]`，不是空字符串 `""`**，而工具输出 schema 把这些字段声明为 `string`；`poiAround` 还会
  在**没有距离**时写入 `distanceM: undefined`。宿主的 `snapshotJsonValue` 在 schema 校验**之前**
  运行，任何一个 `undefined` 属性都会让整次调用以 `value is not lossless JSON` 失败——所以
  只要高德返回的记录里有任意一条缺字段，整批结果就全废。现在 POI 记录统一走 `toPoi()` 归一化：
  空数组字段**整键省略**、`location` 非法（含缺字段）的记录被跳过（不再产出 `NaN` 坐标）。
  同一个成因在 `map_geocode` / `map_reverse_geocode` 上也存在（免费源缺 `city`/`district`
  时就是 `undefined`），一并修掉：可选字段只在有值时出现。
  真实高德 API 复验：issue 里的两个复现步骤分别返回 10 条与 4 条，首条坐标与报告一致。
- **高德 key 类型不匹配时没有任何提示（issue #21）。** 实测高德返回的 `info` 是
  `USERKEY_PLAT_NOMATCH`（`USERKEY` 连写），而旧代码匹配的是 `USER_KEY_PLAT_NOMATCH`，正则
  永远不命中，用户只看到裸的 `Amap API error 10009: USERKEY_PLAT_NOMATCH`。现在按 `infocode
  === '10009'` 或宽松正则识别，并直接说明"要申请「Web 服务」类型的 key，不是「Web 端(JS
  API)」"。报告人的原话是"插件里面没有明确提示"，这正是那条漏判的代价。
- **`scripts/integration.mjs` 在配过 key 的机器上必然失败。** 它断言的是零 key 路径
  （`provider === 'osrm'`），但 `buildClients` 的优先级是"配置文件 → schema 默认值"，任何
  开发者本机有 `~/.dsh-map-tools/config.json` 时都会盖掉脚本传的 `provider: 'osm'`，于是实际
  走了高德、断言必然失败（在未修改的基线上一并复现，确认与业务代码无关）。现在用脚本文档化的
  `DSH_MAP_TOOLS_CONFIG` 指向不存在的路径来隔离本机状态。

### Changed

- **高德不可用时非公交路线一律降级 OSRM，并说明原因。** 旧代码只在高德返回配额错误
  （`AmapQuotaError`）时降级，key 配错这类错误会直接抛到用户脸上——连本来有免费兜底的驾车
  /步行/骑行都全废（issue #21 报告人明确观察到"没有 OSRM fallback"）。现在任何高德失败都
  降级（用户主动取消除外），并在结果里多一个 `notice` 字段把简短原因写进可见文本，否则用户
  会以为一切正常、永远不知道 key 是错的。公交仍不降级（没有免费数据源），但错误信息会带上
  原因和"改用驾车/步行/骑行"这条出路。途经点在降级时会被明说"免费源不支持"，而不是静默丢弃。

### Removed

- **`defaultMode` 配置项。** 它从 0.1.0 起就写在 `config.ts` 的 schema 与 README 的配置表里
  （「默认路线模式」），但**没有任何代码路径消费它**：四个路线工具各自固定自己的 mode
  （`routeTool('map_driving_route', …, 'driving', …)` 这样硬编码），所以「默认模式」在这个
  架构里没有能起作用的位置。用户按文档把它写进 `config.json` 或 `cordis.yml` 都不会有任何
  效果，也不会报错——这类设置比缺失的设置更糟。现在从 schema、`Config` 接口、`MapClients`
  接口、`index.ts` 的构造处、README 两张表（中英）里一并移除，并加入 `DEPRECATED_KEYS`，
  下次保存配置时自动从用户文件里清掉。**0.x 阶段的破坏性变更**，故记在此处。

### Fixed（此前 Unreleased 中的既有条目）

- **Windows 上密钥文件的权限从来没被收紧过。** README 与 SECURITY.md 一直把
  `~/.dsh-map-tools/config.json` 的 **0600** 当作安全承诺写着，但 `writeFileSync` 的
  `mode` 只在**创建**文件时生效，而且 **Node 在 Windows 上完全忽略 POSIX mode 位**——
  实测（Node v24.13.0）落盘结果是 `0o666`，ACL 里 `BUILTIN\Users` 可读、`Authenticated Users`
  可写。也就是说在作者自己的平台（也是 DSH 桌面版的主场）上，这条承诺并不成立。
  现在每次保存都显式收紧：POSIX 用 `chmodSync(path, 0o600)`（不只是创建时），Windows 用
  `icacls <file> /inheritance:r /grant:r "<user>:F"` 去掉继承的 ACE；配置文件目录改用
  `mode: 0o700` 创建。两条路径都是 best-effort：无法表达属主概念的文件系统（FAT、部分网络
  共享）不会因此让保存失败。实测收紧后 ACL 只剩 `HORUSX1\<user>` 一项。
  文档同步改成平台准确的措辞，不再笼统写「0600」。

- **配置文件权限的文档承诺与实现对齐**：`SECURITY.md`、`README.md`、`README.en.md`、
  `CONTRIBUTING.md`、`AGENTS.md` 与 `client/client.js` 里 7 处「0600」都改成了
  「仅属主可读写」并注明两个平台各自的实现方式。

## [0.7.3] - 2026-09-30

### Added

- **插件图标：小篆「径」。** `package.json` 增加 `icon: "icon.svg"`，图标直接取自
  `assets/banner.svg` 里「湖山千里 · 一径相通」那枚描摹轮廓（`JFZSKSealScript`，与印章同一笔），
  重建成**一条不自交的、单一 `<path>` 的轮廓**后居中放进 36 视框。DSH 插件页的包卡片、
  详情页和插件行会显示它：Host 的 `readPluginMeta()`（`@deepseek-ai/dsh-app-boot`
  `lib/types/package-meta.js`）读 `package.json.icon`，按扩展名映射 MIME 后编码成
  `image/svg+xml;base64` 的 data URL 交给 `<img src>`；只有未声明或解码失败时才回落到
  默认插画。`files` 里同时加上 `icon.svg`——`files` 是 allowlist，不带上的话装了插件
  也没有图标。已知限制：图标必须留在包目录内、≤ 256 KiB，且不能是绝对路径或带 scheme。
- **为什么这一版线条偏细。** 原描摹是给 1200px 宽的 banner 用的：在 36 视框下笔画只有约
  **0.35** 单位宽，而巛 三笔之间的空隙只有 **0.9–1.4** 单位。任何足以"加粗"的描边都会在
  每侧各挤掉 0.6，把整个巠部连同上下两道横粘成一块红斑（旧版 `stroke-width="12"` 的
  实测效果就是如此）。因此只做了 0.2 单位的匀粗——正好是不封住任何空隙的上限——并把
  红色加深到 `#B33325`，让发丝级线条在浅底上还立得住；放大后三笔巛、两道横与竖笔各自
  分明。想要更重的字形只能简化笔画，那已经不属于"banner 里那个径"，故未采用。

## [0.7.2] - 2026-09-25

### Added

- **地图卡上的署名**（`本卡片由 DeepSeek Harness 插件 dsh-map-tools 生成 · GitHub ↗`），接在
  「在高德打开 ↗」**同一行的后面**。地图卡经常被截图转发，而截图里没有 README、
  没有包页——这行字是图里唯一能说明"它是谁画的"的信息。整张回合尾部卡片**只出现
  一次**（挂在最后一条路线上，不是每条路线一次），包名用正文色 + 中等字重，缩略图里
  也认得出；链接用主题链接色、带 `target="_blank" rel="noreferrer"`；没有几何
  （老日志 / 高德公交无折线）时深链为空，署名照样在。
  纯客户端渲染：不进 `presentationMeta`、不进模型上下文、不占 token，宿主半边零改动。
  过程区的工具卡**不落款**（那里会随思考反复重绘，重复刷屏没有意义）。

### Fixed

- **卡片里混用半号字号**：内联署名那一行没定字号——深链自己写死 12px，署名继承的是
  卡片外层的字号，于是同一行两截在实机截图里明显不等大。现在字号只有"行"这一个
  来源（`link` 行给 12px，深链与署名都不自带 fontSize），并且**整张路线卡统一
  12px**（原先路书预览、"展开分段指引"按钮、卡片级备注是 11.5px）。测试加了两道
  守卫：link 行内任何显式字号都必须是 12px、路线卡片区的字号集合只能是 `['12']`。
- **路线卡片区的三个主题别名宿主里根本不存在**：`--dsw-alias-bg-elevated`、
  `--dsw-alias-border`、`--dsw-alias-accent` 在运行中的 ui-theme 令牌表里查无此名
  （逐个 token 数过定义数：0），卡片底色 / 描边 / 链接色因此一直静静地落在硬编码
  fallback 上、深浅色不跟随。0.7.0 修的是配置卡里的同一批名字，路线卡片区当时漏了。
  现在改用真实令牌 `--dsw-alias-bg-layer-1` / `--dsw-alias-border-l2` /
  `--dsw-alias-link`，并把主题令牌登记表**从配置卡区扩展到路线卡片区**，另加一条
  "三个假名字不得再出现"的断言。

### Changed

- **README 补齐桌面版（DeepSeek Harness Desktop）的安装方式**：新增「方式一：桌面版插件页
  安装」——侧边栏「插件」页 → 「添加插件」→「包名或地址」填 `dsh-map-tools`（安装源可选
  默认 / npm 官方源 / 中国大陆镜像源 / 自定义地址），命令行安装降为方式二 / 方式三并分别
  标注 `web` 与 `desktop` 两个 profile 名。同时写明桌面版装进 **`desktop` profile**、
  界面写下的 `^0.7.1` 在 0.x 下升不到 0.8.x（升级要在同一处填目标版本），并把"需要
  web profile"改成"需要 **Web 客户端**（`dsh web` 与桌面版都算）"；中英双语同步。
- 记录 **DSH 0.1.7-rc.2 兼容**：DeepSeek Harness Desktop 0.1.7-rc.2 上插件页安装与回合
  尾部地图卡可用（该版本 `conversation.chat.turnTail` 仍声明为 `list`，与插件注册形状
  一致）。

## [0.7.1] - 2026-09-22

### Fixed

- **配置页里"去哪拿高德 key"的申请链接看不见。** 链接本身一直都在，但颜色用的是
  `--dsw-alias-brand-primary` —— 那是**中性色**（浅色 `neutral-bluish-1000`、深色
  `bluish-50`），和正文同一个颜色，于是读起来就是一行普通文字（用户实测反馈"没有
  api 获取链接"）。改用设计系统留给可点文字的 `--dsw-alias-link`
  （`deepseek-500` / `deepseek-400`，界面里的 markdown 链接用的就是它），字号
  12 → 13px，并从标签行里挪出来**独立成行**；没有 key 时再加一句引导（"还没有 key。
  到高德控制台创建一个「Web 服务」类型的 key（免费），再粘贴到下面。"）。
- 测试补两条守着这个坑：配置页必须带 `console.amap.com` 申请链接、且必须用
  `--dsw-alias-link`；另加"没有 key 时的引导 + 独立链接"用例。主题 token 登记表
  也把 `brand-primary` 换成了 `link`。

### Changed

- **发布改由 CI 执行**（`.github/workflows/release.yml`）：`v*` tag 触发 → 跑 CI
  同款闸门 → `npm stage publish`（trusted publisher 配成 stage-only，此时谁都装不
  到）→ 维护者用 2FA 批准 → 草稿 Release 转正。本地 `scripts/publish.mjs` 保留为
  手动等价物，并且"发布成功"的判据改成**用全新缓存真把 tarball 拉下来**、再与本地
  构建产物对照 sha1（npm 网站上的 `Published` 与 `npm view` 都比 tarball 传播得早，
  不能当"能装上"的判据）。
- CI 增加 `windows-latest` 矩阵与 node 20 产物舱位，并补跑 `smoke` /
  `node --check client/client.js` / `check-tarball`。

## [0.7.0] - 2026-09-20

### Changed

- **配置卡片搬到侧边栏「插件」页的 bundle 卡**。DSH 0.1.6-alpha.2 起，设置页的
  `settings.plugin.item` 座位已不再声明（运行时插槽树实测 `available: false`），
  第三方 bundle 的配置页应该占宿主为它留的 **`plugins.bundle.config`**
  （keyed，key = 包名 `dsh-map-tools`；宿主自己画标题、包名、描述、开关与卸载按钮，
  插件只画内容；只被请求 `view: 'page'`）。老宿主（DSH ≤ 0.1.5）没有这个座位，
  卡片自动回落到 `settings.plugin.item`——两条注册都留着，靠 `slots.inject`
  只对**已声明**座位触发工厂来做能力探测，不写死版本号。配置数据一行没变：
  仍走 `/dsh-map-tools/config` 回环路由读写 `~/.dsh-map-tools/config.json`。
- 卡片形态对齐官方配置页（不再是一张可折叠的深色标题条）：顶部状态行 + 数据源 /
  key / 超时三段表单 + 底部操作条；控件与按钮改用运行时**真实存在**的
  `--dsw-alias-*` 令牌与胶囊按钮几何。卡片不再 require
  `@deepseek-ai/dsh-client-ui-primitives`（零依赖，只 require `react`），
  避免宿主模块表没有该包时连卡片一起挂。
- 保存语义按座位契约收紧：**只暂存、点保存才落盘**，离开页面即丢弃（因此移除了
  「放弃」按钮）；超时非法值**拦住保存**并在原地提示，不再被 `Number(x) || 15000`
  悄悄改写成默认值；非法值也不进请求体，改动为空直接跳过写入（保存幂等）。
- 保存成功后**从宿主返回的值重新播种**（宿主是"写没写进去"的唯一权威），key
  输入框随之回到空白——此前它会把刚输入的 key 留在浏览器状态里。
- 回环路由原本就有、卡片一直没用上的 `GET /dsh-map-tools/config?open=true`
  现在接到了「打开配置文件」按钮上。

### Fixed

- **手写主题变量名。** 卡片引用了 3 个本 harness 并不存在的别名
  （`--dsw-alias-accent`、`--dsw-alias-border`、`--dsw-alias-bg-elevated`），
  它们全部静默落到硬编码 fallback，深浅色下颜色不跟随主题；现在只使用
  `ui-theme` 的 `design-platform.css` 里真实定义的名字，并在
  `tests/client-card.test.ts` 里留了一张登记表守着（新增 token 必须先登记）。
- 宿主回环路由不可用时（插件宿主半没加载）不再渲染一排填了也存不下的输入框，
  改为原地说明原因并给出配置文件路径。

### Added

- `tests/client-card.test.ts` 增加配置卡片用例：两个座位的注册形状
  （bundle 座位只要 `key`；老座位要 `id` + `key` + `order`）、注册失败的兜错、
  `summary` / `page` 两种视图的分派，以及 `parseTimeout` / `effectiveConfig` /
  `draftFrom` / `draftValid` / `configPatch` / `isDirty` / `statusLine` 的纯函数行为。

## [0.6.1] - 2026-09-18

### Fixed

- **DSH 0.1.6-alpha.2 下回合尾部的地图卡片不显示。** 该版本把客户端槽位
  `conversation.chat.turnTail` 的类型从 `chain` 改成了 `list`，两者要求的注册
  字段互斥：`list` 必填 `id`（缺了注册即抛 `list slot … requires options.id`，
  且抛错发生在 `slots.inject()` 登记的工厂里、工厂由框架稍后调用，包在
  `inject` 外面的 `try/catch` **抓不到**，直接冒泡成控制台 page error），并且
  `list` 不再注入 `matched`，组件拿不到数据会静默返回 `null`——两处叠加就是
  "控制台报错 + 卡片完全不渲染"。
- 修复方式不是写死宿主版本号，而是**按槽位实际声明自适应**（对齐 README 的
  "插件跟着宿主版本走"）：运行时读 `slots.spec('conversation.chat.turnTail')`
  的 `kind` —— `chain` 就注册 `select`、`list` 就注册 `id`；读不到声明时按
  list → chain 依次试（两种语义的必填校验都在写入账本之前，失败尝试无副作用）。
  一份构建同时支持 `0.1.6-alpha.1`（chain）与 `0.1.6-alpha.2`（list），
  不必按版本分叉发布。
- 组件侧把取数逻辑从 `props.matched` 抽成纯函数 `turnRouteCardModel(props)`：
  有 `matched` 就用（链式宿主），没有就从 ownerProps（`turn` / `seq`）自己推导
  （列表式宿主），顺带成为可直接单测的入口。卡片对"本轮另有 N 个产出文件"的
  提示只在**链式**宿主下显示——那里是单选举席、确实挤掉了官方那行；列表式宿主
  下官方"本轮文件改动"卡与我们同时渲染，再提示就是多余的。

### Changed

- `dsh.compatibility.dshReleases` 增加 `0.1.6-alpha.1`、`0.1.6-alpha.2`；
  README 的版本说明同步更新。

## [0.6.0] - 2026-09-11

### Added

- **本轮主功能：路线现在画在真地图上，而且出现在最终答案下方。** 以前路线只能在
  "思考"过程区看到一张自绘示意图（看最终答案的人根本看不到）；现在**收尾正文之后**
  会有一张**真地图**——高德底图 + 高德绘制的路线折线 + 起/终标注，配距离、耗时、
  步数与"在高德打开"深链。一轮里算了几条路线就**逐条画**（每条一张图，标注
  "第 k/N 条"），不会再把正文里讲的那条和地图上画的那条搞混。
  下面三条是它的实现细节。

- **路线卡片升级为真地图（即调研里的"第一档：静态地图"）**：卡片优先显示高德
  静态地图——真底图 + 高德绘制的路线折线 + 起/终标注，由**宿主**去取，浏览器
  只加载一张本地图片：
  - 新增回环路由 `GET /dsh-map-tools/staticmap?w&h&line`（同源校验、按参数
    缓存、连接关闭即取消上游请求）。**key 不出服务端**——这也是不把图片塞进
    工具结果的原因（既不进模型上下文，也不必往附件仓库写字节）。
  - 新增 `AmapClient.staticMap()`：按官方文档格式拼 `paths`（**逗号分隔**：
    `weight,color,transparency,fillcolor,fillTransparency:坐标`；用竖线分隔
    会被高德拒成 `20003 UNKNOWN_ERROR`），响应按 PNG 字节缓存。
  - 取景框**交给高德自己适配**：只给 `paths`（+ `markers`），不传 `location`、
    不传 `zoom`，高德按路线外包框自适应取景。实测 0.8km 步行、20.9km 驾车、
    1205km 跨省、公交链各种尺度都完整居中、不裁切。
  - 没有 key / 配额超限 / 宿主没有这个路由时，图片加载失败 → 卡片**自动退回
    自绘示意图**（原来的第二档保留为兜底层，不是被替换掉）。
- **回合尾部的路线卡片（"最终结果"处）**：工具卡片渲染在回合的过程区
  （"思考"块里，可被折叠），所以只看最终答案的人看不到地图。现在按
  ui-deliverables 的模式自己折叠本轮路线结果（`ConversationNodeDefinition`，
  Turn 级数据键 `map-routes`），并注册到链式槽位
  `conversation.chat.turnTail` —— 地图出现在收尾正文之后（本轮有几条路线就逐条渲染，
  每条自带一张地图并标注"第 k/N 条"；超过 3 条只显示前 3 条并注明总数）。
- **对话内路线卡片（自绘示意图，保留为兜底层）**：四个路线工具新增
  `output.presentationMeta` 投影——把真实路线几何抽稀后（Douglas–Peucker，
  ≤200 点、坐标 5 位小数）随会话日志持久化；客户端 `client/client.js` 用官方
  keyed 槽位 `tool.call.toolview` 认领 `map_*_route` 四个工具名，用纯 SVG 画出
  路线走向（蓝色折线 + 光晕 + 起点绿点 / 终点红点 + 起/终标注），显示距离、
  耗时、数据源、共 N 步，附"在高德打开"深链。**无底图、不请求外部网络、
  不需要前端 key**。
  - 新增 `src/geo.ts`（解码 / 去重 / 抽稀 / 编码，纯函数）；四个路线工具的输出
    schema 新增 `geometry` 字段（只用于派生卡片，不进入模型可见文本）。
  - 画布按路线外包框比例生成，框内不再出现"一大片空白里一条细线"；空白处铺细
    网格底纹，读起来像地图画布（真地图到位后这是**兜底层**的样式）。
  - 分段指引默认折叠（此前是个占半屏、带独立滚动条的框，把图挤成了配角）。
  - 卡片覆盖运行中 / 成功 / 失败 / 无几何四种形态：拿不到 `meta` 时退回文本行，
    错误态显示错误文本——不会因为"认领了 key"而让失败态比原来更难看。

### Fixed

- **分段指引只给前 12 步，反而逼模型去"补算"，由此派生出那条会占掉卡片的分段路线**。
  实测那次的模型推理原文就是 `the step list was truncated at step 12 of 16. Let me get
  the complete step list.`——它要回答"终点走哪个门、最后几步怎么走"，手里却只有前 12 步，
  于是自己去地理编码路口、再算一条分段路线来反推；那条探测把卡片占掉，用户看到的地图
  就成了另一条路线。这是本次一连串"地图和正文对不上"的**共同起因**。
  现在：≤24 步全部给出；更长则给前 16 步 + "中间省略 N 步" + **最后 6 步**
  （到达段永远在，模型没有理由再去补算）。
- **模型看不到"坐标到底是哪"，于是会把别的路口当成起点**。实测踩坑：用户问
  南艳湖联想科技港 → 蜀山森林公园，模型为补全主路线被截断的分段指引，自己去地理
  编码了"南二环路与宿松路交口"，并**拿那个坐标当了起点**，算出一条 13.3 公里的
  分段路线——它的参数里只有一串数字，模型自己、以及读过程区的人都看不出传错了。
  现在路线工具的**模型可见文本回显解析后的起终点名称**，坐标入参时标注
  "（坐标反查）"：`起终点：南二环路绿地国际创客中心 → 蜀山森林公园（坐标反查）`，
  传错起点一眼可见。
- **卡片的语义模型不知道：它只镜像本回合的路线调用**。模型习惯在回答回合里顺手算
  一段分段来核对细节，而卡片只认本回合的调用——于是卡片画的是那段核对、正文讲的
  却是上一回合的主路线。四个路线工具的 description 现在明确写出这条契约：
  卡片只镜像本回合的调用（含为核对而算的分段）；回答引用更早回合的路线，
  请在本回合用相同起终点再调用一次。
- **一轮有多条路线时"张冠李戴"：正文讲 A→B，地图画的是 C→B**。模型常在同一轮里
  发多条路线调用——先算主路线，再算若干用于核对/备选的探测（往往直接传坐标，反查
  出来的地名与用户问的毫不相干）。卡片原先固定显示**最后一条**，于是用户问
  "南艳湖联想科技港 → 蜀山森林公园"（20.4 km），地图画的却是中间那条探测
  "望江西路欣塘家园 → 蜀山森林公园"（7.4 km）。现在选择器**不再挑**，按时间顺序把
  本轮所有路线交给卡片，卡片逐条渲染（每条都有自己的地图，标注"第 k/N 条"；超过
  3 条只显示前 3 条并注明总数）。
  两种"猜主路线"的启发式都试过并否掉了，记在这里免得后人再走一遍：
  - **按用户原话匹配**：回合级累加器拿不到用户消息——`user/message` 事件没有 `turn`
    字段（官方 `input-message` 定义是用 message id 另起一个节点），所以 id 对不上、
    状态收不到文本。
  - **按收尾正文匹配**：收尾正文会引用探测路线的坐标，最长公共子串反而给探测更高分
    （实测 19 vs 9），会把主路线挑错。

- **回合尾部是"单选"席位，地图卡会被"本轮产出文件"行挤掉**：链式槽位
  `conversation.chat.turnTail` 的语义是**选举**——第一个非空 `select` 当选，
  同优先级按注册顺序（`packages/client/ui-renderer/src/client/scoped-slots.tsx`）。
  `ui-deliverables` 在 web 组合里先注册，于是**只要本轮产出了文件，它的行就当选，
  地图卡永远轮不到渲染**（实测：agent 的回合几乎必然写临时脚本，地图一直不显示；
  只有"没产出文件"的回合才碰巧轮到我们）。现在我们的入口用 `priority: -1` **先试**：
  有路线时我们当选并在卡片里注明"本轮另有 N 个产出文件"（数量取自
  `owner.turn.data.get('deliverables')`，读不到就当 0）；没有路线时返回 null 弃权，
  官方的产出文件行照常渲染。回归测试钉住 `priority < 0`。

- **卡片抬头是很长的整串地址**：`placeLabel` 的剥离列表是
  `[city, district, township]`，**漏了 `province`**。高德 `formatted_address` 是
  "省市区街道+具体位置"连写、以"湖南省"开头，`startsWith` 从整串开头比，一个前缀
  都匹配不上，整串原样留下——卡片抬头就成了"湖南省长沙市雨花区东山街道长沙南站"。
  现在把 `province` 一起剥（`GeocodeResult` 新增该字段，高德反查解析补上），实测
  显示为 `长沙南站`。原单测的 mock 恰好省略了省前缀，所以该缺陷一直隐形——已把
  mock 改成带省的真实形态（缺修复则必失败），并补了反查字段的单元测试。

- **回环路由在卸载时不撤销 → 热替换后路由永远停在上一个版本**：`webServer.register()`
  的返回值是**唯一**的撤销手段（同 `(kind, path)` 重复注册会抛
  `webserver: duplicate exact route`，而它不是 effect 自动托管的）。两个路由安装
  函数此前丢掉了这个 disposer，于是插件被卸载（HMR 重载、组合重算）后旧处理器留在
  表里，新实例再注册就撞 duplicate——该错误落在 `ctx.inject` 子作用域内被静默吞掉，
  现象是"工具已经换成新的、回环路由还是旧的"。现在 `installConfigRoute` /
  `installStaticMapRoute` 都把注册包进 `ctx.effect(() => scope.webServer.register(...))`，
  并补了回归测试：桩改成真实语义（重复注册抛错、disposer 是唯一撤销手段），
  断言"卸载后路由消失、重新安装不抛错"（旧写法下该测试必失败）。

- **静态地图"有底图、没路线"（根因）**：原先本地按 Web Mercator 公式算
  `location` + `zoom`，但**高德静态地图的 `zoom` 与标准 Web Mercator 差一级**
  （它的 12 级才等于 256px 瓦片的 13 级），于是"算准了装得下"的 zoom 实际被
  放大一倍，路线溢出画布；而高德**不报错**，只是静默把整条 `paths` 丢掉。
  现在不传 `location`/`zoom`，交回高德自适应（`AmapClient.staticMap`）。
  判定过程用 15px 洋红粗线做探针（底图不会有这种颜色，蓝色像素计数会被
  底图本身污染）：只传 `paths` 时洋红像素 18422、包围盒完整居中；传
  `zoom=13` 时只剩 705 个碎片。顺带删掉因此不再需要的 `fitMapZoom` /
  `routeCenter` / `webMercatorPx` / `mercatorY`（错的那套换算留在仓库里
  只会招来下一次回归）。
- **过程区的工具卡片会随过程反复重绘**：过程区**不再渲染地图**（紧凑摘要 +
  折叠路书），地图只在回合尾部（最终结果处）出现一次——顺带省掉一次静态
  地图请求。
- **地图太小、路线几乎看不见**：真地图画框原先按"路线比例做小缩略图"
  （竖长路线只有 200×240），实测那条路线的路线在屏幕上只有 **81×97 px**。
  现在画框宽度吃满卡片、高度用 CSS `aspect-ratio` 自适应（比例钳在
  [0.42, 0.68]），并按 1024px 出图。下限从 0.30 抬到 0.42：真实路线常常又长
  又扁（20 公里城市路线的高/宽只有 0.3 左右），按真实比例出图就是一条又矮
  又长的窄条，卡片里几乎看不出是张地图；抬高下限**不会缩小路线本身**
  （路线像素尺寸受宽度限制），多出来的是上下两边的地图上下文。
  另外给图片 URL 加了 `v=2` 版本号——宿主回的是 `max-age=86400`，不换 URL
  的话用户看到的还是缓存里那张坏图。
- **最终卡片显示经纬度而不是地名**：模型常常先用 `map_geocode` 把地名换成
  坐标、再拿坐标调路线工具，于是卡片抬头只能显示坐标。现在**坐标入参时反查
  一次**并裁成可读地名（剥掉省/市/区/街道前缀、去掉尾部括号补充），
  例如 `116.378,39.865 → 116.6,40.07` 变成 `北京南站 → 北京首都国际机场`。
  地名入参**不打任何额外请求**；反查失败（无 key / 配额）退回坐标原文，
  绝不影响路线结果。
- **高德 v5 路线请求缺少 `show_fields`，几何与耗时全部丢失**（既有 bug，
  自绘卡片时才暴露）：
  - v5 的 `polyline`（每步折线）与 `cost.duration`（方案耗时）**必须显式请求**
    `show_fields=polyline,cost` 才返回。此前不请求 → 几何只能退化成
    "起终点直线"（卡片画出一根斜棍），`durationS` 恒为 0
    （模型可见文本里连"约 N 分钟"都没有）。现已请求并把 v5 的真实字段名解析对。
  - **字段名按 v3 解析、实际调用 v5 接口**：方案/分段耗时在 `cost.duration`
    （不是 `duration`），分段距离在 `step_distance`（不是 `distance`）。
    旧代码读后者，导致**每个分段的距离与耗时恒为 0**、公交方案耗时恒为 0。
    现在两种写法都读（v5 优先，v3 兼容），公交耗时也恢复。
  - `RouteResult.points` 语义不可靠（高德分支只塞了起终点），已标注 deprecated；
    新增 `RouteResult.geometry` 承载真实折线。
  - 回归护栏：`scripts/amap-e2e.mjs` 增加长途路线断言——折线点数 >10、
    **曲折度（折线长 ÷ 直线距离）> 1.02**（≈1 就是退化的直线兜底）、
    方案耗时 > 0、且 `presentationMeta` 必须给出 ≤200 点的 `line`。
    这两类 bug 本来都能被它挡住。

### Docs

- **开发期热插拔（HMR）：改完源码不用重启，也不用刷新页面**（实测打通，配方见
  [`docs/开发-热插拔-HMR.md`](docs/开发-热插拔-HMR.md)）。改 `src/**` → `tsc`，
  1~2 秒后宿主里的插件自动换成新代码；改 `client/client.js`，约 0.5 秒后浏览器
  **原地换掉**卡片；profile 的 `cordis.patch.yml` 本身就是热生效的。
  需要三件事：打开 base 默认禁用的 `hmr` 行、把它的 `root` 指向本仓库的 `lib`、
  并把 profile 的 `node_modules/dsh-map-tools` 换成指向仓库的 junction。
  文档同时记录了上游的结构性限制（**装在 `node_modules` 下的插件无法被模块热
  替换**，`loadDependencies()` 直接跳过 `node_modules`）与排查手段。
  注意这是**开发环境**能力，不是发布版插件给用户的功能——发布包不受影响。
- `docs/方向A-渲染路线调研.md`：卡片渲染路线的调研（内置 Web 客户端不消费
  `presentCall`/`presentResult`，UI 侧唯一入口是 `tool.call.toolview`；含"人话版"）。
- `docs/方向A-交接单.md`：本方向的交接单。

### Notes

- **实测环境**：DSH **0.1.5-rc.1**（`apps/cli` 与安装根同版本）+ Node **v24.13.0**，
  在 `~/.dsh/profiles/web` 上跑通全部功能（真地图、回合尾部卡片、设置卡片、
  热插拔）。`package.json` 的 `dsh.compatibility.dshReleases` 已补上 `0.1.5-rc.1`。
  **本插件与模型/提供方无关**：它只提供 7 个地图工具与卡片，不读模型名、不分
  模型版本，换任何 DSH 支持的模型/提供方行为都一样（卡片数据走
  `presentationMeta`，**不进入模型上下文**，这也是它不占 token 的原因）。

- **版本：0.5.1 → 0.6.0（0.x 阶段的 MINOR）**。没有破坏性改动——工具名、参数、
  配置 schema、peer 依赖全未变，只是**新增**输出字段（`geometry` / `fromName` /
  `toName`）与新的卡片 UI，外加一批修复。`1.0.0` 在 SemVer 里是"承诺 API 稳定"，
  不是"改动大"，而 DSH 自身还在 0.1.x-rc、插件 API 仍在动（我们刚为 0.1.2/0.1.3 的
  设置 API 做过迁移），所以不动大版本。
  本机 `~/.dsh/profiles/web` 里的 `dsh-map-tools` 是**指向本仓库的 junction**，
  跑的就是工作树、不依赖 npm 上的版本；若把 profile 改回 npm 依赖，记得把范围提到
  `^0.6.0`（0.x 的 caret 只允许同 minor，`^0.5.1` 装不到 0.6.0）。
- **不使用 `presentCall` / `presentResult`**：DSH 内置 Web 客户端不消费它们
  （`packages/core/tools/README.md`、`docs/cookbook/adding-a-tool.md`），
  UI 侧唯一入口是 `tool.call.toolview`。调研与证据见
  `docs/方向A-渲染路线调研.md`。
- "在高德打开"深链用的是官方 `uri.amap.com` URI 协议，**尚未实机验证**；
  首轮测试时请人工点一次确认。
- 测试 48 → 132（新增 `tests/geo.test.ts`、`tests/client-card.test.ts`、
  `tests/staticmap-route.test.ts`，扩充 `tests/amap.test.ts` /
  `tests/tools.test.ts` / `tests/config-route.test.ts`）。其中 client 测试直接加载随包发布的
  `client/client.js`（用假 `window.__ModuleLoader__` 捕获 factory），
  跑的就是浏览器加载的同一份字节；`geometry` 的嵌套坐标数组另用
  `validateJsonSchemaValue` 走真实运行时校验，并带反向用例证明断言非空转。
  另外用**真实会话事件离线回放**验证过回合尾部的折叠与选择（把出问题那一轮的
  原始事件喂给随包发布的 `client.js`，确认两条路线都被保留、主路线排第一）。
- **开发期热插拔的机制与限制**（配方见上面的 Docs 一节）：上游
  `cordis-plugin-hmr` 的 `loadDependencies()` 第一行就 `url.includes('/node_modules/')`
  直接返回，插件入口的依赖集合恒为空、重载条件永远不成立（`root`/`ignored`/`disabled`
  怎么配都没用）——junction 让 Node 解析出的模块真实路径落在仓库里，才绕开这条排除。
- **已知限制：卡片只看本回合**。如果模型在回答回合里只算了分段（主路线是上一回合
  算的），卡片仍会显示那段分段——这是结构性的：链式槽位的 owner 只给当前 Turn 的
  数据，卡片读不到更早回合的路线。上面两条修复把**根因**（模型不知道坐标是哪、
  不知道卡片语义）从行为上堵住，但没有做成"跨回合记忆"。要做得先确认客户端能否
  读取更早 Turn 的 Turn 数据。
- 高德**公交**的折线在 v5 里实测为空值（字段有 key、内容为空），故公交几何
  退化为"步行段起终点 + 公交上下车站点 + 火车/打车站点"连成的示意链，
  不画真实线路走向。这是已知限制，不是回归。

## [0.5.1] - 2026-09-06

### Docs

- **修正安装说明**：0.4.2 起发布包已不含 `prepare`/`postinstall` 构建脚本，移除 README
  （中/英）里"pnpm ≥10 需放行构建脚本"的过时提示，改为"无需放行、无需 allowBuilds"。
- 同步 SECURITY.md 支持版本表（latest = 0.5.x、< 0.5.0 不受支持）与 pre-commit
  钩子安装说明（`pnpm hooks`，不再经 postinstall）。
- 刷新 RELEASE-STATUS.md 状态交接（npm 0.5.0、GitHub Release v0.5.0、48 个单测）。

## [0.5.0] - 2026-09-05

### Changed

- **settings 接线迁移到 DSH 0.1.2-rc.1 / 0.1.3-alpha.1 新 API**：`@deepseek-ai/dsh-settings`
  删除了 `installSettingsSection` 与 `settingsNamespace` 工厂（namespace 改为普通小写连字符
  字符串，注册/接线改为 `SettingsProvider` 实例方法）。`src/settings-ns.ts` 现经
  `ctx.inject(['settings'])` 取得 provider 并调用
  `settings.installSection(ctx, 'dsh-map-tools', ConfigSchema, entry, { setSource, onChange })`
  ——语义与旧接口等价（组合入口值作 base 层；attach/commit/detach 时回调 reload）；未组合
  settings 服务的部署保持惰性、不运行。设置页卡片无改动：客户端 `settings.plugin.item`
  （key = `dsh-map-tools`）注入与 0.1.3 的 slot 架构一致，工具定义、自有配置路由均不变。
  （分析报告见 `docs/dsh-map-tools-v0.1.3兼容性说明.md`。）
- **peerDependencies 提升**：`@deepseek-ai/dsh-settings`、`@deepseek-ai/dsh-tools`
  由 `^0.1.0-rc.5` 提升到 `>=0.1.2-rc.1`（npm 当前发布线 0.1.2-rc.1 已是新 API；
  源码构建的 0.1.3-alpha.1 同样兼容）；`@deepseek-ai/cordis` → `^4.0.2`，
  `@deepseek-ai/schemastery` → `^3.18.2`。
- **dsh 元数据**：新增 `dsh.compatibility.dshReleases`（`0.1.2-rc.1`、`0.1.3-alpha.1`
  标记为 `compatible`），对齐 dsh-context 等已适配插件的写法。

### Fixed

- **设置卡片保存后工具未真正重建**：`POST /dsh-map-tools/config` 此前只写入
  `~/.dsh-map-tools/config.json`，从不触发工具重注册——卡片提示的"已保存 — 工具已重建"
  在 0.4.x 里实际要到插件重启才生效。现在路由保存成功后立即 reload
  （`installConfigRoute(ctx, reload)`）；settings section 变更的 `onChange` 路径保持原有行为。

## [0.4.4] - 2026-08-24

### Changed

- **设置卡片标题与描述**：卡片标题由裸的 `dsh-map-tools` 改为 **`地图引擎
  (dsh-map-tools)`**，并新增一行描述副标题（驾车/公交/步行/骑行路线、地理编码、
  POI 搜索），与 ModLens（"视觉引擎"）等的两行式卡片头部一致，观感更统一。
- **摘要改为挂载时加载**：原先卡片收起时右侧一直显示"加载中…"，只有点开才拉取
  配置摘要（数据源/是否已配置 key）。现改为卡片一挂载就加载，收起时右侧立即
  显示"高德 ✓ / OSM ✓ / 未配置"，去掉"加载中…"。

## [0.4.3] - 2026-08-24

### Fixed

- **设置卡片配色与 DSH 其它插件不一致**：`client/client.js` 的设置卡片原先外层用
  `<li>`，背景取 `var(--dsw-alias-bg-layer, #1e1e1e)`（实心深色），边框取
  `--dsw-alias-border`，因此在 设置 → 插件 里渲染成一条扁平的深色实心条，和
  ModLens 等用半透明主题叠加色（`--dsw-alias-bg-layer-2/-3`）+ `--dsw-alias-border-l2`
  的圆角卡片不一致。现将卡片外层改为 `div`，背景/边框对齐标准设置的半透明
  叠加色并添加过渡，使其与 DSH 主题配色一致。

## [0.4.2] - 2026-08-24

### Fixed

- **仍被 pnpm 构建脚本拦截**：0.4.1 移除了 `postinstall`，但发布包仍带
  `prepare: npm run build`。pnpm 会把 `prepare` 也当作构建脚本默认拦截
  （`preinstall`/`install`/`postinstall`/`prepare`），且对 registry 装的包一旦
  放行就会执行 `npm run build`（`tsc`），而发布包并未携带
  `src`/`tsconfig.json`/`typescript`，因此安装仍失败。
- 现将 `prepare` 也从 `scripts` 移除，发布包只保留 `build`/`test`/`hooks`/
  `check:secrets` 等对消费者无副作用的脚本；`prepack`（仅 `npm pack`/`publish`
  时运行、不参与依赖安装、不被 pnpm 拦截）保留用于 publish 前构建 `lib/`。
  这样消费者安装 dsh-map-tools 时，pnpm 不再有任何构建脚本需要拦截或执行。

## [0.4.1] - 2026-08-24

### Fixed

- **发布包无法被消费者安装**：`scripts.postinstall` 原先运行
  `node scripts/install-hooks.mjs`（给开发者装 git pre-commit 钩子），但
  `scripts/` 目录并不在 `package.json` 的 `files` 清单里（仅
  `lib` / `client` / `cordis.patch.yml` / `LICENSE`），导致发布到 npm 的包
  **缺失该脚本文件**，消费者安装时 `postinstall` 直接失败
  （`Cannot find module scripts/install-hooks.mjs`）；`postinstall` 的存在
  同时也触发了 **pnpm ≥10 默认拦截依赖构建脚本** 的提示（需额外点一次
  "Allow build scripts"）。
- 现将 `postinstall` 从 `scripts` 移除——这类只服务开发者本仓库的钩子安装
  不应在消费者安装时运行，一并消除了"构建脚本拦截"和"缺失文件"的双重失败。
  开发者如需重新安装 pre-commit secret guard，手动执行 `pnpm hooks`
  （= `node scripts/install-hooks.mjs`）。

## [0.4.0] - 2026-08-21

### Added

- **高德配额保护层（`src/clients/amap.ts`）**：个人开发者 key 的 QPS 上限极低
  （常见 3 QPS/秒，超限报 10021 `CUQPS_HAS_EXCEEDED_THE_LIMIT`），而一次工具
  调用内部可能连发 1~5 个高德请求、多个工具并行时瞬时击穿配额。新增三层防护：
  1. **限速排队**：RateLimiter 把任意两次请求的最小间隔钳制在 `1000/maxQps`，
     并发请求排队等待而非同时发出；
  2. **TTL 结果缓存**：geocode / route / POI 按参数做内存缓存，同一会话中相同
     请求直接命中缓存（transit 的 `resolveCity` 会命中 `resolve` 刚写下的
     geocode 缓存，省掉重复请求）；
  3. **配额错误分类 + 重试**：10020/10021（QPS 超限）标记为可重试并在客户端内
     线性退避重试；10022/10023（日配额超限）重试无意义，直接给出友好中文提示
     （新增 `AmapQuotaError`，`retryable` 字段区分两类）。
- **路线工具自动降级（`src/tools/routes.ts`）**：高德配额超限时，驾车/步行/骑行
  自动降级 OSRM 免费源（结果标注 `provider: osrm`）；公交无免费兜底源，改为
  可操作的错误提示（建议稍后重试或改用其他模式）。地址解析阶段遇到配额超限
  同样转为"稍后重试或提供 lng,lat 坐标"的引导。
- **`maxQps` 配置项**：`config.ts` / `config-file.ts` 新增，默认 2（低于高德
  常见 3 QPS 上限、留余量防 10021）；`configSummary()` 暴露给设置页卡片。

### Fixed

- 高德配额超限时不再裸抛 `Amap API error 10021: CUQPS_HAS_EXCEEDED_THE_LIMIT`，
  而是自动排队/重试/降级后返回结果，或给出中文可操作提示。

## [0.3.3] - 2026-08-20

### Security

- `applyConfig` 保存时清理已废弃配置字段（`baiduAk`，百度 provider 于
  0.3.0 移除后残留），避免死字段携带假 key 长驻 `~/.dsh-map-tools/config.json`。
- AGENTS.md 新增硬性约定：调试/验证脚本一律从 `process.env.AMAP_API_KEY`
  读取 key，禁止硬编码（对齐 `scripts/amap-e2e.mjs` 范本）。

## [0.3.2] - 2026-08-20

### Fixed

- **公交换乘（`map_transit_route`）对所有城市报 `Amap API error 20000:
  INVALID_PARAMS`**。两个叠加根因：
  1. 高德对直辖市（北京/上海/天津/重庆）的 `addressComponent.city` 返回空
     数组 `[]`（城市名实际在 `province` 里），导致城市解析拿到 `[]`、
     city1/city2 参数为空。新增 `normalizeCity()`：数组取首元素、空值回退
     `province`，`geocode()`/`reverseGeocode()` 统一规范化（类型放宽为
     `string | string[]`）。
  2. 高德 v5 公交接口只接受 adcode/citycode，不接受城市名（实测
     `北京`/`北京市` → INVALID_PARAMS，`110000`/`110101`/`010` → OK）。
     `resolveCity()` 改为优先返回 geocode/reverseGeocode 结果的 `adcode`
     （区级 adcode 如 `110101` 亦被接受），缺失时才回退去「市」字的城市名。
- **`map_reverse_geocode` 在直辖市报 schema 校验失败
  `"value.city" must be a string`**：同上，`city` 经 `normalizeCity()` 后
  保证为 `string`。
- `routeTool` 渲染：高德 v5 公交响应不返回 duration 字段，`durationS` 为 0
  时不再渲染「约 0 分钟」，只显示距离。

### Security

- Pre-commit secret guard: `scripts/check-secrets.mjs` scans staged files for
  key-shaped values and refuses the commit on a hit; installed via
  `scripts/install-hooks.mjs` (`postinstall`, contributors only). Defense in
  depth behind `.gitignore` hardening.
- `.gitignore` hardened: `config.json`, `.dsh-map-tools/`, `.env` and key
  files are now ignored.

## [0.3.1] - 2026-08-19

### Docs

- Professional open-source documentation pass:
  - Rewrote README.md / README.en.md: badges, install-option comparison, quick
    start, architecture diagram, FAQ.
  - Added SECURITY.md (key storage policy + vulnerability reporting).
  - Added AGENTS.md (agent collaboration conventions).
  - Added GitHub issue templates (bug / feature) and PR template.
  - Expanded CONTRIBUTING.md with data-source, config and testing conventions.
- package.json: added `author` and `bugs` fields.

## [0.3.0] - 2026-08-19

### Removed

- **Baidu Maps provider removed**: the Baidu JS-API ak cannot be used for
  server-side calls (requires a separate 服务端 application with IP whitelist),
  so the module was removed per request. `provider` is now `amap | osm`.
- Removed `baiduAk` config, BaiduClient, and all baidu dispatch branches.

### Fixed

- Settings card (client half) now shows only the Amap key field with the apply
  link; no dead Baidu controls.

## [0.2.0] - 2026-08-19

### Added

- **Baidu Maps (百度地图) provider**: `provider: 'baidu'` with `baiduAk` — route
  planning (driving/transit/walking/riding), geocoding, reverse geocoding and
  POI search through the Baidu Web Service API.
- **Host-side settings card** (modlens pattern, no client bundle): the plugin's
  card renders on 设置 → 插件 with a loopback route that reads/writes
  `~/.dsh-map-tools/config.json` — provider, `amapKey`, `baiduAk`, `timeoutMs`.
  Config-file values win over composition defaults; tools rebuild on a save.
- Dual-provider config: `provider: 'amap' | 'baidu' | 'osm'`, keys are
  secret-role with apply links (Amap / Baidu consoles).
- Free-source geocoding now gives actionable CN-friendly guidance (Photon /
  Nominatim are unreliable for Chinese addresses).
- 6 config-file unit tests + config round-trip e2e script (39 unit tests total).

### Fixed

- Geocode tools now try Photon → Nominatim with a unified guidance error
  instead of surfacing raw provider failures.

## [0.1.0] - 2026-08-18

### Added

- 7 native tools for DeepSeek Harness:
  - `map_driving_route` — driving route planning (OSRM default, Amap with key)
  - `map_transit_route` — transit planning (requires Amap key)
  - `map_walking_route` — walking route planning (OSRM default, Amap with key)
  - `map_bicycling_route` — bicycling route planning (OSRM default, Amap with key)
  - `map_geocode` — address → coordinates (Nominatim default, Amap with key)
  - `map_reverse_geocode` — coordinates → address (Nominatim default, Amap with key)
  - `map_poi_search` — POI search (requires Amap key)
- Zero-key default: OSRM + Nominatim free data sources, no API key required.
- Optional Amap (高德) upgrade: `provider: auto|amap|osm`, secret-role `amapKey`
  with an apply-link in the settings card (Tencent-connector style).
- Settings integration via `@deepseek-ai/dsh-settings` (hot-reload on change).
- Friendly Chinese fallback guidance when free providers are unreachable
  (e.g. Nominatim blocked on CN networks) or when a key is invalid.
- Unit tests (vitest, mocked network), smoke test, and integration test.

### Fixed

- Amap base URL missing trailing slash (would 404 on real requests).
- Invalid Amap key now shows actionable guidance instead of a bare error.
