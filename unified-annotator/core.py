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
        m = re.search(r"/p/(?:detail|live)/(\d+)", url)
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
      // 与 probe 同一套打分选正片，只按分辨率会抓到陪跑/静音循环小窗
      const score = v => { const r = v.getBoundingClientRect();
        let s = Math.min(r.width*r.height/10000, 200);
        if (!v.paused && !v.ended) s += 500;
        if (v.duration > 600) s += 300; else if (v.duration > 60) s += 100;
        if (v.muted && v.loop) s -= 400;
        for (const sel of containers) if (v.closest(sel)) { s += 300; break; }
        return s; };
      vids.sort((a,b) => score(b)-score(a));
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

# ---- V3.0 六份结果文件全字段导出（对齐 vc 样例表头） ----
IMAGES_HEADER = ['image_id','file_name','subject_id','league_code','season_code','stage_code',
 'round_no','match_date','home_code','away_code','match_seq','period','timestamp_ms','source_id',
 'scene_code','object_class','bbox_x1','bbox_y1','bbox_x2','bbox_y2','face_x1','face_y1',
 'face_x2','face_y2','yaw','occl','occl_part','watermark_overlay','is_original','width','height',
 'shot_size','face_px','sharp','clip_hi','clip_lo','sharp_face','clip_hi_face','clip_lo_face',
 'usable_face','usable_body','action_primary','action_secondary']
MATCHES_HEADER = ['league_code','season_code','stage_code','round_no','match_date','home_code',
 'away_code','match_seq','neutral_venue','player_a','player_b','draw_size','court','source_id',
 'pool','split']
SOURCES_HEADER = ['source_id','platform','platform_asset_no','replay_page_url','platform_url',
 'index_depth','has_full_replay','lineup_on_page','playable_evidence','resolution','source_level',
 'completeness','watermark','use_scope','league_code','season_code','notes']
SUBJECTS_HEADER = ['subject_id','name_cn','name_en','role','counts_toward_quota','sport',
 'league_code','club_code','team_cn','team_en','slot_tier','jersey_no','season_start','season_end',
 'roster_source','roster_verified_on','legacy_subject_id','baseline_status','identity_basis',
 'identity_status']
REVIEW_HEADER = ['review_id','image_id','问题类型','裁决','说明','登记人','登记日期']

def _csv(header, rows):
    out = io.StringIO(); w = csv.writer(out, lineterminator="\n")
    w.writerow(header)
    for r in rows: w.writerow([r.get(h, "") for h in header])
    return "\ufeff" + out.getvalue()

def scene_at(segments, ms):
    for s in segments:
        if s["start_ms"] <= ms < s["end_ms"]: return s["scene_code"]
    return ""

def _seq(v):
    try: return int(v)
    except (TypeError, ValueError): return 1

def build_images43_csv(source_id, frames, segments, match):
    rows = []
    for fr in frames:
        for j, b in enumerate(fr["boxes"]):
            a = b.get("attrs", {})
            rows.append({
                "image_id": f"{match.get('league_code','')}_{match.get('season_code','')}_"
                            f"{match.get('home_code','')}_{match.get('away_code','')}_"
                            f"m{_seq(match.get('match_seq')):03d}_t{fr['timestamp_ms']}_s{j+1:02d}",
                "file_name": fr["file_name"], "subject_id": a.get("subject_id", ""),
                "league_code": match.get("league_code",""), "season_code": match.get("season_code",""),
                "stage_code": match.get("stage_code","REG"), "round_no": match.get("round_no",""),
                "match_date": match.get("match_date",""), "home_code": match.get("home_code",""),
                "away_code": match.get("away_code",""), "match_seq": match.get("match_seq",1),
                "period": a.get("period",""), "timestamp_ms": fr["timestamp_ms"],
                "source_id": source_id, "scene_code": scene_at(segments, fr["timestamp_ms"]),
                "object_class": b["label"],
                "bbox_x1": round(b["x1"],4), "bbox_y1": round(b["y1"],4),
                "bbox_x2": round(b["x2"],4), "bbox_y2": round(b["y2"],4),
                "face_x1": a.get("face_x1",""), "face_y1": a.get("face_y1",""),
                "face_x2": a.get("face_x2",""), "face_y2": a.get("face_y2",""),
                "yaw": a.get("yaw",""), "occl": a.get("occl",""), "occl_part": a.get("occl_part",""),
                "watermark_overlay": a.get("watermark_overlay","无"), "is_original": "原图",
                "width": fr.get("width",""), "height": fr.get("height",""),
                "shot_size": a.get("shot_size",""), "face_px": a.get("face_px",""),
                "sharp": fr.get("sharp",""), "clip_hi": fr.get("clip_hi",""),
                "clip_lo": fr.get("clip_lo",""), "sharp_face": a.get("sharp_face",""),
                "clip_hi_face": a.get("clip_hi_face",""), "clip_lo_face": a.get("clip_lo_face",""),
                "usable_face": a.get("usable_face",""), "usable_body": a.get("usable_body",""),
                "action_primary": a.get("action_primary",""),
                "action_secondary": a.get("action_secondary","—")})
    return _csv(IMAGES_HEADER, rows)

def build_matches_csv(source_id, match):
    row = dict(match); row["source_id"] = source_id
    row.setdefault("neutral_venue", 0); row.setdefault("player_a", "—")
    row.setdefault("player_b", "—"); row.setdefault("draw_size", "—")
    row.setdefault("court", "—"); row.setdefault("pool", "train"); row.setdefault("split", "S0")
    return _csv(MATCHES_HEADER, [row])

def build_sources_csv(source_id, site, url, match):
    asset = source_id.rsplit("_", 1)[-1] if source_id else ""
    platform = {"migu": "咪咕", "tencent": "腾讯视频"}.get(site, site)
    return _csv(SOURCES_HEADER, [{
        "source_id": source_id, "platform": platform, "platform_asset_no": asset,
        "replay_page_url": url, "platform_url": url, "index_depth": 1,
        "has_full_replay": "是", "lineup_on_page": "否",
        "playable_evidence": "URL+200+时长", "resolution": "", "source_level": "L1",
        "completeness": "全场", "watermark": "无", "use_scope": "仅内研",
        "league_code": match.get("league_code",""), "season_code": match.get("season_code",""),
        "notes": "统一标注台登记"}])

def build_subjects_csv(subjects):
    return _csv(SUBJECTS_HEADER, subjects)

def build_review_csv(reviews):
    return _csv(REVIEW_HEADER, reviews)
