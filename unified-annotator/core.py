"""统一标注台纯逻辑：配置、切段状态机、导出。无 Qt 依赖，可单测。"""
import csv, io, json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
SEG_HEADER = ["source_id", "seg_no", "start_ms", "end_ms", "scene_code"]

def load_presets(path=None):
    with open(path or os.path.join(HERE, "presets.json"), encoding="utf-8") as f:
        return json.load(f)

def load_config(path=None):
    """用户 config.json 覆盖预设：同名预设整段替换，缺省用 v3_sports。"""
    presets = load_presets()
    cfg = {"preset": "v3_sports"}
    p = path or os.path.join(HERE, "config.json")
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f: cfg.update(json.load(f))
    base = dict(presets[cfg["preset"]])
    for k in ("segment_labels", "segment_attrs", "frame_labels", "frame_attrs", "name"):
        if k in cfg: base[k] = cfg[k]
    base["preset"] = cfg["preset"]
    return base

def detect_site(url):
    if "miguvideo.com" in url:
        m = re.search(r"/p/detail/(\d+)", url)
        return "migu", (f"src_migu_{m.group(1)}" if m else "")
    if "v.qq.com" in url or "video.qq.com" in url:
        m = re.search(r"/x/cover/[^/]+/([A-Za-z0-9]+)", url)
        return "tencent", (f"src_tencent_{m.group(1)}" if m else "")
    return "generic", ""

# 站点正片探测：容器选择器（沿用插件版实测口径）
CONTAINERS = {
    "migu": [".app-player", ".migu-player", "#player", ".player-wrap", ".video-player"],
    "tencent": [".txp_player", "#txp_player_container", ".txp-container", ".player-container"],
    "generic": [],
}
def probe_js(site):
    return """(() => {
      const containers = %s;
      const vids = [...document.querySelectorAll('video')].filter(v => v.duration > 0);
      const score = v => { const r = v.getBoundingClientRect();
        let s = Math.min(r.width*r.height/10000, 200);
        if (!v.paused && !v.ended) s += 500;
        if (v.duration > 600) s += 300; else if (v.duration > 60) s += 100;
        if (v.muted && v.loop) s -= 400;
        for (const sel of containers) if (v.closest(sel)) { s += 300; break; }
        return s; };
      vids.sort((a,b) => score(b)-score(a));
      const v = vids[0];
      if (!v) return JSON.stringify({ok:false, videos:document.querySelectorAll('video').length});
      const r = v.getBoundingClientRect();
      return JSON.stringify({ok:true, current_ms:Math.round(v.currentTime*1000),
        duration_ms:Math.round(v.duration*1000), paused:v.paused,
        rect:{x:r.x,y:r.y,w:r.width,h:r.height}, vw:v.videoWidth, vh:v.videoHeight});
    })()""" % json.dumps(CONTAINERS.get(site, []))

def capture_js(site):
    """canvas 抓帧；跨域/DRM 时返回 black 或 error，调用方降级截图裁剪。"""
    return """(() => {
      const containers = %s;
      const vids = [...document.querySelectorAll('video')].filter(v => v.duration > 0);
      vids.sort((a,b) => (b.videoWidth*b.videoHeight) - (a.videoWidth*a.videoHeight));
      const v = vids[0];
      if (!v) return JSON.stringify({ok:false, error:'no video'});
      try {
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        const ctx = c.getContext('2d'); ctx.drawImage(v, 0, 0);
        let black = true;  // 全帧 8x8 网格采样，防左上角黑边误判
        outer: for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 8; gx++) {
          const d = ctx.getImageData(Math.floor(c.width*(gx+0.5)/8),
                                     Math.floor(c.height*(gy+0.5)/8), 1, 1).data;
          if (d[0]+d[1]+d[2] > 12) { black = false; break outer; }
        }
        const r = v.getBoundingClientRect();
        return JSON.stringify({ok:true, black, current_ms:Math.round(v.currentTime*1000),
          rect:{x:r.x,y:r.y,w:r.width,h:r.height},
          data_url: black ? null : c.toDataURL('image/jpeg', 0.92)});
      } catch(e) { return JSON.stringify({ok:false, error:String(e)}); }
    })()""" % json.dumps(CONTAINERS.get(site, []))

class Marker:
    def __init__(self, segments=None):
        self.segments = list(segments or []); self.scene = None
        self.pending = None; self.pending_explicit = False
    def start(self, ms, scene): self.pending, self.pending_explicit, self.scene = ms, True, scene
    def end(self, ms, scene):
        if self.pending is None: raise ValueError("还没标记开始（i）")
        if ms <= self.pending: raise ValueError("结束不晚于开始")
        self.segments.append({"start_ms": self.pending, "end_ms": ms,
                              "scene_code": self.scene or scene, "attrs": {}})
        self.pending, self.pending_explicit, self.scene = ms, False, scene
    def finish(self, ms):
        if self.pending is None: return None
        if self.pending_explicit and ms and ms > self.pending:
            self.segments.append({"start_ms": self.pending, "end_ms": ms,
                                  "scene_code": self.scene, "attrs": {}})
            self.pending = None; return "含自动收尾段"
        return "进行中段未计入（先按 o 再导出）"

def validate_segments(segments, cfg):
    codes = {l["code"] for l in cfg["segment_labels"]}
    rows = sorted(segments, key=lambda s: s["start_ms"]); issues = []
    for i, s in enumerate(rows):
        if not s["end_ms"] > s["start_ms"]: issues.append(f"第{i+1}段 end<=start")
        if codes and s["scene_code"] not in codes: issues.append(f"第{i+1}段场景码非法:{s['scene_code']}")
        if i:
            p = rows[i-1]
            if s["start_ms"] > p["end_ms"]: issues.append(f"第{i}->{i+1}段缝隙 {s['start_ms']-p['end_ms']}ms")
            if s["start_ms"] < p["end_ms"]: issues.append(f"第{i}->{i+1}段重叠 {p['end_ms']-s['start_ms']}ms")
    return issues

def build_segments_csv(source_id, segments):
    out = io.StringIO(); w = csv.writer(out, lineterminator="\n")
    w.writerow(SEG_HEADER)
    for i, s in enumerate(sorted(segments, key=lambda x: x["start_ms"])):
        w.writerow([source_id, i+1, round(s["start_ms"]), round(s["end_ms"]), s["scene_code"]])
    return "\ufeff" + out.getvalue()

def parse_segments_csv(text):
    lines = [l for l in text.lstrip("\ufeff").splitlines() if l.strip()]
    if not lines or lines[0].strip() != ",".join(SEG_HEADER):
        raise ValueError("表头不符，应为 " + ",".join(SEG_HEADER))
    out = {}
    for line in lines[1:]:
        sid, _, start, end, scene = line.split(",")
        out.setdefault(sid, []).append({"start_ms": int(start), "end_ms": int(end),
                                        "scene_code": scene.strip(), "attrs": {}})
    return out

def build_images_csv(source_id, frames, cfg):
    """frames: [{timestamp_ms, file_name, boxes:[{label,x1,y1,x2,y2,attrs}]}] 归一化坐标"""
    attr_keys = [a["key"] for a in cfg["frame_attrs"]]
    out = io.StringIO(); w = csv.writer(out, lineterminator="\n")
    w.writerow(["image_id", "file_name", "source_id", "timestamp_ms", "object_class",
                "bbox_x1", "bbox_y1", "bbox_x2", "bbox_y2"] + attr_keys)
    for fr in frames:
        for j, b in enumerate(fr["boxes"]):
            w.writerow([f"{source_id}_t{fr['timestamp_ms']}_s{j+1:02d}", fr["file_name"],
                        source_id, fr["timestamp_ms"], b["label"],
                        round(b["x1"],4), round(b["y1"],4), round(b["x2"],4), round(b["y2"],4)]
                       + [b.get("attrs", {}).get(k, "") for k in attr_keys])
    return "\ufeff" + out.getvalue()

def check_required(attrs, attr_defs):
    return [a["name"] for a in attr_defs if a.get("required") and not str(attrs.get(a["key"], "")).strip()]
