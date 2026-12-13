# CloudVideo — 云端种子探索、自动订阅与在线影院

专为小中容量 VPS（**50–120 GB 磁盘 / 2C+ 内存**）设计的自托管云端视频站，基于 **Docker Compose（Node.js 22 + React + FFmpeg + qBittorrent + Prowlarr）** 一键部署。

## 核心特性

- **在线种子 Hub 聚合搜种（Prowlarr + Torznab）**：
  - `docker-compose.yml` 内置 **Prowlarr** 聚合索引器（并支持挂载 Jackett / 任意 Torznab 源），在 CloudVideo 网页内即可按分类（电影/剧集/动漫）、清晰度（4K/1080P）、做种数一键搜种。
  - 自动标注是否超出磁盘上限，支持一键以「边下边播」或「追剧托管」模式推送至 qBittorrent（自动兼容 `magnet:`、302 跳转磁力与 `.torrent` 文件下载）。
- **智能自动追更与电影蹲源引擎（AutoBangumi × Radarr/Overseerr 体验）**：
  - **免 Key 新番日历与全球热榜**：开箱内置 Bangumi.tv 周一至周日实时新番放送日历与 Apple 热门电影榜单（配置 TMDB Key 后自动增强全量剧集与双语刮削）。
  - **动漫 / 剧集自动追更（AutoBangumi 级）**：支持粘贴蜜柑计划（Mikanani）等**聚合 RSS 一键自动拆番聚类与多番批量导入**，自动识别番名、字幕组、季/集数（`S01E05`/`[05]`/`第05话`）、画质与简繁中字，跨站按集严格去重。
  - **电影自动蹲源与 3 阶洗版升级**：一键订阅热映/即将上映电影，按质量预设（极致 4K 收藏 / 小盘 1080P 甜点 / 抢鲜+自动洗版）强过滤 CAM/TS/SCR 枪版，支持「屏蔽枪版 → 1080P 入库 → 4K 洗版」三阶升级，磁盘水位 ≥ 92% 时自动暂缓洗版防爆盘；支持全局入库动态流与 Telegram/Webhook 推送。
  - 保留底层**自定义 RSS / Atom 正则引擎**与**「试跑匹配预览」**（保存前实时预览命中、评分与过滤原因）。
- **4 套独立建筑级 UI 架构 + 全域 `Ctrl+K` 命令面板**：
  - 内置 4 套克制高级、排版结构截然不同的界面风格：**静谧影院（Apple TV+ × Infuse）**、**胶片画廊（MUBI × Criterion，0px 直角与 2:3 竖幅海报墙）**、**工业仪器（Teenage Engineering × Linear，左侧 216px 结构边栏与信号橙焦点）**、**瑞士白昼（Dieter Rams × Print 浅色画廊）**；支持顶栏/边栏一键切换、随机切换、排版密度调节与离线演示片库预览。
  - 全域快捷键 `Ctrl+K` / `⌘K` 秒搜片库即播、全网搜源、巡检订阅或切换风格；支持私人收藏、观影足迹统计与「今晚随机一部」选片器。
- **小盘追剧托管（Binge Auto-Pilot）+ 边下边播**：默认开启顺序下载 + 首尾分片优先；大合集开启「小盘追剧托管」后自动仅下载前 N 集（默认 2 集），看到 70% 自动预载下一集，看完按策略卸载，小硬盘丝滑追完 100 GB+ 整季剧集。
- **默认原生直出 + 专业影院播放器 + 桌面/移动外链**：
  - 默认零 CPU 原生 HTTP Range 206 直出，遇到浏览器不支持的 MKV / AC3 / DTS 可一键切至 **FFmpeg 无损 Remux**。
  - 支持**分剧集自定义跳过片头 OP（按剧集持久化记忆，快捷键 `S`）**、**画质实验室（亮度/对比度/饱和度/色温微调）**、**当前帧原画 PNG 截图**、**A-B 片段循环**、画面比例/去黑边切换（快捷键 `A`）、本地/在线多源中文字幕挂载与时间轴偏移（`±0.5s`）、实时下载码率监控及片尾一键「卸载本集并连播下一集」。
  - 一键拉起 **PotPlayer / IINA / MPV / Infuse / VLC / nPlayer** 或复制 12 小时签名直链（VidHub）。
- **看完自动卸载 + 水位 LRU 保护 + 清理审计日志**：
  - 达到进度阈值（默认 `90%`）后进入可调缓冲期（默认 `24h`，可调 `0h` 立即删除），超水位上限自动按 LRU 淘汰未锁定文件至 85%；每次自动与手动清理均记入「清理审计日志」透明可查。
- **BT 加速与离线通知**：支持在网页一键注入公共高速 Tracker、可视化配置 HTTP/SOCKS5 代理、以及下载完成/RSS 命中自动发送 **Telegram Bot / Webhook** 推送。
- **内置节点带宽测速仪 & 公网安全**：纯内存不可压缩随机流测速（Ping + 单线程 + 4 线程实时示波曲线与 1080p/4K 评级）；单密码登录（带 5 次输错防爆破锁定 15 分钟），qBittorrent WebUI 仅限 Docker 内网访问。

---

## 快速部署（VPS / Docker Compose）

### 1. 服务器优化（强烈推荐：开启 BBR）

视频播放对单线程吞吐极其敏感，建议先在 Linux VPS 开启 Google BBR：

```bash
echo "net.core.default_qdisc=fq" | sudo tee -a /etc/sysctl.conf
echo "net.ipv4.tcp_congestion_control=bbr" | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
```

### 2. 配置环境变量并启动

```bash
cp .env.example .env
# 编辑 .env，务必修改 APP_PASSWORD、JWT_SECRET 和 STORAGE_LIMIT_GB（50-60GB 硬盘建议设为 40~45）
nano .env

docker compose up -d --build
```

启动完成后打开浏览器访问：`http://<你的服务器IP>:3000`。

### 3. 启用在线种子 Hub 聚合搜种（Prowlarr，30 秒配置）

1. 访问 `http://<你的服务器IP>:9696` 完成 Prowlarr 首次管理员密码设置。
2. 在 Prowlarr 左侧进入 **Indexers → Add Indexer**，按需勾选公开影视/动漫站或填入你的 PT 站。
3. 在 Prowlarr 左侧进入 **Settings → General → Security**，复制 **API Key**。
4. 回到 CloudVideo 顶部菜单 **「探索订阅」→「索引源接入」**，粘贴 API Key 并点击「测试连接」与「保存配置」（Docker 内网默认地址 `http://prowlarr:9696` 无需修改）。

> **提示**：首次启动时，`scripts/qbittorrent-init.sh` 会自动在 `./data/qbittorrent/config` 中配置内网白名单和禁用预分配，无需手动去查 qBittorrent 临时密码。

---

## 搭配 Nginx / Caddy 反向代理（重要）

如果你套了 HTTPS 域名反代，**务必关闭流式接口缓冲**，否则边下边播和测速曲线会不准或卡顿：

### Nginx 示例

```nginx
server {
    listen 443 ssl http2;
    server_name video.example.com;

    client_max_body_size 50M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 关键：关闭大视频与测速流的反代缓存/缓冲
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

---

## 节点测速与清晰度对照参考

| 单线程稳定速度 | 等效下载速度 | 推荐清晰度 |
| :--- | :--- | :--- |
| `< 10 Mbps` | `< 1.25 MB/s` | 1080p 易卡顿，建议切换中转节点或检查 BBR |
| `10 – 28 Mbps` | `1.25 – 3.5 MB/s` | 流畅 1080p 流媒体（Web-DL / BDRip） |
| `28 – 75 Mbps` | `3.5 – 9.4 MB/s` | 流畅 4K 流媒体 & 1080p 高码率 Remux |
| `≥ 75 Mbps` | `≥ 9.4 MB/s` | 畅享 4K 原盘 / Remux |

---

## 本地开发与测试

需要 Node.js 22+ 与 `ffmpeg`：

```bash
# 后端编译与自动化测试
cd server
npm install
npm run build
npm test

# 前端编译
cd ../web
npm install
npm run build
```

---

## 注意事项

- **欧美 VPS 版权风险（DMCA）**：若你的服务器位于德国、美国等对公开 BT 审查严格的机房，请勿裸跑热门公开种子，建议选用抗投诉机房、仅使用私密 PT，或在宿主机/容器层为 BT 流量配置合规出口代理。
- **上传限速**：默认限制 BT 上传为 `512 KB/s` 且下完自动停种（可在「清理与设置」页实时调整；若使用 PT 请关闭“下完自动停种”）。
