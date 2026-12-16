// 负责：快捷键/弹窗 -> 当前标签页截帧 -> 存待标注帧 -> 打开标注页；标注页保存对象 -> 累积 43 列行 -> 下载图片 + 覆盖写本场 images CSV + 同帧 labels txt。
// 保存即交付：43 列全部实值（sharp/usable 等由标注页按图实算），labels/<frame_id>.txt 同步生成。
importScripts("common.js");
const V3 = self.V3;

// 抓帧：先探测全部 frame 按得分选正片；连不上页面脚本时自动重注入 content.js 再试一次
// （插件更新后、已打开的旧标签页不会自动注入新脚本，这是「无法连接页面脚本」最常见的原因）
async function grabFrame(tabId, capturePlatform) {
  async function probeAndCapture() {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      const probes = [];
      for (const f of frames || []) {
        try {
          const p = await chrome.tabs.sendMessage(tabId, { type: "PROBE_FRAME", platform: capturePlatform }, { frameId: f.frameId });
          if (p && p.has) probes.push({ frameId: f.frameId, score: p.score || 0 });
        } catch (e) { /* 无内容脚本的 frame 跳过 */ }
      }
      probes.sort((a, b) => b.score - a.score);
      if (probes.length) {
        return await chrome.tabs.sendMessage(tabId, { type: "CAPTURE_FRAME", platform: capturePlatform }, { frameId: probes[0].frameId });
      }
    } catch (e) { /* 探测失败走整页抓取兜底 */ }
    try {
      return await chrome.tabs.sendMessage(tabId, { type: "CAPTURE_FRAME", platform: capturePlatform });
    } catch (e) { return null; }
  }
  let cap = await probeAndCapture();
  if (cap) return cap;
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    cap = await probeAndCapture();
  } catch (e) { /* 注入失败（如 chrome:// 等受限页面）走下面的报错 */ }
  return cap || null;
}

async function captureAndAnnotate(tabId) {
  const { meta = {} } = await chrome.storage.local.get(["meta"]);
  if (!meta.league_code || !meta.source_id) {
    return { error: "请先点插件图标导入一场比赛（至少填 league_code 和 source_id），再截图" };
  }
  // 腾讯/咪咕的播放器常在 iframe 里：grabFrame 先探测全部 frame 选正片，连不上时自动重注入脚本再试
  const { capturePlatform = "auto" } = await chrome.storage.local.get(["capturePlatform"]);
  const cap = await grabFrame(tabId, capturePlatform);
  if (!cap) {
    let host = "";
    try { const t = await chrome.tabs.get(tabId); if (t && t.url) host = new URL(t.url).hostname; } catch (e) { /* 取不到就算了 */ }
    return { error: `无法连接页面脚本（已自动重注入仍失败，当前页：${host || "未知"}）：请刷新页面后重试；若反复失败，去 chrome://extensions 点本插件的「重新加载」，并确认插件网站访问权限是「在所有网站上」` };
  }
  if (cap.error) return { error: cap.error };

  const fid = V3.frameId(meta, cap.timestamp_ms);
  const pending = {
    frame_id: fid,
    file_name: fid + ".jpg",
    dataUrl: cap.dataUrl,
    width: cap.width, height: cap.height,
    timestamp_ms: cap.timestamp_ms,
    duration_sec: cap.duration_sec,
    pageUrl: cap.pageUrl, pageTitle: cap.pageTitle, platform: cap.platform || "",
    clip_hi: cap.clip_hi, clip_lo: cap.clip_lo,
    isBlack: !!cap.isBlack,
    matchKey: V3.matchKey(meta),
    sourceTabId: tabId
  };
  await chrome.storage.local.set({ pendingFrame: pending });
  await noteSessionFrame(pending.matchKey, pending);
  await chrome.tabs.create({ url: chrome.runtime.getURL("annotator.html") });
  return { ok: true, frame_id: fid, isBlack: pending.isBlack };
}

// 多帧会话登记：截到的帧进本场比赛的帧列表，图片与元信息单独存，供标注页多帧切换
async function noteSessionFrame(key, pending) {
  const store = await chrome.storage.local.get(["sessions", "frameImages", "frameMeta"]);
  const sessions = store.sessions || {};
  const s = sessions[key] || { frames: [] };
  if (!s.frames.includes(pending.file_name)) s.frames.push(pending.file_name);
  sessions[key] = s;
  const frameImages = store.frameImages || {};
  frameImages[pending.file_name] = pending.dataUrl;
  const fks = Object.keys(frameImages);
  if (fks.length > 120) for (let i = 0; i < fks.length - 120; i++) delete frameImages[fks[i]];
  const frameMeta = store.frameMeta || {};
  frameMeta[pending.file_name] = { timestamp_ms: pending.timestamp_ms, width: pending.width, height: pending.height, pageTitle: pending.pageTitle || "" };
  await chrome.storage.local.set({ sessions, frameImages, frameMeta, activeSession: { key, current: pending.file_name } });
}

// 本帧图片落盘：图片数据先在多帧会话的 frameImages 里找、pendingFrame 兜底，找到才下载并标记；
// 找不到返回 false 让保存方明确报错。旧版只认 pendingFrame（最后一帧），切帧保存旧帧时图片被静默跳过——
// 标注结果有行、图片缺失（10 条信息 9 张图）就是这么来的
async function ensureFrameImage(fileName, savedFrames) {
  if (savedFrames[fileName]) return true;
  const store = await chrome.storage.local.get(["frameImages", "pendingFrame"]);
  const dataUrl = (store.frameImages || {})[fileName]
    || (store.pendingFrame && store.pendingFrame.file_name === fileName ? store.pendingFrame.dataUrl : "");
  if (!dataUrl) return false;
  await chrome.downloads.download({ url: dataUrl, filename: fileName, conflictAction: "uniquify" });
  savedFrames[fileName] = true;
  await chrome.storage.local.set({ savedFrames });
  return true;
}

async function saveRow(row) {
  const { meta = {}, rowsByMatch = {}, savedFrames = {} } = await chrome.storage.local.get(["meta", "rowsByMatch", "savedFrames"]);
  const key = row._matchKey || V3.matchKey(meta);
  const rows = rowsByMatch[key] || [];
  // 同一 image_id 重存只保留最新一条（改标覆盖）
  const filtered = rows.filter(r => r.image_id !== row.image_id);
  filtered.push(row);
  filtered.sort((a, b) => (a.file_name < b.file_name ? -1 : a.file_name > b.file_name ? 1 : a.image_id < b.image_id ? -1 : 1));
  rowsByMatch[key] = filtered;
  await chrome.storage.local.set({ rowsByMatch });

  // 图片每个 frame 只下载一次（同帧多对象共用 file_name）；下不到时 imageMissing 明确回传，不静默
  const imageOk = await ensureFrameImage(row.file_name, savedFrames);
  await exportCsv(key, filtered);
  // 同帧 labels/<frame_id>.txt：该帧全部已存对象各一行 cls cx cy w h，覆盖重写
  const frameRows = filtered.filter(r => r.file_name === row.file_name);
  const labelText = frameRows.flatMap(r => V3.labelLines(r)).join("\n") + "\n";
  const labelUrl = "data:text/plain;charset=utf-8," + encodeURIComponent(labelText);
  await chrome.downloads.download({ url: labelUrl, filename: `labels/${row.file_name.replace(/\.jpg$/, "")}.txt`, conflictAction: "overwrite" });
  return { ok: true, count: filtered.length, imageMissing: !imageOk };
}

// 整帧保存（多组一次写入）：本帧旧行整批替换，图片只下一次，CSV 与 labels 按全场/本帧最新状态重写
async function saveFrame(rows) {
  if (!rows || !rows.length) return { error: "没有要保存的对象" };
  const { meta = {}, rowsByMatch = {}, savedFrames = {} } = await chrome.storage.local.get(["meta", "rowsByMatch", "savedFrames"]);
  const key = rows[0]._matchKey || V3.matchKey(meta);
  const fileName = rows[0].file_name;
  // 批量导入的行可能归在推导键下：保存本帧时把其他键里的同帧旧行一并清掉，避免同帧两处各存一份
  for (const k of Object.keys(rowsByMatch)) {
    if (k !== key) rowsByMatch[k] = (rowsByMatch[k] || []).filter(r => r.file_name !== fileName);
  }
  const kept = (rowsByMatch[key] || []).filter(r => r.file_name !== fileName);
  const merged = kept.concat(rows);
  merged.sort((a, b) => (a.file_name < b.file_name ? -1 : a.file_name > b.file_name ? 1 : a.image_id < b.image_id ? -1 : 1));
  rowsByMatch[key] = merged;
  await chrome.storage.local.set({ rowsByMatch });

  const imageOk = await ensureFrameImage(fileName, savedFrames);
  await exportCsv(key, merged);
  const frameRows = merged.filter(r => r.file_name === fileName);
  const labelText = frameRows.flatMap(r => V3.labelLines(r)).join("\n") + "\n";
  const labelUrl = "data:text/plain;charset=utf-8," + encodeURIComponent(labelText);
  await chrome.downloads.download({ url: labelUrl, filename: `labels/${fileName.replace(/\.jpg$/, "")}.txt`, conflictAction: "overwrite" });
  return { ok: true, count: rows.length, total: merged.length, imageMissing: !imageOk };
}

async function exportCsv(key, rows) {
  const csvUrl = "data:text/csv;charset=utf-8," + encodeURIComponent(V3.buildCsv(rows));
  await chrome.downloads.download({ url: csvUrl, filename: `images_${key}.csv`, conflictAction: "overwrite" });
}

function badge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 2500);
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-annotate") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const res = await captureAndAnnotate(tab.id);
  if (res && res.error) { badge("ERR", "#c0392b"); console.warn(res.error); }
  else if (res && res.ok) badge("OK", "#27ae60");
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "POPUP_CAPTURE") {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      if (!tab) { sendResponse({ error: "没有活动标签页" }); return; }
      sendResponse(await captureAndAnnotate(tab.id));
    });
    return true;
  }
  if (msg.type === "SAVE_ROW") {
    saveRow(msg.row).then(sendResponse).catch(e => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === "SAVE_FRAME") {
    saveFrame(msg.rows).then(sendResponse).catch(e => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === "EXPORT_CSV") {
    chrome.storage.local.get(["meta", "rowsByMatch"]).then(async ({ meta = {}, rowsByMatch = {} }) => {
      const key = V3.matchKey(meta);
      const rows = rowsByMatch[key] || [];
      if (!rows.length) { sendResponse({ error: "本场还没有标注记录" }); return; }
      await exportCsv(key, rows);
      sendResponse({ ok: true, count: rows.length });
    });
    return true;
  }
  if (msg.type === "CLEAR_MATCH") {
    chrome.storage.local.get(["meta", "rowsByMatch"]).then(async ({ meta = {}, rowsByMatch = {} }) => {
      delete rowsByMatch[V3.matchKey(meta)];
      await chrome.storage.local.set({ rowsByMatch });
      sendResponse({ ok: true });
    });
    return true;
  }
});
