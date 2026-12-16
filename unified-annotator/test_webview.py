#!/usr/bin/env python3
"""验证 pywebview（Mac 上是 WKWebView/Safari 内核）能否播咪咕。
pip install pywebview && python3 test_webview.py
窗口打开咪咕直播页：能登录能播 = 这条路通，标注台就嵌这个内核。"""
import webview
win = webview.create_window("咪咕播放验证",
    "https://www.miguvideo.com/p/live/120000604263", width=1200, height=800)
webview.start()
