const API = "http://127.0.0.1:18766";
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "api") {  // 扩展源 fetch localhost，不受页面混合内容/PNA 限制
    fetch(API + msg.path, {method: "POST",
      headers: {"Content-Type": "application/json"}, body: JSON.stringify(msg.body)})
      .then(r => r.json()).then(sendResponse).catch(() => sendResponse({}));
    return true;
  }
  if (msg.type !== "shot") return;
  chrome.tabs.captureVisibleTab(sender.tab.windowId, {format: "jpeg", quality: 92},
    dataUrl => sendResponse({ok: !!dataUrl, black: true, shot: true,
      current_ms: msg.current_ms, rect: msg.rect, dpr: msg.dpr,
      error: chrome.runtime.lastError ? chrome.runtime.lastError.message : null,
      data_url: dataUrl || null}));
  return true;
});
