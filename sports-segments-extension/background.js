importScripts("common.js");
// 状态：{scene_code, pending_start_ms, last_error, bySource:{source_id:[segments]}, manual_source_id}
async function getState() {
  const s = await chrome.storage.local.get("seg_state");
  return s.seg_state || { scene_code: "S02", pending_start_ms: null, pending_source_id: "", pending_explicit: null, last_error: "", bySource: {}, manual_source_id: "" };
}
async function setState(st) { await chrome.storage.local.set({ seg_state: st }); }
async function activeTab() { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t; }
async function currentSourceId(st) {
  if (st.manual_source_id) return st.manual_source_id;
  const tab = await activeTab();
  return tab ? sourceIdFromUrl(tab.url) : "";
}
// 跨 frame 探测正片时间：取 score 最高者；连不上时注入自愈再试
async function probeTime(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => [{ frameId: 0 }]);
  const ask = async () => {
    const rs = await Promise.all(frames.map((f) =>
      chrome.tabs.sendMessage(tabId, { type: "PROBE_TIME" }, { frameId: f.frameId }).catch(() => null)));
    const ok = rs.filter((r) => r && r.ok).sort((a, b) => b.score - a.score);
    return ok[0] || null;
  };
  let r = await ask();
  if (!r) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["common.js", "content.js"] }).catch(() => {});
    r = await ask();
  }
  return r;
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const st = await getState();
    const tab = sender.tab || await activeTab();
    const sid = await currentSourceId(st);
    try {
      if (msg.type === "GET_STATE") {
        const p = tab ? await probeTime(tab.id) : null;
        sendResponse({ source_id: sid, scene_code: st.scene_code, pending_start_ms: st.pending_start_ms,
          pending_explicit: st.pending_start_ms == null ? null
            : pendingIsExplicit(st.pending_start_ms, st.pending_explicit, st.bySource[sid] || []),
          segments: st.bySource[sid] || [], current_ms: p?.current_ms ?? null, paused: p?.paused,
          duration_ms: p?.duration_ms ?? null, last_error: st.last_error });
      } else if (msg.type === "SET_SCENE") {
        st.scene_code = msg.scene_code; st.last_error = ""; await setState(st); sendResponse({ ok: true });
      } else if (msg.type === "SET_SOURCE") {
        st.manual_source_id = msg.source_id.trim(); await setState(st); sendResponse({ ok: true });
      } else if (msg.type === "MARK_START" || msg.type === "MARK_END") {
        const p = tab ? await probeTime(tab.id) : null;
        if (!p) { st.last_error = "没找到正片 video（确认页面在播、刷新后重试）"; await setState(st); sendResponse({ ok: false, error: st.last_error }); return; }
        if (!sid) { st.last_error = "未识别 source_id，请在弹窗填写"; await setState(st); sendResponse({ ok: false, error: st.last_error }); return; }
        if (msg.type === "MARK_START") {
          st.pending_start_ms = p.current_ms; st.pending_source_id = sid; st.pending_explicit = true; st.last_error = "";
        } else {
          if (st.pending_start_ms != null && st.pending_source_id && st.pending_source_id !== sid) {
            st.last_error = `进行中段属于 ${st.pending_source_id}，先回那场收尾或清空`; await setState(st);
            sendResponse({ ok: false, error: st.last_error }); return;
          }
          if (st.pending_start_ms == null) { st.last_error = "还没有标记开始（Alt+I）"; await setState(st); sendResponse({ ok: false, error: st.last_error }); return; }
          if (p.current_ms <= st.pending_start_ms) { st.last_error = `结束 ${fmtMs(p.current_ms)} 不晚于开始 ${fmtMs(st.pending_start_ms)}，未记段`; await setState(st); sendResponse({ ok: false, error: st.last_error }); return; }
          (st.bySource[sid] = st.bySource[sid] || []).push(
            { start_ms: st.pending_start_ms, end_ms: p.current_ms, scene_code: st.scene_code });
          st.pending_start_ms = p.current_ms; st.pending_source_id = sid; st.pending_explicit = false; // 连续切段：结束点即下一段开始（导出不自动收尾）
          st.last_error = "";
        }
        await setState(st); sendResponse({ ok: true, current_ms: p.current_ms });
      } else if (msg.type === "DELETE_SEG") {
        const arr = st.bySource[sid] || []; arr.splice(msg.index, 1);
        st.bySource[sid] = arr; await setState(st); sendResponse({ ok: true });
      } else if (msg.type === "CLEAR_SOURCE") {
        delete st.bySource[sid];
        if (!st.pending_source_id || st.pending_source_id === sid) { st.pending_start_ms = null; st.pending_source_id = ""; st.pending_explicit = null; }
        await setState(st); sendResponse({ ok: true });
      } else if (msg.type === "IMPORT_SEGMENTS") {
        const parsed = parseSegmentsCsv(msg.text);
        let imported = 0;
        for (const [k, v] of Object.entries(parsed)) { st.bySource[k] = v; imported += v.length; }
        await setState(st); sendResponse({ ok: true, imported, sources: Object.keys(parsed) });
      } else if (msg.type === "EXPORT_SEGMENTS") {
        if (!sid) { sendResponse({ ok: false, error: "未识别 source_id，请在弹窗填写并保存" }); return; }
        const segs = st.bySource[sid] || [];
        let closedPending = false, warning = "";
        if (st.pending_start_ms != null) {
          const belongs = !st.pending_source_id || st.pending_source_id === sid;
          const p = belongs && tab ? await probeTime(tab.id) : null;
          const plan = planPendingClose({ pending_start_ms: st.pending_start_ms,
            pending_source_id: st.pending_source_id, pending_explicit: st.pending_explicit,
            sid, segments: segs, current_ms: p ? p.current_ms : null });
          if (plan.action === "close") { // Alt+I 明确开始的段：按当前播放时间收尾入账
            segs.push({ start_ms: st.pending_start_ms, end_ms: p.current_ms, scene_code: st.scene_code });
            st.bySource[sid] = segs; st.pending_start_ms = null; st.pending_source_id = ""; st.pending_explicit = null;
            closedPending = true; await setState(st);
          } else if (plan.warning) warning = plan.warning;
        }
        if (!segs.length) {
          sendResponse({ ok: false, error: warning ||
            `本场（${sid}）暂无已完成段：先 Alt+I 开始、Alt+O 结束至少一段` }); return;
        }
        sendResponse({ ok: true, count: segs.length, issues: validateSegments(segs),
          closedPending, warning, filename: "segments.csv", csv: buildSegmentsCsv(sid, segs) });
      } else if (msg.type === "EXPORT_REGISTRY") {
        const f = { ...msg.form, source_id: sid };
        sendResponse({ ok: true, files: [
          { filename: "sources.csv", csv: buildSourcesRow(f) },
          { filename: "matches.csv", csv: buildMatchesRow(f) }] });
      } else if (msg.type === "TOGGLE_PANEL") {
        if (tab) await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_PANEL" }, { frameId: 0 }).catch(async () => {
          await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["common.js", "content.js"] });
          await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_PANEL" }, { frameId: 0 });
        });
        sendResponse({ ok: true });
      }
    } catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
  })();
  return true;
});
