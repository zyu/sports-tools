# 咪咕 Python 切段采集工具
粘贴咪咕 URL → 借你已登录的 Chrome 会话嗅探 m3u8+cookies → mpv 切段出 segments.csv。
不逆咪咕加密取流接口、不受插件限制；cookies 只存本机。

## 安装（Mac）
    brew install mpv ffmpeg
    pip install playwright && playwright install chromium

## 用法
    # 1) 粘贴 URL：首次弹浏览器，手动登录咪咕并点播放，嗅探到流自动继续
    python3 migu_segments.py https://www.miguvideo.com/p/detail/957542916
    # 2) 切段：mpv 播放，终端按键 i 开始 / o 结束(自动续) / 1-0 选 S01-S10 / q 保存退出
    python3 migu_segments.py 957542916 --mark
    # 续切已有段表
    python3 migu_segments.py 957542916 --mark --import-csv segments.csv
    # 3) 整场落盘（之后离线切/抽帧，不怕流过期）
    python3 migu_segments.py 957542916 --download arsenal_leeds.mp4
    # 4) 按时间点抽帧
    python3 migu_segments.py 957542916 --frames 1647526,1678000
    # 兜底：嗅探不到时，浏览器 F12 网络面板搜 m3u8 复制地址
    python3 migu_segments.py 957542916 --stream "<m3u8地址>" --mark

## 文件
- stream.json / cookies.txt / .browser-profile/：登录态与流地址，本机私密，勿外传勿提交
- segments.csv：与插件版同格式（BOM、seg_no 重编、缝隙/重叠校验）
- test_migu_segments.py：4 项单测（样例 268 段往返一致等）

## 边界
地区版权墙靠你本机网络+账号可播，工具不绕过；流地址有时效，过期重跑第 1 步；
付费独播若分片加密，ffmpeg 落盘会如实报错。

## 网页标注台（参考平面高光标注界面）
    python3 migu_segments.py 957542916 --web            # 嗅探流后开标注台
    python3 migu_segments.py 957542916 --web --local arsenal_leeds.mp4   # 本地文件
时间轴片段拖拽/边缘缩放/ALT+点击设开始结束、在此帧添加片段（默认3s）、
右侧属性（start/end/封面帧/场景码/质量分/分享分/选中原因）、播放/逐帧步进（1/30s）/
倍速/循环当前片段；画框先点「画框模式」再拖框（fov_box/main_target_box，关掉后播放器
控件可正常用），导出 segments.csv + annotations.json。
