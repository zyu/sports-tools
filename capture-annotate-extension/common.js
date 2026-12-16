// V3.0 共享逻辑：43 列定义、枚举、命名、CSV 组装。popup / annotator / background 共用。
(function (g) {
  "use strict";

  // §1.3 固定 43 列，顺序不得增删改
  const IMG_HEADER = ["image_id","file_name","subject_id","league_code","season_code","stage_code","round_no","match_date","home_code","away_code","match_seq","period","timestamp_ms","source_id","scene_code","object_class","bbox_x1","bbox_y1","bbox_x2","bbox_y2","face_x1","face_y1","face_x2","face_y2","yaw","occl","occl_part","watermark_overlay","is_original","width","height","shot_size","face_px","sharp","clip_hi","clip_lo","sharp_face","clip_hi_face","clip_lo_face","usable_face","usable_body","action_primary","action_secondary"];

  const LEAGUES = ["EPL","ESP","ITA","GER","FRA","CSL","WSL","LGF","NBA","CBA","UCL","UEL","UECL","AFC","UNL","WCQ","UWCL","WNBA","WCBA","EUR","ACQ","CTTSL","UC","ATP","WTA","WTT","BWF"];
  const STAGES = ["REG","PO","CUP","LGS","R128","R64","R32","R16","QF","SF","F","RR","PS","3RD","PRE","ASG"];
  const SCENES = [["S01","比赛特写"],["S02","比赛中景"],["S03","庆祝/情绪"],["S04","替补席/教练席"],["S05","入场/通道"],["S06","采访/发布会"],["S07","训练/热身"],["S08","场外/生活"],["S09","演播室/主持台"],["S10","执法"]];
  const OBJECT_CLASSES = ["person","team_logo","event_logo","jersey","equipment","trophy","scoreboard"];
  const PERIODS = ["pre","H1","H2","Q1","Q2","Q3","Q4","OT","post","off"];
  const YAWS = ["front","q34","side","back"];
  const OCCL_PARTS = ["none","body","face","both"];
  const WATERMARKS = ["none","角标","台标","全屏","多重","压主体"];
  const ORIGINALS = ["原图","裁切","拼接","截图"];
  const ACTIONS = [
    ["G1 通用姿态", [["AC01","站立/静止"],["AC02","坐姿"],["AC03","蹲/跪/半跪"],["AC04","行进/移动中"],["AC05","倒地/躺卧"],["AC06","腾空/双脚离地"]]],
    ["G2 项目专项", [["AC07","控球（手持/脚下）"],["AC08","投篮/射门出手"],["AC09","罚球/点球"],["AC10","踢球/触球"],["AC11","争顶/头球"],["AC12","篮下上篮/扣篮"],["AC13","手持球拍"]]],
    ["G3 庆祝与情绪", [["AC14","双臂张开/高举"],["AC15","握拳/振臂"],["AC16","鼓掌"],["AC17","抱头/掩面"],["AC18","拥抱/击掌（多人）"],["AC19","举奖杯/举物"]]],
    ["G4 裁判与场边", [["AC20","示意手势/举旗"],["AC21","出牌/举牌"]]],
    ["G5 兜底", [["AC22","看不清/被遮挡"],["AC23","不在表内/难取舍"],["AC24","非 person 行/无动作"]]]
  ];
  // matches.csv 模板 16 列（本项目上一交付件），导入行按此解析
  const MATCH_HEADER = ["league_code","season_code","stage_code","round_no","match_date","home_code","away_code","match_seq","neutral_venue","player_a","player_b","draw_size","court","source_id","pool","split"];
  const META_KEYS = ["league_code","season_code","stage_code","round_no","match_date","home_code","away_code","match_seq","player_a","player_b","source_id","pool","split"];

  function round3(x) { return Math.round(x * 1000) / 1000; }
  function fmtCoord(x) { // 与规格样例一致：0.547 形式，最多 3 位小数
    const v = round3(x);
    return String(v);
  }
  function pad(n, w) { return String(n).padStart(w, "0"); }

  // §2.4 frame_id：<league>_<season>_<home>_<away>_m<轮次3位>_t<毫秒>
  // 个人项目 home/away 为 — 时用 player_a/player_b 代替（规格未给个人项目 frame_id 样例，暂行规则，见 README）
  function matchKey(meta) {
    const home = (meta.home_code && meta.home_code !== "—") ? meta.home_code : (meta.player_a || "—");
    const away = (meta.away_code && meta.away_code !== "—") ? meta.away_code : (meta.player_b || "—");
    return [meta.league_code || "XXX", meta.season_code || "0000", home, away, "m" + pad(parseInt(meta.round_no || "1", 10) || 1, 3)].join("_");
  }
  function frameId(meta, timestamp_ms) { return matchKey(meta) + "_t" + Math.round(timestamp_ms); }

  // shot_size 暂行阈值（规格只说“按框高算”，未给阈值；样例框高 0.277→MS 与本规则一致，见 README 待确认项）
  function shotSize(boxH) {
    if (boxH >= 0.6) return "CU";
    if (boxH >= 0.2) return "MS";
    if (boxH >= 0.08) return "WS";
    return "FAR";
  }

  function csvCell(v) {
    v = (v === null || v === undefined) ? "" : String(v);
    return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function buildCsv(rows) {
    const lines = [IMG_HEADER.join(",")].concat(rows.map(r => IMG_HEADER.map(h => csvCell(r[h])).join(",")));
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }
  // 解析一行分隔文本：自动识别 Excel/WPS 复制的 Tab 或 CSV 逗号（沿用旧插件已实测逻辑）
  function splitDelimited(line) {
    const delim = line.includes("\t") ? "\t" : ",";
    const out = []; let cur = "", inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === delim) { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }
  function normalizeDate(v) {
    const m = String(v || "").match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : v;
  }

  // ---- 保存即交付的计算（原“入库脚本”职责，插件内完成） ----
  // labels 的 cls 编号：规格未给映射，按对象类在 §5.1 中的顺序编号（person=0 … scoreboard=6），见 README 待确认项
  const CLASS_ID = { person: 0, team_logo: 1, event_logo: 2, jersey: 3, equipment: 4, trophy: 5, scoreboard: 6 };
  // 清晰度：灰度图拉普拉斯方差（越大越清晰）。gray 为一维数组（行优先），w/h 为其宽高
  function laplacianVariance(gray, w, h) {
    if (w < 3 || h < 3) return 0;
    let n = 0, sum = 0, sum2 = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
        sum += lap; sum2 += lap * lap; n++;
      }
    }
    if (!n) return 0;
    const mean = sum / n;
    return Math.max(0, sum2 / n - mean * mean);
  }
  // usable_body（§3.3「出现」门槛）：可见面积 ≥ 画面 3%，且（脸短边 ≥80px 或人框高 ≥ 画面 20%）
  function usableBody(box, facePx) {
    const area = (box.x2 - box.x1) * (box.y2 - box.y1);
    const hRatio = box.y2 - box.y1;
    return (area >= 0.03 && (hRatio >= 0.2 || (facePx !== "—" && Number(facePx) >= 80))) ? "1" : "0";
  }
  // usable_face：有脸框、脸短边 ≥80px、且不是背对镜头
  function usableFace(hasFace, facePx, yaw) {
    return (hasFace && facePx !== "—" && Number(facePx) >= 80 && yaw !== "back") ? "1" : "0";
  }
  // 人脸（头）单独成类：labels 里必须与人体区分。追加为 7，排在七类（0-6）之后，不动已有编号
  const FACE_CLS = 7;
  function yoloLine(cls, x1, y1, x2, y2) {
    const f = n => n.toFixed(6);
    return `${cls} ${f((x1 + x2) / 2)} ${f((y1 + y2) / 2)} ${f(x2 - x1)} ${f(y2 - y1)}`;
  }
  // labels/<frame_id>.txt 的一行：cls cx cy w h（由 images.csv 行的 bbox 换算，6 位小数）
  function labelLine(row) {
    const cls = CLASS_ID[row.object_class];
    if (cls === undefined) return null;
    return yoloLine(cls, Number(row.bbox_x1), Number(row.bbox_y1), Number(row.bbox_x2), Number(row.bbox_y2));
  }
  // 一行 images.csv → labels 的 1~2 行：对象框一行；person 且有脸框时紧跟一行人脸（cls=7）
  function labelLines(row) {
    const lines = [];
    const main = labelLine(row);
    if (main) lines.push(main);
    if (row.object_class === "person" && row.face_x1 && row.face_x1 !== "—") {
      lines.push(yoloLine(FACE_CLS, Number(row.face_x1), Number(row.face_y1), Number(row.face_x2), Number(row.face_y2)));
    }
    return lines;
  }

  // 标准 CSV 全文解析（支持引号、"" 转义、CRLF/LF、首行 BOM），返回字符串数组组成的行数组
  function parseCsv(text) {
    const s = String(text || "").replace(/^\ufeff/, "");
    const rows = []; let row = [], cur = "", inQ = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQ) {
        if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ",") { row.push(cur); cur = ""; }
      else if (ch === "\n") { row.push(cur); cur = ""; rows.push(row); row = []; }
      else if (ch !== "\r") cur += ch;
    }
    if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(r => !(r.length === 1 && r[0] === ""));
  }
  // 由一行 images.csv 数据推导比赛键（批量导入归组用；个人项目 home/away 为 —、推导键与实时键可能不同，标注页另有按 file_name 的兜底查找）
  function rowMatchKey(r) {
    return [r.league_code || "XXX", r.season_code || "0000", r.home_code || "—", r.away_code || "—", "m" + pad(parseInt(r.round_no || "1", 10) || 1, 3)].join("_");
  }

  // 标注页 pointerdown 决策（脸框本就在人框内，命中判定必须看当前画框模式，否则脸框模式下在人框内拖动会误拖人框）：
  // 返回 {action:'drag', gi, kind}（移动/缩放该框）或 {action:'draw'}（给当前组画当前模式的框）
  function decideHit(groups, selIdx, mode, p) {
    const inside = b => !!b && p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2;
    const g = groups[selIdx];
    // 1) 当前组、当前模式的框优先（人框模式下点中脸部区域也算点中人框，因为脸在框内）
    if (g && inside(g[mode])) return { action: "drag", gi: selIdx, kind: mode };
    // 2) 其他组的框：选中那组并拖动点中的框
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      if (gi === selIdx) continue;
      if (inside(groups[gi].face)) return { action: "drag", gi, kind: "face" };
      if (inside(groups[gi].bbox)) return { action: "drag", gi, kind: "bbox" };
    }
    // 3) 当前组的另一种框：脸框模式下在人框内拖动 = 画脸框；人框模式下点中脸框 = 移动人框（无人框时改为画框）
    if (g) {
      const other = mode === "bbox" ? "face" : "bbox";
      if (inside(g[other])) {
        if (mode === "face") return { action: "draw" };
        if (g.bbox) return { action: "drag", gi: selIdx, kind: "bbox" };
        return { action: "draw" };
      }
    }
    return { action: "draw" };
  }

  // 归一化框 <-> 画布像素矩形（Fabric 编辑器用，W/H 为原图宽高）
  function boxToRectProps(box, W, H) {
    return { left: box.x1 * W, top: box.y1 * H, width: (box.x2 - box.x1) * W, height: (box.y2 - box.y1) * H };
  }
  function rectPropsToBox(left, top, width, height, W, H) {
    const cl = (v, a, b) => Math.min(b, Math.max(a, v));
    const x1 = cl(left / W, 0, 1), y1 = cl(top / H, 0, 1);
    const x2 = cl((left + width) / W, 0, 1), y2 = cl((top + height) / H, 0, 1);
    return { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) };
  }

  // 必填校验（标注页弹窗与保存共用）：person 行 subject_id 必填、period 恒必填；返回缺失的字段 id 数组
  function missingRequired(f) {
    const miss = [];
    if (!f) return ["period"];
    if (f.object_class === "person" && !String(f.subject_id || "").trim()) miss.push("subject_id");
    if (!f.period) miss.push("period");
    return miss;
  }

  // 在全部比赛记录里按 file_name 找帧（继续标注用）：返回 {key, rows:[该帧全部行]} 或 null
  function findFrameRows(rowsByMatch, fileName) {
    for (const k of Object.keys(rowsByMatch || {})) {
      const rows = (rowsByMatch[k] || []).filter(r => r.file_name === fileName);
      if (rows.length) return { key: k, rows };
    }
    return null;
  }
  // 由一行 images.csv 数据还原比赛 meta（继续标注时用；pool/split 沿用当前 meta，其余非行内字段清空）
  function metaFromRow(r, base) {
    const m = {};
    for (const k of META_KEYS) m[k] = "";
    for (const k of ["league_code", "season_code", "stage_code", "round_no", "match_date", "home_code", "away_code", "match_seq", "source_id"]) m[k] = r[k] || "";
    m.match_seq = m.match_seq || "1";
    m.pool = (base && base.pool) || "train";
    m.split = (base && base.split) || "S0";
    return m;
  }

  // 从 frame 文件名解析时间戳（_t<毫秒>.jpg），解析不出返回 0
  function frameNameTs(name) {
    const m = String(name || "").match(/_t(\d+)\.jpg$/i);
    return m ? Number(m[1]) : 0;
  }

  g.V3 = { IMG_HEADER, LEAGUES, STAGES, SCENES, OBJECT_CLASSES, PERIODS, YAWS, OCCL_PARTS, WATERMARKS, ORIGINALS, ACTIONS, MATCH_HEADER, META_KEYS, round3, fmtCoord, pad, matchKey, frameId, shotSize, csvCell, buildCsv, splitDelimited, normalizeDate, CLASS_ID, FACE_CLS, laplacianVariance, usableBody, usableFace, labelLine, labelLines, parseCsv, rowMatchKey, decideHit, boxToRectProps, rectPropsToBox, missingRequired, findFrameRows, metaFromRow, frameNameTs };
})(typeof window !== "undefined" ? window : globalThis);
