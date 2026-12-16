// 每 frame：探测正片 video 给 background；顶层 frame 负责悬浮面板；快捷键任意 frame
const MIGU_CONTAINERS = [".app-player", ".migu-player", "#player", ".player-wrap", ".video-player", ".player_container"];
function scoreVideo(v) {
  const r = v.getBoundingClientRect();
  let s = Math.min(r.width * r.height / 10000, 200);
  if (!v.paused && !v.ended) s += 500;
  if (v.duration > 600) s += 300; else if (v.duration > 60) s += 100;
  if (v.muted && v.loop) s -= 400; // 预览小窗
  for (const sel of MIGU_CONTAINERS) if (v.closest(sel)) { s += 300; break; }
  return s;
}
function bestVideo() {
  const vids = [...document.querySelectorAll("video")].filter((v) => v.duration > 0);
  vids.sort((a, b) => scoreVideo(b) - scoreVideo(a));
  return vids[0] || null;
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "PROBE_TIME") {
    const v = bestVideo();
    sendResponse(v ? { ok: true, score: scoreVideo(v), current_ms: Math.round(v.currentTime * 1000),
      duration_ms: Math.round(v.duration * 1000), paused: v.paused } : { ok: false });
  }
  if (msg.type === "TOGGLE_PANEL" && window === window.top) { togglePanel(); sendResponse({ ok: true }); }
  return true;
});
document.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey) return;
  const k = e.key.toLowerCase();
  if (k === "i") { e.preventDefault(); chrome.runtime.sendMessage({ type: "MARK_START" }); }
  else if (k === "o") { e.preventDefault(); chrome.runtime.sendMessage({ type: "MARK_END" }); }
  else if (/^[0-9]$/.test(k)) {
    e.preventDefault();
    const idx = k === "0" ? 9 : +k - 1;
    chrome.runtime.sendMessage({ type: "SET_SCENE", scene_code: SCENES[idx][0] });
  }
}, true);

// ---- 悬浮面板（仅顶层）----
let panel = null, pollTimer = null;
function togglePanel() { panel ? closePanel() : openPanel(); }
function closePanel() { panel?.remove(); panel = null; clearInterval(pollTimer); }
function openPanel() {
  panel = document.createElement("div");
  panel.style.cssText = "position:fixed;right:12px;top:12px;z-index:2147483647;background:rgba(20,20,24,.94);color:#eee;" +
    "font:13px/1.5 system-ui,sans-serif;padding:10px 12px;border-radius:10px;width:300px;box-shadow:0 4px 24px rgba(0,0,0,.5)";
  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between"><b>Sports 切段 V3.0</b><span id="ss-close" style="cursor:pointer">✕</span></div>
    <div id="ss-src" style="color:#9cf;word-break:break-all"></div>
    <div id="ss-time" style="font-size:20px;font-variant-numeric:tabular-nums">--:--:--.---</div>
    <div id="ss-pending" style="color:#fc9;min-height:18px"></div>
    <div id="ss-scenes" style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0"></div>
    <div style="display:flex;gap:6px">
      <button id="ss-start" style="flex:1">标记开始 Alt+I</button>
      <button id="ss-end" style="flex:1">标记结束 Alt+O</button>
    </div>
    <div id="ss-msg" style="color:#8f8;min-height:18px;margin-top:4px"></div>
    <div id="ss-list" style="max-height:160px;overflow:auto;font-size:12px;color:#ccc"></div>
    <button id="ss-export" style="width:100%;margin-top:6px">导出 segments.csv</button>`;
  document.body.appendChild(panel);
  const $ = (id) => panel.querySelector(id);
  $("#ss-close").onclick = closePanel;
  const scenesBox = $("#ss-scenes");
  SCENES.forEach(([code, name], i) => {
    const b = document.createElement("button");
    b.textContent = `${code} ${name}`; b.dataset.code = code; b.title = `Alt+${(i + 1) % 10}`;
    b.style.cssText = "padding:2px 6px;font-size:12px";
    b.onclick = () => chrome.runtime.sendMessage({ type: "SET_SCENE", scene_code: code }, refresh);
    scenesBox.appendChild(b);
  });
  $("#ss-start").onclick = () => chrome.runtime.sendMessage({ type: "MARK_START" }, refresh);
  $("#ss-end").onclick = () => chrome.runtime.sendMessage({ type: "MARK_END" }, refresh);
  $("#ss-export").onclick = () => chrome.runtime.sendMessage({ type: "EXPORT_SEGMENTS" }, (r) => {
    if (r?.ok) downloadCsvText(r.filename, r.csv);
    $("#ss-msg").textContent = r?.ok ? `已导出 ${r.count} 段` + (r.closedPending ? "（含自动收尾段）" : "") + (r.warning ? "；⚠ " + r.warning : "") +
      (r.issues?.length ? "；⚠ " + r.issues.join("；") : "；校验通过")
                                     : "导出失败：" + (r?.error || "未知");
  });
  refresh();
  pollTimer = setInterval(refresh, 500);
}
function refresh() {
  if (!panel) return;
  chrome.runtime.sendMessage({ type: "GET_STATE" }, (st) => {
    if (!st || !panel) return;
    const $ = (id) => panel.querySelector(id);
    $("#ss-src").textContent = st.source_id || "（未识别 source_id，在弹窗里填）";
    $("#ss-time").textContent = fmtMs(st.current_ms) + (st.paused ? " ⏸" : "");
    $("#ss-pending").textContent = st.pending_start_ms != null
      ? `${st.pending_explicit ? "进行中" : "连续段待结束"}：${st.scene_code} 自 ${fmtMs(st.pending_start_ms)}`
      : `当前场景 ${st.scene_code}，未开始`;
    panel.querySelectorAll("#ss-scenes button").forEach((b) =>
      b.style.background = b.dataset.code === st.scene_code ? "#2a6" : "");
    const segs = st.segments || [];
    $("#ss-list").innerHTML = segs.slice(-8).map((s, i) =>
      `#${segs.length - Math.min(8, segs.length) + i + 1} ${s.scene_code} ${fmtMs(s.start_ms)}→${fmtMs(s.end_ms)}`).join("<br>") +
      (segs.length ? `<br>共 ${segs.length} 段` : "暂无段");
    if (st.last_error) $("#ss-msg").textContent = "⚠ " + st.last_error;
  });
}
