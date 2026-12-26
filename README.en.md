<p align="center">
  <img src="assets/banner.svg" width="100%" alt="dsh-map-tools · Mountains over Taiping Lake" />
</p>

<p align="center"><a href="README.md">中文</a> · English</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-map-tools"><img src="https://img.shields.io/npm/v/dsh-map-tools?style=flat-square&label=npm&color=cb3837" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License"></a>
  <a href="https://github.com/HorusJiang/dsh-map-tools/actions/workflows/ci.yml"><img src="https://github.com/HorusJiang/dsh-map-tools/actions/workflows/ci.yml/badge.svg?style=flat-square" alt="CI"></a>
  <a href="https://github.com/HorusJiang/dsh-map-tools/releases"><img src="https://img.shields.io/github/v/release/HorusJiang/dsh-map-tools?style=flat-square&label=release" alt="Release"></a>
</p>

# dsh-map-tools

Compare routes, look up addresses and find nearby places in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The plugin registers **seven native tools** and needs no separate MCP server.

[Live demo](https://horusjiang.github.io/dsh-map-tools/) · [Install](#install) · [Set up Amap](#set-up-amap) · [Route cards](#route-cards) · [Troubleshooting](#troubleshooting) · [Tools](#tools) · [Development](#development)

## Try a route

[Explore Beijing Railway Station to Wangfujing on Amap](https://horusjiang.github.io/dsh-map-tools/#demo) without a key. Switch between walking, cycling, driving and public transit to see each route and estimated time.

After you [set up an Amap Web Service key](#set-up-amap) in DeepSeek Harness, try asking by place name.

> How long would it take to walk from Beijing Railway Station to Wangfujing? How much time would I save by bike?

> Compare the subway and a taxi from Beijing South Railway Station to the Meridian Gate of the Forbidden City. Where would I need to walk?

> Find cafés within 1 km of Hangzhou East Railway Station. Include hours, ratings and average spend per person when available.

## Install

**Search and install.** Open **Plugins → Discover** in DeepSeek Harness. Search for **dsh-map-tools**, select the plugin by HorusJiang, then click **Install**. Enable it or restart when prompted.

Some versions require enabling **Custom plugin index** under **Experimental plugins**. Search results depend on your [configured indexes](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md).

If Discover is unavailable or the search returns no results, choose **Add plugin** and enter `dsh-map-tools`. To upgrade from 0.7.x, enter `dsh-map-tools@^0.8.0`. The old version range stops at the minor version boundary.

**Command line** — Pick the profile you use.

```sh
dsh plugin --profile web add dsh-map-tools
dsh plugin --profile desktop add dsh-map-tools
```

Desktop and Web support map cards. TUI and headless sessions return text.

## Set up Amap

| Task | No key | Amap configured |
| --- | --- | --- |
| Drive, walk or cycle | WGS84 coordinates | Place names or GCJ-02 coordinates |
| Open an interactive Amap preview | Replans on demand | Replans on demand |
| Look up Chinese addresses | Limited coverage and availability | Amap geocoding |
| Find transit connections or nearby businesses | Key required | Available |

1. Create an application in the [Amap console](https://console.amap.com/dev/key/app). Select **Web Service (Web 服务)**. JavaScript API keys produce a platform mismatch.
2. Open **Plugins → dsh-map-tools**, select Amap, paste the key and choose **测试高德 Key**.
3. Click **保存** to apply the settings immediately. If you select free OSM, the plugin uses free services even with a saved key.

The test uses the typed key or, if the field is blank, the saved key. It checks geocoding, driving and static maps in order with fixed examples. It stops at the first failure, uses a small amount of quota, and never saves changes or falls back to free services.

## Route cards

Ask for several modes in the same turn using the same provider and stops. Switch between routes below the answer to compare distances and times. The card groups duplicates and shows up to four routes from the current turn.

<p align="center">
  <img src="assets/card-turn-tail.png" width="100%" alt="Example Amap driving route with start and end markers, 10.8 km and about 20 minutes" />
</p>

**Original route.** These are the distance and time the assistant receives. Amap routes use a static map when available. Free routes show the returned track as a sketch. Without geometry you get text only. Transit connections can be schematic.

**Interactive preview.** Expanding the [Amap embed](https://lbs.amap.com/api/uri-api/guide/embedded-map/embedded-route) sends the stops to Amap for a new route. Its estimates can differ and do not replace the assistant’s results.

## Troubleshooting

**Free routing needs coordinates.** Supply longitude first, then latitude. You can ask the assistant to call `map_geocode` and confirm the match before routing. Photon and Nominatim can struggle with Chinese addresses.

**Coordinate mismatch.** Amap uses GCJ-02 and free routing uses WGS84. When a fallback risks shifting the route, the plugin stops. Fix Amap or supply actual WGS84 coordinates with `coordinateSystem: "WGS84"`. Changing the label alone does not convert coordinates.

**Misplaced preview.** The Amap preview applies an approximate mainland China conversion to free route points within 72°–138° E and 0°–56° N. This rectangle includes parts of neighboring countries. Check the original WGS84 track near borders and outside mainland China. If the embed is blocked, use the external Amap link.

**Key test errors**

| Error | Action |
| --- | --- |
| 10009 | Create a Web Service key |
| 10001 | Check the pasted key or wait for a new key to activate |
| 10005 | Check the outbound IP of the Harness host against the allowlist |
| Quota or rate limit | Check the Amap console and reduce the request rate or wait for the quota to reset |

## Tools

| Tool | Inputs and purpose |
| --- | --- |
| `map_driving_route` | Driving with up to 16 ordered waypoints |
| `map_walking_route` | Walking |
| `map_bicycling_route` | Cycling |
| `map_transit_route` | Bus and subway connections via Amap |
| `map_geocode` | Look up an `address` or pass through a coordinate pair |
| `map_reverse_geocode` | Look up an address by `location` |
| `map_poi_search` | Search by `keywords` and optional `region`, or around a `location` with optional `radiusM` (default 1000) and `types` |

All four route tools require `origin` and `destination`. Coordinates default to the active provider’s system. Driving accepts `waypoints` as `"lng,lat;lng,lat"` in the same system as both endpoints. When Amap returns multiple road routes, `alternatives: true` includes distance and time summaries. Only the primary route has detailed steps.

Hours, ratings, average spend and phone numbers appear when available. Nearby searches report straight-line distances from the center. Request a walking route for walking distance.

## Data and privacy

- [FOSSGIS](https://routing.openstreetmap.de/about.html) provides routes using [OpenStreetMap data](https://www.openstreetmap.org/copyright). Driving, walking and cycling share a one-request-per-second limit. Avoid bulk routing. Free estimates exclude live traffic.
- Queries go to the selected services. The host fetches static maps. The browser loads interactive maps. The settings page reports whether a key is saved without returning it.
- Profiles share `~/.dsh-map-tools/config.json` by default. Set `DSH_MAP_TOOLS_CONFIG` to change the path. File settings take precedence over matching host defaults. See [Security](https://github.com/HorusJiang/dsh-map-tools/blob/master/SECURITY.md).

## Development

Use Node.js 20+ and pnpm. The settings page controls `provider` (`amap` or `osm`), `amapKey` and `timeoutMs` (default 15000). Set `maxQps` in the file to change the Amap request limit (default 2).

```sh
pnpm install
pnpm run build
pnpm test
node scripts/smoke.mjs
node scripts/compare-modes.mjs
```

Unit tests and the concurrency comparison run offline. For a live check, run `node scripts/route-health.mjs beijing` or substitute `shanghai` or `berlin`. The Amap check, `node scripts/amap-e2e.mjs`, reads `AMAP_API_KEY` from the environment.

[Local development and hot reload](https://github.com/HorusJiang/dsh-map-tools/blob/master/docs/开发-热插拔-HMR.md) · [Contributing](https://github.com/HorusJiang/dsh-map-tools/blob/master/CONTRIBUTING.md) · [Changelog](https://github.com/HorusJiang/dsh-map-tools/blob/master/CHANGELOG.md) · [Releasing](https://github.com/HorusJiang/dsh-map-tools/blob/master/RELEASING.md) · [Issues](https://github.com/HorusJiang/dsh-map-tools/issues)

<p align="center">
  <a href="https://github.com/topics/dsh-plugin"><img src="https://img.shields.io/badge/dsh--plugin-installable-2A6BE8?style=flat-square" alt="dsh-plugin"></a>
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin"><img src="https://img.shields.io/badge/dshmarket-listed-22C55E?style=flat-square&logo=shopify&logoColor=white" alt="dshmarket"></a>
  <a href="https://dsh-plugin.org/plugins/horusjiang/dsh-map-tools"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org"></a>
</p>

[MIT](LICENSE) © HorusJiang
