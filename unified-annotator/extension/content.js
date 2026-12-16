// 桥接：上报正片播放状态给本地面板，执行面板下发的截帧指令
const API = "http://127.0.0.1:18766";
function bestVideo() {
  const vids = [...document.querySelectorAll("video")].filter(v => v.duration > 0);
  const score = v => { const r = v.getBoundingClientRect();
    let s = Math.min(r.width * r.height / 10000, 200);
    if (!v.paused && !v.ended) s += 500;
    if (v.duration > 600) s += 300; else if (v.duration > 60) s += 100;
    if (v.muted && v.loop) s -= 400;
    return s; };
  return vids.sort((a, b) => score(b) - score(a))[0] || null;
}
async function tick() {
  if (window.top !== window && !bestVideo()) return;
  const v = bestVideo();
  const state = v ? {ok: true, url: location.href,
      current_ms: Math.round(v.currentTime * 1000),
      duration_ms: Math.round(v.duration * 1000), paused: v.paused}
    : {ok: false, url: location.href, videos: document.querySelectorAll("video").length};
  try {
    const r = await fetch(API + "/state", {method: "POST",
      headers: {"Content-Type": "application/json"}, body: JSON.stringify(state)});
    const cmd = await r.json();
    if (cmd && cmd.action === "capture" && v) {
      let out;
      try {
        const c = document.createElement("canvas");
        c.width = v.videoWidth; c.height = v.videoHeight;
        const ctx = c.getContext("2d"); ctx.drawImage(v, 0, 0);
        let black = true;
        outer: for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 8; gx++) {
          const d = ctx.getImageData(Math.floor(c.width*(gx+.5)/8),
                                     Math.floor(c.height*(gy+.5)/8), 1, 1).data;
          if (d[0]+d[1]+d[2] > 12) { black = false; break outer; } }
        const rct = v.getBoundingClientRect();
        out = {ok: true, black, current_ms: Math.round(v.currentTime * 1000),
               rect: {x: rct.x, y: rct.y, w: rct.width, h: rct.height},
               dpr: window.devicePixelRatio,
               data_url: black ? null : c.toDataURL("image/jpeg", 0.92)};
      } catch (e) { out = {ok: false, error: String(e)}; }
      if (out.black || !out.ok) {  // 黑帧/跨域：请 background 截可见区
        chrome.runtime.sendMessage({type: "shot", rect: out.rect, dpr: out.dpr,
          current_ms: out.current_ms}, resp => {
            fetch(API + "/capture_result", {method: "POST",
              headers: {"Content-Type": "application/json"},
              body: JSON.stringify(resp || out)});
          });
      } else {
        fetch(API + "/capture_result", {method: "POST",
          headers: {"Content-Type": "application/json"}, body: JSON.stringify(out)});
      }
    }
  } catch (e) { /* 面板没开就静默 */ }
}
setInterval(tick, 500);
