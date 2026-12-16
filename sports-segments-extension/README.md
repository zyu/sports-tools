# Sports 切段插件 v1.0.2（V3.0 segments）
咪咕回放页边看边切段 → segments.csv；附带 sources/matches 登记行生成。
images/subjects/review 用现有「体育人物采集标注」插件。

## 安装
chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选本目录（或解压 zip）。
更新后先在 chrome://extensions 点「重新加载」，再刷新视频页。

## 用法
1. 打开咪咕全场回放页，点插件图标 →「页面悬浮面板 开/关」（或直接用弹窗）。
2. source_id 自动识别为 src_migu_<素材号>，不对就在弹窗改并保存。
3. 选场景码（按钮或 Alt+1…Alt+0 对应 S01…S10），镜头开始按 Alt+I，
   镜头结束按 Alt+O；结束点自动成为下一段开始，换码后继续 Alt+O 即可连续切。
4. 「导出 segments.csv」下载到默认下载目录；有缝隙/重叠会提示但不拦截。
5. 续切：弹窗「导入续切」选已有 segments.csv，导入后接着切、再导出即全量。
6. 登记行：弹窗下半填联赛/赛季/轮次/日期/主客队，下载 sources.csv + matches.csv。

## 口径
- 表头/列序/BOM 与交付样例一致；seg_no 导出时按 start 重编 1..N。
- 段为 [start_ms,end_ms) 半开区间；时间取正片 video 的 currentTime 毫秒。
- 数据按 source_id 存浏览器本地，关浏览器不丢；清空本场在弹窗。
