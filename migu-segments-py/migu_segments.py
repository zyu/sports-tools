#!/usr/bin/env python3
"""咪咕切段采集工具：粘贴 URL -> 借已登录 Chrome 嗅探 m3u8+cookies -> mpv 切段 -> segments.csv
用法见 README.md。核心逻辑仅标准库；嗅探需 playwright，切段需 mpv，下载/抽帧需 ffmpeg。"""
import argparse, json, os, re, socket, subprocess, sys, time, urllib.request

SCENES = [("S01","比赛特写"),("S02","比赛中景"),("S03","庆祝/情绪"),("S04","替补席/教练席"),
          ("S05","入场/通道"),("S06","采访/发布会"),("S07","训练/热身"),("S08","场外/生活"),
          ("S09","演播室/主持台"),("S10","执法")]
SEG_HEADER = "source_id,seg_no,start_ms,end_ms,scene_code"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
VERSION = "1.2.2"
HERE = os.path.dirname(os.path.abspath(__file__))
PROFILE_DIR = os.path.join(HERE, ".browser-profile")   # 登录态存这里，勿外传
STATE = os.path.join(HERE, "stream.json")
COOKIES = os.path.join(HERE, "cookies.txt")

# ---------- 纯逻辑（可单测，与插件版同口径） ----------
def parse_migu_url(s):
    m = re.search(r"miguvideo\.com/p/detail/(\d+)", s or "") or re.fullmatch(r"\s*(\d{6,})\s*", s or "")
    if not m: raise ValueError(f"不是咪咕详情页 URL 或素材号: {s}")
    aid = m.group(1)
    return aid, f"src_migu_{aid}", f"https://www.miguvideo.com/p/detail/{aid}"

def build_segments_csv(source_id, segments):
    rows = sorted(segments, key=lambda s: s["start_ms"])
    lines = [SEG_HEADER] + [f"{source_id},{i+1},{round(s['start_ms'])},{round(s['end_ms'])},{s['scene_code']}"
                            for i, s in enumerate(rows)]
    return "\ufeff" + "\n".join(lines) + "\n"

def validate_segments(segments):
    rows = sorted(segments, key=lambda s: s["start_ms"]); issues = []
    codes = {c for c, _ in SCENES}
    for i, s in enumerate(rows):
        if not s["end_ms"] > s["start_ms"]: issues.append(f"第{i+1}段 end<=start")
        if s["scene_code"] not in codes: issues.append(f"第{i+1}段 scene_code 非法:{s['scene_code']}")
        if i:
            p = rows[i-1]
            if s["start_ms"] > p["end_ms"]: issues.append(f"第{i}->{i+1}段缝隙 {s['start_ms']-p['end_ms']}ms")
            if s["start_ms"] < p["end_ms"]: issues.append(f"第{i}->{i+1}段重叠 {p['end_ms']-s['start_ms']}ms")
    return issues

def parse_segments_csv(text):
    lines = [l for l in text.lstrip("\ufeff").splitlines() if l.strip()]
    if not lines or lines[0].strip() != SEG_HEADER: raise ValueError("表头不符，应为 " + SEG_HEADER)
    out = {}
    for line in lines[1:]:
        sid, _, start, end, scene = line.split(",")
        out.setdefault(sid, []).append({"start_ms": int(start), "end_ms": int(end), "scene_code": scene.strip()})
    return out

def fmt_ms(ms):
    s, r = divmod(int(ms), 1000); m, s = divmod(s, 60); h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}.{r:03d}"

class Marker:
    """切段状态机：i 明确开始 / o 结束并自动续段（与插件 v1.0.2 同口径）"""
    def __init__(self, segments=None):
        self.segments = list(segments or []); self.scene = "S02"
        self.pending = None; self.pending_explicit = False
    def set_scene(self, code): self.scene = code
    def start(self, ms): self.pending, self.pending_explicit = ms, True
    def end(self, ms):
        if self.pending is None: raise ValueError("还没标记开始（i）")
        if ms <= self.pending: raise ValueError(f"结束 {fmt_ms(ms)} 不晚于开始 {fmt_ms(self.pending)}")
        self.segments.append({"start_ms": self.pending, "end_ms": ms, "scene_code": self.scene})
        self.pending, self.pending_explicit = ms, False  # 自动续段
    def finish(self, ms):
        """导出收尾：明确开始的段收尾；自动续段不收尾（防垃圾段），返回提示或 None"""
        if self.pending is None: return None
        if self.pending_explicit and ms and ms > self.pending:
            self.segments.append({"start_ms": self.pending, "end_ms": ms, "scene_code": self.scene})
            self.pending = None; return "含自动收尾的进行中段"
        return f"进行中段（自 {fmt_ms(self.pending)}）未计入，要算上先按 o 再导出"

# ---------- 页面元信息（无需登录） ----------
def fetch_meta(detail_url):
    req = urllib.request.Request(detail_url, headers={"User-Agent": UA})
    html = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "ignore")
    meta = {}
    m = re.search(r'"name":"([^"]+)","duration":"([\d:]+)"', html)
    if m: meta["title"], meta["duration"] = m.group(1), m.group(2)
    m = re.search(r'"assetID":"(\d+)"', html)
    if m: meta["asset_id"] = m.group(1)
    return meta

# ---------- 借 Chrome 会话嗅探流地址 ----------

def safe_cookies(ctx):
    """浏览器已被用户关掉时 ctx.cookies() 会抛错；流已嗅到，不能陪葬。"""
    try:
        return ctx.cookies()
    except Exception as e:
        print(f"（浏览器已关闭，cookies 没取到：{e}；流地址照常保存，登录态在 .browser-profile 里）")
        return []

def pick_stream(found, input_fn=input):
    if len(found) == 1:
        return found[0]
    print("嗅探到多条流（预览/广告/正片），选正片那条（通常最长、带清晰度参数）：")
    for i, u in enumerate(found): print(f"  [{i}] {u[:140]}")
    try:
        pick = input_fn(f"输入序号（回车默认最后一条 [{len(found)-1}]）：").strip()
    except (EOFError, KeyboardInterrupt):
        pick = ""
    return found[int(pick)] if pick.isdigit() and int(pick) < len(found) else found[-1]

def sniff_stream(detail_url, timeout_s=600):
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit("缺 playwright：pip install playwright && playwright install chromium\n"
                 "或手动粘贴 m3u8：--stream <m3u8地址>（浏览器 F12 网络面板搜 m3u8 复制）")
    found = []
    with sync_playwright() as pw:
        ctx = None; errors = []
        for kwargs in ({"channel": "chrome"}, {}):  # 先本机 Chrome，再自带 Chromium
            try:
                ctx = pw.chromium.launch_persistent_context(
                    PROFILE_DIR, headless=False,
                    args=["--autoplay-policy=no-user-gesture-required"], **kwargs)
                print(f"浏览器启动成功（{'本机 Chrome' if kwargs else '自带 Chromium'}）")
                break
            except Exception as e:
                errors.append(f"{kwargs or 'chromium'}: {type(e).__name__}: {e}")
        if ctx is None:
            sys.exit("浏览器启动失败，两个都试了：\n  " + "\n  ".join(errors) +
                     "\n常见修法：1) playwright install chromium  2) 删掉工具目录下 .browser-profile 再跑"
                     "（上次崩溃锁档） 3) 先跑 --doctor 看自检")
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        def on_req(r):
            if ".m3u8" in r.url and r.url not in found:
                found.append(r.url)
                print(f"  嗅探到流 #{len(found)}: {r.url[:110]}…")
        def attach(pg):
            try: pg.on("request", on_req)
            except Exception: pass
        for pg in ctx.pages: attach(pg)
        ctx.on("page", attach)  # 登录/播放若开新标签页，流请求也别漏
        try:
            page.goto(detail_url, wait_until="domcontentloaded", timeout=60000)
        except Exception as e:
            print(f"页面打开异常（浏览器不关，可手动刷新/导航）：{e}")
        print("\n浏览器已打开，不会自动关闭。请在浏览器里：1) 登录咪咕 2) 打开这场回放并点播放，"
              "确认画面在播。\n播起来后：回终端按【回车】收流；或直接关掉浏览器窗口也会收流。")
        # 等待：不依赖 input()（stdin 非终端/EOF 时 input 立刻返回会误关浏览器，已复现）
        import select
        tty = sys.stdin.isatty()
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            if page.is_closed():
                print("浏览器窗口已关闭，收流。"); break
            if tty:
                r, _, _ = select.select([sys.stdin], [], [], 0.5)
                if r:
                    sys.stdin.readline()
                    if not found:
                        print("还没嗅探到 m3u8，浏览器不关：先登录并点播放，播起来再按回车。"); continue
                    print("收到回车，收流。"); break
            else:
                page.wait_for_timeout(500)
        else:
            print(f"等待超过 {timeout_s}s，收流。")
        cookies = safe_cookies(ctx)
        try: ctx.close()
        except Exception: pass
    if not found:
        sys.exit("没嗅探到 m3u8：确认已登录、画面能播（无地区版权墙）；或用 --stream 手动粘贴")
    stream = pick_stream(found)
    with open(COOKIES, "w") as f:  # Netscape 格式，ffmpeg/yt-dlp 通用
        f.write("# Netscape HTTP Cookie File\n")
        for c in cookies:
            f.write("\t".join([c["domain"], "TRUE" if c["domain"].startswith(".") else "FALSE",
                               c["path"], "TRUE" if c.get("secure") else "FALSE",
                               str(int(c.get("expires") or 0)), c["name"], c["value"]]) + "\n")
    return stream

def cookie_header():
    if not os.path.exists(COOKIES): return ""
    pairs = []
    for line in open(COOKIES):
        p = line.rstrip("\n").split("\t")
        if len(p) == 7: pairs.append(f"{p[5]}={p[6]}")
    return "; ".join(pairs)

# ---------- mpv 播放切段 ----------
class Mpv:
    def __init__(self, url):
        self.sock_path = f"/tmp/migu-mpv-{os.getpid()}.sock"
        headers = f"Referer: https://www.miguvideo.com/\r\nUser-Agent: {UA}"
        ck = cookie_header()
        if ck: headers += f"\r\nCookie: {ck}"
        try:
            self.proc = subprocess.Popen(["mpv", f"--input-ipc-server={self.sock_path}",
                f"--http-header-fields={headers}", "--force-seekable=yes", url],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except FileNotFoundError:
            sys.exit("缺 mpv：brew install mpv（或 apt install mpv）；也可先 --download 落盘再切")
        for _ in range(100):
            if os.path.exists(self.sock_path): break
            time.sleep(0.1)
        self.sock = socket.socket(socket.AF_UNIX); self.sock.connect(self.sock_path)
        self.buf = b""
    def pos_ms(self):
        self.sock.sendall(b'{"command":["get_property","time-pos"]}\n')
        while b"\n" not in self.buf:
            data = self.sock.recv(4096)
            if not data: raise RuntimeError("mpv 已退出")
            self.buf += data
        line, self.buf = self.buf.split(b"\n", 1)
        # 跳过事件行，只认带 data 的响应
        while True:
            d = json.loads(line)
            if "data" in d: return round(d["data"] * 1000)
            while b"\n" not in self.buf: self.buf += self.sock.recv(4096)
            line, self.buf = self.buf.split(b"\n", 1)
    def close(self):
        try: self.proc.terminate()
        except Exception: pass

def mark_loop(stream_url, source_id, segments, out_csv):
    mpv, marker = Mpv(stream_url), Marker(segments)
    print("切段中：i=开始 o=结束(自动续) 1-0=选S01-S10 空格=暂停(在mpv窗口) q=保存退出")
    print("场景：" + " ".join(f"{i+1%10}:{c}{n}" for i, (c, n) in enumerate(SCENES)))
    try:
        import termios, tty
        fd = sys.stdin.fileno(); old = termios.tcgetattr(fd); tty.setcbreak(fd)
        try:
            while True:
                k = sys.stdin.read(1).lower()
                if k == "q": break
                try:
                    if k == "i": marker.start(mpv.pos_ms()); print(f"\n开始 {marker.scene} @ {fmt_ms(marker.pending)}")
                    elif k == "o":
                        marker.end(mpv.pos_ms()); s = marker.segments[-1]
                        print(f"\n#{len(marker.segments)} {s['scene_code']} {fmt_ms(s['start_ms'])}->{fmt_ms(s['end_ms'])}")
                    elif k.isdigit():
                        marker.set_scene(SCENES[9 if k == "0" else int(k)-1][0]); print(f"\n场景 {marker.scene}")
                except Exception as e: print(f"\n⚠ {e}")
        finally: termios.tcsetattr(fd, termios.TCSADRAIN, old)
        note = marker.finish(mpv.pos_ms())
    finally: mpv.close()
    export(source_id, marker.segments, out_csv, note)

def export(source_id, segments, out_csv, note=None):
    if not segments: sys.exit("暂无段，未导出")
    with open(out_csv, "w", encoding="utf-8") as f: f.write(build_segments_csv(source_id, segments))
    issues = validate_segments(segments)
    print(f"已导出 {len(segments)} 段 -> {out_csv}" + (f"（{note}）" if note else ""))
    print("校验：" + ("；".join(issues) if issues else "通过（无缝隙/重叠）"))

# ---------- 下载 / 抽帧 ----------
def ffmpeg_headers():
    h = f"Referer: https://www.miguvideo.com/\r\nUser-Agent: {UA}\r\n"
    ck = cookie_header()
    if ck: h += f"Cookie: {ck}\r\n"
    return h

def download(stream_url, out_mp4):
    cmd = ["ffmpeg", "-y", "-headers", ffmpeg_headers(), "-i", stream_url, "-c", "copy", out_mp4]
    print("下载中（流地址有时效，失败就重跑嗅探）…")
    r = subprocess.run(cmd)
    if r.returncode: sys.exit("ffmpeg 下载失败：流可能过期/加密分片，重跑嗅探或换清晰度")
    print(f"已落盘 {out_mp4}")

def frames(src, times_ms, out_dir, source_id):
    os.makedirs(out_dir, exist_ok=True)
    for t in times_ms:
        out = os.path.join(out_dir, f"{source_id}_t{t}.jpg")
        cmd = ["ffmpeg", "-y", "-headers", ffmpeg_headers(), "-ss", str(t/1000),
               "-i", src, "-frames:v", "1", "-q:v", "2", out]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print(out, "ok" if os.path.exists(out) else "FAILED")

def doctor():
    import shutil
    print(f"migu_segments v{VERSION}  python {sys.version.split()[0]}  {sys.executable}")
    print("stdin isatty:", sys.stdin.isatty())
    for tool in ("mpv", "ffmpeg"):
        print(tool, shutil.which(tool) or "未找到（brew install " + tool + "）")
    try:
        import playwright
        print("playwright", playwright.__version__ if hasattr(playwright, "__version__") else "已装")
    except ImportError:
        print("playwright 未装：pip install playwright && playwright install chromium"); return
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        print("chromium 路径:", pw.chromium.executable_path,
              "存在" if os.path.exists(pw.chromium.executable_path) else "不存在 -> playwright install chromium")
        for kwargs in ({"channel": "chrome"}, {}):
            try:
                ctx = pw.chromium.launch_persistent_context(PROFILE_DIR, headless=False, **kwargs)
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                page.goto("about:blank")
                print(f"启动测试 {'本机 Chrome' if kwargs else '自带 Chromium'}: 成功，窗口应已弹出，3 秒后自动关")
                page.wait_for_timeout(3000); ctx.close(); break
            except Exception as e:
                print(f"启动测试 {kwargs or 'chromium'}: 失败 {type(e).__name__}: {e}")

def main():
    ap = argparse.ArgumentParser(description="咪咕切段采集：URL -> segments.csv")
    ap.add_argument("url", nargs="?", help="咪咕详情页 URL 或素材号")
    ap.add_argument("--doctor", action="store_true", help="环境自检：playwright/浏览器/mpv/ffmpeg")
    ap.add_argument("--stream", help="手动粘贴的 m3u8 地址（跳过嗅探）")
    ap.add_argument("--mark", action="store_true", help="mpv 播放并按键切段")
    ap.add_argument("--web", action="store_true", help="网页标注台（时间轴+帧画框）")
    ap.add_argument("--local", metavar="MP4", help="用本地 mp4 文件标注（跳过嗅探）")
    ap.add_argument("--resniff", action="store_true", help="强制重新嗅探流地址（忽略 stream.json 缓存）")
    ap.add_argument("--download", metavar="MP4", help="ffmpeg 落盘整场")
    ap.add_argument("--frames", metavar="MS,MS,...", help="按毫秒时间点抽帧到 frames/")
    ap.add_argument("--import-csv", dest="import_csv", help="导入已有 segments.csv 续切")
    ap.add_argument("--out", default="segments.csv")
    a = ap.parse_args()
    print(f"migu_segments v{VERSION}")
    if a.doctor: doctor(); return
    if not a.url: ap.error("缺 URL（或先跑 --doctor 自检）")
    aid, source_id, detail_url = parse_migu_url(a.url)
    meta = {}
    try: meta = fetch_meta(detail_url)
    except Exception as e: print(f"（元信息抓取失败，不影响后续：{e}）")
    print(source_id, meta.get("title", ""), meta.get("duration", ""))
    stream = a.local or a.stream
    bare = not (a.mark or a.download or a.frames or a.web)  # 裸跑=要嗅探，不复用缓存
    if not stream and not bare and not a.resniff and os.path.exists(STATE):
        st = json.load(open(STATE))
        if st.get("source_id") == source_id:
            stream = st["stream"]
            print(f"复用 stream.json 缓存流：{stream[:110]}…（不对就加 --resniff 重嗅）")
    if not stream:
        stream = sniff_stream(detail_url)
        json.dump({"source_id": source_id, "stream": stream, "meta": meta}, open(STATE, "w"))
        print("已嗅探到流地址并存 stream.json，cookies 存 cookies.txt（本机文件，勿外传）")
    segments = []
    if a.import_csv:
        segments = parse_segments_csv(open(a.import_csv, encoding="utf-8-sig").read()).get(source_id, [])
        print(f"已导入本场 {len(segments)} 段续切")
    if a.download: download(stream, a.download)
    if a.frames: frames(stream, [int(x) for x in a.frames.split(",")], "frames", source_id)
    if a.mark: mark_loop(stream, source_id, segments, a.out)
    if a.web:
        import webui
        src = stream
        if a.local:  # 本地文件走 file:// 给浏览器播
            src = "file://" + os.path.abspath(a.local)
        webui.serve(src, source_id, meta.get("title", ""), segments)
    if not (a.download or a.frames or a.mark or a.web):
        print("流地址就绪。下一步：--mark 切段 / --download x.mp4 落盘 / --frames 1000,2000 抽帧")

if __name__ == "__main__":
    main()
