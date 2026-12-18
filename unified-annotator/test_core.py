import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import core
p = 0
def t(name, fn):
    global p
    try: fn(); p += 1; print("PASS", name)
    except Exception as e: print("FAIL", name, e); sys.exit(1)

t("站点识别", lambda: (
    core.detect_site("https://www.miguvideo.com/p/detail/957542916") == ("migu", "src_migu_957542916"),
    core.detect_site("https://www.miguvideo.com/p/live/120000604263") == ("migu", "src_migu_120000604263"),
    core.detect_site("https://v.qq.com/x/cover/zgexd0mcj7at1fc/o00244f03e4.html")[0] == "tencent"))
def _cfg():
    c = core.load_config()
    assert [l["code"] for l in c["segment_labels"]] == [f"S{i:02d}" for i in range(1, 11)]
    assert c["frame_labels"][0]["code"] == "person"
    assert core.check_required({}, c["frame_attrs"]) == ["人物编号", "时段"]
t("默认预设 v3_sports + 必填校验", _cfg)
def _roundtrip():
    cfg = core.load_config()
    sample = open(os.path.expanduser("~/workspace/user/files/segments.csv"), encoding="utf-8-sig").read()
    parsed = core.parse_segments_csv(sample); total = 0
    for sid, segs in parsed.items():
        total += len(segs)
        orig = [l for l in sample.splitlines() if l.startswith(sid + ",")]
        rebuilt = [l for l in core.build_segments_csv(sid, segs).lstrip("\ufeff").splitlines()
                   if l.startswith(sid + ",")]
        assert rebuilt == orig and core.validate_segments(segs, cfg) == []
    assert total == 268
t("样例268段往返一致", _roundtrip)
def _marker():
    m = core.Marker(); m.start(0, "S05"); m.end(495000, "S02"); m.end(577000, "S01")
    assert len(m.segments) == 2 and "未计入" in m.finish(999999)
t("切段状态机防垃圾段", _marker)
def _images():
    cfg = core.load_config()
    csv = core.build_images_csv("src_migu_1", [{"timestamp_ms": 1000, "file_name": "a.jpg",
        "boxes": [{"label": "person", "x1": .1, "y1": .2, "x2": .5, "y2": .9,
                   "attrs": {"subject_id": "EPL_ARS_013", "period": "pre"}}]}], cfg)
    assert "src_migu_1_t1000_s01,a.jpg,src_migu_1,1000,person,0.1,0.2,0.5,0.9,EPL_ARS_013,pre" in csv
t("images.csv 导出", _images)
def _persist():
    import types, tempfile, json as _json
    sys.modules.setdefault("webview", types.ModuleType("webview"))
    import app
    app.WORK = tempfile.mkdtemp()
    api = app.Api(); api.site = "migu"; api.source_id = "src_migu_999"
    api.url = "https://www.miguvideo.com/p/detail/999"
    api.video = types.SimpleNamespace(
        evaluate_js=lambda js: _json.dumps({"ok": True, "current_ms": 60000,
            "duration_ms": 7200000, "paused": False}), load_url=lambda u: None)
    api.marker.start(10000, "S01"); api.export("segments")  # 自动收尾段须落 state
    api2 = app.Api(); api2.source_id = "src_migu_999"; api2._restore()
    assert api2.marker.segments[0]["end_ms"] == 60000
    api3 = app.Api(); api3.source_id = "src_migu_888"
    api3.marker.start(5000, "S02"); api3._save()  # 进行中段重启不丢
    api4 = app.Api(); api4.source_id = "src_migu_888"; api4._restore()
    assert api4.marker.pending == 5000 and api4.marker.pending_explicit
    assert "closest" in core.capture_js("migu")  # 截帧与 probe 同打分选正片
    core.build_images43_csv("s", [{"timestamp_ms": 1, "file_name": "a.jpg", "boxes": [
        {"label": "person", "x1": 0, "y1": 0, "x2": 1, "y2": 1, "attrs": {}}]}],
        [], {"match_seq": "第1场"})  # 场序非数字不崩
t("导出自动收尾/进行中段持久化+截帧选正片", _persist)
print(f"\n{p} passed")
