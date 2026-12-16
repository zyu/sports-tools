// 在视频回放页截取当前帧（原生分辨率），并粗算整图过曝/死黑比例。
// v1.9.0：支持腾讯视频 / 咪咕视频——内容脚本注入全部 frame（含播放器 iframe），
// 先 PROBE 各 frame 的候选视频再由 background 选最优 frame 定向抓取；
// 选视频按平台播放器容器 + 正在播放 + 面积 + 时长打分，避开推荐位静音小窗。
// 注意：DRM 保护的流（如部分平台的 EME 加密流）画到 canvas 上会是黑帧；跨域无 CORS 的流会让 canvas 被污染而无法导出。
// 两种情况都会明确报错/警告，不会静默存一张废图。

function detectPlatform() {
  const h = location.hostname || "";
  if (/(^|\.)qq\.com$/.test(h)) return "tencent";
  if (/(^|\.)miguvideo\.com$/.test(h)) return "migu";
  return "generic";
}

// 各平台正片播放器容器的常见选择器（命中加分）
const PLATFORM_CONTAINERS = {
  tencent: [".txp_player", "#txp_player_container", ".txp-container", "#player-container", ".player-container", ".video_player_container"],
  migu: [".app-player", ".migu-player", "#player", ".player-wrap", ".video-player", ".player_container"],
  generic: []
};

function inPlayerContainer(v, platform) {
  const sels = PLATFORM_CONTAINERS[platform] || [];
  for (const s of sels) {
    try { if (v.closest && v.closest(s)) return true; } catch (e) { /* 选择器异常忽略 */ }
  }
  return false;
}

// 候选视频打分：正片通常在播放器容器内、正在播放、面积大、时长长；
// 推荐位/信息流预览多为静音 + 循环 + 小窗，扣分。
function scoreVideo(v, platform) {
  let s = 0;
  const area = (v.videoWidth || 0) * (v.videoHeight || 0);
  s += Math.min(area / 10000, 200);
  if (!v.paused && !v.ended) s += 500;
  if (v.duration && v.duration > 120) s += 200;
  if (v.duration && v.duration > 1800) s += 100;
  if (v.muted && v.loop) s -= 300;
  if (inPlayerContainer(v, platform)) s += 400;
  if (v.videoWidth >= 1280) s += 50;
  return s;
}

function candidateVideos(platform) {
  return Array.from(document.querySelectorAll("video")).filter(v => v.videoWidth > 0 && v.videoHeight > 0);
}

function pickVideo(platform) {
  const vids = candidateVideos(platform);
  if (!vids.length) return null;
  vids.sort((a, b) => scoreVideo(b, platform) - scoreVideo(a, platform));
  return vids[0];
}

function probe(platformOverride) {
  const platform = platformOverride && platformOverride !== "auto" ? platformOverride : detectPlatform();
  const v = pickVideo(platform);
  if (!v) return { has: false, platform: detectPlatform(), href: location.href };
  return {
    has: true,
    score: scoreVideo(v, platform),
    width: v.videoWidth, height: v.videoHeight,
    duration: Math.round(v.duration || 0),
    playing: !v.paused && !v.ended,
    platform: detectPlatform(),
    href: location.href
  };
}

function captureFrame(platformOverride) {
  const platform = platformOverride && platformOverride !== "auto" ? platformOverride : detectPlatform();
  const v = pickVideo(platform);
  if (!v) return { error: "本页没有找到已加载出画面的视频元素，请先播放视频" };
  const canvas = document.createElement("canvas");
  canvas.width = v.videoWidth;
  canvas.height = v.videoHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(v, 0, 0, canvas.width, canvas.height);

  let dataUrl;
  try {
    dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  } catch (e) {
    return { error: "画面被浏览器保护，无法导出（跨域或 DRM 限制）：请换同场次的开放片源，或下载视频后用本地抽帧脚本处理" };
  }

  // 粗采样：全黑检测 + 过曝/死黑比例（§7 clip_hi / clip_lo，0–1）
  let isBlack = false, clip_hi = "—", clip_lo = "—";
  try {
    const step = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / 240));
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let total = 0, hi = 0, lo = 0, sum = 0;
    for (let y = 0; y < canvas.height; y += step) {
      for (let x = 0; x < canvas.width; x += step) {
        const i = (y * canvas.width + x) * 4;
        const lum = (img[i] + img[i + 1] + img[i + 2]) / 3;
        sum += lum; total++;
        if (lum >= 250) hi++;
        if (lum <= 5) lo++;
      }
    }
    if (total) {
      isBlack = (sum / total) < 2;
      clip_hi = String(Math.round((hi / total) * 1000) / 1000);
      clip_lo = String(Math.round((lo / total) * 1000) / 1000);
    }
  } catch (e) { /* 采样失败不阻断截图，clip 留 — 待入库脚本计算 */ }

  return {
    dataUrl, isBlack, clip_hi, clip_lo,
    width: v.videoWidth,
    height: v.videoHeight,
    timestamp_ms: Math.round(v.currentTime * 1000),
    duration_sec: Math.round(v.duration || 0),
    pageUrl: location.href,
    pageTitle: document.title || "",
    platform: detectPlatform()
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "PROBE_FRAME") {
    try { sendResponse(probe(msg.platform)); }
    catch (e) { sendResponse({ has: false, error: String((e && e.message) || e) }); }
    return;
  }
  if (msg.type !== "CAPTURE_FRAME") return;
  try {
    sendResponse(captureFrame(msg.platform));
  } catch (e) {
    sendResponse({ error: String((e && e.message) || e) });
  }
});
