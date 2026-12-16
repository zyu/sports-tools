// 兼容补丁：Fabric 5.1 的 _setTextStyles 硬编码给 ctx.textBaseline 赋非法值 "alphabetical"
// （规范值是 "alphabetic"），新版 Chrome 赋值直接抛 TypeError，会中断文字（组标记）渲染。
// 打包内的 fabric.min.js 已把该字符串改掉；这里再加一层运行时拦截，防止库文件被替换后复发。
(function patchTextBaseline() {
  try {
    const proto = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
    if (!proto) return;
    const desc = Object.getOwnPropertyDescriptor(proto, "textBaseline");
    if (!desc || !desc.set || !desc.get) return;
    Object.defineProperty(proto, "textBaseline", {
      configurable: true, enumerable: desc.enumerable,
      get() { return desc.get.call(this); },
      set(v) { desc.set.call(this, v === "alphabetical" ? "alphabetic" : v); }
    });
  } catch (e) { /* 补丁失败不影响其他功能 */ }
})();

const V3 = window.V3;
let META = {}, PENDING = null;
let groups = []; // 当前帧的组：{bbox, face, fields:{11 个判定字段}}
let sel = 0;
let mode = "bbox"; // 当前画框模式：bbox 人框 / face 脸框

// 多帧会话
let SESSION = null; // {key, frames:[{file_name, timestamp_ms, width, height, pageTitle, dataUrl, isBlack}], idx}
let groupsCache = {}; // file_name -> groups（本页内切帧不丢未保存编辑）
let ROWS_BY_KEY = {}, FRAME_COUNTS = {}; // 已保存行缓存（帧条计数用）
let SOURCE_TAB = null;

// Fabric 画布状态
let fc = null, imgObj = null, fitZoom = 1;
let rects = new Map(), tags = new Map();
let drawing = null;
let panning = false, panStart = null, spaceDown = false;
let syncingSel = false;
const COLORS = {
  bbox: { stroke: "#1677ff", fill: "rgba(22,119,255,0.12)" },
  face: { stroke: "#fa8c16", fill: "rgba(250,140,22,0.12)" }
};
// 界面只显示中文，保存/存储仍用英文值（按钮 data-v、hidden select、CSV 都是英文）
const CLASS_LABELS = { person: "人物（人体+人脸）", team_logo: "队徽", event_logo: "赛事标志", jersey: "球衣", equipment: "器材", trophy: "奖杯", scoreboard: "比分牌" };

const $ = id => document.getElementById(id);
const FIELD_IDS = ["object_class", "subject_id", "scene_code", "period", "yaw", "occl", "occl_part", "watermark_overlay", "is_original", "action_primary", "action_secondary"];

function setStatus(t, ok = true) { const s = $("status"); s.textContent = t; s.style.color = ok ? "#27ae60" : "#c0392b"; }
function fillSelect(id, values, labels) {
  const selEl = $(id);
  values.forEach((v, i) => { const op = document.createElement("option"); op.value = v; op.textContent = labels ? labels[i] : v; selEl.appendChild(op); });
}
function initControls() {
  fillSelect("object_class", V3.OBJECT_CLASSES);
  fillSelect("scene_code", V3.SCENES.map(s => s[0]), V3.SCENES.map(s => s[0] + " " + s[1]));
  const per = $("period");
  const empty = document.createElement("option"); empty.value = ""; empty.textContent = "（必选）"; per.appendChild(empty);
  fillSelect("period", V3.PERIODS);
  fillSelect("yaw", V3.YAWS);
  fillSelect("occl_part", V3.OCCL_PARTS);
  fillSelect("watermark_overlay", V3.WATERMARKS);
  fillSelect("is_original", V3.ORIGINALS);
  const ap = $("action_primary");
  for (const [group, items] of V3.ACTIONS) {
    const og = document.createElement("optgroup"); og.label = group;
    for (const [code, label] of items) { const op = document.createElement("option"); op.value = code; op.textContent = code + " " + label; og.appendChild(op); }
    ap.appendChild(og);
  }
  FIELD_IDS.forEach(id => {
    const el = $(id);
    el.addEventListener("input", () => { readForm(); paintRequired(); });
    el.addEventListener("change", () => { readForm(); paintRequired(); });
  });
  buildClassButtons();
}

// ---------- object_class 按钮预选（画布上方调色板 + 弹窗按钮组，共用隐藏 select 同步） ----------
function buildClassButtons() {
  for (const containerId of ["classPalette", "modalClassBtns"]) {
    const box = $(containerId);
    if (!box) continue;
    V3.OBJECT_CLASSES.forEach((v, i) => {
      if (i === 1) { // person 之后加分隔：其余是单框对象工具
        const d = document.createElement("span");
        d.textContent = "其他对象（单框）：";
        d.style.cssText = "color:#888; margin:0 2px 0 10px";
        box.appendChild(d);
      }
      const b = document.createElement("button");
      b.className = "clsBtn";
      b.type = "button";
      b.dataset.v = v;
      b.textContent = CLASS_LABELS[v] || v;
      b.addEventListener("click", () => setObjectClass(v));
      box.appendChild(b);
    });
  }
}
function setObjectClass(v) {
  const g = groups[sel];
  if (!g) return;
  g.fields.object_class = v;
  $("object_class").value = v;
  syncClassUI();
  renderChips();
  saveDraft();
  if (v !== "person") setStatus(`当前组对象类已设为「${CLASS_LABELS[v] || v}」：直接画框即可（非人物不用画脸框）`);
}
function syncClassUI() {
  const cur = (groups[sel] && groups[sel].fields.object_class) || "person";
  if ($("object_class").value !== cur) $("object_class").value = cur;
  document.querySelectorAll(".clsBtn").forEach(b => b.classList.toggle("active", b.dataset.v === cur));
  const isPerson = cur === "person";
  const mf = $("modeFace");
  if (mf) mf.disabled = !isPerson; // 只有人物有脸框；其他对象是单框工具
  if (!isPerson && mode === "face") setMode("bbox");
}

// ---------- 组与表单 ----------
function defaultFields(inherit) {
  return {
    object_class: "person", subject_id: "",
    scene_code: inherit ? inherit.scene_code : "S02",
    period: inherit ? inherit.period : "",
    yaw: "front", occl: "no", occl_part: "none",
    watermark_overlay: inherit ? inherit.watermark_overlay : "none",
    is_original: inherit ? inherit.is_original : "原图",
    action_primary: "AC01", action_secondary: ""
  };
}
function newGroup(selectIt = true) {
  const prev = groups[groups.length - 1];
  const fields = prev ? { ...prev.fields, subject_id: "" } : defaultFields(null);
  groups.push({ bbox: null, face: null, fields });
  if (selectIt) selectGroup(groups.length - 1); else { renderChips(); syncRects(); }
  saveDraft();
}
function readForm() {
  const g = groups[sel];
  if (!g) return;
  for (const id of FIELD_IDS) g.fields[id] = $(id).value;
  saveDraft();
}
function loadForm() {
  const g = groups[sel];
  if (!g) return;
  for (const id of FIELD_IDS) $(id).value = g.fields[id] != null ? g.fields[id] : "";
  $("groupTitle").textContent = `当前组：组 ${sel + 1} / 共 ${groups.length} 组`;
  $("modalTitle").textContent = `组 ${sel + 1} · 属性`;
  const isPerson = g.fields.object_class === "person";
  document.querySelectorAll("[data-person-only]").forEach(lab => { // 非人物组隐藏人物专属字段（subject_id/动作，保存时按规格自动写 —/AC24）
    lab.style.display = isPerson ? "" : "none";
    const sib = lab.nextElementSibling;
    if (sib) sib.style.display = isPerson ? "" : "none";
  });
  syncClassUI();
}
function selectGroup(i) {
  if (i < 0 || i >= groups.length) return;
  sel = i;
  loadForm(); renderChips(); applyStyles(); applyEvented();
  if (fc && imgObj) {
    const act = rects.get(sel + ":" + mode) || rects.get(sel + ":bbox") || rects.get(sel + ":face");
    syncingSel = true;
    if (act) fc.setActiveObject(act); else fc.discardActiveObject();
    syncingSel = false;
    fc.requestRenderAll();
  }
}
function deleteGroup() {
  if (!groups.length) return;
  readForm();
  if (groups[sel].bbox && !confirm(`删除组 ${sel + 1}？它的框和属性会移除（点保存全部对象后才真正生效）`)) return;
  groups.splice(sel, 1);
  if (!groups.length) { groups.push({ bbox: null, face: null, fields: defaultFields(null) }); sel = 0; }
  else sel = Math.min(sel, groups.length - 1);
  loadForm(); renderChips(); syncRects();
  saveDraft();
  setStatus(`已删除一组，当前共 ${groups.length} 组（点保存全部对象后生效）`);
}
function renderChips() {
  const bar = $("groupBar");
  if (!bar) return;
  bar.innerHTML = "";
  groups.forEach((g, i) => {
    const miss = V3.missingRequired(g.fields);
    const bad = !!g.bbox && miss.length > 0;
    const done = !!g.bbox && miss.length === 0;
    const b = document.createElement("button");
    b.className = "chip" + (i === sel ? " active" : "") + (bad ? " bad" : "");
    b.textContent = `组 ${i + 1}` + (g.bbox ? "" : "（未画框）") + (bad ? " ⚠缺必填" : "") + (done ? " ✓" : "");
    b.addEventListener("click", () => { readForm(); selectGroup(i); });
    bar.appendChild(b);
  });
}

// ---------- 草稿（按帧自动保存未保存编辑） ----------
let draftTimer = null;
function curFile() { return SESSION && SESSION.frames[SESSION.idx] ? SESSION.frames[SESSION.idx].file_name : (PENDING && PENDING.file_name); }
function saveDraft() {
  const file = curFile();
  if (!file || !groups.length) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => writeDraft(file, groups), 400);
}
async function writeDraft(file, gs) {
  try {
    const { drafts = {} } = await chrome.storage.local.get(["drafts"]);
    drafts[file] = { groups: JSON.parse(JSON.stringify(gs)), ts: Date.now() };
    const keys = Object.keys(drafts);
    while (keys.length > 5) delete drafts[keys.shift()];
    await chrome.storage.local.set({ drafts });
  } catch (e) { /* 草稿失败不打断标注 */ }
}
async function clearDraft(file) {
  const f = file || curFile();
  if (!f) return;
  const { drafts = {} } = await chrome.storage.local.get(["drafts"]);
  if (drafts[f]) { delete drafts[f]; await chrome.storage.local.set({ drafts }); }
}

// ---------- 属性弹窗与必填红警告 ----------
function paintRequired() {
  const g = groups[sel];
  const miss = V3.missingRequired(g ? g.fields : null);
  for (const id of ["subject_id", "period"]) {
    const bad = miss.includes(id);
    $(id).classList.toggle("invalid", bad);
    const lab = $("lab_" + id);
    if (lab) lab.classList.toggle("labbad", bad);
  }
  const err = $("modalErr");
  if (err) err.textContent = miss.length ? "必填未填：" + miss.map(id => id === "period" ? "period（节次）" : "subject_id（名单编号）").join("、") : "";
  return miss;
}
function openModal(gi) {
  if (typeof gi === "number" && gi !== sel) { readForm(); selectGroup(gi); }
  loadForm();
  paintRequired();
  $("modalMask").style.display = "flex";
}
function closeModal() { $("modalMask").style.display = "none"; }

// ---------- 多帧会话 ----------
async function loadRowsCache() {
  const { rowsByMatch = {} } = await chrome.storage.local.get(["rowsByMatch"]);
  ROWS_BY_KEY = rowsByMatch;
  FRAME_COUNTS = {};
  for (const k of Object.keys(rowsByMatch)) for (const r of rowsByMatch[k]) FRAME_COUNTS[r.file_name] = (FRAME_COUNTS[r.file_name] || 0) + 1;
}
function rowsToGroups(fileName) {
  let rows = (ROWS_BY_KEY[V3.matchKey(META)] || []).filter(r => r.file_name === fileName);
  if (!rows.length) {
    for (const k of Object.keys(ROWS_BY_KEY)) {
      const hit = (ROWS_BY_KEY[k] || []).filter(r => r.file_name === fileName);
      if (hit.length) { rows = hit; break; }
    }
  }
  rows = [...rows].sort((a, b) => (a.image_id < b.image_id ? -1 : 1));
  return rows.map(r => ({
    bbox: { x1: Number(r.bbox_x1), y1: Number(r.bbox_y1), x2: Number(r.bbox_x2), y2: Number(r.bbox_y2) },
    face: r.face_x1 === "—" ? null : { x1: Number(r.face_x1), y1: Number(r.face_y1), x2: Number(r.face_x2), y2: Number(r.face_y2) },
    fields: {
      object_class: r.object_class,
      subject_id: r.subject_id === "—" ? "" : r.subject_id,
      scene_code: r.scene_code, period: r.period, yaw: r.yaw, occl: r.occl, occl_part: r.occl_part,
      watermark_overlay: r.watermark_overlay, is_original: r.is_original,
      action_primary: r.action_primary,
      action_secondary: r.action_secondary === "—" ? "" : r.action_secondary
    }
  }));
}
async function groupsForFrame(fileName) {
  if (groupsCache[fileName]) return groupsCache[fileName];
  const { drafts = {} } = await chrome.storage.local.get(["drafts"]);
  const d = drafts[fileName];
  if (d && Array.isArray(d.groups) && d.groups.length) return d.groups;
  const fromRows = rowsToGroups(fileName);
  if (fromRows.length) return fromRows;
  return [{ bbox: null, face: null, fields: defaultFields(null) }];
}
async function buildSession(initialPending) {
  const store = await chrome.storage.local.get(["sessions", "frameImages", "frameMeta", "activeSession"]);
  let key = V3.matchKey(META);
  const act = store.activeSession;
  if (act && act.key && act.key !== key) {
    const rows = (ROWS_BY_KEY[act.key] || []);
    if (rows.length) { META = V3.metaFromRow(rows[0], META); key = act.key; }
    else if ((store.sessions || {})[act.key]) key = act.key;
  }
  const names = new Set();
  const sess = (store.sessions || {})[key];
  if (sess && Array.isArray(sess.frames)) sess.frames.forEach(n => names.add(n));
  (ROWS_BY_KEY[key] || []).forEach(r => names.add(r.file_name));
  if (initialPending && initialPending.file_name) names.add(initialPending.file_name);
  const rows = ROWS_BY_KEY[key] || [];
  const frames = [...names].map(name => {
    const r = rows.find(x => x.file_name === name);
    const fm = (store.frameMeta || {})[name] || {};
    const dataUrl = (store.frameImages || {})[name] || (initialPending && initialPending.file_name === name ? initialPending.dataUrl : null);
    return {
      file_name: name,
      timestamp_ms: r ? (Number(r.timestamp_ms) || 0) : (fm.timestamp_ms || V3.frameNameTs(name)),
      width: r ? (Number(r.width) || 0) : (fm.width || 0),
      height: r ? (Number(r.height) || 0) : (fm.height || 0),
      pageTitle: fm.pageTitle || "",
      dataUrl,
      isBlack: !!(initialPending && initialPending.file_name === name && initialPending.isBlack)
    };
  }).sort((a, b) => (a.timestamp_ms - b.timestamp_ms) || (a.file_name < b.file_name ? -1 : 1));
  const curName = (act && act.key === key && act.current) || (initialPending && initialPending.file_name);
  let idx = frames.findIndex(f => f.file_name === curName);
  if (idx < 0) idx = 0;
  SESSION = { key, frames, idx };
}
async function persistActiveSession() {
  if (!SESSION) return;
  await chrome.storage.local.set({ activeSession: { key: SESSION.key, current: SESSION.frames[SESSION.idx].file_name } });
}
function setPendingFromFrame(fr) {
  PENDING = {
    frame_id: fr.file_name.replace(/\.jpg$/i, ""),
    file_name: fr.file_name,
    dataUrl: fr.dataUrl,
    width: fr.width, height: fr.height,
    timestamp_ms: fr.timestamp_ms,
    duration_sec: 0, pageUrl: "", pageTitle: fr.pageTitle || "",
    clip_hi: "—", clip_lo: "—", isBlack: !!fr.isBlack,
    matchKey: SESSION ? SESSION.key : "",
    sourceTabId: SOURCE_TAB
  };
  $("metaLine").textContent = `${PENDING.frame_id} · ${fr.width}×${fr.height} · timestamp_ms=${fr.timestamp_ms} · 第 ${SESSION ? SESSION.idx + 1 : 1} / ${SESSION ? SESSION.frames.length : 1} 帧${fr.pageTitle ? " · 来源页：" + fr.pageTitle : ""}`;
  const w = $("warn");
  if (fr.isBlack) {
    w.style.display = "block";
    w.textContent = "⚠️ 这一帧是全黑的，多半是 DRM 保护的视频流，截到的不是有效画面。建议不要保存：换同场次的开放片源（如官方 YouTube 频道）再采。";
  } else w.style.display = "none";
  if (fr.dataUrl) $("frame").src = fr.dataUrl;
}
function showFrameInEditor(fr) {
  const has = !!fr.dataUrl;
  $("stage").style.display = has ? "" : "none";
  $("noImage").style.display = has ? "none" : "block";
  setPendingFromFrame(fr);
  if (!has || !fc) return;
  const W = stageWidth();
  const H = Math.round(W * fr.height / fr.width);
  fc.setDimensions({ width: W, height: H });
  fitZoom = W / fr.width;
  if (imgObj) { fc.remove(imgObj); imgObj = null; }
  [...rects.values()].forEach(r => fc.remove(r));
  [...tags.values()].forEach(t => fc.remove(t));
  rects.clear(); tags.clear();
  fabric.Image.fromURL(fr.dataUrl, img => {
    if (!SESSION || SESSION.frames[SESSION.idx].file_name !== fr.file_name) return; // 已切走，丢弃迟到的图
    imgObj = img;
    img.set({ left: 0, top: 0, selectable: false, evented: false });
    fc.add(img);
    img.sendToBack();
    resetView();
    syncRects();
  });
}
async function renderFrameStrip() {
  if (!SESSION) return;
  const { drafts = {} } = await chrome.storage.local.get(["drafts"]);
  const bar = $("frameStrip");
  bar.innerHTML = "";
  SESSION.frames.forEach((fr, i) => {
    const savedN = FRAME_COUNTS[fr.file_name] || 0;
    const chip = document.createElement("button");
    chip.className = "fchip" + (i === SESSION.idx ? " active" : "") + (!fr.dataUrl ? " noimg" : "");
    chip.textContent = `#${i + 1} t${fr.timestamp_ms}` + (savedN ? ` · ${savedN}对象` : "") + (drafts[fr.file_name] ? " · 未保存" : "") + (!fr.dataUrl ? " · 无图" : "");
    chip.addEventListener("click", () => switchFrame(i));
    bar.appendChild(chip);
  });
  $("framePos").textContent = `第 ${SESSION.idx + 1} / ${SESSION.frames.length} 帧`;
  $("framePrev").disabled = SESSION.idx <= 0;
  $("frameNext").disabled = SESSION.idx >= SESSION.frames.length - 1;
}
async function switchFrame(nidx) {
  if (!SESSION || nidx === SESSION.idx || nidx < 0 || nidx >= SESSION.frames.length) return;
  readForm();
  const cur = SESSION.frames[SESSION.idx];
  groupsCache[cur.file_name] = groups;
  await writeDraft(cur.file_name, groups);
  SESSION.idx = nidx;
  await persistActiveSession();
  const fr = SESSION.frames[nidx];
  groups = await groupsForFrame(fr.file_name);
  groupsCache[fr.file_name] = groups;
  sel = 0;
  showFrameInEditor(fr);
  loadForm(); renderChips();
  await renderFrameStrip();
  await refreshSavedList();
}

// ---------- Fabric 画布 ----------
function stageWidth() { return Math.min(Math.floor(window.innerWidth * 0.62), 1100); }
function updateZoomLabel() { if (fc) $("zoomLabel").textContent = Math.round(fc.getZoom() * 100) + "%"; }
function resetView() {
  if (!fc) return;
  fc.setViewportTransform([fitZoom, 0, 0, fitZoom, 0, 0]);
  updateZoomLabel(); fc.requestRenderAll();
}
function setZoom(z, point) {
  if (!fc) return;
  const nz = Math.min(fitZoom * 30, Math.max(fitZoom * 0.3, z));
  fc.zoomToPoint(point || { x: fc.getWidth() / 2, y: fc.getHeight() / 2 }, nz);
  updateZoomLabel();
}
function makeRect(gi, kind, box) {
  const p = V3.boxToRectProps(box, PENDING.width, PENDING.height);
  const c = COLORS[kind];
  const r = new fabric.Rect({
    left: p.left, top: p.top, width: p.width, height: p.height,
    fill: c.fill, stroke: c.stroke, strokeWidth: Math.max(2, 2.5 / fitZoom), strokeUniform: false,
    lockRotation: true, transparentCorners: false, cornerSize: 11
  });
  r.setControlsVisibility({ mtr: false });
  r.__gi = gi; r.__kind = kind;
  return r;
}
function makeTag(gi, box) {
  const fs = Math.round(13 / fitZoom);
  const t = new fabric.Text("组 " + (gi + 1), {
    fontSize: fs, fill: "#fff", backgroundColor: "#1677ff", selectable: false, evented: false,
    left: box.x1 * PENDING.width, top: Math.max(0, box.y1 * PENDING.height - fs - 4)
  });
  t.__tagFor = gi;
  return t;
}
function moveTag(gi, rectObj) {
  const t = tags.get(gi);
  if (!t) return;
  const fs = Math.round(13 / fitZoom);
  t.set({ left: rectObj.left, top: Math.max(0, rectObj.top - fs - 4) });
}
function syncRects() {
  if (!fc || !imgObj || !PENDING) return;
  [...rects.values()].forEach(r => fc.remove(r));
  [...tags.values()].forEach(t => fc.remove(t));
  rects.clear(); tags.clear();
  groups.forEach((g, gi) => {
    for (const kind of ["bbox", "face"]) {
      if (g[kind]) { const r = makeRect(gi, kind, g[kind]); rects.set(gi + ":" + kind, r); fc.add(r); }
    }
    if (g.bbox) { const t = makeTag(gi, g.bbox); tags.set(gi, t); fc.add(t); }
  });
  imgObj.sendToBack();
  applyStyles(); applyEvented();
  const act = rects.get(sel + ":" + mode) || rects.get(sel + ":bbox") || rects.get(sel + ":face");
  syncingSel = true;
  if (act) fc.setActiveObject(act); else fc.discardActiveObject();
  syncingSel = false;
  fc.requestRenderAll();
}
function applyStyles() {
  rects.forEach((r, key) => { const gi = Number(key.split(":")[0]); r.set("opacity", gi === sel ? 1 : 0.5); });
  if (fc) fc.requestRenderAll();
}
function applyEvented() {
  rects.forEach((r, key) => {
    const gi = Number(key.split(":")[0]), kind = key.split(":")[1];
    r.evented = gi === sel ? (kind === mode) : true;
  });
}
function writeBack(o) {
  const box = V3.rectPropsToBox(o.left, o.top, o.getScaledWidth(), o.getScaledHeight(), PENDING.width, PENDING.height);
  groups[o.__gi][o.__kind] = box;
  const p = V3.boxToRectProps(box, PENDING.width, PENDING.height);
  o.set({ left: p.left, top: p.top, width: p.width, height: p.height, scaleX: 1, scaleY: 1 });
  o.setCoords();
  if (o.__kind === "bbox") moveTag(o.__gi, o);
  fc.requestRenderAll();
  saveDraft();
}
function cancelDraw() {
  if (!drawing) return;
  fc.remove(drawing.rect);
  if (drawing.replaced) drawing.replaced.visible = true;
  drawing = null;
}
function initEditor() {
  fc = new fabric.Canvas("editor", { selection: false, preserveObjectStacking: true, stopContextMenu: true, fireRightClick: true });
  fc.setDimensions({ width: stageWidth(), height: Math.round(stageWidth() * 9 / 16) });
  fitZoom = stageWidth() / 1920;
  fc.on("mouse:wheel", opt => {
    const e = opt.e;
    setZoom(fc.getZoom() * Math.pow(0.999, e.deltaY), { x: e.offsetX, y: e.offsetY });
    e.preventDefault(); e.stopPropagation();
  });
  fc.on("mouse:down", opt => {
    const e = opt.e;
    if (spaceDown || e.altKey || e.button === 1) {
      cancelDraw();
      panning = true; panStart = { x: e.clientX, y: e.clientY };
      fc.defaultCursor = "grabbing";
      fc.forEachObject(o => { o.__wasSelectable = o.selectable; o.selectable = false; });
      return;
    }
    if (opt.target && opt.target.__kind) return;
    if (!groups.length || !imgObj) return;
    const p = fc.getPointer(e);
    const old = rects.get(sel + ":" + mode) || null;
    const r = new fabric.Rect({
      left: p.x, top: p.y, width: 0, height: 0,
      fill: COLORS[mode].fill, stroke: COLORS[mode].stroke, strokeWidth: Math.max(2, 2.5 / fitZoom), strokeUniform: false,
      lockRotation: true, transparentCorners: false, cornerSize: 11
    });
    r.setControlsVisibility({ mtr: false });
    r.__gi = sel; r.__kind = mode;
    fc.add(r);
    drawing = { rect: r, start: p, replaced: old };
    if (old) old.visible = false;
    fc.requestRenderAll();
  });
  fc.on("mouse:move", opt => {
    const e = opt.e;
    if (panning && panStart) {
      const vpt = fc.viewportTransform;
      vpt[4] += e.clientX - panStart.x;
      vpt[5] += e.clientY - panStart.y;
      panStart = { x: e.clientX, y: e.clientY };
      fc.requestRenderAll();
      return;
    }
    if (drawing) {
      const p = fc.getPointer(e), s = drawing.start;
      drawing.rect.set({ left: Math.min(s.x, p.x), top: Math.min(s.y, p.y), width: Math.abs(p.x - s.x), height: Math.abs(p.y - s.y) });
      drawing.rect.setCoords();
      fc.requestRenderAll();
      if (drawing.rect.__kind === "face") {
        const px = Math.round(Math.min(drawing.rect.width, drawing.rect.height));
        const hint = $("drawHint");
        hint.textContent = `脸框短边 ${px}px` + (px < 80 ? "（<80，保存时会被去掉，请画大一点）" : "");
        hint.style.color = px < 80 ? "#c0392b" : "#27ae60";
      }
    }
  });
  fc.on("mouse:up", () => {
    if (panning) {
      panning = false; panStart = null;
      fc.defaultCursor = "default";
      fc.forEachObject(o => { if (o.__wasSelectable !== undefined) { o.selectable = o.__wasSelectable; delete o.__wasSelectable; } });
      return;
    }
    if (drawing) {
      const r = drawing.rect, gi = r.__gi, kind = r.__kind, replaced = drawing.replaced;
      const box = V3.rectPropsToBox(r.left, r.top, r.getScaledWidth(), r.getScaledHeight(), PENDING.width, PENDING.height);
      drawing = null;
      fc.remove(r);
      const okSize = (box.x2 - box.x1) >= 0.005 && (box.y2 - box.y1) >= 0.005;
      if (okSize) groups[gi][kind] = box;
      else if (replaced) replaced.visible = true;
      $("drawHint").textContent = "";
      syncRects(); renderChips(); saveDraft();
      if (okSize && kind === "bbox") {
        const cls = groups[gi].fields.object_class;
        if (cls === "person") {
          if (V3.missingRequired(groups[gi].fields).length) openModal(gi);
        } else if (gi === groups.length - 1) {
          // 单框对象工具：不弹窗，画完自动开下一组同类，连着画
          groups.push({ bbox: null, face: null, fields: { ...groups[gi].fields } });
          selectGroup(groups.length - 1);
          saveDraft();
          setStatus(`已画一个「${CLASS_LABELS[cls] || cls}」，已自动开下一组同类：继续拖框即可；全部画完点保存全部对象（没画的空组保存时自动剔除）`);
        }
      }
      return;
    }
    applyEvented(); applyStyles();
  });
  fc.on("object:modified", e => { if (e.target && e.target.__kind) writeBack(e.target); });
  fc.on("object:moving", e => { if (e.target && e.target.__kind === "bbox") moveTag(e.target.__gi, e.target); });
  fc.on("object:scaling", e => { if (e.target && e.target.__kind === "bbox") moveTag(e.target.__gi, e.target); });
  const onSel = e => {
    if (syncingSel) return;
    const o = (e.selected && e.selected[0]) || e.target;
    if (o && o.__kind && o.__gi !== sel) { readForm(); sel = o.__gi; loadForm(); renderChips(); applyStyles(); }
  };
  fc.on("selection:created", onSel);
  fc.on("selection:updated", onSel);
  fc.on("mouse:dblclick", opt => { if (opt.target && opt.target.__kind) openModal(opt.target.__gi); });
  window.addEventListener("keydown", e => {
    if (e.code === "Space" && !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || "")) {
      spaceDown = true;
      if (fc) fc.defaultCursor = "grab";
      e.preventDefault();
    }
  });
  window.addEventListener("keyup", e => { if (e.code === "Space") { spaceDown = false; if (fc) fc.defaultCursor = "default"; } });
  updateZoomLabel();
}
function setMode(m) {
  mode = m;
  $("modeBbox").classList.toggle("active", m === "bbox");
  $("modeFace").classList.toggle("active", m === "face");
  applyEvented();
  if (fc && imgObj) {
    const act = rects.get(sel + ":" + mode);
    syncingSel = true;
    if (act) fc.setActiveObject(act);
    syncingSel = false;
    fc.requestRenderAll();
  }
}
function bindUi() {
  $("modeBbox").addEventListener("click", () => setMode("bbox"));
  $("modeFace").addEventListener("click", () => setMode("face"));
  $("clearBoxes").addEventListener("click", () => { const g = groups[sel]; if (g) { g.bbox = null; g.face = null; syncRects(); renderChips(); saveDraft(); } });
  $("btnNew").addEventListener("click", () => { readForm(); newGroup(); setStatus(`已新建组 ${groups.length}：先在上方选好对象类，再拖出框`); });
  $("btnDel").addEventListener("click", deleteGroup);
  $("btnAttr").addEventListener("click", () => openModal(sel));
  $("zoomIn").addEventListener("click", () => setZoom(fc ? fc.getZoom() * 1.25 : 1));
  $("zoomOut").addEventListener("click", () => setZoom(fc ? fc.getZoom() / 1.25 : 1));
  $("zoomFit").addEventListener("click", resetView);
  $("zoom100").addEventListener("click", () => setZoom(1));
  $("framePrev").addEventListener("click", () => switchFrame(SESSION ? SESSION.idx - 1 : 0));
  $("frameNext").addEventListener("click", () => switchFrame(SESSION ? SESSION.idx + 1 : 0));
  $("pickFrameImg").addEventListener("click", () => $("frameImgFile").click());
  $("frameImgFile").addEventListener("change", async e => {
    const f = (e.target.files || [])[0];
    e.target.value = "";
    if (!f || !SESSION) return;
    const fr = SESSION.frames[SESSION.idx];
    if (f.name !== fr.file_name && !confirm(`选的文件名是 ${f.name}，与本帧 ${fr.file_name} 不一致，仍要用这张图吗？`)) return;
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    const dims = await new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res({ w: fr.width, h: fr.height }); im.src = dataUrl; });
    fr.dataUrl = dataUrl; fr.width = dims.w; fr.height = dims.h;
    const store = await chrome.storage.local.get(["frameImages", "frameMeta", "savedFrames"]);
    const fi = store.frameImages || {}; fi[fr.file_name] = dataUrl;
    const fm = store.frameMeta || {}; fm[fr.file_name] = { timestamp_ms: fr.timestamp_ms, width: fr.width, height: fr.height, pageTitle: fr.pageTitle || "" };
    const sf = store.savedFrames || {}; sf[fr.file_name] = true; // 图已在本地，保存时不重复下载
    await chrome.storage.local.set({ frameImages: fi, frameMeta: fm, savedFrames: sf });
    showFrameInEditor(fr);
    await renderFrameStrip();
    setStatus(`已补上 ${fr.file_name} 的图片，可以画框了`);
  });
  $("modalOk").addEventListener("click", () => {
    readForm();
    const miss = paintRequired();
    renderChips();
    if (miss.length) return;
    closeModal();
    const g = groups[sel];
    if (g && g.fields.object_class === "person" && !g.face) {
      setMode("face");
      setStatus(`组 ${sel + 1} 属性已填好，已切到脸框模式：在人框里拖出脸框（没有可见脸可以跳过，直接新建下一组）`);
    } else setStatus(`组 ${sel + 1} 属性已填好`);
  });
  $("modalCancel").addEventListener("click", () => { readForm(); renderChips(); closeModal(); });
  $("btnPending").addEventListener("click", () => {
    const inp = $("subject_id");
    if (!inp.value.trim()) {
      const team = (META.home_code && META.home_code !== "—") ? META.home_code : (META.player_a || "");
      inp.value = `pending_${(META.league_code || "").toLowerCase()}_${team.toLowerCase()}_`;
      readForm(); paintRequired();
    }
    inp.focus();
  });
  $("btnCopyPrev").addEventListener("click", () => {
    if (sel <= 0) { setStatus("没有上一组可套用", false); return; }
    const keepSubject = groups[sel].fields.subject_id;
    groups[sel].fields = { ...groups[sel - 1].fields, subject_id: keepSubject };
    loadForm(); paintRequired();
    setStatus(`已套用组 ${sel} 的属性（subject_id 保留本组的）`);
  });
  $("save").addEventListener("click", saveAll);
  $("btnSaveBack").addEventListener("click", async () => {
    const ok = await saveAll();
    if (ok) focusSourceAndClose();
  });
  $("done").addEventListener("click", focusSourceAndClose);
}
function focusSourceAndClose() {
  if (SOURCE_TAB) chrome.tabs.update(SOURCE_TAB, { active: true }).catch(() => {});
  window.close();
}
function bindKeys() {
  document.addEventListener("keydown", e => {
    const tag = (e.target && e.target.tagName) || "";
    const typing = /INPUT|SELECT|TEXTAREA/.test(tag);
    const modalOpen = $("modalMask").style.display === "flex";
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); if (modalOpen) $("modalOk").click(); else saveAll(); return; }
    if (modalOpen) {
      if (e.key === "Escape") closeModal();
      else if (e.key === "Enter" && !typing) { e.preventDefault(); $("modalOk").click(); }
      return;
    }
    if (typing) return;
    if (e.key === "1") setMode("bbox");
    else if (e.key === "2") setMode("face");
    else if (e.key === "n" || e.key === "N") { readForm(); newGroup(); }
    else if (e.key === ",") switchFrame(SESSION ? SESSION.idx - 1 : 0);
    else if (e.key === ".") switchFrame(SESSION ? SESSION.idx + 1 : 0);
    else if (e.key === "Delete" || e.key === "Backspace") {
      const g = groups[sel];
      if (g && g[mode]) { g[mode] = null; syncRects(); renderChips(); saveDraft(); setStatus(`已删除组 ${sel + 1} 的${mode === "face" ? "脸框" : "人框"}`); }
    } else if (e.key.startsWith("Arrow")) {
      const o = fc && fc.getActiveObject();
      if (!o || !o.__kind) return;
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) / fc.getZoom();
      if (e.key === "ArrowLeft") o.left -= step;
      if (e.key === "ArrowRight") o.left += step;
      if (e.key === "ArrowUp") o.top -= step;
      if (e.key === "ArrowDown") o.top += step;
      o.setCoords();
      fc.requestRenderAll();
      writeBack(o);
    }
  });
}

// ---------- 按图实算（脸框传参） ----------
function faceClipStats(face) {
  if (!face || !PENDING || !PENDING.width) return { hi: "—", lo: "—", px: "—" };
  const img = $("frame");
  const c = document.createElement("canvas");
  c.width = PENDING.width; c.height = PENDING.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const x1 = Math.floor(face.x1 * c.width), y1 = Math.floor(face.y1 * c.height);
  const x2 = Math.ceil(face.x2 * c.width), y2 = Math.ceil(face.y2 * c.height);
  const px = Math.min(x2 - x1, y2 - y1);
  let hi = "—", lo = "—";
  try {
    const data = ctx.getImageData(x1, y1, Math.max(1, x2 - x1), Math.max(1, y2 - y1)).data;
    let total = 0, h = 0, l = 0;
    for (let i = 0; i < data.length; i += 16) {
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      total++; if (lum >= 250) h++; if (lum <= 5) l++;
    }
    if (total) { hi = String(Math.round((h / total) * 1000) / 1000); lo = String(Math.round((l / total) * 1000) / 1000); }
  } catch (e) { /* 算不出就留 — */ }
  return { hi, lo, px: String(px) };
}

function frameClipStats() {
  if (!PENDING || !PENDING.width) return { hi: "—", lo: "—" };
  const img = $("frame");
  const c = document.createElement("canvas");
  c.width = PENDING.width; c.height = PENDING.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  try {
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let total = 0, h = 0, l = 0;
    for (let i = 0; i < data.length; i += 16) {
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      total++; if (lum >= 250) h++; if (lum <= 5) l++;
    }
    if (!total) return { hi: "—", lo: "—" };
    return { hi: String(Math.round((h / total) * 1000) / 1000), lo: String(Math.round((l / total) * 1000) / 1000) };
  } catch (e) { return { hi: "—", lo: "—" }; }
}

function regionSharp(box) {
  if (!box || !PENDING || !PENDING.width) return "—";
  const img = $("frame");
  const scale = Math.min(1, 640 / PENDING.width);
  const cw = Math.max(1, Math.round(PENDING.width * scale));
  const ch = Math.max(1, Math.round(PENDING.height * scale));
  const c = document.createElement("canvas");
  c.width = cw; c.height = ch;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, cw, ch);
  const x1 = Math.floor(box.x1 * cw), y1 = Math.floor(box.y1 * ch);
  const x2 = Math.max(x1 + 1, Math.ceil(box.x2 * cw)), y2 = Math.max(y1 + 1, Math.ceil(box.y2 * ch));
  const w = x2 - x1, h = y2 - y1;
  try {
    const data = ctx.getImageData(x1, y1, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0, j = 0; i < data.length; i += 4, j++) gray[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return String(Math.round(V3.laplacianVariance(gray, w, h)));
  } catch (e) { return "—"; }
}

// ---------- 保存（只存当前帧） ----------
function buildRow(g, seq, fcs) {
  const fl = g.fields;
  const objectClass = fl.object_class;
  const isPerson = objectClass === "person";
  let f = isPerson ? g.face : null;
  let fc2 = { hi: "—", lo: "—", px: "—" };
  let note = "";
  if (f) {
    fc2 = faceClipStats(f);
    if (fc2.px !== "—" && Number(fc2.px) < 80) { note = `脸框短边 ${fc2.px}px < 80px，按规格 §3.3 不给脸框，已去掉。`; f = null; fc2 = { hi: "—", lo: "—", px: "—" }; }
  }
  const bbox = g.bbox;
  const row = {
    image_id: PENDING.frame_id + "_s" + V3.pad(seq, 2),
    file_name: PENDING.file_name,
    subject_id: isPerson ? fl.subject_id.trim() : "—",
    league_code: META.league_code || "",
    season_code: META.season_code || "",
    stage_code: META.stage_code || "",
    round_no: META.round_no || "",
    match_date: META.match_date || "",
    home_code: META.home_code || "—",
    away_code: META.away_code || "—",
    match_seq: META.match_seq || "1",
    period: fl.period,
    timestamp_ms: String(PENDING.timestamp_ms),
    source_id: META.source_id || "",
    scene_code: fl.scene_code,
    object_class: objectClass,
    bbox_x1: V3.fmtCoord(bbox.x1), bbox_y1: V3.fmtCoord(bbox.y1), bbox_x2: V3.fmtCoord(bbox.x2), bbox_y2: V3.fmtCoord(bbox.y2),
    face_x1: f ? V3.fmtCoord(f.x1) : "—", face_y1: f ? V3.fmtCoord(f.y1) : "—", face_x2: f ? V3.fmtCoord(f.x2) : "—", face_y2: f ? V3.fmtCoord(f.y2) : "—",
    yaw: fl.yaw,
    occl: fl.occl,
    occl_part: fl.occl === "no" ? "none" : fl.occl_part,
    watermark_overlay: fl.watermark_overlay,
    is_original: fl.is_original,
    width: String(PENDING.width), height: String(PENDING.height),
    shot_size: V3.shotSize(bbox.y2 - bbox.y1),
    face_px: fc2.px,
    sharp: regionSharp(bbox),
    clip_hi: fcs.hi !== "—" ? fcs.hi : "—",
    clip_lo: fcs.lo !== "—" ? fcs.lo : "—",
    sharp_face: f ? regionSharp(f) : "—",
    clip_hi_face: fc2.hi, clip_lo_face: fc2.lo,
    usable_face: isPerson ? V3.usableFace(!!f, fc2.px, fl.yaw) : "—",
    usable_body: isPerson ? V3.usableBody(bbox, fc2.px) : "—",
    action_primary: isPerson ? fl.action_primary : "AC24",
    action_secondary: isPerson ? (fl.action_secondary.trim() || "—") : "—",
    _matchKey: SESSION ? SESSION.key : V3.matchKey(META)
  };
  return { row, note };
}

async function saveAll() {
  readForm();
  // 剔除未动过的空组（单框工具自动开的下一组、误建的组）：没画框、没画脸、没填 subject 的不挡保存
  groups = groups.filter(g => g.bbox || g.face || (g.fields.subject_id || "").trim());
  if (!groups.length) groups.push({ bbox: null, face: null, fields: defaultFields(null) });
  sel = Math.min(sel, groups.length - 1);
  loadForm(); renderChips(); syncRects();
  if (!groups.some(g => g.bbox)) { setStatus("还没有画任何框", false); return false; }
  const fr = SESSION ? SESSION.frames[SESSION.idx] : null;
  if (fr && !fr.dataUrl) { setStatus("本帧还没有图片：先点帧下方「选择这帧的 JPG」补图，再保存", false); return false; }
  const errors = [];
  let firstFieldBad = -1, firstBad = -1;
  groups.forEach((g, i) => {
    const miss = V3.missingRequired(g.fields);
    if (!g.bbox || (g.bbox.x2 - g.bbox.x1) < 0.005 || (g.bbox.y2 - g.bbox.y1) < 0.005) { errors.push(`组 ${i + 1} 还没画框`); if (firstBad < 0) firstBad = i; return; }
    if (miss.length) {
      errors.push(`组 ${i + 1} 缺必填：${miss.map(id => id === "period" ? "period" : "subject_id").join("、")}`);
      if (firstBad < 0) firstBad = i;
      if (firstFieldBad < 0) firstFieldBad = i;
    }
  });
  renderChips();
  if (errors.length) {
    setStatus(errors.join("；"), false);
    if (firstFieldBad >= 0) openModal(firstFieldBad);
    else if (firstBad >= 0) selectGroup(firstBad);
    return false;
  }
  const fcs = frameClipStats();
  const rows = [], notes = [];
  groups.forEach((g, i) => { const r = buildRow(g, i + 1, fcs); rows.push(r.row); if (r.note) notes.push(`组 ${i + 1}：${r.note}`); });
  const res = await chrome.runtime.sendMessage({ type: "SAVE_FRAME", rows });
  if (res && res.ok) {
    groups.forEach((g, i) => { if (rows[i].face_x1 === "—") g.face = null; });
    if (fr) groupsCache[fr.file_name] = groups;
    syncRects();
    if (res.imageMissing) {
      setStatus(`已保存本帧 ${rows.length} 个对象（本场累计 ${res.total} 行），但本帧图片没有下载——图片数据已不在插件会话里。CSV 与 labels 已更新，图片缺失：请点上方「为本帧选择图片文件」补图后重新保存，或重新截取该帧。${notes.join("；")}`, false);
    } else {
      setStatus(`已保存本帧 ${rows.length} 个对象（本场累计 ${res.total} 行）。图片、images_${SESSION ? SESSION.key : ""}.csv、labels/<frame_id>.txt 已更新；改框改属性后再次保存会整帧覆盖。${notes.join("；")}`);
    }
    await loadRowsCache();
    await refreshSavedList();
    await clearDraft(fr ? fr.file_name : undefined);
    await renderFrameStrip();
    return true;
  }
  setStatus((res && res.error) || "保存失败", false);
  return false;
}

async function refreshSavedList() {
  if (!PENDING) return;
  const rows = [];
  for (const k of Object.keys(ROWS_BY_KEY)) for (const r of ROWS_BY_KEY[k]) if (r.file_name === PENDING.file_name) rows.push(r);
  $("savedList").innerHTML = rows.length
    ? "本帧已保存对象：<br>" + rows.map(r => r.image_id + "（" + (CLASS_LABELS[r.object_class] || r.object_class) + "）").join("<br>")
    : "本帧还没有保存对象。";
}

async function init() {
  initControls();
  const data = await chrome.storage.local.get(["meta", "pendingFrame"]);
  META = data.meta || {};
  const initialPending = data.pendingFrame || null;
  if (!initialPending && !(data.meta && data.meta.league_code)) { $("metaLine").textContent = "没有待标注帧：请先在视频页截帧，或在插件弹窗里打开多帧标注。"; return; }
  SOURCE_TAB = initialPending ? (initialPending.sourceTabId || null) : null;
  await loadRowsCache();
  await buildSession(initialPending);
  if (!SESSION || !SESSION.frames.length) { $("metaLine").textContent = "没有可标注的帧：请先截帧，或导入 CSV 后在弹窗打开多帧标注。"; return; }
  initEditor();
  bindUi();
  bindKeys();
  const fr = SESSION.frames[SESSION.idx];
  groups = await groupsForFrame(fr.file_name);
  groupsCache[fr.file_name] = groups;
  sel = 0;
  showFrameInEditor(fr);
  loadForm(); renderChips();
  await renderFrameStrip();
  await refreshSavedList();
  if (SESSION.frames.length > 1) setStatus(`多帧会话：本场共 ${SESSION.frames.length} 帧，用帧条或 , / . 切换；切帧不会丢未保存的编辑（自动存草稿）。`);
  else if (groups.length > 1 || (groups.length === 1 && groups[0].bbox)) setStatus("已恢复本帧之前保存的组，可继续修改，再点保存全部对象整帧覆盖。");
}
init();
