# 哔哩哔哩 - 屏蔽指定内容 (重构版)

> 一个无外部依赖的 GreasyFork 油猴脚本，按用户名 / 关键字 / 正则表达式屏蔽 B 站视频、直播、相薄、动态与评论。

## 功能特性

- **多维屏蔽**：按用户名、关键字、正则表达式三种方式屏蔽内容
- **覆盖范围广**：首页、视频页推荐、搜索页、直播间、动态、空间投稿、热门/频道、专栏、相薄、评论/回复
- **白名单机制**：白名单用户的内容始终不被屏蔽（优先级高于黑名单）
- **动态屏蔽**：支持屏蔽动态正文、转发动态、视频动态标题
- **评论工具**：可选在评论区注入「屏蔽用户」与「爆炸」（拆分文本添加关键字）按钮
- **表情转文字**：判定时将表情包转换为对应标识文字，便于按关键字匹配
- **多标签同步**：通过 `GM_addValueChangeListener` 在多个标签页间同步配置
- **配置导入/导出**：一键复制 JSON 配置，便于备份与迁移
- **无闪烁**：`document-start` 启动 + MutationObserver 同步处理，刷新页面时被屏蔽内容不会先显示后消失
- **不留白**：屏蔽卡片时一并折叠外层网格占位单元，被屏蔽位置不会留下空格位

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/) 浏览器扩展
2. 在脚本管理器中新建脚本，将 [`屏蔽插件.js`](./屏蔽插件.js) 的内容粘贴保存
3. 访问任意 B 站页面，点击浏览器工具栏的油猴图标，选择「打开屏蔽设置」

## 使用

1. 点击油猴图标 → 菜单里的「打开屏蔽设置」，弹出设置面板
2. 在对应输入框添加规则（多个用半角逗号分隔）：
   - **用户名**：直接输入，如 `BLG_KnightQaQ`
   - **关键字**：直接输入，如 `广告`
   - **正则表达式**：使用 `/pattern/flags` 格式，如 `/广告.*推广/gi`
3. 勾选需要启用的开关（按用户名、按关键字、直播间、评论等）

### 支持的页面

| 页面 | URL | 屏蔽对象 |
|------|-----|---------|
| 首页 | `www.bilibili.com` | 推荐视频卡片（`.bili-video-card`）、直播卡片（`.bili-live-card`） |
| 视频页 | `www.bilibili.com/video/`、`/bangumi/` | 右侧/下方推荐卡片、评论 |
| 搜索页 | `search.bilibili.com` | 视频（`.bili-video-card`）、直播（`.bili-live-card`）、相薄 |
| 直播首页 | `live.bilibili.com/` | 直播卡片（新版 Tailwind 结构 + 旧版兼容） |
| 直播分区 | `live.bilibili.com/p/eden/area-tags` | 直播卡片（新版 CSS Modules 带哈希类名） |
| 动态 | `t.bilibili.com` / `space.bilibili.com` / `www.bilibili.com` | 动态卡片、转发、评论 |
| 空间投稿 | `space.bilibili.com/<uid>/upload/video` | 投稿视频卡片 |
| 热门 / 频道 | `www.bilibili.com/v/popular`、`/v/channel` | 视频卡片 |
| 专栏 | `www.bilibili.com/read` | 专栏文章 |
| 相薄 | `h.bilibili.com` | 相薄作品 |
| 评论 | 全站 | 评论与子回复 |

> B 站前端改版频繁，页面规则表中的每个字段都写了多个备选选择器（新旧并存）。若发现某页失效，优先对照该页实际 DOM 类名更新 `PAGE_RULES`。

## 技术实现

### 架构

脚本按 9 个模块分层：

1. **ConfigStore** — 配置存储（`GM_getValue`/`GM_setValue`，localStorage 兜底）
2. **Utils** — 工具函数（表情转文字、规则匹配、节点隐藏）
3. **Matcher** — 屏蔽判定（白名单 / 用户名 / 关键字 / 正则 / 动态）
4. **PAGE_RULES** — 页面规则表（数据驱动，每条规则 = `urls + index + user + text + ctx`）
5. **applyRule** — 按规则表执行卡片屏蔽（含 `resolveHideTarget` 折叠网格占位）
6. **applyDynamic** — 动态卡片屏蔽（视频标题 / 正文 / 转发）
7. **applyComments** — 评论与子回复屏蔽，及可选的「屏蔽」「爆炸」按钮注入
8. **App** — 主控制（启动、早期/主 Observer、rAF 调度）
9. **UI** — 设置面板（油猴菜单入口 + 表单 + 列表 + 导入导出）

### 防闪烁机制

刷新页面时被屏蔽内容不会先显示后消失：

1. `@run-at document-start` — 脚本在 DOM 构建前运行
2. 早期 MutationObserver 在 `documentElement` 上等 body 出现后立即执行
3. 主 Observer 回调中**同步处理新增卡片节点**（不等 rAF），实测延迟 < 1ms
4. `requestAnimationFrame` 调度全局扫描兜底

## 与原版差异

本项目基于 [原版脚本 v4.8.0](https://greasyfork.org.cn/zh-CN/scripts/397669) 重构，主要改动：

| 项目 | 原版 v4.8.0 | 重构版 v5.0.5 |
|------|------------|---------------|
| 外部依赖 | arrive.js / Block_Obj.js / dayjs | 无 |
| 代码行数 | ~1470 | ~1100 |
| 启动时机 | document-start（但 arrive 异步） | document-start + 同步处理 |
| 防闪烁 | 有闪烁 | 无闪烁 |
| 网格留白 | — | 折叠占位单元，无 |
| 入口 | 页面悬浮按钮 | 油猴菜单 |
| 页面选择器 | 单一选择器 | 多套备选（新旧 DOM 并存） |
| 正则录入 | 含逗号时出错 | 支持 |
| 配置导入导出 | 无 | 有 |
| 多标签同步 | 有 | 有 |

## 许可证

[GPL-3.0-or-later](./LICENSE)

## 致谢

- 原版作者 [pana](https://greasyfork.org.cn/zh-CN/users/193133-pana)
- 原项目: <https://greasyfork.org.cn/zh-CN/scripts/397669>
