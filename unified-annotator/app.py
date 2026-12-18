#!/usr/bin/env python3
"""统一标注台（pywebview 版，跨平台）：视频窗口 + 面板窗口。
Mac=WKWebView / Windows=WebView2 / Linux=WebKitGTK，同一份代码。
pip install pywebview && python3 app.py"""
import base64, json, os, platform, sys
import webview
import core

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.join(HERE, "workspace"); os.makedirs(WORK, exist_ok=True)
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
      "(KHTML, like Gecko) Version/17.4 Safari/605.1.15") if platform.system() == "Darwin" else None

class Api:
    def __init__(self):
        self.cfg = core.load_config(); self.site = "generic"; self.source_id = ""
        self.marker = core.Marker(); self.frames = []; self.video = None
        self.match = {}; self.url = ''; self.subjects = []; self.reviews = []
    def init(self):
        return {"cfg": self.cfg, "presets": list(core.load_presets().keys()),
                "segments": self.marker.segments}
    def switch_preset(self, name):
        with open(os.path.join(HERE, "config.json"), "w", encoding="utf-8") as f:
            json.dump({"preset": name}, f)
        self.cfg = core.load_config(); return self.cfg
    def open_url(self, url):
        if not url.startswith("http"): url = "https://" + url
        self.site, self.source_id = core.detect_site(url); self.url = url
        # 换场先清空再恢复：无存档的新场不能继承上一场的段/帧/上下文，
        # 否则一保存就串进新场 state、导出混场
        self.marker = core.Marker(); self.frames = []; self.match = {}
        self.subjects = []; self.reviews = []
        self._restore()
        self.video.load_url(url)
        return f"{self.site} · {self.source_id or 'source_id 待填'} · 加载中，登录后播放"
    def get_state(self):
        return {"segments": self.marker.segments, "match": self.match,
                "frame_count": len(self.frames),
                "pending": ({"ms": self.marker.pending, "scene": self.marker.scene}
                            if self.marker.pending is not None else None)}
    def _probe(self):
        try: return json.loads(self.video.evaluate_js(core.probe_js(self.site)) or "{}")
        except Exception: return {}
    def probe(self):
        d = self._probe()
        if d.get("ok"):
            return (f"{self.site} · {self.source_id} · {d['current_ms']/1000:.2f}s / "
                    f"{d['duration_ms']/1000:.0f}s" + (" ⏸" if d["paused"] else ""))
        return None
    def mark(self, which, scene):
        d = self._probe()
        pend = ({"ms": self.marker.pending, "scene": self.marker.scene}
                if self.marker.pending is not None else None)
        if not d.get("ok"): return {"error": "还没探测到正片：确认视频已打开并播放",
                                    "segments": self.marker.segments, "pending": pend}
        try:
            if which == "start": self.marker.start(d["current_ms"], scene)
            else: self.marker.end(d["current_ms"], scene)
        except ValueError as e:
            return {"error": str(e), "segments": self.marker.segments, "pending": pend}
        self._save()
        pend = ({"ms": self.marker.pending, "scene": self.marker.scene}
                if self.marker.pending is not None else None)
        return {"segments": self.marker.segments, "pending": pend}
    def edit_seg(self, i, start_ms, end_ms, scene):
        if not (0 <= i < len(self.marker.segments)):
            return {"error": "段不存在", "segments": self.marker.segments}
        if end_ms <= start_ms:
            return {"error": "结束不晚于开始", "segments": self.marker.segments}
        seg = self.marker.segments[i]
        seg.update({"start_ms": start_ms, "end_ms": end_ms, "scene_code": scene})
        self.marker.segments.sort(key=lambda s: s["start_ms"]); self._save()
        # 排序后下标会变，把新下标回给面板，选中别指到别的段
        return {"segments": self.marker.segments,
                "sel": self.marker.segments.index(seg)}
    def seek(self, ms):
        try: self.video.evaluate_js(
            f"(()=>{{const v=[...document.querySelectorAll('video')]"
            f".filter(v=>v.duration>0).sort((a,b)=>b.videoWidth-a.videoWidth)[0];"
            f"if(v)v.currentTime={ms/1000};}})()")
        except Exception: pass
        return True
    def del_seg(self, i):
        if 0 <= i < len(self.marker.segments): self.marker.segments.pop(i); self._save()
        return self.marker.segments
    def capture(self):
        try: d = json.loads(self.video.evaluate_js(core.capture_js(self.site)) or "{}")
        except Exception as e: return {"error": f"截帧失败：{e}"}
        if d.get("ok") and not d.get("black") and d.get("data_url"): return d
        # 黑帧/跨域：整窗截图按 video 矩形裁（pywebview 无截图 API，用 evaluate 提示）
        return {"error": "canvas 抓到黑帧（DRM 保护），请暂停后重试或换非 DRM 场次",
                "current_ms": d.get("current_ms")}
    def save_frame(self, ms, boxes, attrs, data_url, width=0, height=0, sharp='', annos=None):
        if ms is None or not data_url or "," not in data_url:
            return {"error": "还没截帧，先截当前帧再保存"}
        missing = core.check_required(attrs, self.cfg["frame_attrs"])
        if missing: return {"error": "必填未填：" + "、".join(missing)}
        for b in boxes: b["attrs"] = dict(attrs)
        fname = f"{self.source_id or 'frame'}_t{ms}.jpg"
        with open(os.path.join(WORK, fname), "wb") as f:
            f.write(base64.b64decode(data_url.split(",", 1)[1]))
        frame = {"timestamp_ms": ms, "file_name": fname, "boxes": boxes,
                 "width": width, "height": height, "sharp": sharp, "annos": annos or []}
        for i, fr in enumerate(self.frames):
            if fr["timestamp_ms"] == ms:
                self.frames[i] = frame; break
        else:
            self.frames.append(frame)
        self._save()
        return {"file": fname, "count": len(self.frames)}
    def set_match(self, match):
        self.match = match; self._save(); return True
    def get_match(self):
        return self.match
    def add_subject(self, subj):
        if subj.get("subject_id") and all(s["subject_id"] != subj["subject_id"] for s in self.subjects):
            self.subjects.append(subj)
        return len(self.subjects)
    def export(self, kind):
        sid = self.source_id or "src_unknown"
        if kind == "segments":
            note = self.marker.finish(self._probe().get("current_ms")); self._save()
            if not self.marker.segments: return "暂无段"
            path = os.path.join(WORK, "segments.csv")
            open(path, "w", encoding="utf-8").write(
                core.build_segments_csv(sid, self.marker.segments))
            issues = core.validate_segments(self.marker.segments, self.cfg)
            return (f"已导出 {len(self.marker.segments)} 段到 workspace/segments.csv"
                    + (f"（{note}）" if note else "") + "；校验："
                    + ("；".join(issues) if issues else "通过"))
        if kind == "images":
            if not self.frames: return "暂无已保存帧"
            open(os.path.join(WORK, "images.csv"), "w", encoding="utf-8").write(
                core.build_images43_csv(sid, self.frames, self.marker.segments, self.match))
            return f"已导出 {len(self.frames)} 帧（43列）到 workspace/images.csv"
        if kind == "all":
            note = self.marker.finish(self._probe().get("current_ms")); self._save()
            files = {
                "segments.csv": core.build_segments_csv(sid, self.marker.segments),
                "images.csv": core.build_images43_csv(sid, self.frames, self.marker.segments, self.match),
                "matches.csv": core.build_matches_csv(sid, self.match),
                "sources.csv": core.build_sources_csv(sid, self.site, self.url, self.match),
                "subjects.csv": core.build_subjects_csv(self.subjects),
                "review.csv": core.build_review_csv(self.reviews)}
            for name, content in files.items():
                open(os.path.join(WORK, name), "w", encoding="utf-8").write(content)
            open(os.path.join(WORK, "annotations.json"), "w", encoding="utf-8").write(json.dumps(
                {"source_id": sid, "site": self.site, "preset": self.cfg["preset"],
                 "segments": self.marker.segments, "frames": self.frames},
                ensure_ascii=False, indent=2))
            return ("六份 CSV + annotations.json 已导出到 workspace/：" + "、".join(files)
                    + "、annotations.json" + (f"（{note}）" if note else ""))
        open(os.path.join(WORK, "annotations.json"), "w", encoding="utf-8").write(json.dumps(
            {"source_id": sid, "site": self.site, "preset": self.cfg["preset"],
             "segments": self.marker.segments, "frames": self.frames},
            ensure_ascii=False, indent=2))
        return "已导出 workspace/annotations.json"
    def _state_path(self):
        return os.path.join(WORK, f"state_{self.source_id}.json") if self.source_id else None
    def _save(self):
        p = self._state_path()
        if p: json.dump({"segments": self.marker.segments, "frames": self.frames,
                       "match": self.match, "subjects": self.subjects,
                       "reviews": self.reviews,
                       "pending": ({"ms": self.marker.pending,
                                    "explicit": self.marker.pending_explicit,
                                    "scene": self.marker.scene}
                                   if self.marker.pending is not None else None)},
                        open(p, "w", encoding="utf-8"), ensure_ascii=False)
    def _restore(self):
        p = self._state_path()
        if p and os.path.exists(p):
            d = json.load(open(p, encoding="utf-8"))
            self.marker.segments, self.frames = d.get("segments", []), d.get("frames", [])
            self.match = d.get("match", {})
            self.subjects, self.reviews = d.get("subjects", []), d.get("reviews", [])
            p = d.get("pending")
            if p:
                self.marker.pending = p.get("ms")
                self.marker.pending_explicit = bool(p.get("explicit"))
                self.marker.scene = p.get("scene")

if __name__ == "__main__":
    api = Api()
    api.video = webview.create_window("视频（咪咕/腾讯）", "about:blank",
                                      width=1050, height=900, x=0, y=0)
    panel = webview.create_window("统一标注台", html=open(
        os.path.join(HERE, "panel.html"), encoding="utf-8").read(),
        js_api=api, width=520, height=900, x=1060, y=0)
    webview.start(user_agent=UA, private_mode=False,
                  storage_path=os.path.join(WORK, "webview-profile"))
