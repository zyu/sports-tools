"""网页标注台：视频 + 时间轴片段编辑 + 帧画框，导出 segments.csv / annotations.json
由 migu_segments.py --web 调用；仅标准库，HLS 播放用 hls.js CDN。"""
import json, os, threading, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from migu_segments import SCENES, build_segments_csv, validate_segments

PAGE = r"""<!doctype html><meta charset="utf-8"><title>Sports 标注台</title>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1"></script>
<style>
*{box-sizing:border-box} html,body{height:100%}
body{margin:0;background:#0d0f16;color:#e6e9f2;
 font:13px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
#top{height:48px;display:flex;gap:8px;align-items:center;padding:0 14px;background:#141724;
 border-bottom:1px solid #23273c}
#top b{font-size:14px;letter-spacing:.4px} #title{color:#8b93ad;font-size:12px;
 white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:44vw}
button{background:#232842;color:#dfe4f2;border:1px solid #30365a;padding:6px 12px;
 border-radius:6px;cursor:pointer;font-size:12.5px}
button:hover{background:#2a3050} button.on{background:#2f7de1;border-color:#2f7de1;color:#fff}
button.primary{background:#2f7de1;border-color:#2f7de1;color:#fff}
button.primary:hover{background:#3a88ea} button.danger{color:#ff9a9a}
button.pink{background:#e5486c;border-color:#e5486c;color:#fff}
button.cyan{background:#1597a5;border-color:#1597a5;color:#fff}
#main{display:flex;align-items:stretch;min-height:calc(100vh - 48px)}
#left{flex:1;min-width:0;padding:14px 16px 18px}
#right{width:318px;flex:none;background:#151827;border-left:1px solid #23273c;padding:16px}
#right h3{margin:18px 0 8px;font-size:12px;letter-spacing:.6px;color:#9aa3bf;font-weight:600}
#right h3:first-child{margin-top:0}
#stage{position:relative;background:#000;border-radius:8px;overflow:hidden}
video{width:100%;display:block;max-height:58vh;background:#000}
#boxes{position:absolute;inset:0;pointer-events:none}
#boxes.draw{pointer-events:auto;cursor:crosshair}
.box{position:absolute;border:2px solid #f07d4a;background:rgba(240,125,74,.13);
 border-radius:2px;pointer-events:auto;cursor:pointer}
.box.main{border-color:#4cc9f0;background:rgba(76,201,240,.13)}
.box span{position:absolute;top:-19px;left:-2px;background:rgba(10,12,20,.9);color:#ffd9bd;
 padding:0 6px;font-size:11px;border-radius:3px;white-space:nowrap}
.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0;color:#9aa3bf}
.bar b{color:#fff;font-variant-numeric:tabular-nums;font-weight:600} .sp{flex:1}
input,select,textarea{background:#0f1220;color:#e6e9f2;border:1px solid #2c3252;
 border-radius:6px;padding:5px 8px;font:inherit}
textarea{width:100%;min-height:64px;resize:vertical}
.tlwrap{background:#121524;border:1px solid #23273c;border-radius:8px;padding:12px 14px 14px}
.tlhead{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.tlhead .t{color:#f0a35e;font-size:12.5px}
#ruler{position:relative;height:16px;color:#6b7392;font-size:10px;font-variant-numeric:tabular-nums}
#ruler span{position:absolute;transform:translateX(-50%)}
#ruler span:first-child{transform:none} #ruler span:last-child{transform:translateX(-100%)}
#tl{position:relative;height:74px;background:#171b2e;border:1px solid #262c4a;
 border-radius:8px;overflow:hidden}
.seg{position:absolute;top:11px;height:52px;border-radius:7px;cursor:grab;user-select:none;
 background:#2c3a63;border:1px solid #43548c;display:flex;align-items:center;
 justify-content:center;font-size:12px;color:#dbe4ff;overflow:hidden;white-space:nowrap}
.seg.sel{border-color:#f07d4a;box-shadow:0 0 0 1px #f07d4a inset}
.seg .edge{position:absolute;top:0;width:11px;height:100%;cursor:ew-resize;background:#e07a45}
.seg .l{left:0}.seg .r{right:0}
#playhead{position:absolute;top:0;width:2px;height:100%;background:#f07d4a;pointer-events:none;z-index:2}
#playhead:before{content:"";position:absolute;top:0;left:-5px;
 border:6px solid transparent;border-top:8px solid #f07d4a}
#chips{margin-top:10px;display:flex;flex-wrap:wrap;gap:6px}
.chip{background:#1a1e33;border:1px solid #2c3252;padding:3px 10px;border-radius:999px;
 cursor:pointer;font-size:12px;color:#c4cfee}
.chip.sel{background:#2f7de1;border-color:#2f7de1;color:#fff}
.prophead{display:flex;align-items:center;gap:8px;background:#1a1e33;border:1px solid #2c3252;
 border-radius:8px;padding:8px 10px}
.prophead .no{background:#2f7de1;color:#fff;border-radius:4px;padding:0 7px;font-weight:600}
.kv{color:#8b93ad;font-size:12px;margin:12px 0 0}.kv b{color:#fff;font-size:14px;
 font-variant-numeric:tabular-nums}.kv code{color:#5f6785;font-size:11px}
.score{display:flex;gap:6px;margin-top:4px}.score button{flex:1;padding:5px 0}
.score button.on{background:#2f7de1;border-color:#2f7de1;color:#fff}
#boxinfo{background:#0f1220;border:1px solid #23273c;border-radius:6px;padding:7px 10px;color:#c4cfee}
.hint{color:#6b7392;font-size:12px}
@media(max-width:900px){#main{flex-direction:column}#right{width:auto;border-left:0;
 border-top:1px solid #23273c}}
</style>
<div id="top"><b>Sports 标注台</b><span id="title"></span><span style="flex:1"></span>
<button id="imp">导入 segments.csv</button><input type="file" id="impf" accept=".csv" hidden>
<button class="primary" id="expCsv">导出 segments.csv</button>
<button id="expJson">导出 annotations.json</button></div>
<div id="main"><div id="left">
<div id="stage"><video id="v" controls></video><div id="boxes"></div></div>
<div class="bar">
<button id="play">▶ 播放</button><button id="stepB" title="后退一帧 (1/30s)">‹ 一帧</button>
<button id="stepF" title="前进一帧 (1/30s)">一帧 ›</button>
<span>当前帧 <b id="cur">0.00</b>s / 总时长 <b id="dur">-</b>s · 片段数 <b id="cnt">0</b></span>
<span class="sp"></span>
<label>播放速度 <select id="speed"><option>0.5</option><option>0.75</option>
<option selected>1</option><option>1.25</option><option>1.5</option><option>2</option></select>×</label>
<button id="loop">循环当前片段</button>
<button id="draw">画框模式</button></div>
<div class="tlwrap">
<div class="tlhead"><span class="t">时间轴编辑器 | 拖拽移动 | 边缘缩放 | ALT+点击设置开始/结束 | 点击定位</span>
<span class="sp"></span>
<button class="danger" id="clear">清空片段</button>
<span class="hint">片段时长 <input id="seglen" type="number" value="3" style="width:48px"> 秒</span>
<button class="pink" id="addHere">+ 在此帧添加片段</button>
<button class="cyan" id="addAll">+ 添加整段</button></div>
<div id="ruler"></div><div id="tl"><div id="playhead"></div></div>
<div id="chips"></div></div>
</div><div id="right">
<h3>片段属性</h3><div id="props">未选中片段</div>
<h3>帧标注</h3>
<div>框类型 <select id="boxtype">
<option value="person">person 人</option><option value="team_logo">team_logo 队徽</option>
<option value="event_logo">event_logo 赛事logo</option><option value="jersey">jersey 球衣</option>
<option value="equipment">equipment 器材</option><option value="trophy">trophy 奖杯</option>
<option value="scoreboard">scoreboard 比分牌</option></select></div>
<p class="hint">点上方「画框模式」后，暂停视频在画面上拖拽画框，框归到当前选中片段；点框删除。关掉画框模式即可正常用播放器控件。</p>
<div id="boxinfo"></div>
</div></div>
<script>
const CFG = __CFG__, SCENES = __SCENES__;
let segs = CFG.segments || [], sel = (CFG.selected ?? -1), loopOn = false;
const DUR = () => v.duration || CFG.duration_sec || 1;
const v = document.getElementById('v'), tl = document.getElementById('tl');
document.getElementById('title').textContent = CFG.source_id + ' ' + (CFG.title||'');
if (CFG.stream.includes('.m3u8') && window.Hls && Hls.isSupported()) {
  const h = new Hls(); h.loadSource(CFG.stream); h.attachMedia(v);
} else v.src = CFG.stream;
const fmt = s => s.toFixed(2) + 's';
function render() {
  document.getElementById('cnt').textContent = segs.length;
  tl.querySelectorAll('.seg').forEach(e => e.remove());
  const D = DUR();
  segs.forEach((s, i) => {
    const d = document.createElement('div');
    d.className = 'seg' + (i === sel ? ' sel' : '');
    d.style.left = (s.start_ms/10/D) + '%'; d.style.width = ((s.end_ms-s.start_ms)/10/D) + '%';
    d.innerHTML = `<div class="edge l"></div>✂ ${((s.end_ms-s.start_ms)/1000).toFixed(1)}s ${s.scene_code}<div class="edge r"></div>`;
    d.onmousedown = e => dragSeg(e, i, e.target.classList.contains('l') ? 'l' :
                                   e.target.classList.contains('r') ? 'r' : 'move');
    tl.appendChild(d);
  });
  document.getElementById('chips').innerHTML = segs.map((s,i) =>
    `<span class="chip ${i===sel?'sel':''}" data-i="${i}">片段${i+1}: ${(s.start_ms/1000).toFixed(1)}s → ${(s.end_ms/1000).toFixed(1)}s ${s.scene_code} ✕</span>`).join('');
  document.querySelectorAll('.chip').forEach(c => c.onclick = e => {
    const i = +c.dataset.i;
    if (e.offsetX > c.offsetWidth - 22) { segs.splice(i,1); sel = -1; }
    else { sel = i; v.currentTime = segs[i].start_ms/1000; }
    render();
  });
  renderProps(); renderBoxes();
}
function renderProps() {
  const p = document.getElementById('props');
  if (sel < 0 || !segs[sel]) { p.textContent = '未选中片段'; return; }
  const s = segs[sel];
  p.innerHTML = `<div class="prophead"><span class="no">#${sel+1}</span>
    <span>${fmt(s.start_ms/1000)} → ${fmt(s.end_ms/1000)}</span><span style="flex:1"></span>
    <button class="danger" id="del">删除</button></div>
    <p class="kv">起始时间 <code>start_time</code><br><b>${fmt(s.start_ms/1000)}</b> · ▶ ${fmt(v.currentTime)}</p>
    <p class="kv">结束时间 <code>end_time</code><br><b>${fmt(s.end_ms/1000)}</b></p>
    <p class="kv">场景码 <code>scene_code</code><br><select id="scene">${SCENES.map(([c,n]) =>
      `<option ${c===s.scene_code?'selected':''} value="${c}">${c} ${n}</option>`).join('')}</select></p>`;
  p.querySelector('#del').onclick = () => { segs.splice(sel,1); sel = -1; render(); };
  p.querySelector('#scene').onchange = e => { s.scene_code = e.target.value; render(); };
}
function dragSeg(e, i, mode) {
  e.preventDefault(); sel = i;
  const D = DUR(), x0 = e.clientX, s0 = {...segs[i]}, W = tl.offsetWidth;
  const mv = ev => {
    const dms = (ev.clientX - x0) / W * D * 1000, s = segs[i];
    if (mode === 'move') { const len = s0.end_ms - s0.start_ms;
      s.start_ms = Math.max(0, Math.min(D*1000-len, s0.start_ms + dms)); s.end_ms = s.start_ms + len; }
    if (mode === 'l') s.start_ms = Math.max(0, Math.min(s.end_ms-100, s0.start_ms + dms));
    if (mode === 'r') s.end_ms = Math.min(D*1000, Math.max(s.start_ms+100, s0.end_ms + dms));
    s.start_ms = Math.round(s.start_ms); s.end_ms = Math.round(s.end_ms); render();
  };
  const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
  addEventListener('mousemove', mv); addEventListener('mouseup', up); render();
}
tl.onclick = e => {
  if (e.target !== tl && e.target.id !== 'playhead') return;
  const t = (e.offsetX / tl.offsetWidth) * DUR();
  if (e.altKey && sel >= 0) {  // ALT+点击：左半设开始、右半设结束（按与片段中点距离）
    const s = segs[sel], mid = (s.start_ms + s.end_ms) / 2000;
    if (t < mid) s.start_ms = Math.round(t*1000); else s.end_ms = Math.round(t*1000);
    render();
  } else v.currentTime = t;
};
document.getElementById('addHere').onclick = () => {
  const len = (+document.getElementById('seglen').value || 3) * 1000;
  const start = Math.round(v.currentTime*1000);
  segs.push({start_ms:start, end_ms:Math.min(Math.round(DUR()*1000), start+len),
             scene_code:'S02', boxes:[]});
  segs.sort((a,b)=>a.start_ms-b.start_ms); sel = segs.findIndex(s=>s.start_ms===start); render();
};
document.getElementById('addAll').onclick = () => {
  segs.push({start_ms:0, end_ms:Math.round(DUR()*1000), scene_code:'S02', boxes:[]});
  sel = segs.length-1; render();
};
document.getElementById('clear').onclick = () => { if (confirm('清空全部片段？')) { segs=[]; sel=-1; render(); } };
// 帧画框
const boxesEl = document.getElementById('boxes');
function renderBoxes() {
  boxesEl.innerHTML = '';
  const s = segs[sel]; if (!s) return;
  (s.boxes || []).forEach((b, i) => {
    const d = document.createElement('div');
    d.className = 'box' + (b.type !== 'person' ? ' main' : '');
    d.style.cssText = `left:${b.x1*100}%;top:${b.y1*100}%;width:${(b.x2-b.x1)*100}%;height:${(b.y2-b.y1)*100}%`;
    d.innerHTML = `<span>${b.type} @${fmt(b.t_ms/1000)}</span>`;
    d.onclick = e => { e.stopPropagation(); s.boxes.splice(i,1); render(); };
    boxesEl.appendChild(d);
  });
  const cnt = {}; (s.boxes||[]).forEach(b=>cnt[b.type]=(cnt[b.type]||0)+1);
  document.getElementById('boxinfo').textContent = '本段框：' + (Object.entries(cnt).map(([k,n])=>k+'×'+n).join(' · ') || '无');
}
boxesEl.onmousedown = e => {
  if (sel < 0) { alert('先选中一个片段再画框'); return; }
  const r = boxesEl.getBoundingClientRect();
  const x0 = (e.clientX-r.left)/r.width, y0 = (e.clientY-r.top)/r.height;
  const d = document.createElement('div'); d.className = 'box'; boxesEl.appendChild(d);
  const mv = ev => {
    const x1 = (ev.clientX-r.left)/r.width, y1 = (ev.clientY-r.top)/r.height;
    d.style.cssText = `left:${Math.min(x0,x1)*100}%;top:${Math.min(y0,y1)*100}%;
      width:${Math.abs(x1-x0)*100}%;height:${Math.abs(y1-y0)*100}%`;
    d._b = {x1:Math.min(x0,x1), y1:Math.min(y0,y1), x2:Math.max(x0,x1), y2:Math.max(y0,y1)};
  };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up);
    if (d._b && d._b.x2-d._b.x1 > 0.01) {
      const s = segs[sel]; s.boxes = s.boxes || [];
      s.boxes.push({...d._b, type:document.getElementById('boxtype').value,
                    t_ms:Math.round(v.currentTime*1000)});
    }
    render();
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up);
};
v.ontimeupdate = () => {
  document.getElementById('cur').textContent = v.currentTime.toFixed(2);
  document.getElementById('playhead').style.left = (v.currentTime/DUR()*100) + '%';
  if (loopOn && sel >= 0 && segs[sel] && v.currentTime*1000 >= segs[sel].end_ms) {
    v.currentTime = segs[sel].start_ms/1000; v.play(); }
};
function drawRuler() {
  document.getElementById('dur').textContent = DUR().toFixed(2);
  const r = document.getElementById('ruler'); r.innerHTML = '';
  for (let i = 0; i <= 10; i++) { const sp = document.createElement('span');
    sp.style.left = (i*10) + '%'; sp.textContent = (DUR()*i/10).toFixed(1) + 's'; r.appendChild(sp); }
}
v.onloadedmetadata = () => { drawRuler(); render(); };
const playBtn = document.getElementById('play');
playBtn.onclick = () => v.paused ? v.play() : v.pause();
v.onplay = () => playBtn.textContent = '⏸ 暂停';
v.onpause = () => playBtn.textContent = '▶ 播放';
document.getElementById('stepB').onclick = () => { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1/30); };
document.getElementById('stepF').onclick = () => { v.pause(); v.currentTime = Math.min(DUR(), v.currentTime + 1/30); };
document.getElementById('speed').onchange = e => v.playbackRate = +e.target.value;
document.getElementById('loop').onclick = e => { loopOn = !loopOn;
  e.target.classList.toggle('on', loopOn);
  if (loopOn && sel >= 0 && segs[sel]) { v.currentTime = segs[sel].start_ms/1000; v.play(); } };
document.getElementById('draw').onclick = e => {
  const on = boxesEl.classList.toggle('draw'); e.target.classList.toggle('on', on); };
async function post(path, body) {
  const r = await fetch(path, {method:'POST', headers:{'Content-Type':'application/json'},
                               body:JSON.stringify(body)});
  return r.json();
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type:'text/plain;charset=utf-8'}));
  a.download = name; a.click();
}
document.getElementById('expCsv').onclick = async () => {
  const r = await post('/api/export', {segments:segs});
  if (r.ok) { download('segments.csv', r.csv);
    alert(`已导出 ${r.count} 段` + (r.issues.length ? '\n⚠ '+r.issues.join('\n⚠ ') : '\n校验通过')); }
  else alert('导出失败：' + r.error);
};
document.getElementById('expJson').onclick = () =>
  download('annotations.json', JSON.stringify({source_id:CFG.source_id, segments:segs}, null, 2));
document.getElementById('imp').onclick = () => document.getElementById('impf').click();
document.getElementById('impf').onchange = async e => {
  const r = await post('/api/import', {text: await e.target.files[0].text()});
  if (r.ok) { segs = r.segments; sel = -1; render(); alert(`已导入本场 ${segs.length} 段`); }
  else alert('导入失败：' + r.error);
};
drawRuler(); render();
</script>"""

def serve(stream, source_id, title="", segments=None, port=8765):
    from migu_segments import parse_segments_csv
    cfg = {"stream": stream, "source_id": source_id, "title": title,
           "segments": segments or []}
    page = PAGE.replace("__CFG__", json.dumps(cfg)).replace("__SCENES__", json.dumps(SCENES))

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def _send(self, body, ctype="application/json"):
            b = body.encode() if isinstance(body, str) else body
            self.send_response(200); self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(b))); self.end_headers()
            self.wfile.write(b)
        def do_GET(self):
            if self.path == "/": self._send(page, "text/html;charset=utf-8")
            else: self.send_response(404); self.end_headers()
        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            try:
                if self.path == "/api/export":
                    segs = data["segments"]
                    if not segs: raise ValueError("暂无片段")
                    self._send(json.dumps({"ok": True, "count": len(segs),
                        "issues": validate_segments(segs),
                        "csv": build_segments_csv(source_id, segs)}))
                elif self.path == "/api/import":
                    parsed = parse_segments_csv(data["text"])
                    self._send(json.dumps({"ok": True,
                        "segments": parsed.get(source_id, [])}))
                else: self.send_response(404); self.end_headers()
            except Exception as e:
                self._send(json.dumps({"ok": False, "error": str(e)}))

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    url = f"http://127.0.0.1:{port}/"
    print(f"标注台已启动 {url}（Ctrl+C 退出）")
    threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try: srv.serve_forever()
    except KeyboardInterrupt: print("\n已退出")
