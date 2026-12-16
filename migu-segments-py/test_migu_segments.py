import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import migu_segments as M
p = 0
def t(name, fn):
    global p
    try: fn(); p += 1; print("PASS", name)
    except Exception as e: print("FAIL", name, e); sys.exit(1)

t("URL/素材号解析", lambda: (
    M.parse_migu_url("https://www.miguvideo.com/p/detail/957542916")[1] == "src_migu_957542916" or (_ for _ in ()).throw(AssertionError()),
    M.parse_migu_url("957542916")[1] == "src_migu_957542916" or (_ for _ in ()).throw(AssertionError())))
def _roundtrip():
    sample = open(os.path.expanduser("~/workspace/user/files/segments.csv"), encoding="utf-8-sig").read()
    parsed = M.parse_segments_csv(sample); total = 0
    for sid, segs in parsed.items():
        total += len(segs)
        orig = [l for l in sample.splitlines() if l.startswith(sid + ",")]
        rebuilt = [l for l in M.build_segments_csv(sid, segs).lstrip("\ufeff").splitlines() if l.startswith(sid + ",")]
        assert rebuilt == orig, sid
        assert M.validate_segments(segs) == [], sid
    assert total == 268
t("样例268段导入->导出逐行一致", _roundtrip)
def _marker():
    m = M.Marker(); m.set_scene("S05"); m.start(0); m.end(495000)
    m.set_scene("S02"); m.end(577000)               # 自动续段
    note = m.finish(999999)                          # 自动续段不收尾，防垃圾段
    assert len(m.segments) == 2 and "未计入" in note
    m2 = M.Marker(); m2.start(1000); note2 = m2.finish(5000)  # 明确开始自动收尾
    assert len(m2.segments) == 1 and "收尾" in note2
t("切段状态机(续段/防垃圾段)", _marker)
def _validate():
    iss = M.validate_segments([{"start_ms":0,"end_ms":1000,"scene_code":"S01"},
                               {"start_ms":2000,"end_ms":3000,"scene_code":"S99"}])
    assert len(iss) == 2
t("校验缝隙+非法码", _validate)

def _closed_browser():
    class ClosedCtx:
        def cookies(self): raise RuntimeError("Target page, context or browser has been closed")
    assert M.safe_cookies(ClosedCtx()) == []   # 关浏览器收流不崩、流不陪葬
    def eof(_prompt): raise EOFError
    assert M.pick_stream(["a.m3u8", "b.m3u8"], input_fn=eof) == "b.m3u8"  # stdin EOF 默认最后一条
    assert M.pick_stream(["a.m3u8"], input_fn=eof) == "a.m3u8"
t("关浏览器/EOF 不丢流", _closed_browser)
print(f"\n{p} passed")
