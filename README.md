<p align="center">
  <img src="assets/banner.svg" width="100%" alt="dsh-map-tools · 太平湖远山，湖山千里，一径相通" />
</p>

<p align="center"><a href="README.en.md">English</a> · 中文</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-map-tools"><img src="https://img.shields.io/npm/v/dsh-map-tools?style=flat-square&label=npm&color=cb3837" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License"></a>
  <a href="https://github.com/HorusJiang/dsh-map-tools/actions/workflows/ci.yml"><img src="https://github.com/HorusJiang/dsh-map-tools/actions/workflows/ci.yml/badge.svg?style=flat-square" alt="CI"></a>
  <a href="https://github.com/HorusJiang/dsh-map-tools/releases"><img src="https://img.shields.io/github/v/release/HorusJiang/dsh-map-tools?style=flat-square&label=release" alt="Release"></a>
</p>

# dsh-map-tools

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里问路、比较出行方式、查找附近的店。插件提供 **7 个原生工具**，无需另启 MCP 服务。

[官网演示](https://horusjiang.github.io/dsh-map-tools/) · [安装](#安装) · [配置高德](#配置高德) · [路线卡片](#路线卡片) · [常见问题](#常见问题) · [工具参考](#工具参考) · [开发](#开发)

## 第一次问路

[在高德地图上试走北京站到王府井](https://horusjiang.github.io/dsh-map-tools/#demo)，不用申请 Key。切换步行、骑行、驾车或公交，查看路线和预计用时。

在 DeepSeek Harness 里[配置高德 Web 服务 Key](#配置高德) 后，试试这样问。

> 从北京站到王府井，走路要多久？骑车能省多少时间？

> 从北京南站到故宫午门，坐地铁和打车各要多久？如果坐地铁，哪一段需要步行？

> 帮我找杭州东站附近 1 公里内的咖啡店。列出营业时间、评分和人均消费，没查到的字段留空。

## 安装

**直接搜索安装**。打开 DeepSeek Harness 侧边栏的「插件」，在「发现」中搜索 **`dsh-map-tools`**，选中 HorusJiang 的插件，点击「安装」，按提示启用或重启。

部分版本要先在「插件」→「实验性插件」里开启「自定义插件索引」，才会出现「发现」。搜索范围取决于[已添加的索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)。

没有「发现」或搜不到？点「添加插件」，在「包名或地址」中填 `dsh-map-tools`。已经装了 0.7.x 的用户请填 `dsh-map-tools@^0.8.0`，旧版的版本范围不会自动跨到 0.8.x。

**命令行**按使用的客户端选择一条命令。

```sh
dsh plugin --profile web add dsh-map-tools
dsh plugin --profile desktop add dsh-map-tools
```

桌面版和 Web 版可显示地图卡片。TUI 和 headless 模式提供文字结果。

## 配置高德

| 想做什么 | 免 Key | 配置高德后 |
| --- | --- | --- |
| 比较驾车、步行、骑行 | 提供 WGS84 坐标 | 提供地名或 GCJ-02 坐标 |
| 查看高德交互地图 | 可以，展开后重新规划 | 可以，展开后重新规划 |
| 用中文地址找坐标 | 免费源结果可能不准或不可用 | 使用高德地理编码 |
| 查公交换乘、搜索附近商家 | 需要 Key | 可以 |

1. 在[高德控制台](https://console.amap.com/dev/key/app)创建应用，申请 **Web 服务** 类型的 Key。JavaScript API 的 Key 会报平台不匹配。
2. 打开「插件」→「dsh-map-tools」，选择「高德地图」，粘贴 Key，点击 **测试高德 Key**。
3. 检测通过后点击 **保存**，配置立即生效。选择「免费 OSM」时，即使已保存 Key，工具仍使用免费源。

测试优先使用输入框里的 Key，留空则测试已保存的 Key。它会用固定示例依次检查地理编码、驾车规划和静态地图，遇错停止，消耗少量配额。测试不会保存修改，也不会切换到免费源。

## 路线卡片

在同一轮用相同的数据源、起终点和途经点查询不同出行方式，可以在支持地图卡片的客户端切换路线，比较距离和预计耗时。卡片只收录本轮调用，合并重复结果，最多展示 4 条。

<p align="center">
  <img src="assets/card-turn-tail.png" width="100%" alt="高德驾车路线卡示例，显示起终点、路线、10.8 公里和约 20 分钟" />
</p>

**原路线**对应助手拿到的距离和耗时。高德静态地图可用时显示底图，免费路线按返回的轨迹画示意图。缺少轨迹时只列文字，公交换乘连线仅供参考。

**高德免 Key 地图**在你展开时把起终点和途经点发送到高德，由高德独立规划。[嵌入地图](https://lbs.amap.com/api/uri-api/guide/embedded-map/embedded-route)上的路线和耗时可能不同，也不会回写给助手。

## 常见问题

**免费路线为什么要坐标？** 免费路线工具需要经纬度，顺序为「经度,纬度」。可以先让助手用 `map_geocode` 查地址并核对地点。免费地理编码由 Photon 和 Nominatim 提供，中文地址建议配置高德。

**提示坐标偏移怎么办？** 高德用 GCJ-02，免费源用 WGS84。存在偏移风险时，插件会停止自动切换。请修复高德配置，或提供真正的 WGS84 坐标并指定 `coordinateSystem: "WGS84"`。只改坐标系名称不会转换坐标。

**为什么地图上的位置和原路线不同？** 免费轨迹在高德预览中会对东经 72°–138°、北纬 0°–56° 范围内的点做近似转换。这个范围也覆盖部分邻国，边境及境外请核对原始 WGS84 轨迹。嵌入页无法加载时，可点「在高德打开」。

**Key 测试失败怎么办？**

| 提示 | 下一步 |
| --- | --- |
| 10009 平台不匹配 | 重新申请 Web 服务类型的 Key |
| 10001 Key 无效 | 检查粘贴内容，新建的 Key 可稍后再试 |
| 10005 IP 白名单 | 核对运行 Harness 的机器所用的出口 IP |
| 配额用尽或请求过频 | 查看高德控制台的配额，降低请求频率或等配额恢复 |

## 工具参考

| 工具 | 输入与用途 |
| --- | --- |
| `map_driving_route` | 驾车，支持按顺序经过最多 16 个途经点 |
| `map_walking_route` | 步行 |
| `map_bicycling_route` | 自行车骑行 |
| `map_transit_route` | 公交和地铁换乘，需要高德 |
| `map_geocode` | 用 `address` 查坐标，传入坐标字符串则原样返回 |
| `map_reverse_geocode` | 用 `location` 查地址 |
| `map_poi_search` | 用 `keywords` 搜索。可用 `region` 限定城市，或传 `location` 做周边搜索，按需加 `radiusM`（默认 1000 米）和 `types` |

四个路线工具都需要 `origin` 和 `destination`。坐标系默认跟随当前数据源。驾车的 `waypoints` 格式为 `"经度,纬度;经度,纬度"`，须与起终点坐标系一致。高德返回多条道路方案时，`alternatives: true` 会附上备选距离和时间，只有主路线带分段指引。

商家的营业时间、评分、人均消费和电话取决于高德返回的数据。周边搜索的距离是到中心点的直线距离，实际步行距离需另查步行路线。

## 数据与隐私

- [FOSSGIS](https://routing.openstreetmap.de/about.html) 使用 [OpenStreetMap 数据](https://www.openstreetmap.org/copyright)提供驾车、步行和骑行路线。三个模式共用每秒最多一次的请求额度，不适合批量算路。免费耗时估算不含实时路况。
- 算路和搜索会向所用服务发送必要的查询内容。高德静态地图由宿主请求，交互地图由浏览器加载。配置页只显示是否已保存 Key。
- 配置文件 `~/.dsh-map-tools/config.json` 默认跨 profile 共享。可用 `DSH_MAP_TOOLS_CONFIG` 改路径。文件中的同名项优先于宿主配置。详见[安全说明](https://github.com/HorusJiang/dsh-map-tools/blob/master/SECURITY.md)。

## 开发

运行环境为 Node.js 20 及以上，使用 pnpm。插件配置页可修改 `provider`（`amap` 或 `osm`）、`amapKey` 和 `timeoutMs`（默认 15000 毫秒）。高德请求上限 `maxQps` 默认是 2，可在配置文件中调整。

```sh
pnpm install
pnpm run build
pnpm test
node scripts/smoke.mjs
node scripts/compare-modes.mjs
```

单元测试和并行对比不访问地图服务。手动实测可用 `node scripts/route-health.mjs beijing`，城市也可选 `shanghai` 或 `berlin`。高德实测脚本 `node scripts/amap-e2e.mjs` 从环境变量 `AMAP_API_KEY` 读取密钥。

[本地开发与热更新](https://github.com/HorusJiang/dsh-map-tools/blob/master/docs/开发-热插拔-HMR.md) · [贡献指南](https://github.com/HorusJiang/dsh-map-tools/blob/master/CONTRIBUTING.md) · [更新日志](https://github.com/HorusJiang/dsh-map-tools/blob/master/CHANGELOG.md) · [发布流程](https://github.com/HorusJiang/dsh-map-tools/blob/master/RELEASING.md) · [反馈问题](https://github.com/HorusJiang/dsh-map-tools/issues)

<p align="center">
  <a href="https://github.com/topics/dsh-plugin"><img src="https://img.shields.io/badge/dsh--plugin-%E5%8F%AF%E5%AE%89%E8%A3%85-2A6BE8?style=flat-square" alt="dsh-plugin"></a>
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin"><img src="https://img.shields.io/badge/dshmarket-%E6%94%B6%E5%BD%95-22C55E?style=flat-square&logo=shopify&logoColor=white" alt="dshmarket"></a>
  <a href="https://dsh-plugin.org/plugins/horusjiang/dsh-map-tools"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org"></a>
</p>

[MIT](LICENSE) © HorusJiang
