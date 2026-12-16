const V3 = window.V3;
const TEXT_FIELDS = [
  ["season_code", "season_code（如 2526）"], ["round_no", "round_no（整数，不补零）"],
  ["match_date", "match_date（2026-01-26）"], ["home_code", "home_code（个人项目填 —）"],
  ["away_code", "away_code（个人项目填 —）"], ["match_seq", "match_seq（默认 1）"],
  ["player_a", "player_a（个人项目）"], ["player_b", "player_b（个人项目）"],
  ["source_id", "source_id（如 src_migu_5107004618）"]
];
const form = document.getElementById("form");
function addSelect(key, label, options) {
  const lab = document.createElement("label");
  lab.textContent = label;
  const sel = document.createElement("select");
  sel.id = "f_" + key;
  for (const o of options) { const op = document.createElement("option"); op.value = o; op.textContent = o; sel.appendChild(op); }
  sel.addEventListener("change", saveMeta);
  lab.appendChild(sel); form.appendChild(lab);
}
function addText(key, label) {
  const lab = document.createElement("label");
  lab.textContent = label;
  const inp = document.createElement("input");
  inp.id = "f_" + key;
  inp.addEventListener("change", saveMeta);
  lab.appendChild(inp); form.appendChild(lab);
}
addSelect("league_code", "league_code", [""].concat(V3.LEAGUES));
addSelect("stage_code", "stage_code", V3.STAGES);
for (const [k, l] of TEXT_FIELDS) addText(k, l);

async function loadAll() {
  const { meta = {}, rowsByMatch = {} } = await chrome.storage.local.get(["meta", "rowsByMatch"]);
  for (const k of V3.META_KEYS) { const el = document.getElementById("f_" + k); if (el) el.value = meta[k] || (k === "match_seq" ? "1" : ""); }
  const key = meta.league_code ? V3.matchKey(meta) : "";
  const n = key ? (rowsByMatch[key] || []).length : 0;
  document.getElementById("count").textContent = key ? `本场（${key}）已标注 ${n} 行` : "尚未设置比赛";
  renderResume(rowsByMatch);
}
function renderResume(rowsByMatch) {
  const selEl = document.getElementById("resumeMatch");
  if (!selEl) return;
  const cur = selEl.value;
  selEl.innerHTML = "";
  const keys = Object.keys(rowsByMatch || {}).filter(k => (rowsByMatch[k] || []).length).sort();
  if (!keys.length) {
    const op = document.createElement("option");
    op.value = ""; op.textContent = "（暂无记录，先标注或导入 CSV）";
    selEl.appendChild(op);
    return;
  }
  for (const k of keys) {
    const op = document.createElement("option");
    op.value = k;
    op.textContent = `${k}（${rowsByMatch[k].length} 行）`;
    selEl.appendChild(op);
  }
  if (keys.includes(cur)) selEl.value = cur;
}
async function saveMeta() {
  const meta = {};
  for (const k of V3.META_KEYS) { const el = document.getElementById("f_" + k); if (el) meta[k] = el.value.trim(); }
  meta.match_seq = meta.match_seq || "1";
  // pool/split 不在表单里，保留已导入值
  const { meta: old = {} } = await chrome.storage.local.get(["meta"]);
  meta.pool = old.pool || "train"; meta.split = old.split || "S0";
  await chrome.storage.local.set({ meta });
  loadAll();
}
// 抓取平台切换（v1.9.0）：auto=按域名识别；tencent/migu=强制按该平台播放器结构选正片
const PF_BTNS = { auto: "pfAuto", tencent: "pfTencent", migu: "pfMigu" };
async function renderPlatform() {
  const { capturePlatform = "auto" } = await chrome.storage.local.get(["capturePlatform"]);
  for (const [val, id] of Object.entries(PF_BTNS)) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("pf-active", val === capturePlatform);
  }
}
for (const [val, id] of Object.entries(PF_BTNS)) {
  const el = document.getElementById(id);
  if (el) el.addEventListener("click", async () => {
    await chrome.storage.local.set({ capturePlatform: val });
    renderPlatform();
    setStatus(val === "auto" ? "抓取平台：自动（按页面域名识别）" : `抓取平台：${val === "tencent" ? "腾讯视频" : "咪咕视频"}（强制按该平台播放器选正片）`);
  });
}
renderPlatform();
function setStatus(t, ok = true) {
  const s = document.getElementById("status");
  s.textContent = t; s.style.color = ok ? "#27ae60" : "#c0392b";
}
document.getElementById("import").addEventListener("click", async () => {
  const raw = document.getElementById("paste").value;
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(l => !l.startsWith("league_code"));
  if (!lines.length) { setStatus("先粘贴一行 matches.csv（CSV 原文或从 Excel 整行复制都可以）", false); return; }
  let best = null;
  for (const l of lines) { const c = V3.splitDelimited(l); if (!best || c.length > best.length) best = c; }
  if (!best || best.length < 10) { setStatus(`只解析到 ${best ? best.length : 0} 个字段，不像 matches 行`, false); return; }
  const meta = {};
  V3.MATCH_HEADER.forEach((h, i) => { if (V3.META_KEYS.includes(h)) meta[h] = best[i] || ""; });
  meta.match_date = V3.normalizeDate(meta.match_date);
  meta.match_seq = meta.match_seq || "1";
  meta.pool = best[14] || "train"; meta.split = best[15] || "S0";
  await chrome.storage.local.set({ meta });
  await loadAll();
  setStatus(`已导入 ${V3.matchKey(meta)}（${best.length} 个字段），可以开始截图`);
});
document.getElementById("capture").addEventListener("click", async () => {
  await saveMeta();
  const res = await chrome.runtime.sendMessage({ type: "POPUP_CAPTURE" });
  if (res && res.ok) setStatus(`已截帧 ${res.frame_id}，标注页已打开${res.isBlack ? "；⚠️ 画面全黑，疑似 DRM 保护流" : ""}`);
  else setStatus((res && res.error) || "截图失败", false);
});
document.getElementById("export").addEventListener("click", async () => {
  await saveMeta();
  const res = await chrome.runtime.sendMessage({ type: "EXPORT_CSV" });
  if (res && res.ok) setStatus(`已导出 CSV（${res.count} 行）`);
  else setStatus((res && res.error) || "导出失败", false);
});
document.getElementById("importRows").addEventListener("click", () => document.getElementById("importFiles").click());
document.getElementById("importFiles").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length) return;
  const { rowsByMatch = {}, sessions = {} } = await chrome.storage.local.get(["rowsByMatch", "sessions"]);
  let added = 0, replaced = 0, skipped = 0;
  const keys = new Set(), badFiles = [];
  for (const f of files) {
    let grid = null;
    try { grid = V3.parseCsv(await f.text()); } catch (err) { /* 解析失败按坏文件处理 */ }
    if (!grid || !grid.length) { badFiles.push(f.name); continue; }
    const header = grid[0].map(h => String(h).trim());
    const idx = {};
    V3.IMG_HEADER.forEach(h => { idx[h] = header.indexOf(h); });
    if (idx.image_id < 0 || idx.file_name < 0) { badFiles.push(f.name); continue; }
    for (let i = 1; i < grid.length; i++) {
      const cells = grid[i];
      const row = {};
      for (const h of V3.IMG_HEADER) row[h] = idx[h] >= 0 && cells[idx[h]] != null ? String(cells[idx[h]]) : "";
      if (!row.image_id || !row.file_name) { skipped++; continue; }
      const key = V3.rowMatchKey(row);
      row._matchKey = key;
      keys.add(key);
      const arr = rowsByMatch[key] || (rowsByMatch[key] = []);
      const at = arr.findIndex(r => r.image_id === row.image_id);
      if (at >= 0) { arr[at] = row; replaced++; } else { arr.push(row); added++; }
    }
  }
  for (const k of keys) rowsByMatch[k].sort((a, b) => (a.file_name < b.file_name ? -1 : a.file_name > b.file_name ? 1 : a.image_id < b.image_id ? -1 : 1));
  for (const k of keys) { // 导入的帧登记进多帧会话，标注页可逐帧切换再标注
    const s = sessions[k] || { frames: [] };
    for (const r of rowsByMatch[k]) if (!s.frames.includes(r.file_name)) s.frames.push(r.file_name);
    sessions[k] = s;
  }
  await chrome.storage.local.set({ rowsByMatch, sessions });
  let msg = `导入完成：新增 ${added} 行、覆盖 ${replaced} 行${skipped ? `、跳过 ${skipped} 行（缺 image_id/file_name）` : ""}，涉及 ${keys.size} 场比赛`;
  if (badFiles.length) msg += `；无法识别的文件：${badFiles.join("、")}`;
  msg += "。下方打开多帧标注即可逐帧再标注（无图的帧在标注页选图补上）";
  setStatus(msg, badFiles.length === 0);
  loadAll();
});
document.getElementById("resumeSetMeta").addEventListener("click", async () => {
  const key = document.getElementById("resumeMatch").value;
  if (!key) { setStatus("暂无可用的比赛记录", false); return; }
  const { rowsByMatch = {}, meta: old = {} } = await chrome.storage.local.get(["rowsByMatch", "meta"]);
  const rows = rowsByMatch[key] || [];
  if (!rows.length) { setStatus("该比赛没有记录", false); return; }
  await chrome.storage.local.set({ meta: V3.metaFromRow(rows[0], old) });
  await loadAll();
  setStatus(`已把 ${key} 设为当前比赛，可以打开视频页继续截新帧（source_id 等按记录里的值还原）`);
});
function readFileDataUrl(f) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
}
function readImageDims(dataUrl, fallback) {
  return new Promise(res => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => res(fallback);
    im.src = dataUrl;
  });
}
// 打开某场比赛的多帧标注会话：key=比赛键，current=定位到的帧（可空），withImages=已选好的图片 Map
async function openSession(key, current, withImages) {
  const store = await chrome.storage.local.get(["rowsByMatch", "meta", "sessions", "frameImages", "frameMeta", "savedFrames"]);
  const rowsByMatch = store.rowsByMatch || {};
  const rows = rowsByMatch[key] || [];
  const sessions = store.sessions || {};
  const s = sessions[key] || { frames: [] };
  for (const r of rows) if (!s.frames.includes(r.file_name)) s.frames.push(r.file_name);
  if (withImages) {
    const fi = store.frameImages || {}, fm = store.frameMeta || {}, sf = store.savedFrames || {};
    for (const [name, item] of withImages) {
      fi[name] = item.dataUrl;
      fm[name] = { timestamp_ms: item.timestamp_ms, width: item.width, height: item.height, pageTitle: "（多帧标注：导入图）" };
      sf[name] = true; // 图已在本地，保存时不重复下载
      if (!s.frames.includes(name)) s.frames.push(name);
    }
    await chrome.storage.local.set({ frameImages: fi, frameMeta: fm, savedFrames: sf });
  }
  sessions[key] = s;
  const cur = current && s.frames.includes(current) ? current : (s.frames[0] || "");
  await chrome.storage.local.set({
    sessions,
    meta: rows.length ? V3.metaFromRow(rows[0], store.meta || {}) : (store.meta || {}),
    activeSession: { key, current: cur }
  });
  await chrome.tabs.create({ url: chrome.runtime.getURL("annotator.html") });
  return s.frames.length;
}
document.getElementById("resumeOpen").addEventListener("click", async () => {
  const key = document.getElementById("resumeMatch").value;
  if (!key) { setStatus("暂无可用的比赛记录", false); return; }
  const n = await openSession(key, null, null);
  setStatus(`已打开 ${key} 的多帧标注（共 ${n} 帧）：在标注页用帧条切换逐帧再标注，无图的帧点「选择这帧的 JPG」补图`);
});
document.getElementById("resumeBtn").addEventListener("click", () => document.getElementById("resumeImage").click());
document.getElementById("resumeImage").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length) return;
  const { rowsByMatch = {} } = await chrome.storage.local.get(["rowsByMatch"]);
  const withImages = new Map();
  const unmatched = [];
  let firstKey = null, firstFile = null;
  for (const f of files) {
    const hit = V3.findFrameRows(rowsByMatch, f.name);
    if (!hit) { unmatched.push(f.name); continue; }
    const row0 = hit.rows[0];
    const dataUrl = await readFileDataUrl(f);
    const dims = await readImageDims(dataUrl, { w: Number(row0.width) || 0, h: Number(row0.height) || 0 });
    withImages.set(f.name, { dataUrl, width: dims.w, height: dims.h, timestamp_ms: Number(row0.timestamp_ms) || 0 });
    if (!firstKey) { firstKey = hit.key; firstFile = f.name; }
  }
  if (!firstKey) { setStatus(`选的图在已有记录里都找不到对应行：${unmatched.join("、")}。请先导入这些图所在比赛的 images CSV`, false); return; }
  const n = await openSession(firstKey, firstFile, withImages);
  setStatus(`已打开 ${firstKey} 的多帧标注（共 ${n} 帧，本次带图 ${withImages.size} 帧）在标注页用帧条或 , / . 切换逐帧标注${unmatched.length ? "；未匹配：" + unmatched.join("、") : ""}`);
});
document.getElementById("clear").addEventListener("click", async () => {
  await saveMeta();
  await chrome.runtime.sendMessage({ type: "CLEAR_MATCH" });
  setStatus("本场标注记录已清空（已下载的图片不受影响）");
  loadAll();
});
loadAll();
