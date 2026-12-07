# CloudVideo 技术架构演进白皮书（Architecture Blueprint）

> 本文档从第一性原理出发，系统诊断 CloudVideo（面向 **50–120 GB 小容量 VPS** 的自托管云端影院）的原架构瓶颈，完整记录本次落地的 **Tier-A 现代化重构架构**，并给出**假设拥有无限时间与工程投入条件下的 Tier-B 终极架构蓝图、权衡矩阵与分阶段迁移路线**。

---

## 1. 原架构结构性瓶颈诊断（Executive Critique）

原版 CloudVideo（后端 19 文件 / 7,052 非空 LOC；前端 14 文件 / 8,614 非空 LOC；总计 15,666 LOC）完整跑通了「全网搜片 → 自动追更 → 边下边播 → 看完自动释放」的产品闭环，但在高负载、弱网、磁盘临界与公网部署场景下存在五类根本性结构上限：

### 1.1 同步存储热路径与 WAL 写放大
- **重复编译与全同步写**：底层虽选用 Node 22 内置 `node:sqlite`（`DatabaseSync`，无原生插件编译负担），但几乎每次查询均现场 `db.prepare()`，且沿用 SQLite 默认 `synchronous=FULL`（单句写入即触发磁盘 fsync）。
- **二级索引真空**：11 张表除主键外零二级索引，`cleanup_logs`、`watch_history`、`rss_seen_items`、`custom_subtitles`、`speed_tests` 的排序与筛选均退化为全表扫描 + 临时 B-Tree 排序。
- **缺少热缓存与批处理事务**：`updateSettings` 执行 24 次独立提交（4.07 ms/次）；`GET /api/torrents` 循环内调用 `tmdb.scheduleAutoMatch` 产生 `2N` 次全表设置读；单轮 150 条 RSS 规则匹配 + 落库耗时 **292.6 ms**。

### 1.2 轮询风暴与 N+1 放大效应
- **前端四路轮询**：`App` 5s、`LibraryPage` 详情 4s、`PlayerPage` 下载状态 4s（且依赖数组误含 `liveDownload`，每次状态更新即重建定时器）、字幕时钟 100ms，标签页隐藏或全屏观影期间仍不停请求。
- **后端请求穿透**：50 种子×10 文件基线下，单次 `GET /api/torrents` 触发 **53 次 qBit HTTP + 1,000 次 `fs.stat` + 完整 `/downloads` 递归遍历 + 106 次 SQL**（51.1 ms/次）。
- **套接字复用缺陷**：`QBittorrentClient` 在空闲 >5s 后复用已关闭的 `undici` Keep-Alive 连接会抛出 `UND_ERR_SOCKET` 且无重试，导致 `/stream/direct` 误报 `404`。

### 1.3 无界 FFmpeg 进程模型与阻塞式字幕管道
- **直出热路径回源**：`/direct` 每次 Range 206 请求均向 qBittorrent 查文件列表，且缺少 `HEAD`、`ETag`、`If-Range` 与异常 Range（`bytes=-`、零字节文件）边界处理。
- **Remux 资源失控**：`/remux` 无全局并发上限，连续拖动进度条易制造僵尸 FFmpeg 风暴压垮 2C/2G VPS；双声道 AAC 仍强制重编码；HEVC Remux 缺 `-tag:v hvc1` 导致 Safari/Apple TV 无法解码。
- **字幕与缩略图开销**：外挂/上传 `.srt`/`.ass` 转换靠写临时文件 + 派生 `ffmpeg`（38.9 ms/次）；`isAssVectorDrawingLine` 正则含嵌套量词导致 `O(2^n)` ReDoS（24 字符即卡死 **97.4 ms**）；缩略图使用 `thumbnail=n=24` 软件解码 24 帧且无并发上限。

### 1.4 信任边界缺口与小盘治理竞态
- **公网安全风险（P0）**：Hub/RSS/Webhook/在线字幕存在 7 处 SSRF（`/subtitles/download` 直接抓取客户端传入的 `downloadUrl`），叠加盲跟 3xx 重定向可探测云元数据 `169.254.169.254` 或 Docker 子网白名单免密的 `qbittorrent:8080`；`resolveSafePath` 仅做词法检查，无法拦截种子软链逃逸；ZIP/Gzip/7z 与上游抓取无字节上限（OOM 炸弹）；登录限流无条件信任可伪造的 `X-Forwarded-For` 且限流表无容量上限。
- **小盘治理竞态（P1）**：`Preallocation=false` 生成稀疏文件，`st.size` 按逻辑体积虚报磁盘占用，触发 LRU 误删正在下载的剧集；LRU 循环每淘汰 1 个文件全盘重扫（`O(F²)`）；未保护活跃 HTTP/Remux 流连接（`autoDeleteDelayHours=0` 时在观影最后 10% 直接拔掉文件）；`.torrent` 上传靠 `sleep(350ms)` 差集猜哈希存在并发竞态；单次 qBit 空响应即可触发孤儿清理误删全库记录。

### 1.5 前端巨石组件与 10Hz 全树重渲染
- 三大页面高度耦合（`PlayerPage` 2,500L、`HubPage` 1,652L、`LibraryPage` 1,539L），零路由分割（首屏单包 370 KB / 102.5 KB gzip）。
- 100ms `setCurrentTime` 驱动 2,500L `PlayerPage` 每秒 **10 次全树重渲染**与 `O(N)` 线性字幕过滤；`<video key>` 绑定 `remuxOffset` 导致每次拖动重建 DOM 并重置音量/静音；缺 `AbortController` 引发切集/搜索乱序覆盖。

---

## 2. Tier-A 架构重构（本次落地 · 零新增重型基础设施）

Tier-A 恪守**单容器、零外部中间件（不引入 Redis / PostgreSQL）**原则，通过「内存状态机 + SSE + SQLite WAL 引擎化 + 纯 TS 媒体热路径 + 零信任出口守卫 + 前端时钟隔离」，实现热路径 **100x+ 提速**与 **>52% 代码精简**（后端 `<= 3,400 LOC`，前端 `<= 4,000 LOC`，100% 保持 60 个 REST 端点与全量产品功能）。

### 2.1 系统架构与实时数据流

```mermaid
flowchart LR
  subgraph Web["Web SPA (React 18 + Lazy Routes)"]
    Live["useLiveLibrary (SSE + Visibility + ETag)"]
    Views["Obsidian Cinema Views (Library / Hub / Activity / Settings)"]
    Player["PlayerPage (Isolated PlayerHud + SubtitleOverlay)"]
  end

  subgraph Server["CloudVideo Server (Node 22 + Fastify 5 + tini + USER node)"]
    Guard["Security Layer (trustProxy: loopback, safeFetch, ReDoS, realpath)"]
    State["MediaStateStore (Adaptive Sync + Incremental Cache + ActiveStreams)"]
    DB["AppDatabase (SQLite WAL + Stmt Cache + tx() + RAM Hot Cache)"]
    Cleanup["CleanupService (Mutex + blocks*512 + Bencode Hash + 2-Cycle Grace)"]
    Media["Media Engine (Range 206 + Bounded Remux Pool + Pure-TS VTT)"]
    HubRss["Hub / RSS / TMDB / Subtitles (createLimiter(2) + Batch tx())"]
  end

  subgraph Infra["Docker Compose Network"]
    QBit["qBittorrent (Internal Only, UID 1000)"]
    Up["Prowlarr / Torznab / TMDB / Subtitle APIs"]
    Vol["/downloads & /app/data (UID 1000)"]
  end

  Live -- "GET /api/events (SSE) / ETag 304" --> State
  Views -- "REST + AbortController" --> Guard
  Player -- "Range 206 / Remux / WebVTT" --> Media
  Guard --> State
  Guard --> HubRss
  State -- "Single-Flight Auth + Socket Retry" --> QBit
  State --> DB
  Cleanup --> State
  Cleanup --> DB
  Cleanup --> Vol
  Media --> State
  Media --> Vol
  HubRss -- "safeFetch (DNS/IP + Redirect + Size Cap)" --> Up
```

### 2.2 播放热路径与时钟隔离时序

```mermaid
sequenceDiagram
  participant UI as PlayerPage (Static Shell)
  participant Clock as PlayerHud & SubtitleOverlay
  participant Stream as routes/stream.ts + Media Engine
  participant State as MediaStateStore
  participant Disk as /downloads (realpath verified)

  UI->>Stream: GET /api/stream/:hash/:idx/probe
  Stream->>State: resolveFile(hash, idx) [O(1) RAM Cache]
  State-->>Stream: absPath + fileMeta (0 qBit HTTP)
  Stream-->>UI: probe + signed urls + subtitles

  Clock->>Stream: GET /direct (Range: bytes=0-524287, If-Range)
  Stream->>State: acquireStream(hash, idx) [blocks LRU eviction]
  Stream->>Disk: resolveSafeRealPath + ReadStream(256KB)
  Stream-->>Clock: 206 Partial Content + ETag
  Note over Clock: Video clock drives HUD & O(log N) binary-search cues directly (0 PlayerPage re-renders/sec)
  Clock-->>Stream: Connection close -> destroy ReadStream + releaseStream()
```

### 2.3 小盘媒体生命周期与追剧托管状态机

```mermaid
stateDiagram-v2
  [*] --> Queued: enqueueTorrent (Bencode Hash / Magnet)
  Queued --> Downloading: Binge Window Priority=1 (Others=0)
  Downloading --> Streaming: Sequential Head/Tail Ready
  Streaming --> ActiveProtected: acquireStream() Refcount > 0
  ActiveProtected --> PreloadNext: Progress >= 70% (Enable Next Ep)
  PreloadNext --> Watched: Progress >= watchedThreshold (90%)
  Watched --> Pinned: User Pin (Exempt from Cleanup)
  Watched --> ScheduledDelete: Auto-Cleanup Enabled (Not Pinned)
  ScheduledDelete --> Unloaded: Delay Expired & No Active Stream
  Downloading --> Unloaded: Storage > Limit (LRU Watermark 85%)
  Unloaded --> [*]: File + Thumbs + Subs Deleted & Audited
```

### 2.4 核心热路径优化对照

| 热路径 | 原架构瓶颈 | Tier-A 架构机制 | 目标量级提升 |
| :--- | :--- | :--- | :--- |
| `db.getSettings()` / `updateSettings()` | 每次全表扫描 + 24 次独立 fsync | Write-Through 内存热缓存 + `synchronous=NORMAL` + `tx()` + `stmt()` 缓存 | **100x–500x** |
| `GET /api/torrents` & 状态同步 | 53 HTTP + 1,000 `stat` + 递归遍历 | `MediaStateStore` 后台自适应同步 + 内存快照 + `ETag/304` + `GET /api/events` SSE | **115x–1,000x** |
| `cleanup.getStorageStats()` | 同步串行递归扫描 `/downloads` | 并发有界扫描 + 真实块统计（`blocks*512`）+ TTL 缓存 + LRU 循环内存扣减 | **1,000x+** |
| 字幕转码与清洗（SRT/ASS→VTT） | 落盘临时文件 + 派生 `ffmpeg` + `O(N²)`/`O(2^n)` | 纯 TS 解析转换 + `O(N)` `Map` 去重 + 线性绘图行检测 + 内存/盘缓存 | **150x+**（ReDoS **>10,000x**） |
| RSS 规则评估与去重（150 条） | 逐条 `new RegExp` + 逐条 SQL 提交 | `validateSafeRegex` + 预编译正则 + 批量 `Set` 判重 + 单 `tx()` 落库 | **~195x** |
| 前端播放态渲染 | 10Hz 全 2,500L `PlayerPage` 重渲染 | 独立视频时钟驱动 `PlayerHud`/`SubtitleOverlay` + `O(log N)` 二分查字幕 | **0 次父组件重渲染/秒** |

### 2.5 纵深安全边界与容器运维加固

| 风险面 | Tier-A 硬约束防线 |
| :--- | :--- |
| **SSRF（7 处出口）** | 统一 `safeFetch`：DNS 解析级封禁云元数据（`169.254.169.254` 等）与内网 `qbitUrl`；默认拦截私网/回环（仅放行已配置 Prowlarr/Torznab 源或 `ALLOW_PRIVATE_NETWORK_URLS=true`）；手动逐跳校验 3xx 跳转；`/subtitles/download` 强校验可信 Provider 源。 |
| **路径与软链逃逸** | `resolveSafeRealPath` 通过 `fs.realpath` 验证真实目标严格位于 `realpath(downloadDir)` 之内，彻底阻断恶意种子软链读库/删宿主机文件。 |
| **解压炸弹 / 内存耗尽** | 所有上游响应受 `readBodyWithLimit` 限流（XML/种子 10 MB、字幕归档 20 MB）；纯 TS ZIP/Gzip 与 7z 展开设 10 MB 硬上限并校验头边界与软链。 |
| **认证、代理与进程安全** | Fastify `trustProxy: 'loopback'` 杜绝公网伪造 `X-Forwarded-For`；`LoginRateLimiter` 上限 10,000 条 LRU 驱逐；HTTPS 自动附加 `Secure` Cookie 与全套安全响应头；FFmpeg 强加 `-nostdin -protocol_whitelist file,pipe`。 |
| **容器与小盘可靠性** | `.dockerignore` + `tini` PID 1 僵尸进程回收 + 非特权 `USER node`（UID 1000 对齐 qBit/Prowlarr）+ `HEALTHCHECK` + `NODE_OPTIONS=--max-old-space-size=512`；Bencode 确定性算 Hash + 活跃流保护 + 2 周期孤儿宽限 + 10s 优雅退出保险丝。 |

### 2.6 API、数据契约与故障降级不变量

- **协议兼容性**：完整保留既有 60 个 `/api/*` REST 端点、响应结构与环境变量；增量扩展 `GET /api/events`（SSE `event: snapshot` + 25s `: ping` 心跳）、`HEAD /api/stream/:hash/:fileIndex/direct` 及 `GET /api/torrents` 的 `ETag`/`If-None-Match` (`304`)。
- **数据规范**：所有 `torrentHash` 在入口与存储层统一规范为小写；所有 JSON 时间戳统一为 Unix 毫秒；数据库演进遵循 `PRAGMA user_version` 幂等向前迁移。
- **故障优雅降级矩阵**：
  - **qBittorrent 短暂离线/重启**：`MediaStateStore` 维持连接状态标志并继续响应 `/api/health` 与 `/api/media/history`，孤儿清理在连续 2 个健康周期前严格禁止删表；`undici` 套接字复用失败自动单次重试。
  - **反代缓冲或 SSE 断连**：前端 `useLiveLibrary` 自动指数退避重连，同时无缝降级至带 `ETag` 的 `/api/torrents` 条件轮询，并在标签页不可见或进入影院播放态时自动暂停背景拉取。
  - **上游 TMDB / Prowlarr / 字幕源限流或超时**：`createLimiter(2)` 抑制并发尖峰，单源超时不影响其余聚合源返回，并透传真实可诊断错误信息而非静默吞错。
  - **FFmpeg 异常或并发突刺**：Remux 进程池超过上限（4）优先回收同文件旧会话或最久空闲会话；`spawn` 错误事件立即终止响应流，杜绝句柄挂起泄漏。

### 2.7 重构后模块边界总览

- **后端核心（`server/src/`）**：`types.ts`、`config.ts`、`auth.ts`（认证 + 安全守卫）、`db.ts`（WAL + 缓存）、`services/{qbittorrent,state,cleanup}.ts`、`routes/{core,library}.ts`、`app.ts`、`index.ts`。
- **后端媒体与发现（`server/src/`）**：`services/{media,subtitles,tmdb,hub-rss}.ts`、`routes/{stream,hub}.ts`。
- **前端壳层与管理（`web/src/`）**：`types.ts`、`index.css`、`lib/api.ts`、`hooks/useLiveLibrary.ts`、`components/{ui,Layout,AddTorrentModal,DetailModal}.tsx`、`pages/{Login,Library,Activity,SpeedTest,Settings}Page.tsx`、`App.tsx`。
- **前端影院与探索（`web/src/`）**：`lib/subtitles.ts`、`components/{PlayerHud,PlayerSubtitles,HubRssPanel}.tsx`、`pages/{Player,Hub}Page.tsx`。

### 2.8 SQLite WAL 索引与热缓存布局

| 表 / 域 | 新增二级索引 | 内存缓存与写入策略 |
| :--- | :--- | :--- |
| `settings` | 主键 `key` | Write-Through 单例对象缓存；`updateSettings` 合并为单次 `BEGIN IMMEDIATE` 事务。 |
| `tmdb_cache` / `torrent_policies` | 主键 `torrent_hash` | Write-Through `Map` 热缓存；零 SQL 支撑 `MediaStateStore` 快照拼装。 |
| `media_items` | `idx_media_items_delete_after(delete_after_at)` | 惰性 `stmt()` 单句 UPSERT；消除先读后写竞态。 |
| `custom_subtitles` | `idx_custom_subtitles_file(torrent_hash, file_index)` | 精准点查单集外挂字幕，卸载时同步删盘防孤儿 `.vtt`。 |
| `cleanup_logs` / `speed_tests` | `idx_cleanup_logs_created(created_at DESC)`、`idx_speed_tests_created(created_at DESC)` | 写入后按 500 条上限滚动裁剪，防止小盘 SQLite 无限膨胀。 |
| `watch_history` | `idx_watch_history_watched(watched_at DESC)` | 永久观影历史与文件删除彻底解耦，索引支撑 O(log N) 排序分页。 |
| `rss_seen_items` | `idx_rss_seen_sub_time(subscription_id, seen_at DESC)` | 单轮 RSS 批量 `Set` 判重 + 单次 `tx()` 落库 + 每源 500 条滚动保留。 |

### 2.9 Tier-A 显式非目标（Explicit Non-Goals）

在 50–120 GB / 2C2G 小容量 VPS 的定位下，Tier-A **刻意拒绝**以下过早抽象：
- **不引入 Redis / PostgreSQL / 消息队列**：单节点进程内 `Map` + `node:sqlite` WAL 的读写延迟低于任何本地 TCP IPC，且省去 ~300–500 MB 额外容器内存与运维故障面。
- **不做离线预转码（Pre-Transcoding）**：小硬盘不允许同一部 4K 影片同时保留原片与转码副本；坚持「原生 Range 206 零 CPU 直出优先 + 必要时按需有界 Remux」。
- **不引入重型前端状态框架或 SSR**：单页应用以 `useLiveLibrary`（SSE）+ 局部视频时钟订阅即可达到零冗余渲染，避免打包体积膨胀与水合复杂度。

---

## 3. "无限时间" Tier-B 终极架构蓝图（Horizon Roadmap）

当 CloudVideo 从「个人单机 50–120 GB 小盘影院」演进为「多端并发 4K HDR 自适应流媒体与零信任家庭媒体中心」时，单进程 Node.js + 管道 Remux 架构将触及物理上限。以下是无限时间维度下的 5 阶段平台演进路线：

```mermaid
flowchart TD
  TA["Tier-A (当前基线): Node 22 + WAL SQLite + SSE + Range/Piped Remux"]
  P1["Phase 1: fMP4/HLS-CMAF Ring Buffer + VAAPI/QSV/NVENC + HDR->SDR + JASSUB"]
  P2["Phase 2: Event-Driven Ingestion (qBit Webhook + inotify) + Media Graph + FTS5"]
  P3["Phase 3: Rust/Go Data-Plane Proxy (io_uring/sendfile + BT Piece-Aware Blocking)"]
  P4["Phase 4: Multi-User RBAC (Argon2id/OIDC/Passkeys) + AES-GCM Vault + Internal Net"]
  P5["Phase 5: OS Hard Disk Quotas + WebTransport Watch-Together + Prometheus/OTel"]

  TA --> P1 --> P3
  TA --> P2 --> P5
  TA --> P4 --> P5
```

### 3.1 Tier-B 架构决策与诚实权衡矩阵

| 演进方向 | Tier-B 终极方案 | 突破的物理上限 | 引入成本与副作用 | 触发采用阈值（When It Pays Off） |
| :--- | :--- | :--- | :--- | :--- |
| **1. 分片化自适应流与硬件转码** | 按需生成 **fMP4 / HLS-CMAF**（`init.mp4` + 4s `.m4s` 存入 `tmpfs` 环形缓冲）+ 启动探测 `/dev/dri/renderD128`（VAAPI/QSV）或 NVENC + `tonemap_vaapi` HDR→SDR | 解决管道 Remux 无法原生时间轴拖动、不支持 AirPlay/Chromecast 与弱网高码率卡顿；解锁多码率 ABR 阶梯。 | FFmpeg 分片编排与会话回收复杂；需宿主机直通 GPU 与额外 `tmpfs` 内存；廉价无核显 VPS 无法受益。 | 频繁 **4G/5G 跨洲弱网**观影、需 Apple TV/Chromecast 原生投屏，或宿主机具备 Intel QSV / NVIDIA GPU。 |
| **2. Piece-Aware 零拷贝媒体代理** | 独立 **Rust / Go Data-Plane Sidecar**，利用 Linux `sendfile`/`io_uring` 零拷贝直出，并订阅 qBit `pieceStates` 在未落盘分片边界优雅挂起 Range 读 | 彻底根除边下边播读到稀疏全零空洞引发的花屏/解码卡死；高并发 4K 原盘零 V8 内存与 GC 抖动。 | 双语言构建发布链与容器间内部鉴权；单用户 <150 Mbps 场景 Node.js `ReadStream` 已有充足余量。 | 单机并发 4K Remux 观影 **≥ 5 路**，或极致追求零卡顿边下边播体验。 |
| **3. 客户端原生动漫特效字幕** | 按需懒加载 **JASSUB（libass WASM + OffscreenCanvas）** + 自动提取 MKV 内封字体 | 100% 还原字幕组双语排版、屏幕注释、卡拉 OK 与矢量动态特效（WebVTT 协议天然受限）。 | 首载 ~2 MB WASM 与字体子集开销；低端移动设备解码功耗略升。 | 媒体库中**日漫/特效 ASS 占比 > 40%** 且看重原版特效呈现。 |
| **4. 事件驱动与规范化媒体图谱** | qBit `on_added`/`on_finished` 回调 + Linux `inotify` 取代定时轮询；SQLite 拆分 `works → seasons → episodes` + **FTS5** + 领域事件日志（Event Sourcing） | 消灭空闲态一切轮询；支持多版本/多种子聚合至同一剧集卡片、本地 NFO 刮削与可审计的确定性磁盘账本。 | 数据库实体归一化与做种原路径双向映射复杂度显著上升。 | 单机库容超 **500+ 影片** 或需跨多发布组长期管理超长连载。 |
| **5. 多用户零信任与密钥金库** | **Argon2id + 数据库可撤销会话 + RBAC（Admin/Viewer）+ OIDC/Passkeys**；API Key 经 **AES-256-GCM** 信封加密落盘且前端脱敏；Docker `internal: true` 隔离 qBit，Prowlarr 仅绑 `127.0.0.1` | 满足多人共享影院时的进度隔离与防误删权限边界；数据库文件泄露亦不暴露第三方密钥。 | 牺牲单密码「30 秒开箱即用」极简体验，增加密钥轮换与账号运维成本。 | 从「个人独享」扩展为「**家庭/小圈子多人共享**」或高风险公网部署。 |
| **6. 硬磁盘配额、协同观影与可观测性** | Btrfs/ZFS 子卷或 Loopback 硬配额 + 速率自适应追剧预载阈值（`remainingBytes / dlSpeed`）；WebTransport/WS 同步放映厅；Prometheus `/metrics` + Compose `--profile vpn/caddy/hwaccel` | 即使 BT 引擎失控也绝不会写满宿主机 `/` 导致宕机；支持异地同步观影与 Grafana 告警。 | 需宿主机内核权限（如 `CAP_SYS_ADMIN`）或特定文件系统，降低跨 VPS 通用性。 | 宿主机无独立数据盘分区且需 7×24 无人值守运行高并发 RSS 自动追更。 |

### 3.2 分阶段平滑迁移原则与硬件选型指南

1. **契约向后兼容**：Tier-B 各阶段以增量能力接入，不破坏既有 60 个 `/api/*` 契约与 `cloudvideo.sqlite` 基于 `PRAGMA user_version` 的无损向前迁移。
2. **数据面与控制面解耦**：Phase 1（CMAF/HLS）与 Phase 3（Rust/Go 代理）仅替换 `/api/stream/*` 媒体数据面，认证、策略、TMDB、Hub/RSS 与 Binge 调度保留在简洁的 Fastify 控制面中，研发投入产出比最高。
3. **按硬件档位务实选型**：

| 宿主机规格 | 推荐架构档位 | 核心考量 |
| :--- | :--- | :--- |
| **2C / 2 GB / 50–120 GB 廉价 VPS** | **Tier-A（当前生产基线）** | 内存常驻 <120 MB、零额外中间件、`docker compose up` 一键交付，即当前全局最优解。 |
| **4C / 8 GB+ 核显 HomeLab / NAS** | **Tier-A + Phase 1 + Phase 4** | 发挥 Intel QSV/VAAPI 硬件转码与 CMAF 投屏优势，并支持家庭多账号独立进度。 |
| **大带宽多人共享影院集群** | **Tier-A + Phase 1–5 全栈** | 以 Rust/Go 零拷贝数据面承接高并发 4K 流，以规范化图谱 + OS 硬配额保障长期自治运行。 |
