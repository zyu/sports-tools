#!/usr/bin/env python3
"""统一标注台：内嵌 Chromium 开咪咕/腾讯，切段 + 截帧画框，标签走 config.json。
依赖：pip install PySide6（QtWebEngine 随包）。"""
import base64, json, os, sys
from PySide6.QtCore import Qt, QTimer, QUrl, QRectF, QPointF
from PySide6.QtGui import QPixmap, QPainter, QPen, QColor, QShortcut, QKeySequence
from PySide6.QtWidgets import (QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
    QLineEdit, QPushButton, QLabel, QListWidget, QComboBox, QTabWidget, QFileDialog,
    QMessageBox, QFormLayout, QSplitter, QDoubleSpinBox)
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWebEngineCore import QWebEngineProfile, QWebEnginePage, QWebEngineScript
import core

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.join(HERE, "workspace"); os.makedirs(WORK, exist_ok=True)

class BoxCanvas(QWidget):
    """截帧画布：拖框、点选、Delete 删除；坐标归一化存。"""
    def __init__(self, parent=None):
        super().__init__(parent); self.pix = None; self.boxes = []
        self.cur_label = "person"; self.sel = -1; self._drag = None
        self.setMinimumHeight(300)
    def set_image(self, pix): self.pix, self.boxes, self.sel = pix, [], -1; self.update()
    def _rect(self):
        if not self.pix: return QRectF()
        s = min(self.width()/self.pix.width(), self.height()/self.pix.height())
        w, h = self.pix.width()*s, self.pix.height()*s
        return QRectF((self.width()-w)/2, (self.height()-h)/2, w, h)
    def paintEvent(self, _):
        p = QPainter(self); r = self._rect()
        if self.pix: p.drawPixmap(r.toRect(), self.pix)
        for i, b in enumerate(self.boxes):
            p.setPen(QPen(QColor("#ff8c42" if i == self.sel else "#4cc9f0"), 2))
            p.drawRect(QRectF(r.x()+b["x1"]*r.width(), r.y()+b["y1"]*r.height(),
                              (b["x2"]-b["x1"])*r.width(), (b["y2"]-b["y1"])*r.height()))
            p.drawText(r.x()+b["x1"]*r.width()+2, r.y()+b["y1"]*r.height()-4, b["label"])
        if self._drag:
            p.setPen(QPen(QColor("#ff8c42"), 1, Qt.DashLine)); p.drawRect(self._drag)
    def mousePressEvent(self, e):
        if not self.pix: return
        r = self._rect(); pos = e.position()
        self._mode = "new"
        for i, b in enumerate(self.boxes):  # 命中已有框：右下角缩放，其余移动
            br = QRectF(r.x()+b["x1"]*r.width(), r.y()+b["y1"]*r.height(),
                        (b["x2"]-b["x1"])*r.width(), (b["y2"]-b["y1"])*r.height())
            if br.contains(pos):
                self.sel = i
                self._mode = "resize" if (pos.x() > br.right()-14 and pos.y() > br.bottom()-14) else "move"
                self._orig = dict(b); break
        self._start = pos; self._drag = QRectF(pos, pos); self.update()
    def mouseMoveEvent(self, e):
        if not getattr(self, "_start", None): return
        r = self._rect(); dx = (e.position().x()-self._start.x())/r.width()
        dy = (e.position().y()-self._start.y())/r.height()
        if self._mode == "new":
            self._drag = QRectF(self._start, e.position()).normalized()
        elif self._mode == "move":
            b, o = self.boxes[self.sel], self._orig
            w, h = o["x2"]-o["x1"], o["y2"]-o["y1"]
            b["x1"] = min(max(0, o["x1"]+dx), 1-w); b["y1"] = min(max(0, o["y1"]+dy), 1-h)
            b["x2"], b["y2"] = b["x1"]+w, b["y1"]+h
        elif self._mode == "resize":
            b, o = self.boxes[self.sel], self._orig
            b["x2"] = min(1, max(o["x1"]+0.01, o["x2"]+dx))
            b["y2"] = min(1, max(o["y1"]+0.01, o["y2"]+dy))
        self.update()
    def mouseReleaseEvent(self, e):
        if not getattr(self, "_start", None): return
        r, d = self._rect(), self._drag; mode = self._mode
        self._start = self._drag = None
        if mode != "new": self.update(); return
        if d.width() > 8 and d.height() > 8 and r.width():
            self.boxes.append({"label": self.cur_label,
                "x1": max(0,(d.x()-r.x())/r.width()), "y1": max(0,(d.y()-r.y())/r.height()),
                "x2": min(1,(d.right()-r.x())/r.width()), "y2": min(1,(d.bottom()-r.y())/r.height()),
                "attrs": {}})
            self.sel = len(self.boxes)-1
        self.update()
    def keyPressEvent(self, e):
        if e.key() in (Qt.Key_Delete, Qt.Key_Backspace) and 0 <= self.sel < len(self.boxes):
            self.boxes.pop(self.sel); self.sel = -1; self.update()

class TimelineStrip(QWidget):
    """时间轴片段块：按时长比例画块，点选同步列表（拖拽编辑在 P1）。"""
    def __init__(self, main):
        super().__init__(); self.main = main; self.segs = []; self.dur = None; self.sel = -1
        self.setFixedHeight(46)
    def set_data(self, segs, dur): self.segs, self.dur = segs, dur; self.update()
    def set_selected(self, i): self.sel = i; self.update()
    def paintEvent(self, _):
        p = QPainter(self); p.fillRect(self.rect(), QColor("#12162e"))
        if not self.dur: 
            p.setPen(QColor("#66739c")); p.drawText(8, 28, "打开视频后显示时间轴"); return
        for i, s in enumerate(self.segs):
            x = s["start_ms"]/self.dur*self.width(); w = max(3,(s["end_ms"]-s["start_ms"])/self.dur*self.width())
            p.fillRect(int(x), 8, int(w), 30, QColor("#23855a" if i == self.sel else "#2b3862"))
            p.setPen(QColor("#dbe4ff")); p.drawText(int(x)+4, 27, s["scene_code"])
        if self.main.cur_ms:
            x = self.main.cur_ms/self.dur*self.width()
            p.setPen(QPen(QColor("#ff8c42"), 2)); p.drawLine(int(x), 0, int(x), 46)
    def mousePressEvent(self, e):
        if not self.dur: return
        ms = e.position().x()/self.width()*self.dur
        for i, s in enumerate(self.segs):
            if s["start_ms"] <= ms <= s["end_ms"]:
                self.main.seg_list.setCurrentRow(i); return

class Main(QMainWindow):
    def __init__(self):
        super().__init__(); self.setWindowTitle("统一标注台"); self.resize(1500, 900)
        self.cfg = core.load_config(); self.site = "generic"; self.source_id = ""
        self.marker = core.Marker(); self.frames = []; self.cur_ms = None; self.duration_ms = None
        self.scene = self.cfg["segment_labels"][0]["code"] if self.cfg["segment_labels"] else ""
        # 内嵌浏览器：持久化 profile 存登录态
        profile = QWebEngineProfile("annotator", self)
        profile.setPersistentStoragePath(os.path.join(WORK, "browser-profile"))
        profile.setCachePath(os.path.join(WORK, "browser-cache"))
        # 咪咕/腾讯按 UA 拦低版本浏览器：QtWebEngine 默认 UA 带 QtWebEngine 标识会被拒，
        # 换现代 Chrome UA（与本机 Chrome 大版本接近即可）
        profile.setHttpUserAgent(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        self.view = QWebEngineView(); self.view.setPage(QWebEnginePage(profile, self.view))
        # JS 侧伪装：咪咕查 navigator.userAgentData 品牌，QtWebEngine 默认暴露 Chromium
        spoof = QWebEngineScript()
        spoof.setName("ua-spoof"); spoof.setInjectionPoint(QWebEngineScript.DocumentCreation)
        spoof.setWorldId(QWebEngineScript.MainWorld); spoof.setRunsOnSubFrames(True)
        spoof.setSourceCode("""
          Object.defineProperty(navigator, 'userAgent', {get: () =>
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'});
          Object.defineProperty(navigator, 'vendor', {get: () => 'Google Inc.'});
          Object.defineProperty(navigator, 'webdriver', {get: () => false});
          if (navigator.userAgentData) {
            const brands = [{brand:'Google Chrome',version:'131'},{brand:'Chromium',version:'131'},{brand:'Not_A Brand',version:'24'}];
            Object.defineProperty(navigator.userAgentData, 'brands', {get: () => brands});
            Object.defineProperty(navigator.userAgentData, 'platform', {get: () => 'macOS'});
            navigator.userAgentData.getHighEntropyValues = () => Promise.resolve({
              architecture:'arm', bitness:'64', brands, fullVersionList:brands.map(b=>({brand:b.brand,version:b.version+'.0.0.0'})),
              mobile:false, model:'', platform:'macOS', platformVersion:'14.0.0', uaFullVersion:'131.0.0.0'});
          }
        """)
        profile.scripts().insert(spoof)
        self.view.loadFinished.connect(lambda ok: self._diagnose() if ok else None)
        # 顶栏
        self.url_edit = QLineEdit(); self.url_edit.setPlaceholderText("粘贴咪咕/腾讯视频 URL，回车打开（应用内登录播放）")
        self.url_edit.returnPressed.connect(self.open_url)
        self.preset_box = QComboBox(); self.preset_box.addItems(list(core.load_presets().keys()))
        self.preset_box.setCurrentText(self.cfg["preset"])
        self.preset_box.currentTextChanged.connect(self.switch_preset)
        self.status = QLabel("未打开页面")
        self.sid_edit = QLineEdit(); self.sid_edit.setPlaceholderText("source_id")
        self.sid_edit.setFixedWidth(210)
        self.sid_edit.editingFinished.connect(
            lambda: setattr(self, "source_id", self.sid_edit.text().strip()))
        top = QHBoxLayout(); top.addWidget(QLabel("URL")); top.addWidget(self.url_edit, 1)
        top.addWidget(self.sid_edit)
        top.addWidget(QLabel("标签预设")); top.addWidget(self.preset_box); top.addWidget(self.status)
        # 右侧：切段 / 单帧 两页签
        self.tabs = QTabWidget(); self.tabs.addTab(self._seg_tab(), "切段")
        self.tabs.addTab(self._frame_tab(), "单帧标注")
        split = QSplitter(); split.addWidget(self.view); split.addWidget(self.tabs)
        split.setSizes([1050, 450])
        root = QWidget(); lay = QVBoxLayout(root); lay.addLayout(top); lay.addWidget(split, 1)
        self.setCentralWidget(root)
        self.timer = QTimer(self); self.timer.timeout.connect(self.probe); self.timer.start(500)
        for key, fn in [("I", self.mark_start), ("O", self.mark_end), ("C", self.capture)]:
            QShortcut(QKeySequence(key), self, fn)
        for n in range(10):
            QShortcut(QKeySequence(str(n)), self, lambda n=n: self._num_key(n))

    # ---- 页签 ----
    def _seg_tab(self):
        w = QWidget(); lay = QVBoxLayout(w)
        self.scene_box = QComboBox()
        self.scene_box.addItems([f"{l['code']} {l['name']}" for l in self.cfg["segment_labels"]])
        self.scene_box.currentIndexChanged.connect(
            lambda i: setattr(self, "scene", self.cfg["segment_labels"][i]["code"]))
        row = QHBoxLayout(); row.addWidget(QLabel("场景码")); row.addWidget(self.scene_box, 1)
        b1, b2 = QPushButton("标记开始 (I)"), QPushButton("标记结束 (O)")
        b1.clicked.connect(self.mark_start); b2.clicked.connect(self.mark_end)
        row.addWidget(b1); row.addWidget(b2); lay.addLayout(row)
        self.timeline = TimelineStrip(self); lay.addWidget(self.timeline)
        self.seg_list = QListWidget(); lay.addWidget(self.seg_list, 1)
        self.seg_list.currentRowChanged.connect(lambda i: self.timeline.set_selected(i))
        row2 = QHBoxLayout()
        for text, fn in [("删除选中段", self.del_seg), ("导入 segments.csv", self.import_segs),
                         ("导出 segments.csv", self.export_segs)]:
            b = QPushButton(text); b.clicked.connect(fn); row2.addWidget(b)
        lay.addLayout(row2); return w
    def _frame_tab(self):
        w = QWidget(); lay = QVBoxLayout(w)
        self.label_box = QComboBox()
        self.label_box.addItems([f"{l['code']} {l['name']}" for l in self.cfg["frame_labels"]])
        row = QHBoxLayout(); row.addWidget(QLabel("框类别")); row.addWidget(self.label_box, 1)
        b = QPushButton("截当前帧 (C)"); b.clicked.connect(self.capture); row.addWidget(b)
        lay.addLayout(row)
        self.canvas = BoxCanvas(); self.canvas.setFocusPolicy(Qt.StrongFocus); lay.addWidget(self.canvas, 1)
        self.attr_form = QFormLayout(); self.attr_edits = {}; lay.addLayout(self.attr_form)
        self._build_attr_form()
        self.label_box.currentIndexChanged.connect(
            lambda i: setattr(self.canvas, "cur_label", self.cfg["frame_labels"][i]["code"]))
        if self.cfg["frame_labels"]: self.canvas.cur_label = self.cfg["frame_labels"][0]["code"]
        row2 = QHBoxLayout()
        for text, fn in [("保存本帧", self.save_frame), ("导出 images.csv", self.export_images),
                         ("导出 annotations.json", self.export_json)]:
            b = QPushButton(text); b.clicked.connect(fn); row2.addWidget(b)
        lay.addLayout(row2); self.frame_info = QLabel("未截帧"); lay.addWidget(self.frame_info)
        return w
    def _build_attr_form(self):
        while self.attr_form.rowCount(): self.attr_form.removeRow(0)
        self.attr_edits = {}
        for a in self.cfg["frame_attrs"]:
            if a["type"] == "enum":
                e = QComboBox(); e.addItems([""] + a.get("options", []))
            elif a["type"] == "number":
                e = QDoubleSpinBox(); e.setRange(-1e6, 1e6); e.setDecimals(2)
            else:
                e = QLineEdit()
            self.attr_edits[a["key"]] = e
            self.attr_form.addRow(a["name"] + (" *" if a.get("required") else ""), e)
    def _attrs(self):
        return {k: (e.currentText() if isinstance(e, QComboBox)
                    else e.value() if isinstance(e, QDoubleSpinBox) else e.text())
                for k, e in self.attr_edits.items()}

    def _num_key(self, n):
        idx = 9 if n == 0 else n - 1
        if self.tabs.currentIndex() == 0 and idx < len(self.cfg["segment_labels"]):
            self.scene_box.setCurrentIndex(idx)
        elif self.tabs.currentIndex() == 1 and idx < len(self.cfg["frame_labels"]):
            self.label_box.setCurrentIndex(idx)
    # ---- 按 source_id 自动存档/恢复 ----
    def _state_path(self):
        return os.path.join(WORK, f"state_{self.source_id}.json") if self.source_id else None
    def _save_state(self):
        p = self._state_path()
        if p:
            with open(p, "w", encoding="utf-8") as f:
                json.dump({"segments": self.marker.segments, "frames": self.frames}, f, ensure_ascii=False)
    def _restore_state(self):
        p = self._state_path()
        if p and os.path.exists(p):
            d = json.load(open(p, encoding="utf-8"))
            self.marker.segments, self.frames = d.get("segments", []), d.get("frames", [])
            self._refresh_segs()
            self.status.setText(f"已恢复 {self.source_id}：{len(self.marker.segments)} 段 / {len(self.frames)} 帧")
    # ---- 浏览器 / 探测 ----
    def open_url(self):
        url = self.url_edit.text().strip()
        if not url: return
        if not url.startswith("http"): url = "https://" + url
        self.site, self.source_id = core.detect_site(url)
        self.sid_edit.setText(self.source_id); self._restore_state()
        self.status.setText(f"{self.site} · {self.source_id or 'source_id 待填'}")
        self.view.load(QUrl(url))
    def _diagnose(self):
        """同步自检编解码（Qt runJavaScript 不等 promise，EME 结果异步写 window 再轮询）。"""
        js = """(() => {
          const v = document.createElement('video');
          window.__eme = 'pending';
          if (navigator.requestMediaKeySystemAccess)
            navigator.requestMediaKeySystemAccess('com.widevine.alpha',
              [{initDataTypes:['cenc'], videoCapabilities:[{contentType:'video/mp4; codecs="avc1.640028"'}]}])
              .then(() => window.__eme = 'widevine-ok').catch(() => window.__eme = 'widevine-no');
          else window.__eme = 'no-eme-api';
          return JSON.stringify({ua: navigator.userAgent,
            brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
            h264: v.canPlayType('video/mp4; codecs="avc1.640028"'),
            mp4: v.canPlayType('video/mp4'),
            hls: v.canPlayType('application/vnd.apple.mpegurl'),
            vp9: v.canPlayType('video/webm; codecs="vp9"')});
        })()"""
        self.view.page().runJavaScript(js, self._on_diag)
        QTimer.singleShot(1500, lambda: self.view.page().runJavaScript(
            "window.__eme || 'unknown'", lambda r: print("DIAG-EME", r)))
    def _on_diag(self, res):
        if not res: return
        with open(os.path.join(WORK, "diag.txt"), "w", encoding="utf-8") as f: f.write(str(res))
        print("DIAG", res, flush=True)
    def probe(self):
        if not self.view.url().isValid() or self.view.url().isEmpty(): return
        self.view.page().runJavaScript(core.probe_js(self.site), self._on_probe)
    def _on_probe(self, res):
        try: d = json.loads(res)
        except Exception: return
        if d.get("ok"):
            self.cur_ms = d["current_ms"]; self.duration_ms = d["duration_ms"]
            self.status.setText(f"{self.site} · {self.source_id} · "
                f"{self.cur_ms/1000:.2f}s / {d['duration_ms']/1000:.0f}s" + (" ⏸" if d["paused"] else ""))
    def switch_preset(self, name):
        with open(os.path.join(core.HERE, "config.json"), "w", encoding="utf-8") as f:
            json.dump({"preset": name}, f)
        self.cfg = core.load_config()
        self.scene_box.clear(); self.scene_box.addItems(
            [f"{l['code']} {l['name']}" for l in self.cfg["segment_labels"]])
        self.label_box.clear(); self.label_box.addItems(
            [f"{l['code']} {l['name']}" for l in self.cfg["frame_labels"]])
        if self.cfg["segment_labels"]: self.scene = self.cfg["segment_labels"][0]["code"]
        if self.cfg["frame_labels"]: self.canvas.cur_label = self.cfg["frame_labels"][0]["code"]
        self._build_attr_form()
        self.status.setText(f"已切换预设 {name}（{self.cfg['name']}）")

    # ---- 切段 ----
    def _need_time(self):
        if self.cur_ms is None:
            QMessageBox.warning(self, "提示", "还没探测到正片 video：确认页面已打开并在播放"); return False
        return True
    def mark_start(self):
        if self._need_time(): self.marker.start(self.cur_ms, self.scene); self._refresh_segs()
    def mark_end(self):
        if not self._need_time(): return
        try: self.marker.end(self.cur_ms, self.scene)
        except ValueError as e: QMessageBox.warning(self, "提示", str(e)); return
        self._refresh_segs()
    def _refresh_segs(self):
        self.timeline.set_data(self.marker.segments, self.duration_ms)
        self._save_state()
        self.seg_list.clear()
        for i, s in enumerate(self.marker.segments):
            self.seg_list.addItem(f"#{i+1} {s['scene_code']} {s['start_ms']/1000:.2f}s → {s['end_ms']/1000:.2f}s")
        if self.marker.pending is not None:
            self.seg_list.addItem(f"进行中 {self.marker.scene} 自 {self.marker.pending/1000:.2f}s")
    def del_seg(self):
        i = self.seg_list.currentRow()
        if 0 <= i < len(self.marker.segments): self.marker.segments.pop(i); self._refresh_segs()
    def import_segs(self):
        path, _ = QFileDialog.getOpenFileName(self, "导入 segments.csv", "", "CSV (*.csv)")
        if not path: return
        try:
            parsed = core.parse_segments_csv(open(path, encoding="utf-8-sig").read())
        except Exception as e: QMessageBox.warning(self, "导入失败", str(e)); return
        self.marker.segments = parsed.get(self.source_id, [])
        self._refresh_segs(); self.status.setText(f"已导入本场 {len(self.marker.segments)} 段")
    def export_segs(self):
        note = self.marker.finish(self.cur_ms)
        if not self.marker.segments:
            QMessageBox.warning(self, "提示", "暂无段"); return
        path, _ = QFileDialog.getSaveFileName(self, "导出 segments.csv", "segments.csv", "CSV (*.csv)")
        if not path: return
        with open(path, "w", encoding="utf-8") as f:
            f.write(core.build_segments_csv(self.source_id or "src_unknown", self.marker.segments))
        issues = core.validate_segments(self.marker.segments, self.cfg)
        QMessageBox.information(self, "已导出",
            f"{len(self.marker.segments)} 段" + (f"（{note}）" if note else "") +
            "\n校验：" + ("；".join(issues) if issues else "通过"))
        self._refresh_segs()

    # ---- 截帧 ----
    def capture(self):
        self.view.page().runJavaScript(core.capture_js(self.site), self._on_capture)
    def _on_capture(self, res):
        try: d = json.loads(res)
        except Exception: d = {"ok": False}
        self.cur_frame_ms = d.get("current_ms", self.cur_ms)
        if d.get("ok") and not d.get("black") and d.get("data_url"):
            pix = QPixmap(); pix.loadFromData(base64.b64decode(d["data_url"].split(",", 1)[1]))
            self.canvas.set_image(pix)
            self.frame_info.setText(f"已截帧 @ {self.cur_frame_ms/1000:.2f}s（canvas 直抓）")
        else:  # 黑帧/跨域：视图截图按 video 矩形裁剪
            shot = self.view.grab()
            r = d.get("rect")
            if r and r["w"] > 10:
                dpr = self.devicePixelRatioF()
                shot = shot.copy(int(r["x"]*dpr), int(r["y"]*dpr), int(r["w"]*dpr), int(r["h"]*dpr))
            self.canvas.set_image(shot)
            self.frame_info.setText(f"已截帧 @ {(self.cur_frame_ms or 0)/1000:.2f}s"
                                    "（canvas 黑帧，已降级视图截图裁剪，含播放器边框需留意）")
        self.tabs.setCurrentIndex(1); self.canvas.setFocus()
    def save_frame(self):
        if not self.canvas.pix: QMessageBox.warning(self, "提示", "先截帧"); return
        attrs = self._attrs()
        missing = core.check_required(attrs, self.cfg["frame_attrs"])
        if missing: QMessageBox.warning(self, "必填未填", "、".join(missing)); return
        for b in self.canvas.boxes: b["attrs"] = dict(attrs)
        fname = f"{self.source_id or 'frame'}_t{self.cur_frame_ms}.jpg"
        self.canvas.pix.save(os.path.join(WORK, fname), "JPG", 92)
        self.frames.append({"timestamp_ms": self.cur_frame_ms, "file_name": fname,
                            "boxes": [dict(b) for b in self.canvas.boxes]})
        self.frame_info.setText(f"已保存 {fname}，{len(self.canvas.boxes)} 框；累计 {len(self.frames)} 帧")
        self._save_state()
    def export_images(self):
        if not self.frames: QMessageBox.warning(self, "提示", "暂无已保存帧"); return
        path, _ = QFileDialog.getSaveFileName(self, "导出 images.csv", "images.csv", "CSV (*.csv)")
        if path:
            with open(path, "w", encoding="utf-8") as f:
                f.write(core.build_images_csv(self.source_id or "src_unknown", self.frames, self.cfg))
    def export_json(self):
        path, _ = QFileDialog.getSaveFileName(self, "导出 annotations.json", "annotations.json", "JSON (*.json)")
        if path:
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"source_id": self.source_id, "site": self.site, "preset": self.cfg["preset"],
                           "segments": self.marker.segments, "frames": self.frames},
                          f, ensure_ascii=False, indent=2)

if __name__ == "__main__":
    app = QApplication(sys.argv)
    win = Main(); win.show()
    sys.exit(app.exec())
