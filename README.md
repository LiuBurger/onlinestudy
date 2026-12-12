# 网课助教（Edge / Chrome / 360 通用浏览器插件）

自动学习 [onlinestudy.ceic.com](https://onlinestudy.ceic.com) 课程列表里的**全部视频**，**只在开始时人工点一下**，之后全程自动化：

- **普通视频**（URL 以 `https://onlinestudy.ceic.com/#/training/learning/task/learningProject?CSCECSource=` 开头）：在当前标签页打开，自动以 1～16x 倍速播放到结尾（**含 7x**），学完自动点击「返回」回到课程列表。
- **DDI 视频**（URL 以 `https://onlinestudy.ceic.com/#/course/iframe?courseId=` 开头）：会在新标签页打开，通过跨域 iframe 直接把进度条/视频拖到结尾完成播放，完成后自动关闭该标签页并继续下一个。
- **课程进度直接从网页读取**：已 100% 的视频自动跳过，不会重复学习。
- 学习进度为 0 的课程点「开始学习」、已有进度的课程点「继续学习」即可，插件会自动循环点击，无需手动逐个打开视频。
- **PPT / PDF（选做）**：若课程里出现文档类内容，插件会在该页面停留若干秒后自动返回继续。

> 说明：考试、问卷等不在处理范围内（按需求）。

---

## 一、安装

### Edge / Chrome

1. 打开扩展管理页：
   - Edge：地址栏输入 `edge://extensions/`
   - Chrome：地址栏输入 `chrome://extensions/`
2. 打开右上角「**开发人员模式 / 开发者模式**」。
3. 点击「**加载解压缩的扩展 / 加载已解压的扩展程序**」，选择本插件所在文件夹 `ceic-auto-learn`。
4. 工具栏出现「网课助教」图标即安装成功。

### 360 浏览器（极速模式）

1. 地址栏输入 `chrome://extensions/`（360 极速浏览器 X 等 Chromium 内核版本支持 MV3）。
2. 打开「**开发者模式**」。
3. 「**加载已解压的扩展程序**」，选择 `ceic-auto-learn` 文件夹。
4. 若你使用的是较老的 360（内核版本过旧、不支持 Manifest V3），请改用支持 MV3 的 360 极速浏览器 X 或最新版 360 安全浏览器。

> 本插件为 **Manifest V3**，适用于 2026 年的 Chrome / Edge 及新版 360。

---

## 二、使用

1. 登录学习平台，打开某个培训项目详情页（课程列表页，地址形如
   `https://onlinestudy.ceic.com/#/training/trainingProject/traineeView?id=XXXX`）。
2. 页面右上角会出现浮动面板「**网课助教**」。
3. 在面板中选择倍速（默认 **7x** ），点击「**牛马干活**」。
   - 也可以点击工具栏图标，在弹窗里选倍速、点「牛马干活」。
4. 之后无需任何操作：插件会循环点击「开始学习 / 继续学习」→ 自动播放普通视频 / 拖拽 DDI 进度条 → 自动返回列表 → 继续下一个，直到全部完成。
5. 需要中途停止时，点击面板「开摆」或弹窗「开摆」。

> 建议刷课期间不要手动切换该标签页，保持页面在前台；若浏览器最小化或切到别的标签页，个别视频播放可能被浏览器节流。

---

## 三、页面结构依据（重要）

插件的选择器基于你提供的三份课程列表页 HTML 以及站点打包 JS 提取：

- 课程卡片：`div[id][class*="stage-item-card_"]`（`id` 形如 `项目id_课程id`）
- 类型：卡片内 `[class*="stage-item-card-content__left-body"]` 文本中的「视频 / DDI / 课程 / PPT / PDF」
- 进度：卡片内 `.cl-primary` 的百分比文本，或 `ant-progress-status-success` 判定 100%
- 主按钮：`button.ant-btn-primary` 中文本为「开始学习 / 继续学习」的按钮
- 返回按钮：`[class*="course-title__left_btn_text"]`（即「返回课程」）
- 播放器：`div.common-video-player-container` 内的 `<video>`（Aliplayer），通过 `video.playbackRate` 实现 1～16x（站点自带倍速菜单最高只有 2.0x，故 7x/16x 由插件直接改写播放速率实现，并在播放中持续重设且支持实时切换）

如果站点升级导致上述结构变化，插件可能失效，届时只需调整 `content.js` 中对应的选择器即可。

---

## 四、常见问题

- **没出现浮动面板**：确认当前在课程列表页（`traineeView`）且已刷新页面；确认扩展已启用。
- **普通视频没有加速**：个别播放器可能有自己的 `<video>` 嵌套；插件会自动重设 `playbackRate`，通常 1～2 秒内生效。
- **DDI 没完成**：DDI 依赖跨域 iframe 内的进度条/视频。插件需要 `*://*/*` 的宿主权限才能注入到跨域 iframe，安装时请允许。若 DDI 内容提供商结构特殊，可在 `common.js` 的 `SEEK_SELECTORS` 里补充进度条选择器。
- **一直卡在某个课程**：插件对同一课程最多自动重试 3 次，仍无法完成时会自动停止并在面板提示，请人工处理该项。

---

## 五、文件说明

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | MV3 清单，声明权限与注入脚本 |
| `background.js` | Service Worker，跨标签页协调、关闭 DDI 标签页 |
| `content.js` | 主逻辑：列表循环、普通视频倍速、DDI 包装页 |
| `frame.js` | 注入所有 iframe，把 DDI 内容拖到结尾 |
| `common.js` | 纯 DOM 工具（查找视频/进度条、拖拽、快进） |
| `popup.html` / `popup.js` | 工具栏弹窗：倍速、状态、开始/停止 |
| `README.md` | 本文档 |

> 免责声明：本插件仅用于个人已授权课程的高效学习，请遵守平台使用协议。
