# NetEase Apple Sync

[![License: MIT](https://img.shields.io/badge/License-MIT-171717.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-171717.svg)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose%20Ready-171717.svg)](./docker-compose.yml)
[![GitHub Stars](https://img.shields.io/github/stars/lazy-jig/netease-apple-sync?style=flat&color=171717)](https://github.com/lazy-jig/netease-apple-sync/stargazers)

配好即忘的自托管 **网易云音乐 → Apple Music** 每日推荐全自动同步与 **任意歌单迁移** 工具：内置 **可视化每日定时调度 + 4 种歌单保留/归档策略 + 任意歌单断点续传迁移 + v5 跨区 ISRC 匹配引擎**，纯 Node.js 零 Python 依赖，支持 Docker 一键部署。

> Set-and-forget self-hosted daily recommendation sync & arbitrary playlist transfer from NetEase Cloud Music to Apple Music, featuring a visual auto-scheduler, 4 playlist retention modes, resumable playlist transfer, and a configurable v5 matching engine with universal cross-storefront ISRC pivot.

---

## 界面预览 / Screenshots

### 任意歌单迁移 · 个人歌单下拉 / 粘贴链接、断点续传与候选一键补录
![Playlist Transfer](./docs/screenshots/playlist-transfer.png)

### 浅色总览 · 自动任务、4 种歌单整理策略与 v5 匹配策略
![Dashboard Light](./docs/screenshots/dashboard-light.png)

### 同步结果 · 本区无版权标识、Top 3 候选一键确认与近期运行记录
![Sync Results and History](./docs/screenshots/results-and-history.png)

### 深色模式 · Dark Mode
![Dashboard Dark](./docs/screenshots/dashboard-dark.png)

---

## 核心特性 / Highlights

- **任意网易云歌单迁移导入（v1.1 新增）**
  - 支持直接从已登录网易云账号下拉选择歌单（含「我喜欢的音乐」、自建与收藏歌单），或粘贴任意公开网易云歌单链接 / ID，通过 `/playlist/track/all` 自动分页拉取大歌单。
  - 目标支持 **新建 Apple Music 歌单**（可自定义名称）或 **追加到已有歌单**（自动去重不删原歌，安全跳过 Apple Music 已下架变灰曲目）。
  - 完整复用 **v5 跨区 ISRC 引擎**，带实时进度条、随时停止、断点续传台账，未匹配曲目支持 Top 3 候选一键保存并直接补录进目标歌单。
- **配好即忘 · 每日全自动同步**
  - Web 面板可视化开关自动同步、自由设置每日执行时间（写入 `config.json` 即时生效，无需改 `.env` 重启）、实时展示下次自动同步时间与最近运行记录。
  - **开机补跑 & 自动重试**：服务重启若错过当天时间点支持自动补跑；遇到 Apple Music 临时限流或网络波动自动退避重试（最多 3 次）。
- **4 种歌单保留与整理策略（页面一键切换）**
  - **合并至历史归档 (`archive_daily`，推荐)**：保留当天独立歌单；往日歌单先去重合并入「网易云每日推荐 · 历史归档」，逐首核对确认入库后再清理旧歌单，曲库永不刷屏。
  - **只保留近 7 天 (`keep_7_days`)**：滚动保留最近 7 天每日歌单，自动清理超过 7 天的旧每日歌单。
  - **只保留当天歌单 (`keep_today`)**：每次新的一天导入成功后自动清理前一天的每日歌单，保持曲库极简。
  - **全部保留不清理 (`keep_all`)**：每天生成独立日期歌单并永久保留。
  - *安全护栏*：严格只管理带有本程序标记（`netease-apple-sync:YYYY-MM-DD`）且命名完全匹配的每日歌单，绝不误删用户自建歌单。
- **v5 可配置匹配引擎（支持后台实时切换）**
  - **精准优先 (`balanced`)**：严格拦截 Live、翻唱、伴奏、加速/降速、Mashup 与错误 DJ 混音；解决 Explicit/Clean 冲突、多艺人乱序（混音/合作艺人排首位）、`The`/`A`/`An` 前缀、数字词艺人（`Nine Muses` ↔ `9MUSES`）、中英混拼艺人（`蓝一多EDUO` ↔ `EDUO`）、简繁归一化与电影原声副标题差异。
  - **高召回模式 (`high_recall`)**：在同样严防 Live/翻唱/伴奏的前提下，放宽 `Single Edit / Radio Edit ↔ 原版` 降级与更宽松的时长/标题容差。
  - **Explicit / Clean 消歧偏好**：当网易云无脏标信息时，按用户偏好（`explicit` 或 `clean`）从同曲多版本中择优，消除主流热歌假歧义判空。
  - **严格防误判**：彻底拦截「替换合作艺人」（例如绝不会把 `Pressa & Coi Leray` 错配给 `Pressa & Taliban Glizzy`）。
- **全球多地区 Storefront 自适应（跨区 ISRC 枢纽）**
  - 无论 Apple Music 账号在 **国区 (`cn`)、土区 (`tr`)、美区 (`us`)、港区 (`hk`)、台区 (`tw`)、日区 (`jp`)、韩区 (`kr`) 还是欧区**：
    1. **本区优先**：国区用户直接用 `cn + zh-Hans-CN` 检索中文歌，一步命中，零额外请求。
    2. **跨区 ISRC 枢纽**：海外区中文歌常为英文/拼音标题（如 `Sunny Day / Jay Chou` 对应 `晴天 / 周杰伦`），且与国区 Catalog ID 不同。引擎自动向母语区（中文→`cn`/`tw`，日文→`jp`，韩文→`kr`）精确匹配拿到官方 **ISRC**，再回用户本区通过 `filter[isrc]` 换回**本区可播放的 Catalog ID**。
    3. **本区无版权识别**：母语区验证到 ISRC 但用户本区无返回时，自动标注「当前地区无版权」。

---

## 工作原理 / Architecture

```mermaid
flowchart LR
  SCHED["每日定时 / 开机补跑 / 自动重试"] --> NE["拉取网易云每日推荐"]
  NE --> DIRECT["1. 用户本区检索\n自动适配本区语言"]
  DIRECT -->|命中| VERIFY["v5 证据评估 & 消歧\nBalanced / High Recall\nExplicit / Clean"]
  DIRECT -->|非母语区未命中| PIVOT["2. 母语区 ISRC 枢纽\nCN / TW / JP / KR"]
  PIVOT -->|拿到官方 ISRC| ISRC["3. 回用户本区\n按 ISRC 换取可播放 ID"]
  ISRC -->|本区有版权| VERIFY
  ISRC -->|本区无返回| UNAVAIL["标记：当前地区无版权"]
  VERIFY -->|确认唯一录音| PL["写入今日 Apple Music 歌单"]
  PL --> RET["按策略整理旧歌单\n合并归档 / 留7天 / 留当天 / 全保留"]
  VERIFY -->|仍未确定| TOP3["返回 Top 3 候选\n面板一键手动确认"]
```

---

## 快速开始 / Quick Start

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/lazy-jig/netease-apple-sync.git
cd netease-apple-sync
cp .env.example .env
docker compose up -d
```

打开 `http://127.0.0.1:5175`：
1. 扫码登录网易云音乐、连接 Apple Music；
2. 在页面设置每日自动同步时间、歌单保留方式（合并归档 / 近 7 天 / 仅当天 / 全保留）与 v5 匹配策略；
3. 点一次「立即同步」验证，之后每天自动运行。

### 方式二：本地 Node.js 运行（需要 Node >= 20）

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm start
```

### 零账号快速体验演示界面（Demo Mode）

```bash
DEMO_MODE=true node src/server.js
```

### 运行单元测试

```bash
npm test
```

---

## 作为独立匹配库使用 / Library Usage

`src/matcher/` 完全零依赖，可直接集成到其他音乐迁移脚本中：

```js
import { assess, selectMatch, resolveTrack } from './src/matcher/index.js';

const { match, audit } = await resolveTrack(sourceTrack, appleCatalogClient, {
  storefront: 'tr',               // 任意 Apple Music 地区: cn / tr / us / jp / hk / tw / gb ...
  mode: 'balanced',               // 'balanced' | 'high_recall'
  explicitPreference: 'explicit', // 'explicit' | 'clean'
  crossStorefront: true,          // 开启跨区 ISRC 枢纽
});
```

---

## 环境变量说明 / Configuration

完整模板见 [`.env.example`](./.env.example)：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `5175` | Web 面板监听端口 |
| `DATA_DIR` | `./data` | 本地状态、配置与会话持久化目录 |
| `SYNC_ENABLED` | `true` | 是否开启每日自动同步（可在页面随时切换） |
| `SYNC_HOUR` / `SYNC_MINUTE` | `6` / `30` | 每日自动同步时间（可在页面随时修改） |
| `CATCH_UP_ON_START` | `true` | 重启错过当天时间点时是否自动补跑 |
| `RETENTION_MODE` | `archive_daily` | 歌单整理策略：`archive_daily` / `keep_7_days` / `keep_today` / `keep_all` |
| `APPLE_STOREFRONT` | `cn` | 默认 Apple Music 地区代码（登录后自动识别更新） |
| `MATCHING_MODE` | `balanced` | 匹配策略：`balanced`（精准优先）或 `high_recall`（高召回） |
| `MATCHING_EXPLICIT_PREFERENCE` | `explicit` | Explicit/Clean 消歧偏好：`explicit` 或 `clean` |
| `MATCHING_CROSS_STOREFRONT` | `true` | 是否开启跨区 ISRC 枢纽 |
| `DEMO_MODE` | `false` | 设为 `true` 时使用内置演示数据启动前端预览 |

---

## Star History

<a href="https://www.star-history.com/#lazy-jig/netease-apple-sync&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=lazy-jig/netease-apple-sync&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=lazy-jig/netease-apple-sync&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=lazy-jig/netease-apple-sync&type=Date" />
  </picture>
</a>

---

## License

[MIT](./LICENSE)
