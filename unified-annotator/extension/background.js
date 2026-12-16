chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== "shot") return;
  chrome.tabs.captureVisibleTab(sender.tab.windowId, {format: "jpeg", quality: 92},
    dataUrl => sendResponse({ok: true, black: true, shot: true,
      current_ms: msg.current_ms, rect: msg.rect, dpr: msg.dpr,
      data_url: dataUrl || null}));
  return true;
});
