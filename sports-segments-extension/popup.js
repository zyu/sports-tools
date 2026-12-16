const $ = (id) => document.querySelector(id);
$("#ver").textContent = "v" + chrome.runtime.getManifest().version;
SCENES.forEach(([code, name]) => {
  const b = document.createElement("button");
  b.textContent = `${code} ${name}`; b.dataset.code = code;
  b.onclick = () => chrome.runtime.sendMessage({ type: "SET_SCENE", scene_code: code }, refresh);
  $("#scenes").appendChild(b);
});
function refresh() {
  chrome.runtime.sendMessage({ type: "GET_STATE" }, (st) => {
    if (!st) return;
    if (document.activeElement !== $("#sid")) $("#sid").value = st.source_id || "";
    $("#time").textContent = fmtMs(st.current_ms) + (st.paused ? " ⏸" : "");
    $("#pending").textContent = st.pending_start_ms != null
      ? `${st.pending_explicit ? "进行中" : "连续段待结束"} ${st.scene_code} 自 ${fmtMs(st.pending_start_ms)}`
      : `当前场景 ${st.scene_code}`;
    document.querySelectorAll("#scenes button").forEach((b) => b.classList.toggle("on", b.dataset.code === st.scene_code));
    const segs = st.segments || [];
    $("#list").innerHTML = segs.map((s, i) =>
      `<div>#${i + 1} ${s.scene_code} ${fmtMs(s.start_ms)}→${fmtMs(s.end_ms)} <a href="#" data-del="${i}">删</a></div>`).join("") ||
      "暂无段";
    document.querySelectorAll("[data-del]").forEach((a) => a.onclick = (e) => {
      e.preventDefault();
      chrome.runtime.sendMessage({ type: "DELETE_SEG", index: +a.dataset.del }, refresh);
    });
    if (st.last_error) $("#msg").textContent = "⚠ " + st.last_error;
  });
}
$("#saveSid").onclick = () => chrome.runtime.sendMessage({ type: "SET_SOURCE", source_id: $("#sid").value }, refresh);
$("#start").onclick = () => chrome.runtime.sendMessage({ type: "MARK_START" }, refresh);
$("#end").onclick = () => chrome.runtime.sendMessage({ type: "MARK_END" }, refresh);
$("#panel").onclick = () => chrome.runtime.sendMessage({ type: "TOGGLE_PANEL" });
$("#clear").onclick = () => { if (confirm("清空本场全部段？")) chrome.runtime.sendMessage({ type: "CLEAR_SOURCE" }, refresh); };
$("#export").onclick = () => chrome.runtime.sendMessage({ type: "EXPORT_SEGMENTS" }, (r) => {
  if (r?.ok) downloadCsvText(r.filename, r.csv);
  $("#msg").textContent = r?.ok ? `已导出 ${r.count} 段` + (r.closedPending ? "（含自动收尾的进行中段）" : "") + (r.warning ? "\n⚠ " + r.warning : "") +
    (r.issues.length ? "\n⚠ " + r.issues.join("\n⚠ ") : "\n校验通过")
                               : "导出失败：" + (r?.error || "未知");
});
$("#import").onchange = async (e) => {
  const text = await e.target.files[0].text();
  chrome.runtime.sendMessage({ type: "IMPORT_SEGMENTS", text }, (r) => {
    $("#msg").textContent = r?.ok ? `已导入 ${r.imported} 段（${r.sources.join(", ")}）` : "导入失败：" + r?.error;
    refresh();
  });
};
$("#registry").onclick = () => chrome.runtime.sendMessage({ type: "EXPORT_REGISTRY", form: {
  league_code: $("#league").value, season_code: $("#season").value, stage_code: $("#stage").value,
  round_no: $("#round").value, match_date: $("#date").value, home_code: $("#home").value,
  away_code: $("#away").value, pool: $("#pool").value, split: $("#split").value,
}}, (r) => { if (r?.ok) r.files.forEach((f) => downloadCsvText(f.filename, f.csv));
  $("#msg").textContent = r?.ok ? "已下载 sources.csv + matches.csv" : "失败：" + r?.error; });
refresh(); setInterval(refresh, 700);
