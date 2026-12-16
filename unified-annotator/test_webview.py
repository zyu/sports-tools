#!/usr/bin/env python3
"""验证 pywebview 内嵌内核能否播咪咕/腾讯，并测截帧可行性（跨平台）。

    pip install pywebview
    python3 test_webview.py [URL]      # 默认咪咕直播页

平台内核：Mac=WKWebView(Safari, H.264/HLS+FairPlay)，
Windows=WebView2(Edge Chromium, H.264+Widevine)，Linux=WebKitGTK。

一次运行回答四件事，终端打印 DIAG/CAPTURE 行，贴回来即可定论：
1. 页面能不能打开、登录（登录态存 workspace/webview-profile，关窗不丢）；
2. 编解码/DRM 支持（h264/hls canPlayType、EME key system）；
3. 正片 video 在不在顶层 frame、currentTime 读不读得到（切段前提）；
4. 点右上角「截帧测试」按钮：canvas 抓帧出不出图、是否黑帧/被跨域污染
   （截单帧前提；腾讯播放器在跨域 iframe 里时顶层抓不到，会如实报）。
"""
import json
import sys
import threading
from pathlib import Path

DEFAULT_URL = "https://www.miguvideo.com/p/live/120000604263"
PROFILE_DIR = Path(__file__).resolve().parent / "workspace" / "webview-profile"

# UA 按平台给：Mac 冒充 Safari（WKWebView 默认 UA 不带 Safari 标识，
# 咪咕可能按低版本浏览器拦）；Windows 用 WebView2 默认 Edge UA，
# 不要把 Mac UA 带过去，否则站点按 Safari 下发 FairPlay 流、Edge 播不了。
MAC_SAFARI_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"
)


def user_agent_for(platform: str):
    return MAC_SAFARI_UA if platform == "darwin" else None


DIAG_JS = r"""
(() => {
  const v = document.createElement('video');
  const videos = [...document.querySelectorAll('video')].map(x => ({
    w: x.videoWidth, h: x.videoHeight, paused: x.paused,
    readyState: x.readyState,
    currentTime: Math.round(x.currentTime * 1000) / 1000,
    duration: isFinite(x.duration) ? Math.round(x.duration) : String(x.duration),
  }));
  return {
    url: location.href,
    ua: navigator.userAgent,
    h264: v.canPlayType('video/mp4; codecs="avc1.42E01E"'),
    mp4: v.canPlayType('video/mp4'),
    hls: v.canPlayType('application/vnd.apple.mpegurl'),
    eme: !!navigator.requestMediaKeySystemAccess,
    videos,
    iframes: [...document.querySelectorAll('iframe')].map(f => f.src).slice(0, 8),
  };
})()
"""

# 注入「截帧测试」按钮：抓顶层最大 video 一帧，报尺寸/亮度/是否被污染。
# 结果经 js_api 回 Python 打印。页面 SPA 跳转会冲掉按钮，loaded 时重注入。
CAPTURE_BTN_JS = r"""
(() => {
  if (document.getElementById('__probe_btn')) return 'exists';
  const b = document.createElement('button');
  b.id = '__probe_btn';
  b.textContent = '截帧测试';
  b.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;' +
    'padding:10px 18px;font-size:16px;background:#e8590c;color:#fff;' +
    'border:0;border-radius:6px;cursor:pointer';
  b.addEventListener('click', () => {
    const report = m => { b.textContent = m; 
      if (window.pywebview && pywebview.api) pywebview.api.report(m); };
    const vs = [...document.querySelectorAll('video')]
      .filter(x => x.videoWidth > 0)
      .sort((a, c) => c.videoWidth * c.videoHeight - a.videoWidth * a.videoHeight);
    if (!vs.length) { report('CAPTURE 无顶层video(可能在iframe里)'); return; }
    const x = vs[0];
    try {
      const cv = document.createElement('canvas');
      cv.width = x.videoWidth; cv.height = x.videoHeight;
      const ctx = cv.getContext('2d');
      ctx.drawImage(x, 0, 0);
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let sum = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 997) { sum += d[i] + d[i+1] + d[i+2]; n++; }
      const mean = Math.round(sum / Math.max(n, 1) / 3);
      const len = cv.toDataURL('image/jpeg', 0.8).length;
      report(`CAPTURE ok ${cv.width}x${cv.height} t=${x.currentTime.toFixed(2)} ` +
             `mean=${mean} jpgChars=${len}` + (mean < 3 ? ' 疑似黑帧' : ''));
    } catch (e) {
      report('CAPTURE 失败 ' + e.name + ': ' + e.message);
    }
  });
  document.body.appendChild(b);
  return 'injected';
})()
"""


class Api:
    def report(self, msg):
        print(msg, flush=True)


def main(argv=None):
    import webview

    argv = sys.argv[1:] if argv is None else argv
    url = argv[0] if argv else DEFAULT_URL
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    print(f"platform={sys.platform} url={url}", flush=True)
    print(f"profile={PROFILE_DIR}（登录态存这里）", flush=True)

    win = webview.create_window(
        "咪咕/腾讯播放验证", url, width=1280, height=800, js_api=Api()
    )

    def diag(tag):
        try:
            res = win.evaluate_js(DIAG_JS)
            print(f"DIAG[{tag}] " + json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as e:  # 页面还没就绪/已跳转时如实报，不吞
            print(f"DIAG[{tag}] 失败 {type(e).__name__}: {e}", flush=True)
        try:
            win.evaluate_js(CAPTURE_BTN_JS)
        except Exception:
            pass

    def on_loaded():
        diag("loaded")
        # 播放器多是异步挂载，5 秒后再测一次 video 是否出现/在播
        threading.Timer(5.0, diag, args=("+5s",)).start()

    win.events.loaded += on_loaded
    # private_mode 默认 True（不存 cookie），必须关掉登录态才留得住
    webview.start(
        user_agent=user_agent_for(sys.platform),
        private_mode=False,
        storage_path=str(PROFILE_DIR),
    )


if __name__ == "__main__":
    main()
