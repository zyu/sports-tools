# 咪咕 Python 切段采集工具 — 产品 Todo（PM 版，2026-12-15）

## 背景：插件为什么不够
- 插件只能在页面里读 currentTime，导不出流、批量不了、关页就断；
  腾讯 payview 那种 canvas/跨域 iframe 还会抓不到。
- 需求：粘贴咪咕 URL → 打开视频 → 采集数据（切段 segments.csv，
  后续抽帧/下载整场），用自己的登录会话（cookies）。

## 实测事实（2026-12-15）
- 详情页 HTML 内嵌 __CONTENT_INFO__/__PLAYING_INFO__：标题、时长、
  assetID、版权区可直接解析，无需登录。
- 取流接口 /playurl/secret/v2/play/playurl 为加密请求
  （playurlCryptoRequest + playurlSK），纯逆向脆弱、随前端版本失效。
- yt-dlp 无咪咕 extractor。沙盒出口被地区版权墙挡，网页端不可播；
  用户本机已登录 Chrome 可播。
=> 架构：借用户 Chrome 会话「铸」出 m3u8 流地址+cookies，
   之后播放/切段/下载/抽帧全在 Python，绕开插件限制且不逆加密。

## 功能清单（P0 本版）
- [x] 粘贴咪咕 URL（或素材号）→ 解析 source_id、标题、时长
- [x] Playwright 持久化浏览器档案：首次手动登录咪咕，之后免登录；
      打开 URL 自动嗅探 m3u8/mp4 流请求，保存 stream.json + cookies.txt
- [x] 兜底：手动粘贴 m3u8（DevTools 复制）也能用，不依赖嗅探
- [x] mpv 播放 + 终端按键切段：i 开始 / o 结束（自动续段）/
      1-0 选 S01-S10 / q 保存退出；IPC 读真实播放位置毫秒
- [x] 导出 segments.csv 与插件版完全同格式（BOM/排序/seg_no 重编/
      缝隙重叠校验）；可导入已有 segments.csv 续切
- [x] --download：ffmpeg 带 cookies/Referer 把 HLS 落成 mp4，
      之后离线切段/抽帧不依赖流地址时效
- [x] --frames：按 segments 或指定时间点 ffmpeg 抽帧 jpg
- [x] cookies 只存本机文件，不上传、不进聊天；.gitignore 排除

## P1 候选
- [ ] 批量 URL 列表逐场嗅探+下载（夜间跑）
- [ ] 自动镜头切换检测辅助切点（PySceneDetect/帧差）
- [ ] 切段同时生成 sources/matches 登记行（复用插件版字段）
- [ ] 无 mpv 时的 ffplay/浏览器播放降级

## 风险与边界
- 流地址带时效签名，嗅探后尽快下载或切段；过期重跑嗅探即可。
- 地区版权墙：工具不绕过，靠用户本机网络+账号本身可播。
- DRM/付费独播若流为加密分片，ffmpeg 落盘可能失败，如实报错不硬解。
- 仅用于自有账号可看内容的标注采集，不分发视频。

## 验收
1. python migu_segments.py <咪咕URL> → 登录后嗅探到 m3u8，打印标题/时长。
2. --mark 播放中 i/o 切 3 段，q 退出，segments.csv 格式与样例一致。
3. --download 落 mp4 能播；--frames 抽出 jpg。

## 增补：网页标注台（参考平面高光标注界面，2026-12-15）
- [x] 本地网页标注台 --web：视频播放（m3u8 走 hls.js / 本地 mp4 直播）
- [x] 时间轴编辑器：片段块拖拽移动、边缘缩放、点击定位、ALT+点击设开始/结束
- [x] 在此帧添加片段（默认 3s 可改）、添加整段、片段列表点选/删除、清空
- [x] 右侧属性：start/end/封面帧时间、场景码 S01-S10、质量分/分享分（1-5）
- [x] 帧标注：暂停后在画面上拖框，fov_box（视角框）/ main_target_box（主体框），
      归一化坐标随片段保存
- [x] 导出 segments.csv（同格式）+ annotations.json（片段属性+框）
- [ ] 循环播放当前片段、倍速、逐帧步进（P1）
