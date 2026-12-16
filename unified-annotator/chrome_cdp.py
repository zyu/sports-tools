"""用本机真 Chrome（app 窗口）+ CDP 控制：编解码/Widevine 齐全，替代 QtWebEngine 内嵌。
QtWebEngine 官方 wheel 无 H.264/Widevine（2026-12-16 实测 h264='' widevine-no），咪咕/腾讯播不了。"""
import json, os, subprocess, sys, time, urllib.request

CHROME_PATHS = [os.environ.get("ANNOTATOR_CHROME_BIN", ""),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]
PORT = 19222

class ChromeCDP:
    def __init__(self, profile_dir):
        self.profile_dir = profile_dir; self.proc = None; self.ws = None; self._id = 0
    def _chrome_bin(self):
        for p in CHROME_PATHS:
            if p and os.path.exists(p): return p
        raise RuntimeError("没找到 Chrome，请先安装 Google Chrome")
    def launch(self, url="about:blank"):
        """把 URL 交给 Chrome 命令行打开（已有进程则新开标签），再 attach 到该标签。
        不用 CDP Page.navigate：实测其在 vc 的 Chrome 上新开 about:blank 且原标签不动。"""
        from urllib.parse import urlparse
        host = urlparse(url).netloc
        extra = os.environ.get("ANNOTATOR_CHROME_ARGS", "").split()
        args = [self._chrome_bin()] + extra + [f"--remote-debugging-port={PORT}",
                f"--user-data-dir={self.profile_dir}", "--no-first-run",
                "--window-position=0,0", "--window-size=1050,950", url]
        self.proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(60):
            try:
                tabs = json.loads(urllib.request.urlopen(
                    f"http://127.0.0.1:{PORT}/json", timeout=2).read())
                pages = [t for t in tabs if t.get("type") == "page"]
                pick = next((t for t in pages if host and host in t.get("url", "")), None)
                if pick:
                    import websocket
                    if getattr(self, "_ws_url", None) != pick["webSocketDebuggerUrl"]:
                        try:
                            if self.ws: self.ws.close()
                        except Exception: pass
                        self.ws = websocket.create_connection(
                            pick["webSocketDebuggerUrl"], timeout=10)
                        self._ws_url = pick["webSocketDebuggerUrl"]
                        self._call("Page.enable"); self._call("Runtime.enable")
                        self._call("Network.enable")
                        # 咪咕反调试：检测到 CDP 后 JS 跳 about:blank 自杀，注入拦截
                        self._call("Page.addScriptToEvaluateOnNewDocument", {"source": """
                          (() => {
                            const block = u => typeof u === 'string' && u.startsWith('about:blank');
                            const rep = Location.prototype.replace;
                            Location.prototype.replace = function(u){ if(!block(u)) return rep.call(this,u); };
                            const asg = Location.prototype.assign;
                            Location.prototype.assign = function(u){ if(!block(u)) return asg.call(this,u); };
                            try { Object.defineProperty(navigator, 'webdriver', {get: () => false}); } catch(e) {}
                          })();
                        """})
                        self._call("Page.reload", {"ignoreCache": True})
                    print("ATTACHED:", pick.get("url"), flush=True)
                    return
            except Exception: pass
            time.sleep(0.3)
        print("TABS:", self.tabs(), flush=True)
        raise RuntimeError(f"Chrome 已启动但没找到 {host} 标签页，看终端 TABS 输出")
    def _call(self, method, params=None):
        self._id += 1; mid = self._id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if "method" in msg and msg["method"] in (
                    "Page.frameNavigated", "Page.loadEventFired",
                    "Network.loadingFailed", "Page.frameStoppedLoading"):
                print("EVENT", msg["method"], str(msg.get("params", {}))[:220], flush=True)
            if msg.get("id") == mid:
                if "error" in msg: raise RuntimeError(f"CDP {method}: {msg['error']}")
                return msg.get("result", {})
    def navigate(self, url):
        r = self._call("Page.navigate", {"url": url})
        print("NAVIGATE ->", url, "| result:", r, flush=True)
        try: self._call("Page.bringToFront")
        except Exception: pass
        return r
    def tabs(self):
        tabs = json.loads(urllib.request.urlopen(
            f"http://127.0.0.1:{PORT}/json", timeout=2).read())
        return [(t.get("type"), t.get("url", "")) for t in tabs]
    def evaluate(self, js):
        self._refresh_target()
        r = self._call("Runtime.evaluate",
                       {"expression": js, "returnByValue": True, "awaitPromise": True})
        if "exceptionDetails" in r: raise RuntimeError(str(r["exceptionDetails"])[:300])
        return r.get("result", {}).get("value")
    def screenshot_clip(self, rect):
        r = self._call("Page.captureScreenshot", {"format": "jpeg", "quality": 92,
            "clip": {"x": rect["x"], "y": rect["y"], "width": rect["w"],
                     "height": rect["h"], "scale": 1}})
        return r["data"]  # base64
    def _refresh_target(self):
        """跟随当前视频标签页：登录跳转/新开标签后自动重连到咪咕/腾讯页。"""
        try:
            tabs = json.loads(urllib.request.urlopen(
                f"http://127.0.0.1:{PORT}/json", timeout=2).read())
        except Exception: return
        pages = [t for t in tabs if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
        if not pages: return
        pick = next((t for t in pages if "miguvideo.com" in t.get("url","")
                     or "v.qq.com" in t.get("url","")), None)
        if pick is None: return  # 没有视频标签就保持现有连接，绝不跳 about:blank
        if pick["webSocketDebuggerUrl"] != getattr(self, "_ws_url", None):
            import websocket
            try:
                if self.ws: self.ws.close()
            except Exception: pass
            self.ws = websocket.create_connection(pick["webSocketDebuggerUrl"], timeout=10)
            self._ws_url = pick["webSocketDebuggerUrl"]
            self._call("Page.enable"); self._call("Runtime.enable"); self._call("Network.enable")
    @property
    def alive(self): return self.ws is not None
