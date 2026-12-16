// V3.0 场景码（规格 §4.1）与 segments.csv 纯逻辑，可在 node 下单测
const SCENES = [
  ["S01","比赛特写"],["S02","比赛中景"],["S03","庆祝/情绪"],["S04","替补席/教练席"],
  ["S05","入场/通道"],["S06","采访/发布会"],["S07","训练/热身"],["S08","场外/生活"],
  ["S09","演播室/主持台"],["S10","执法"],
];
const SEG_HEADER = "source_id,seg_no,start_ms,end_ms,scene_code";
const SOURCES_HEADER = "source_id,platform,platform_asset_no,replay_page_url,platform_url,index_depth,has_full_replay,lineup_on_page,playable_evidence,resolution,source_level,completeness,watermark,use_scope,league_code,season_code,notes";
const MATCHES_HEADER = "league_code,season_code,stage_code,round_no,match_date,home_code,away_code,match_seq,neutral_venue,player_a,player_b,draw_size,court,source_id,pool,split";

function sourceIdFromUrl(url) {
  if (!url) return "";
  let m = url.match(/miguvideo\.com\/p\/detail\/(\d+)/) || url.match(/miguvideo\.com\/.*?[?&](?:id|contentId)=(\d+)/);
  if (m) return "src_migu_" + m[1];
  m = url.match(/v\.qq\.com\/x\/cover\/[^/]+\/([A-Za-z0-9]+)/);
  if (m) return "src_tencent_" + m[1];
  return "";
}
function assetNoFromSourceId(sid) { const m = /^src_migu_(\d+)$/.exec(sid || ""); return m ? m[1] : ""; }

function csvCell(v) {
  v = String(v == null ? "" : v);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
// segments: [{start_ms,end_ms,scene_code}] -> 排序+重编 seg_no 的 CSV 文本（带 BOM）
function buildSegmentsCsv(sourceId, segments) {
  const rows = [...segments].sort((a, b) => a.start_ms - b.start_ms);
  const lines = [SEG_HEADER];
  rows.forEach((s, i) => lines.push([sourceId, i + 1, Math.round(s.start_ms), Math.round(s.end_ms), s.scene_code].map(csvCell).join(",")));
  return "\uFEFF" + lines.join("\n") + "\n";
}
// 校验：返回问题列表（缝隙/重叠/非法），不改数据
function validateSegments(segments) {
  const rows = [...segments].sort((a, b) => a.start_ms - b.start_ms);
  const issues = [];
  rows.forEach((s, i) => {
    if (!(s.end_ms > s.start_ms)) issues.push(`第${i + 1}段 end<=start（${s.start_ms}→${s.end_ms}）`);
    if (!SCENES.some(([c]) => c === s.scene_code)) issues.push(`第${i + 1}段 scene_code 非法：${s.scene_code}`);
    if (i > 0) {
      const prev = rows[i - 1];
      if (s.start_ms > prev.end_ms) issues.push(`第${i}→${i + 1}段有缝隙 ${s.start_ms - prev.end_ms}ms`);
      if (s.start_ms < prev.end_ms) issues.push(`第${i}→${i + 1}段重叠 ${prev.end_ms - s.start_ms}ms`);
    }
  });
  return issues;
}
// 解析已有 segments.csv，返回 {sourceId: [segments]}
function parseSegmentsCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length || lines[0].trim() !== SEG_HEADER) throw new Error("表头不符，应为 " + SEG_HEADER);
  const out = {};
  for (const line of lines.slice(1)) {
    const [sid, , start, end, scene] = line.split(",");
    (out[sid] = out[sid] || []).push({ start_ms: +start, end_ms: +end, scene_code: (scene || "").trim() });
  }
  return out;
}
function buildSourcesRow(f) {
  const asset = assetNoFromSourceId(f.source_id);
  const url = asset ? `https://www.miguvideo.com/p/detail/${asset}` : (f.replay_page_url || "");
  return "\uFEFF" + SOURCES_HEADER + "\n" + [f.source_id, "咪咕", asset, url, url, 2, f.has_full_replay || "是", "否",
    "URL+200+时长", f.resolution || "720p", "L2", f.completeness || "完整场", "无", "仅内研",
    f.league_code || "", f.season_code || "", f.notes || ""].map(csvCell).join(",") + "\n";
}
function buildMatchesRow(f) {
  return "\uFEFF" + MATCHES_HEADER + "\n" + [f.league_code || "", f.season_code || "", f.stage_code || "REG",
    f.round_no || "", f.match_date || "", f.home_code || "", f.away_code || "", f.match_seq || 1, 0,
    "—", "—", "—", "—", f.source_id, f.pool || "train", f.split || "S0"].map(csvCell).join(",") + "\n";
}
function fmtMs(ms) {
  if (ms == null || isNaN(ms)) return "--:--:--.---";
  const s = Math.floor(ms / 1000), p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}.${p(Math.round(ms % 1000), 3)}`;
}
// 导出时进行中段怎么处理（纯逻辑，可单测）：
// explicit=Alt+I 明确开始的段，导出时可自动收尾；continuous=Alt+O 后自动续的下一段，
// 导出时不自动收尾（否则标完一段、视频继续播，导出会多出一段没人标的垃圾段），只提醒。
// pending_explicit 缺失为旧版状态：已有段正好结束在 pending 起点上即判定为 continuous。
function pendingIsExplicit(pending_start_ms, pending_explicit, segments) {
  if (pending_explicit != null) return !!pending_explicit;
  return !(segments || []).some((x) => x.end_ms === pending_start_ms);
}
function planPendingClose({ pending_start_ms, pending_source_id, pending_explicit, sid, segments, current_ms }) {
  if (pending_start_ms == null) return { action: "none" };
  if (pending_source_id && pending_source_id !== sid)
    return { action: "warn_other", warning: `另有一段进行中段属于 ${pending_source_id}，未计入本场导出` };
  if (pendingIsExplicit(pending_start_ms, pending_explicit, segments)) {
    if (current_ms != null && current_ms > pending_start_ms) return { action: "close" };
    return { action: "unclosable", warning: `进行中段自 ${fmtMs(pending_start_ms)} 还没收尾，未计入导出：` +
      (current_ms == null ? "没读到播放时间" : "当前播放时间不晚于开始") + "，播放几秒后 Alt+O 或再导出" };
  }
  if (current_ms != null && current_ms > pending_start_ms + 1000)
    return { action: "warn_continuous", warning: `最后一段连续段自 ${fmtMs(pending_start_ms)} 未按 Alt+O 结束，未计入导出；要算上就 Alt+O 后再导出` };
  return { action: "none" };
}
if (typeof module !== "undefined") module.exports = { SCENES, SEG_HEADER, sourceIdFromUrl, buildSegmentsCsv, validateSegments, parseSegmentsCsv, buildSourcesRow, buildMatchesRow, fmtMs, pendingIsExplicit, planPendingClose };

// 页面/弹窗上下文触发下载（SW 里 data URL 下载不可靠，统一走这里）
function downloadCsvText(filename, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
