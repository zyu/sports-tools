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
print(f"\n{p} passed")
