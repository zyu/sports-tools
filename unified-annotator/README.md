# 统一标注台（内嵌浏览器）
一个 Python 桌面应用统一原有插件：本机真 Chrome app 窗口开咪咕/腾讯页登录播放（CDP 控制），
切段 + 截单帧画框，标签/属性走配置。

## 安装与运行（Mac）
    pip install PySide6 websocket-client
    python3 main.py

## 用法
1. 顶栏粘贴咪咕/腾讯 URL 回车，左侧弹出 Chrome 窗口登录播放（登录态存 workspace/chrome-profile）。
   注：原内嵌 QtWebEngine 方案因无 H.264/Widevine 播不了咪咕/腾讯（2026-12-16 实测），改真 Chrome+CDP。
2. 切段页签：选场景码，I 开始 / O 结束（自动续段），导出 segments.csv；可导入续标。
3. 单帧页签：C 截当前帧（黑帧自动降级视图截图裁剪并提示），拖框标注，
   类别下拉切换，属性表单按配置生成，保存本帧后导出 images.csv / annotations.json。
4. 顶栏切换标签预设：v3_sports（S01-S10+七类对象）/ scoreboard（五类框）。

## 标签配置 config.json（可选，覆盖预设）
    {"preset":"v3_sports",
     "segment_labels":[{"code":"S01","name":"比赛特写"}],
     "segment_attrs":[{"key":"note","name":"备注","type":"text"}],
     "frame_labels":[{"code":"person","name":"人"}],
     "frame_attrs":[{"key":"subject_id","name":"人物编号","type":"text","required":true},
                    {"key":"period","name":"时段","type":"enum","options":["pre","1st"],"required":true}]}
改完重启应用，表单/下拉随之变化，代码零改动。预设定义见 presets.json。

## 文件
- main.py 界面 / core.py 纯逻辑（配置/切段/导出/站点探测 JS）/ presets.json
- workspace/：登录态、截帧图（本机私密，勿外传）
- test_core.py：5 项单测（样例 268 段往返一致等）
