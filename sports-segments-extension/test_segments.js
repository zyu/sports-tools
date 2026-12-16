// node test_segments.js — 导入/导出/校验/登记行 回归测试
const fs = require("fs"), path = require("path"), assert = require("assert");
const C = require("./common.js");
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("PASS", name); }
  catch (e) { console.log("FAIL", name, "-", e.message); process.exitCode = 1; } };

t("咪咕URL识别source_id", () => {
  assert.strictEqual(C.sourceIdFromUrl("https://www.miguvideo.com/p/detail/957542916"), "src_migu_957542916");
  assert.strictEqual(C.sourceIdFromUrl("https://www.miguvideo.com/p/detail/964837503?from=search"), "src_migu_964837503");
  assert.strictEqual(C.sourceIdFromUrl("https://example.com/x"), "");
});
t("导出格式:BOM+表头+seg_no重编+排序", () => {
  const csv = C.buildSegmentsCsv("src_migu_1", [
    { start_ms: 5000, end_ms: 9000, scene_code: "S02" },
    { start_ms: 0, end_ms: 5000, scene_code: "S05" }]);
  assert.ok(csv.startsWith("\uFEFF" + C.SEG_HEADER + "\n"));
  assert.ok(csv.includes("src_migu_1,1,0,5000,S05\nsrc_migu_1,2,5000,9000,S02\n"));
});
t("导入→导出往返一致(样例268段)", () => {
  const sample = fs.readFileSync(path.join(process.env.HOME, "workspace/user/files/segments.csv"), "utf8");
  const parsed = C.parseSegmentsCsv(sample);
  let total = 0;
  for (const [sid, segs] of Object.entries(parsed)) {
    total += segs.length;
    const orig = sample.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.startsWith(sid + ","));
    const rebuilt = C.buildSegmentsCsv(sid, segs).replace(/^\uFEFF/, "").split("\n").filter((l) => l.startsWith(sid + ","));
    assert.deepStrictEqual(rebuilt, orig, sid);
  }
  assert.strictEqual(total, 268);
});
t("导入表头错误时报错", () => assert.throws(() => C.parseSegmentsCsv("a,b,c\n1,2,3"), /表头不符/));
t("校验:缝隙/重叠/非法码/end<=start", () => {
  const issues = C.validateSegments([
    { start_ms: 0, end_ms: 1000, scene_code: "S01" },
    { start_ms: 2000, end_ms: 3000, scene_code: "S99" },
    { start_ms: 2500, end_ms: 2400, scene_code: "S02" }]);
  assert.strictEqual(issues.length, 4, issues.join(";"));
  assert.deepStrictEqual(C.validateSegments([
    { start_ms: 0, end_ms: 1000, scene_code: "S01" },
    { start_ms: 1000, end_ms: 2000, scene_code: "S02" }]), []);
});
t("连续切段模拟:结束点=下一段开始", () => {
  // 模拟 background 的 MARK_START/MARK_END 状态机
  let pending = null; const segs = []; let scene = "S05";
  const start = (ms) => pending = ms;
  const end = (ms) => { assert.ok(ms > pending); segs.push({ start_ms: pending, end_ms: ms, scene_code: scene }); pending = ms; };
  start(0); end(495000); scene = "S02"; end(577000); scene = "S01"; end(597000);
  assert.deepStrictEqual(C.validateSegments(segs), []);
  assert.ok(C.buildSegmentsCsv("src_migu_957542067", segs).includes("src_migu_957542067,2,495000,577000,S02"));
});
t("sources/matches表头与样例一致", () => {
  const head = (f) => fs.readFileSync(path.join(process.env.HOME, "workspace/user/files", f), "utf8")
    .replace(/^\uFEFF/, "").split(/\r?\n/)[0].trim();
  assert.strictEqual(C.buildSourcesRow({ source_id: "src_migu_957542916" }).replace(/^\uFEFF/, "").split("\n")[0], head("sources.csv"));
  assert.strictEqual(C.buildMatchesRow({ source_id: "src_migu_957542916" }).replace(/^\uFEFF/, "").split("\n")[0], head("matches.csv"));
});
t("登记行内容:URL由素材号拼", () => {
  const row = C.buildSourcesRow({ source_id: "src_migu_957542916", league_code: "EPL", season_code: "2526" });
  assert.ok(row.includes("src_migu_957542916,咪咕,957542916,https://www.miguvideo.com/p/detail/957542916"));
});
t("导出收尾判定:explicit自动收尾/continuous不造垃圾段/跨场不串", () => {
  const base = { sid: "src_migu_1", segments: [{ start_ms: 0, end_ms: 5000, scene_code: "S02" }] };
  // Alt+I 开始、未结束、视频在播 -> 自动收尾
  assert.strictEqual(C.planPendingClose({ ...base, pending_start_ms: 5000, pending_source_id: "src_migu_1", pending_explicit: true, current_ms: 9000 }).action, "close");
  // Alt+O 刚结束一段、视频继续播 30s 后导出 -> 不自动收尾，只提醒（v1.0.1 会多出一段）
  const cont = C.planPendingClose({ ...base, pending_start_ms: 5000, pending_source_id: "src_migu_1", pending_explicit: false, current_ms: 35000 });
  assert.strictEqual(cont.action, "warn_continuous"); assert.ok(cont.warning.includes("未计入"));
  // 刚结束就导出（暂停在结束点）-> 无提醒
  assert.strictEqual(C.planPendingClose({ ...base, pending_start_ms: 5000, pending_source_id: "src_migu_1", pending_explicit: false, current_ms: 5000 }).action, "none");
  // 进行中段属于另一场 -> 不串进本场
  assert.strictEqual(C.planPendingClose({ ...base, pending_start_ms: 5000, pending_source_id: "src_migu_2", pending_explicit: true, current_ms: 9000 }).action, "warn_other");
  // explicit 但读不到播放时间 -> 明确报收不了尾，不误报暂无段
  const un = C.planPendingClose({ ...base, segments: [], pending_start_ms: 5000, pending_source_id: "src_migu_1", pending_explicit: true, current_ms: null });
  assert.strictEqual(un.action, "unclosable"); assert.ok(un.warning.includes("没读到播放时间"));
  // 旧版状态无 explicit 标记：pending 正好接在已完成段尾 -> 按 continuous；接不上 -> 按 explicit
  assert.strictEqual(C.planPendingClose({ ...base, pending_start_ms: 5000, pending_source_id: "", pending_explicit: null, current_ms: 35000 }).action, "warn_continuous");
  assert.strictEqual(C.planPendingClose({ ...base, segments: [], pending_start_ms: 5000, pending_source_id: "", pending_explicit: null, current_ms: 9000 }).action, "close");
  assert.strictEqual(C.planPendingClose({ ...base, pending_start_ms: null, current_ms: 9000 }).action, "none");
});
console.log(`\n${pass} passed`);
