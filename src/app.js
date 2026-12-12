(() => {
"use strict";

const api = window.atlasDesktop;
const { DEFAULT_AGE_BANDS, DEFAULT_AGE_PALETTE, PRESET_TEMPLATES, createProjectFromPreset, normalizeDoc } = window.AtlasPresets;
const { cleanXmlText, buildXlsxBase64, buildDocxBase64, buildPdfHtml, parseCsv, buildStandaloneViewerHtml } = window.AtlasExporters;

/* ===================== 1. 基础工具与全局状态 ===================== */
const $ = id => document.getElementById(id);
const copy = x => JSON.parse(JSON.stringify(x));
const uid = () => crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
const el = (tag, text, cls, parent) => {
  const v = document.createElement(tag);
  if (text != null && text !== "") v.textContent = text;
  if (cls) v.className = cls;
  if (parent) parent.append(v);
  return v;
};
const btn = (parent, text, fn, cls = "") => {
  const b = el("button", text, cls, parent);
  b.type = "button";
  b.onclick = fn;
  return b;
};
const todayIso = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
const safeFilename = s => (s || "关系星图").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[ .]+$/, "") || "关系星图";
const escapeHtml = s => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

let appInfo = { name: "关系星图 Atlas", version: "1.0.0", displayVersion: "v1.0", author: "三日" };
let appConfig = { recent: [], autoBackup: { enabled: true, onSave: true, intervalMinutes: 10, maxKeep: 20 }, updateUrl: "", autoCheckUpdate: false };

let doc = null;
let currentFilePath = null;
let currentPassword = null;
let isDirty = false;
let autoSaveTimer = 0;
let autoBackupTimer = 0;
let lastBackupHash = "";

let nodeMap = new Map();
let degreeMap = new Map();
let edgeTypeMap = new Map();
let groupMap = new Map();
let graphEdges = [];
let housemates = new Map();
let auraGroups = [];

// Undo / Redo 历史栈
const MAX_HISTORY = 30;
let undoStack = [], redoStack = [];
function pushHistory(labelText = "") {
  if (!doc) return;
  undoStack.push({ doc: copy(doc), label: labelText });
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack = [];
  syncHistoryButtons();
}
function syncHistoryButtons() {
  $("undoBtn").disabled = !undoStack.length;
  $("redoBtn").disabled = !redoStack.length;
  $("undoBtn").title = undoStack.length ? `撤销：${undoStack.at(-1).label || "上一步"} (Ctrl+Z)` : "撤销 (Ctrl+Z)";
  $("redoBtn").title = redoStack.length ? `重做：${redoStack.at(-1).label || "下一步"} (Ctrl+Shift+Z)` : "重做 (Ctrl+Shift+Z)";
}
function applyDocSnapshot(nextDoc, notice) {
  doc = normalizeDoc(nextDoc);
  rebuildIndexes();
  for (const id of [...points.keys()]) if (!nodeMap.has(id)) points.delete(id);
  for (const n of doc.nodes) {
    if (!points.has(n.id)) {
      const pos = doc.layout?.[n.id];
      points.set(n.id, { id: n.id, x: pos?.[0] ?? 0, y: pos?.[1] ?? 0, vx: 0, vy: 0 });
    }
  }
  circleImages.clear();
  clearPathState();
  hideCard();
  refreshSchemaUI();
  renderAppearance(doc.appearance);
  syncEdgeControls();
  syncControls();
  syncWave();
  refreshSegments();
  syncFilter();
  if ($("detailDlg").open) {
    if (detailId && nodeMap.has(detailId)) fullProfile(detailId);
    else $("detailDlg").close();
  }
  if ($("statsDlg").open) renderStatsTab();
  markDirtyAndSave();
  wake(25);
  if (notice) notify(notice);
}
function doUndo() {
  if (!undoStack.length) return;
  const prev = undoStack.pop();
  redoStack.push({ doc: copy(doc), label: prev.label });
  syncHistoryButtons();
  applyDocSnapshot(prev.doc, "已撤销" + (prev.label ? "：" + prev.label : ""));
}
function doRedo() {
  if (!redoStack.length) return;
  const next = redoStack.pop();
  undoStack.push({ doc: copy(doc), label: next.label });
  syncHistoryButtons();
  applyDocSnapshot(next.doc, "已重做" + (next.label ? "：" + next.label : ""));
}

let noticeTimer = 0;
function notify(message, actionText, actionFn) {
  const t = $("toast");
  t.replaceChildren();
  el("span", message, "", t);
  if (actionText && actionFn) btn(t, actionText, () => { t.hidden = true; actionFn(); }, "primary");
  t.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

/* ===================== 2. 索引、自定义 Schema 与亲属推理 ===================== */
function rebuildIndexes() {
  nodeMap = new Map(doc.nodes.map(n => [n.id, n]));
  edgeTypeMap = new Map(doc.schema.edgeTypes.map(t => [t.id, t]));
  groupMap = new Map(doc.schema.groups.map(g => [g.id, g]));
}
const person = id => nodeMap.get(id);
const neighbors = id => graphEdges.filter(e => e.a === id || e.b === id);
const other = (e, id) => e.a === id ? e.b : e.a;
const pairKey = (a, b) => a < b ? a + "\u0000" + b : b + "\u0000" + a;
const legacyPairKey = (a, b) => JSON.stringify([a, b].sort());
const labelOf = n => n.name + (n.code ? " · " + n.code : "");
const edgeTypeOf = kind => edgeTypeMap.get(kind) || doc.schema.edgeTypes[0] || { id: kind || "other", name: kind || "关系", color: "#95b2e0", style: "solid", arrow: false };

const RECORD_FIELDS = {
  life:     ["在世", "已故"],
  marriage: ["已婚", "未婚", "单身", "离异", "丧偶"],
  activity: ["活跃", "不活跃", "已转会"]
};
const BAPTISM_CHOICES = ["待核实", "已受洗", "未受洗"];
const CONTACT_FIELDS = [
  ["mobile", "手机"],
  ["homePhone", "住家电话"],
  ["extraPhone", "其他电话"],
  ["email", "电邮"],
  ["address", "地址"]
];
const REG_SECTIONS = [
  ["个人登记", [
    ["englishName", "英文姓名"], ["sex", "性别"], ["birthDate", "出生日期", "date"],
    ["birthplace", "出生地点"], ["nationality", "国籍"], ["identityNo", "身份证／出生证号码"],
    ["marriageDate", "结婚日期", "date"], ["occupation", "职业"], ["education", "教育程度"],
    ["church", "所属教会"], ["religion", "宗教"], ["deathDate", "去世日期", "date"]
  ]],
  ["洗礼与坚信礼", [
    ["baptismStatus", "洗礼情况", "status"], ["baptismDate", "受洗日期", "date"],
    ["baptismMinister", "洗礼主礼者"], ["baptismPlace", "受洗地点"],
    ["confirmationDate", "坚信礼日期", "date"], ["confirmationMinister", "坚信礼主礼者"],
    ["confirmationPlace", "坚信礼地点"]
  ]],
  ["转会记录", [
    ["transferDate", "过会礼日期", "date"], ["previousChurch", "原属教会"]
  ]],
  ["申请与办公室记录", [
    ["approvedBy", "批准者"], ["approvedDate", "批准日期", "date"],
    ["signer", "签署人（本人或家长）"], ["signedDate", "签署日期", "date"],
    ["identityCopy", "身份证件副本已收", "checkbox"], ["churchCopy", "受洗／坚信／转会证明副本已收", "checkbox"]
  ]]
];

function lifeStatus(n) {
  if (n?.registration?.deathDate || /^(已故|离世|已离世|去世|已去世|过世|已过世)$/.test(n?.life || "")) return "已故";
  const ownDeath = /^(?:本人|他|她)?(?:已经|已)?(?:故|离世|去世|过世|安息主怀)(?:了)?(?:$|[，,\s])/;
  const marked = (n?.memo || "").split(/[。；;\n]/).some(part => {
    const text = part.trim();
    const subject = n?.name && text.startsWith(n.name) ? text.slice(n.name.length).trim() : text;
    return ownDeath.test(subject);
  });
  if (marked) return "已故";
  return n?.life || (doc?.anonymous ? "" : "在世");
}
function memberAge(n) {
  const reg = n.registration || {}, birth = reg.birthDate;
  if (!birth || (lifeStatus(n) === "已故" && !reg.deathDate)) return Number.isInteger(n.age) ? n.age : null;
  const end = lifeStatus(n) === "已故" ? reg.deathDate : todayIso();
  if (end < birth) return null;
  return Number(end.slice(0, 4)) - Number(birth.slice(0, 4)) - (end.slice(5) < birth.slice(5) ? 1 : 0);
}
function ageBand(n) {
  const age = memberAge(n);
  if (age == null || age < 0) return "unknown";
  return DEFAULT_AGE_BANDS.find(b => age <= b[2])[0];
}
function baptismStatus(n) {
  const r = n?.registration || {};
  if (r.baptismDate) return "已受洗";
  return r.baptismStatus || "已受洗";
}
function nodeColor(n) {
  if (lifeStatus(n) === "已故") return doc.colors?.deceased || "#8e99a0";
  if (doc.schema.colorBy === "group") {
    if (n.group && groupMap.has(n.group)) return groupMap.get(n.group).color;
    return "#7ec2bd";
  }
  const key = ageBand(n);
  return doc.colors?.[key] || DEFAULT_AGE_PALETTE.find(p => p[0] === key)?.[2] || "#7ec2bd";
}

// 亲属称谓词典（当开启亲属推定或输入中文称谓时辅助补全）
const TERMS = new Map();
const JUNIOR_TERMS = new Set("儿子 兒子 女儿 女兒 闺女 孩子 子女 养子 养女 养子女 大儿子 二儿子 三儿子 小儿子 大女儿 二女儿 三女儿 小女儿 弟弟 妹妹 弟妹 孙子 孙女 孙辈 外孙 外孙女 孫子 孫女 外孫 外孫女 干女儿 干子女 外甥 外甥女 外甥或外甥女 侄子 侄女 侄辈 儿媳 儿媳妇 女婿 小姨子 子女配偶 手足的子女 妹夫".split(" "));
const SENIOR_REVERSE = new Map();
for (const [names, inv] of [
  ["父亲 父親 爸爸 爸 老爸 母亲 母親 妈妈 媽媽 妈 老妈 父母 家长 双亲 父亲或母亲", "子女"],
  ["养父 养母 养父或养母", "养子女"],
  ["哥哥 姐姐 大姐 二姐 兄长 兄長 姊姊 年长手足", "弟弟或妹妹"],
  ["爷爷 奶奶 爺爺 祖父 祖母 外公 外婆 外祖父 外祖母 姥姥 姥爷 祖辈", "孙辈"],
  ["阿姨 亲阿姨 姨妈 舅舅", "外甥或外甥女"],
  ["姑姑 叔叔 伯父", "侄辈"],
  ["公公 家婆 婆婆 公公或婆婆", "儿媳妇"],
  ["岳父 岳母", "女婿"],
  ["干妈 干爸 干爸或干妈", "干子女"],
  ["配偶的家长", "子女配偶"],
  ["父母的手足", "手足的子女"]
]) for (const t of names.split(" ")) SENIOR_REVERSE.set(t, inv);

for (const [names, kind, caption, inverse = "", side = ""] of [
  ["儿子 兒子", "direct", "亲子", "父亲或母亲", "子"],
  ["女儿 女兒 闺女", "direct", "亲子", "父亲或母亲", "女"],
  ["孩子 子女", "direct", "亲子", "父亲或母亲"],
  ["父亲 父親 爸爸 爸 老爸", "direct", "亲子", "子女", "父"],
  ["母亲 母親 妈妈 媽媽 妈 老妈", "direct", "亲子", "子女", "母"],
  ["父母 父亲或母亲 双亲", "direct", "亲子", "子女"],
  ["大儿子 二儿子 三儿子 小儿子 大女儿 二女儿 三女儿 小女儿", "direct", "", "父亲或母亲"],
  ["养女 养子 养子女", "direct", "收养关系", "养父或养母"],
  ["养父 养母", "direct", "收养关系", "养子女"],
  ["爷爷 奶奶 祖父 祖母 爺爺 外公 外婆 外祖父 外祖母 姥姥 姥爷 祖辈", "grand", "祖孙", "孙辈"],
  ["孙子 孙女 外孙 外孙女 孫子 孫女 外孫 外孫女 孙辈", "grand", "祖孙", "祖辈"],
  ["丈夫 老公 妻子 老婆 太太 配偶", "spouse", "夫妻", "配偶"],
  ["兄长 兄長 姊姊 兄弟 姐妹 手足 兄弟姐妹 年长手足", "sibling", "兄弟姐妹", "手足"],
  ["哥哥 弟弟 姐姐 妹妹 大姐 二姐", "sibling", "", "手足"],
  ["堂哥 堂弟 堂姐 堂妹 堂兄 堂亲", "kin", "堂亲", "堂亲"],
  ["表哥 表弟 表姐 表妹 表兄 表亲", "kin", "表亲", "表亲"],
  ["叔叔 伯父 姑姑 舅舅 侄子 侄女 外甥 外甥女", "kin", "其他亲属"],
  ["亲阿姨 阿姨 姨妈", "kin", "姨甥", "外甥或外甥女"],
  ["妹夫", "kin", "妹夫", "妻子的兄姐"],
  ["小姨子 小舅子", "kin", "姻亲", "姐夫"],
  ["小姑子 小叔子", "kin", "姻亲", "嫂子"],
  ["姐夫 嫂子 手足的配偶", "kin", "姻亲", "配偶的手足"],
  ["配偶的手足", "kin", "姻亲", "手足的配偶"],
  ["亲家", "kin", "亲家", "亲家"],
  ["岳父 岳母", "kin", "姻亲", "女婿"],
  ["女婿", "kin", "姻亲", "岳父或岳母"],
  ["公公", "kin", "姻亲", "儿媳妇"],
  ["家婆 婆婆", "kin", "婆媳", "儿媳妇"],
  ["儿媳妇 儿媳", "kin", "姻亲", "公公或婆婆"],
  ["干女儿", "kin", "干亲", "干爸或干妈"],
  ["干妈 干爸", "kin", "干亲", "干子女"],
  ["同工 教会同工", "church", "同工", "同工"],
  ["朋友 好友 老友", "friend", "朋友", "朋友"],
  ["同事 搭档", "colleague", "同事", "同事"],
  ["同学 校友", "classmate", "同学", "同学"],
  ["导师 老师 师父", "mentor", "师徒", "学生"],
  ["学生 徒弟", "mentor", "师徒", "老师"]
]) {
  for (const name of names.split(" ")) TERMS.set(name, { kind, caption: caption || name, inverse, side });
}

function familyDirection(e) {
  const et = edgeTypeOf(e.kind);
  if (["kin", "direct", "sibling", "grand", "family"].includes(e.kind)) {
    for (const [from, to, role] of [[e.a, e.b, e.atA], [e.b, e.a, e.atB]]) {
      if (JUNIOR_TERMS.has(role)) return { from, to, role };
    }
    for (const [junior, senior, role] of [[e.a, e.b, e.atA], [e.b, e.a, e.atB]]) {
      if (SENIOR_REVERSE.has(role)) return { from: senior, to: junior, role: SENIOR_REVERSE.get(role) };
    }
  }
  if (et.arrow) return { from: e.a, to: e.b, role: e.atA || e.caption || "" };
  return null;
}

const cluesText = e => (e.facts || []).map(f => f.kind === "home" ? "登记同住家电话" : "登记同址").join("、");
function edgeName(e) {
  const role = ["kin", "direct", "sibling", "grand"].includes(e.kind) ? familyDirection(e)?.role : null;
  if (e.inferred) return role ? "推定" + role : e.caption;
  return (e.manualCaption && e.caption) || role || e.caption || (e.kind === "clue" && cluesText(e)) || edgeTypeOf(e.kind).name;
}
function eConfirmedLabel(e) {
  if (e.inferred) return familyDirection(e)?.role || e.caption.replace(/^推定/, "");
  return e.kind === "clue" ? (e.caption || "") : edgeName(e);
}
function inferTerms(first, second) {
  const a = TERMS.get(first), b = TERMS.get(second), rule = a || b;
  if (!rule) return null;
  const validKind = k => edgeTypeMap.has(k) ? k : (edgeTypeMap.has("family") && ["direct", "grand", "spouse", "sibling", "kin"].includes(k) ? "family" : (edgeTypeMap.has("other") ? "other" : doc.schema.edgeTypes[0]?.id || k));
  const rank = [first, second].find(v => /^(大|二|三|小)(儿子|女儿|姐)$/.test(v));
  if (rank) return { kind: validKind(TERMS.get(rank).kind), caption: rank };
  const roles = [a?.side, b?.side];
  const p = roles.find(r => r === "父" || r === "母"), c = roles.find(r => r === "子" || r === "女");
  return { kind: validKind(rule.kind), caption: p && c ? p + c : c ? "亲子（" + (c === "子" ? "儿子" : "女儿") + "）" : rule.caption };
}
function addressKey(address) {
  const value = (address || "").normalize("NFKC").trim().toUpperCase();
  if (!value || /^(未知|待补|未填|不详|暂无资料|无|N\/A|NONE|UNKNOWN|[-—]+|\d{6})$/.test(value)) return "";
  return value.replace(/[–—]/g, "-").replace(/\bBLOCK\b/g, "BLK").replace(/\bROAD\b/g, "RD")
    .replace(/\bSTREET\b/g, "ST").replace(/\bAVENUE\b/g, "AVE").replace(/\bDRIVE\b/g, "DR")
    .replace(/[\s,.，。]+/g, "");
}

function buildGraphEdges() {
  const edges = new Map(doc.edges.filter(e => nodeMap.has(e.a) && nodeMap.has(e.b)).map(e => [pairKey(e.a, e.b), e]));
  housemates = new Map();
  auraGroups = [];

  // 构建同住或同分组底纹
  if (doc.schema.colorBy === "group") {
    const byGroup = new Map();
    for (const n of doc.nodes) {
      if (n.group && groupMap.has(n.group)) {
        if (!byGroup.has(n.group)) byGroup.set(n.group, []);
        byGroup.get(n.group).push(n.id);
      }
    }
    for (const [gid, ids] of byGroup) {
      if (ids.length > 1) auraGroups.push({ ids, color: groupMap.get(gid).color });
    }
  }

  const addrGroups = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const n of doc.nodes) {
    const k = doc.anonymous ? n.household : addressKey(n.contacts?.address);
    if (k) add(addrGroups, k, n.id);
  }
  for (const g of addrGroups.values()) {
    if (g.size > 1) {
      for (const id of g) housemates.set(id, g);
      if (doc.schema.colorBy !== "group") auraGroups.push({ ids: [...g], color: null });
    }
  }

  // 未启用亲属自动推定引擎时，直接返回显式关系
  if (!doc.schema.enableKinshipInference) {
    return [...edges.values()];
  }

  const skipped = new Set(doc.dismissedFamily || []);
  const parents = new Map(), children = new Map(), childRanks = new Map();
  const pickKind = pref => edgeTypeMap.has(pref) ? pref : (edgeTypeMap.has("family") ? "family" : doc.schema.edgeTypes[0]?.id || pref);

  function propose(a, b, prefKind, caption, reason, atA = "", atB = "") {
    if (a === b) return;
    const key = pairKey(a, b), lKey = legacyPairKey(a, b), base = edges.get(key);
    if (skipped.has(lKey + "|" + caption) || skipped.has(key + "|" + caption)) return;
    if (base && !base.inferred && (base.kind !== "clue" || base.caption || base.atA || base.atB)) return;
    if (base?.inferred && base.caption !== caption && base.caption !== "同住家庭") return;
    if (base?.inferred && base.caption === caption) {
      if (!base.reasons.includes(reason)) base.reasons.push(reason);
      return;
    }
    edges.set(key, { a, b, kind: pickKind(prefKind), atA, atB, caption, inferred: true, reasons: [reason], facts: base?.facts || [] });
  }
  const pairs = (members, fn) => {
    const ids = [...members];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) fn(ids[i], ids[j]);
  };
  for (const g of addrGroups.values()) if (g.size > 1) pairs(g, (a, b) => propose(a, b, "kin", "同住家庭", "登记住址相同"));

  const childRoles = new Set("儿子 兒子 女儿 女兒 闺女 孩子 子女 大儿子 二儿子 三儿子 小儿子 大女儿 二女儿 三女儿 小女儿".split(" "));
  const spouses = new Map(), offspring = new Map(), affinity = [], siblings = new Map(), sexHints = new Map();
  const hint = (id, v) => { if (v) add(sexHints, id, v); };
  const sexOf = id => {
    const val = person(id)?.registration?.sex?.trim();
    if (/^(男|男性|male|m)$/i.test(val)) return "男";
    if (/^(女|女性|female|f)$/i.test(val)) return "女";
    const h = sexHints.get(id);
    return h?.size === 1 ? [...h][0] : "";
  };
  const siblingRole = /^(哥哥|兄长|兄長|姐姐|姊姊|大姐|二姐|弟弟|妹妹|弟妹|兄弟|姐妹|手足|年长手足|弟弟或妹妹)$/;

  for (const edge of doc.edges) {
    if (!nodeMap.has(edge.a) || !nodeMap.has(edge.b)) continue;
    if (edge.kind === "spouse" && !/前夫|前妻|离异|离婚|曾为夫妻/.test([edge.atA, edge.atB, edge.caption].join(" "))) {
      add(spouses, edge.a, edge.b); add(spouses, edge.b, edge.a);
    }
    const d = familyDirection(edge);
    for (const [id, role] of [[edge.b, edge.atA], [edge.a, edge.atB]]) {
      if (/^(?:[大二三小]?儿子|兒子|父亲|父親|爸爸|丈夫|老公|岳父|公公|女婿|哥哥|弟弟)$/.test(role)) hint(id, "男");
      if (/^(?:[大二三小]?女儿|女兒|母亲|母親|妈妈|妻子|太太|老婆|岳母|儿媳妇?|家婆|婆婆|姐姐|妹妹)$/.test(role)) hint(id, "女");
    }
    if (edge.kind === "sibling" || (edge.kind === "kin" && (siblingRole.test(edge.atA) || siblingRole.test(edge.atB)))) {
      add(siblings, edge.a, edge.b); add(siblings, edge.b, edge.a);
    }
    if (edge.kind === "kin" && d && /^(女婿|儿媳|儿媳妇)$/.test(d.role)) affinity.push(d);
    if (edge.kind !== "direct" || !d || !childRoles.has(d.role) || /养|干|继/.test((edge.atA || "") + (edge.atB || ""))) continue;
    add(parents, d.to, d.from); add(children, d.from, d.to);
    offspring.set(pairKey(d.from, d.to), d.role);
    const rank = /^(大|二|三|小)(儿子|女儿)$/.exec(d.role);
    if (rank) childRanks.set(pairKey(d.from, d.to), { order: ["大", "二", "三", "小"].indexOf(rank[1]), gender: rank[2] });
  }
  const partnerOf = id => { const g = spouses.get(id); if (g?.size !== 1) return null; const [p] = g; return spouses.get(p)?.size === 1 ? p : null; };
  const through = (a, b) => { const e = edges.get(pairKey(a, b)); return (person(a)?.name || "") + "与" + (person(b)?.name || "") + "的「" + (e ? edgeName(e) : "") + "」"; };
  function addParent(parent, child, role, reason) {
    if (parent === child || offspring.has(pairKey(parent, child)) || parents.get(child)?.size >= 2 || siblings.get(parent)?.has(child)) return;
    const known = parents.get(child);
    if (known?.size === 1 && partnerOf([...known][0]) && partnerOf([...known][0]) !== parent) return;
    const pending = [child], seen = new Set(pending);
    for (const id of pending) for (const next of children.get(id) || []) { if (next === parent) return; if (!seen.has(next)) { seen.add(next); pending.push(next); } }
    const inv = sexOf(parent) === "男" ? "父亲" : sexOf(parent) === "女" ? "母亲" : "家长";
    propose(parent, child, "direct", "推定亲子", reason, role, inv);
    const e = edges.get(pairKey(parent, child));
    if (e?.inferred && e.caption === "推定亲子" && e.a === parent) {
      add(parents, child, parent); add(children, parent, child); offspring.set(pairKey(parent, child), role);
      if (role === "女儿" || role === "儿子") hint(child, role === "女儿" ? "女" : "男");
    }
  }
  for (const [child, group] of parents) if (group.size === 2) {
    const [a, b] = group; if (parents.get(a)?.has(b) || parents.get(b)?.has(a)) continue;
    propose(a, b, "spouse", "推定夫妻", "两人都登记为" + person(child).name + "的父母", "配偶", "配偶");
  }
  for (const { from: elder, to: inlaw, role } of affinity) {
    const child = partnerOf(inlaw), daughter = role === "女婿";
    if (!child || sexOf(child) === (daughter ? "男" : "女")) continue;
    addParent(elder, child, daughter ? "女儿" : "儿子", through(elder, inlaw) + "，以及" + through(inlaw, child));
  }
  for (const [child, group] of parents) {
    if (group.size !== 1) continue;
    const [parent] = group, partner = partnerOf(parent);
    if (!partner || partner === child) continue;
    const role = offspring.get(pairKey(parent, child));
    addParent(partner, child, /儿子|兒子/.test(role) ? "儿子" : /女儿|女兒|闺女/.test(role) ? "女儿" : "子女", through(partner, parent) + "，以及" + through(parent, child));
  }
  for (const [parent, group] of children) {
    pairs(group, (a, b) => {
      const ra = childRanks.get(pairKey(parent, a)), rb = childRanks.get(pairKey(parent, b)), reason = "共同家长：" + person(parent).name;
      if (ra && rb && ra.gender === rb.gender && ra.order !== rb.order) {
        const female = ra.gender === "女儿";
        propose(ra.order < rb.order ? a : b, ra.order < rb.order ? b : a, "sibling", "推定手足", reason, female ? "妹妹" : "弟弟", female ? "姐姐" : "哥哥");
      } else propose(a, b, "sibling", "推定手足", reason, "手足", "手足");
      if (edges.get(pairKey(a, b))?.caption === "推定手足") { add(siblings, a, b); add(siblings, b, a); }
    });
    for (const child of group) for (const grand of children.get(child) || []) {
      propose(parent, grand, "grand", "推定祖孙", "通过" + person(child).name + "的两条亲子关系", "孙辈", "祖辈");
    }
  }
  for (const [parent, group] of children) for (const child of group) {
    const partner = partnerOf(child); if (!partner) continue;
    const sex = sexOf(partner), role = sex === "女" ? "儿媳妇" : sex === "男" ? "女婿" : "子女配偶";
    const elder = sexOf(parent), inv = sex === "女" ? (elder === "女" ? "婆婆" : elder === "男" ? "公公" : "公公或婆婆") : sex === "男" ? (elder === "女" ? "岳母" : elder === "男" ? "岳父" : "岳父或岳母") : "配偶的家长";
    propose(parent, partner, "kin", "推定" + role, through(parent, child) + "，以及" + through(child, partner), role, inv);
    for (const otherParent of parents.get(partner) || []) propose(parent, otherParent, "kin", "推定亲家", person(child).name + "与" + person(partner).name + "是两家的已婚子女", "亲家", "亲家");
  }
  for (const [parent, peers] of siblings) for (const peer of peers) {
    const partner = partnerOf(parent);
    if (partner) {
      const sib = edges.get(pairKey(parent, peer)), role = sib.a === parent ? sib.atA : sib.atB, asSeenByPeer = sib.a === parent ? sib.atB : sib.atA;
      let towardPeer = "配偶的手足", towardPartner = "手足的配偶";
      const youngerSister = asSeenByPeer === "妹妹" || (sexOf(parent) === "女" && /^(姐姐|哥哥|大姐|年长手足)$/.test(role));
      if (youngerSister && sexOf(partner) !== "女") {
        propose(peer, partner, "kin", "推定妹夫", through(peer, parent) + "，以及" + through(parent, partner), "妹夫", sexOf(peer) === "女" ? "妻姐" : sexOf(peer) === "男" ? "妻兄" : "妻子的兄姐");
      }
      if (sexOf(parent) === "女" && sexOf(partner) === "男") { if (role === "妹妹") { towardPeer = "小姨子"; towardPartner = "姐夫"; } if (role === "弟弟") { towardPeer = "小舅子"; towardPartner = "姐夫"; } }
      if (sexOf(parent) === "男" && sexOf(partner) === "女" && (role === "妹妹" || role === "弟弟")) { towardPeer = role === "妹妹" ? "小姑子" : "小叔子"; towardPartner = "嫂子"; }
      if (!youngerSister || sexOf(partner) === "女") propose(partner, peer, "kin", "推定" + towardPeer, through(parent, partner) + "，以及" + through(parent, peer), towardPeer, towardPartner);
    }
    for (const child of children.get(parent) || []) {
      const reason = through(parent, peer) + "，以及" + through(parent, child);
      const sex = sexOf(parent), s = sexOf(peer), c = sexOf(child);
      const younger = sex === "女" ? (c === "男" ? "外甥" : c === "女" ? "外甥女" : "外甥或外甥女") : sex === "男" ? (c === "男" ? "侄子" : c === "女" ? "侄女" : "侄辈") : "手足的子女";
      const older = sex === "女" ? (s === "男" ? "舅舅" : s === "女" ? "阿姨" : "父母的手足") : sex === "男" && s === "女" ? "姑姑" : "父母的手足";
      propose(peer, child, "kin", "推定叔伯姑舅姨与侄甥", reason, younger, older);
      for (const cousin of children.get(peer) || []) {
        const rel = sex === "男" && s === "男" ? "堂亲" : (sex === "女" || s === "女") ? "表亲" : "堂表亲";
        propose(child, cousin, "kin", "推定" + rel, reason + "，以及" + through(peer, cousin), rel, rel);
      }
    }
  }
  return [...edges.values()];
}

/* ===================== 3. 项目文件打开、加密、自动保存与定时备份 ===================== */
function updateSavePill(text, state = "ok") {
  $("saveStatus").textContent = text;
  $("saveBtn").dataset.state = state;
  $("lockBadge").hidden = !currentPassword;
}

function savePositions() {
  if (!doc) return;
  doc.layout = {};
  for (const [id, p] of points) doc.layout[id] = [Math.round(p.x), Math.round(p.y)];
}

async function persistProject(forceChoosePath = false, makeBackup = false) {
  if (!doc) return false;
  savePositions();
  let target = currentFilePath;
  if (!target || forceChoosePath) {
    target = await api.chooseSaveProject(doc.title || "关系星图");
    if (!target) return false;
    currentFilePath = target;
  }
  try {
    updateSavePill("正在保存…", "warn");
    await api.saveProject(target, doc, currentPassword, makeBackup);
    isDirty = false;
    updateSavePill(currentPassword ? "已加密保存" : "已保存", "ok");
    api.setWindowTitle(doc.title + (currentPassword ? " [已加密]" : ""));
    appConfig = await api.getConfig();
    return true;
  } catch (err) {
    updateSavePill("保存失败", "err");
    notify("保存失败：" + (err.message || err));
    return false;
  }
}

function markDirtyAndSave() {
  if (!doc) return;
  isDirty = true;
  if (currentFilePath) {
    updateSavePill("正在自动保存…", "warn");
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => persistProject(false, false), 650);
  } else {
    updateSavePill("未保存 · 点此落盘", "warn");
  }
}

function startAutoBackupLoop() {
  clearInterval(autoBackupTimer);
  const cfg = appConfig.autoBackup || {};
  if (!cfg.enabled) return;
  const ms = Math.max(1, Number(cfg.intervalMinutes) || 10) * 60 * 1000;
  autoBackupTimer = setInterval(async () => {
    if (!doc || !doc.nodes.length) return;
    const hash = doc.nodes.length + "|" + doc.edges.length + "|" + JSON.stringify(doc.nodes.at(-1)) + "|" + JSON.stringify(doc.edges.at(-1));
    if (hash === lastBackupHash && !isDirty) return;
    try {
      savePositions();
      await api.createBackupNow(doc.title, doc, currentPassword);
      lastBackupHash = hash;
    } catch {}
  }, ms);
}

async function openProjectIntoWorkspace(loadedDoc, filePath, password) {
  doc = normalizeDoc(loadedDoc);
  currentFilePath = filePath || null;
  currentPassword = password || null;
  isDirty = !filePath;
  undoStack = []; redoStack = []; syncHistoryButtons();
  points.clear(); circleImages.clear();
  clearPathState(); hideCard();

  $("welcomeView").hidden = true;
  $("appHeader").hidden = false;
  $("space").hidden = false;
  setMode(false);

  rebuildIndexes();
  refreshSchemaUI();
  renderAppearance(doc.appearance);
  syncEdgeControls();
  syncControls();
  syncWave();
  document.title = $("title").textContent = doc.title;
  api.setWindowTitle(doc.title + (currentPassword ? " [已加密]" : ""));
  updateSavePill(currentFilePath ? (currentPassword ? "已加密保存" : "已保存") : "新建未保存 · 点此保存", currentFilePath ? "ok" : "warn");

  setupPoints(false);
  if (!doc.layout || !Object.keys(doc.layout).length) {
    for (let i = 0; i < 95; i++) physics();
  }
  pointsInitialized = false;
  size();
  fit(false);
  startAutoBackupLoop();
  wake(40);
}

let pendingUnlockPath = null;
async function tryOpenProjectPath(filePath) {
  if (!filePath) return;
  try {
    const res = await api.openProject(filePath, null);
    if (res.needsPassword) {
      pendingUnlockPath = res.path;
      $("unlockHint").textContent = `文件「${res.titleHint}」已使用 AES-256 加密，请输入打开密码：`;
      $("unlockPass").value = "";
      $("unlockError").textContent = "";
      $("unlockDlg").showModal();
      $("unlockPass").focus();
      return;
    }
    await openProjectIntoWorkspace(res.doc, res.path, null);
    notify("已打开项目：" + res.doc.title);
  } catch (err) {
    notify("无法打开文件：" + (err.message || err));
  }
}

$("unlockForm").onsubmit = async e => {
  e.preventDefault();
  const pw = $("unlockPass").value;
  if (!pw || !pendingUnlockPath) return;
  $("unlockError").textContent = "";
  try {
    const res = await api.openProject(pendingUnlockPath, pw);
    $("unlockDlg").close();
    await openProjectIntoWorkspace(res.doc, res.path, pw);
    notify("解锁成功，已打开加密项目");
  } catch (err) {
    $("unlockError").textContent = err.message || "密码不正确";
    $("unlockPass").select();
  }
};

async function handleImportLegacyHtml(htmlPath) {
  if (!htmlPath) htmlPath = await api.chooseImportHtml();
  if (!htmlPath) return;
  try {
    const res = await api.importLegacyHtml(htmlPath);
    await openProjectIntoWorkspace(res.doc, null, null);
    notify(`已一键导入「${doc.title}」（${doc.nodes.length} 人 · ${doc.edges.length} 条关系）`, "立即保存为 .atlas", () => persistProject(true, true));
  } catch (err) {
    notify("导入 HTML 失败：" + (err.message || err));
  }
}

// 欢迎启动台渲染
async function showWelcomeView() {
  if (doc && isDirty && !confirm("当前项目尚未保存，确定返回启动台吗？")) return;
  clearInterval(autoBackupTimer);
  $("appHeader").hidden = true;
  $("space").hidden = true;
  $("welcomeView").hidden = false;
  api.setWindowTitle("");
  appConfig = await api.getConfig();
  renderWelcomeTemplates();
  renderRecentList();
}

let chosenPresetId = "general";
function renderWelcomeTemplates() {
  const grid = $("templateGrid");
  grid.replaceChildren();
  for (const tpl of PRESET_TEMPLATES) {
    const card = el("button", "", "template-card", grid);
    card.type = "button";
    el("span", tpl.icon, "tpl-icon", card);
    el("strong", tpl.name, "", card);
    el("small", tpl.desc, "", card);
    card.onclick = () => {
      chosenPresetId = tpl.id;
      $("newProjHeading").textContent = `新建 · ${tpl.name}`;
      $("newProjDesc").textContent = tpl.desc;
      $("newProjTitle").value = "";
      $("newProjSub").value = tpl.subtitle;
      $("newProjDlg").showModal();
      $("newProjTitle").focus();
    };
  }
}

$("newProjForm").onsubmit = async e => {
  e.preventDefault();
  const title = $("newProjTitle").value.trim();
  if (!title) return;
  const fresh = createProjectFromPreset(chosenPresetId, title);
  fresh.subtitle = $("newProjSub").value.trim();
  $("newProjDlg").close();
  await openProjectIntoWorkspace(fresh, null, null);
  // 立即提示保存或自动落盘到便携项目目录
  const saved = await persistProject(true, false);
  if (saved) notify(`项目「${title}」已创建并就绪！点右上「＋ 人物」或「🎨 自定义」开始使用。`);
};

function renderRecentList() {
  const box = $("recentList");
  box.replaceChildren();
  const list = appConfig.recent || [];
  if (!list.length) {
    el("p", "暂无最近打开的项目。可从上方选一个模板新建，或拖拽旧版 HTML 导入。", "muted", box);
    return;
  }
  for (const r of list) {
    const row = el("div", "", "recent-item", box);
    const main = el("div", "", "recent-main", row);
    el("strong", (r.encrypted ? "🔒 " : "✨ ") + r.title, "", main);
    el("small", `${r.nodes} 人 · ${r.edges} 边 · ${r.path}`, "", main);
    main.onclick = () => tryOpenProjectPath(r.path);
    btn(row, "×", async e => {
      e.stopPropagation();
      appConfig = await api.removeRecent(r.path);
      renderRecentList();
    }, "ghost icon-btn").title = "从最近列表移除";
  }
}

// 拖拽 HTML / .atlas 文件直接打开或导入
const dropZone = $("htmlDropZone");
for (const target of [dropZone, document.body]) {
  target.addEventListener("dragover", e => { e.preventDefault(); dropZone.classList.add("dragover"); });
  target.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  target.addEventListener("drop", async e => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (!file?.path) return;
    if (/\.atlas$/i.test(file.path)) await tryOpenProjectPath(file.path);
    else if (/\.html?$/i.test(file.path)) await handleImportLegacyHtml(file.path);
    else notify("请拖入 .atlas 项目文件或旧版关系图 .html 文件。");
  });
}

/* ===================== 4. 傻瓜式可视化自定义中心（零代码） ===================== */
let customDraft = null;
let currentCustomTab = "edges";

function openCustomizeDialog(tab = "edges") {
  if (!doc) return;
  customDraft = {
    title: doc.title,
    subtitle: doc.subtitle || "",
    schema: copy(doc.schema)
  };
  currentCustomTab = tab;
  renderCustomTab();
  $("customizeDlg").showModal();
}
$("openCustomize").onclick = () => openCustomizeDialog("edges");
$("quickEditEdgeTypes").onclick = () => openCustomizeDialog("edges");
$("quickEditGroups").onclick = () => openCustomizeDialog("groups");
$("title").onclick = () => openCustomizeDialog("project");
$("customTabs").onclick = e => {
  const b = e.target.closest("button[data-ctab]");
  if (!b) return;
  currentCustomTab = b.dataset.ctab;
  renderCustomTab();
};

const PALETTE_SWATCHES = ["#7ce0c3", "#53d3e0", "#7cb7f4", "#c6a3f0", "#f4b36c", "#ef9d89", "#bddb74", "#f085b2", "#8fa8b0"];

function renderCustomTab() {
  for (const b of $("customTabs").querySelectorAll("button")) {
    b.setAttribute("aria-selected", String(b.dataset.ctab === currentCustomTab));
  }
  const body = $("customBody");
  body.replaceChildren();

  if (currentCustomTab === "edges") {
    el("p", "自由新增、修改或删除关系类别；直接选取连线颜色、实线/虚线/点线样式，以及是否显示方向箭头。", "muted", body);
    const list = el("div", "", "schema-list", body);
    customDraft.schema.edgeTypes.forEach((t, idx) => {
      const row = el("div", "", "schema-row", list);
      const preview = el("span", "", "schema-preview", row);
      const syncPreview = () => {
        preview.style.borderTopColor = t.color;
        preview.style.borderTopStyle = t.style === "dashed" ? "dashed" : t.style === "dotted" ? "dotted" : "solid";
      };
      syncPreview();

      const nameIn = el("input", "", "", row);
      nameIn.type = "text"; nameIn.value = t.name; nameIn.placeholder = "类别名称";
      nameIn.oninput = () => { t.name = nameIn.value; };

      const colIn = el("input", "", "", row);
      colIn.type = "color"; colIn.value = t.color;
      colIn.oninput = () => { t.color = colIn.value; syncPreview(); };

      const styleSel = el("select", "", "", row);
      for (const [val, lbl] of [["solid", "实线 ━━"], ["dashed", "虚线 ╌╌"], ["dotted", "点线 ···"]]) {
        const o = el("option", lbl, "", styleSel); o.value = val;
      }
      styleSel.value = t.style || "solid";
      styleSel.onchange = () => { t.style = styleSel.value; syncPreview(); };

      const arrLbl = el("label", "", "checkbox-inline", row);
      const arrIn = el("input", "", "", arrLbl);
      arrIn.type = "checkbox"; arrIn.checked = !!t.arrow;
      arrIn.onchange = () => { t.arrow = arrIn.checked; };
      arrLbl.append("带箭头");

      const delBtn = btn(row, "删除", () => {
        if (customDraft.schema.edgeTypes.length <= 1) { notify("至少需要保留 1 个关系类别"); return; }
        customDraft.schema.edgeTypes.splice(idx, 1);
        renderCustomTab();
      }, "danger");
      delBtn.style.minHeight = "26px"; delBtn.style.padding = "2px 8px";
    });
    btn(body, "＋ 新增关系类别", () => {
      const color = PALETTE_SWATCHES[customDraft.schema.edgeTypes.length % PALETTE_SWATCHES.length];
      customDraft.schema.edgeTypes.push({ id: "rel_" + uid().slice(0, 6), name: "新关系类别", color, style: "solid", arrow: false });
      renderCustomTab();
    }, "primary");
  } else if (currentCustomTab === "groups") {
    const modeBox = el("div", "", "info-box", body);
    const modeLbl = el("label", "当前节点着色模式：", "", modeBox);
    const modeSel = el("select", "", "", modeLbl);
    modeSel.style.marginTop = "6px";
    el("option", "按自定义分组上色（适合团队 / 社团 / 部门 / 团契）", "", modeSel).value = "group";
    el("option", "按年龄段上色（适合家族 / 会友人口分布）", "", modeSel).value = "age";
    modeSel.value = customDraft.schema.colorBy || "group";
    modeSel.onchange = () => { customDraft.schema.colorBy = modeSel.value; };

    el("p", "自定义人员分组与对应颜色，可按分组筛选并在星图上自动绘制柔和群组底纹：", "muted", body).style.marginTop = "12px";
    const list = el("div", "", "schema-list", body);
    customDraft.schema.groups.forEach((g, idx) => {
      const row = el("div", "", "schema-row", list);
      const colIn = el("input", "", "", row);
      colIn.type = "color"; colIn.value = g.color;
      colIn.oninput = () => { g.color = colIn.value; };

      const nameIn = el("input", "", "", row);
      nameIn.type = "text"; nameIn.value = g.name; nameIn.placeholder = "分组名称";
      nameIn.oninput = () => { g.name = nameIn.value; };

      btn(row, "删除", () => {
        customDraft.schema.groups.splice(idx, 1);
        renderCustomTab();
      }, "danger");
    });
    btn(body, "＋ 新增分组", () => {
      const color = PALETTE_SWATCHES[customDraft.schema.groups.length % PALETTE_SWATCHES.length];
      customDraft.schema.groups.push({ id: "grp_" + uid().slice(0, 6), name: "新分组", color });
      renderCustomTab();
    }, "primary");
  } else if (currentCustomTab === "fields") {
    el("p", "自由扩展人物档案字段（例如：微信号、部门、学校、特长、等级等）。新增后自动同步到人物编辑窗、完整档案、表格列和 Excel/Word/CSV 导出！", "muted", body);
    const list = el("div", "", "schema-list", body);
    customDraft.schema.customFields.forEach((f, idx) => {
      const row = el("div", "", "schema-row", list);
      const lblIn = el("input", "", "", row);
      lblIn.type = "text"; lblIn.value = f.label; lblIn.placeholder = "字段名（如：所属部门）";
      lblIn.oninput = () => { f.label = lblIn.value; };

      const typeSel = el("select", "", "", row);
      for (const [val, lbl] of [["text", "单行文字"], ["number", "数字"], ["date", "日期"], ["select", "下拉单选"], ["textarea", "多行文本"]]) {
        const o = el("option", lbl, "", typeSel); o.value = val;
      }
      typeSel.value = f.type || "text";
      typeSel.onchange = () => { f.type = typeSel.value; renderCustomTab(); };

      if (f.type === "select") {
        const optIn = el("input", "", "", row);
        optIn.type = "text"; optIn.placeholder = "下拉选项，用逗号分隔，如：A组,B组,C组";
        optIn.value = (f.options || []).join(",");
        optIn.oninput = () => { f.options = optIn.value.split(/[,，]/).map(s => s.trim()).filter(Boolean); };
      }

      btn(row, "删除", () => {
        customDraft.schema.customFields.splice(idx, 1);
        renderCustomTab();
      }, "danger");
    });
    btn(body, "＋ 新增自定义字段", () => {
      customDraft.schema.customFields.push({ id: "cf_" + uid().slice(0, 6), label: "新字段", type: "text", options: [] });
      renderCustomTab();
    }, "primary");
  } else if (currentCustomTab === "project") {
    const form = el("div", "", "form", body);
    const l1 = el("label", "项目名称", "", form);
    const i1 = el("input", "", "", l1); i1.value = customDraft.title; i1.maxLength = 80;
    i1.oninput = () => { customDraft.title = i1.value; };

    const l2 = el("label", "副标题 / 备注说明", "", form);
    const i2 = el("input", "", "", l2); i2.value = customDraft.subtitle; i2.maxLength = 80;
    i2.oninput = () => { customDraft.subtitle = i2.value; };

    const kLbl = el("label", "", "checkbox-inline", form);
    const kChk = el("input", "", "", kLbl); kChk.type = "checkbox"; kChk.checked = !!customDraft.schema.enableKinshipInference;
    kChk.onchange = () => { customDraft.schema.enableKinshipInference = kChk.checked; };
    kLbl.append("启用中文亲属关系自动推定引擎（自动根据父子/夫妻推导祖孙、手足、姑舅堂表、亲家等）");

    const cLbl = el("label", "", "checkbox-inline", form);
    const cChk = el("input", "", "", cLbl); cChk.type = "checkbox"; cChk.checked = !!customDraft.schema.showChurchReg;
    cChk.onchange = () => { customDraft.schema.showChurchReg = cChk.checked; };
    cLbl.append("在档案中显示「教会登记」专属板块（洗礼、坚信礼、转会记录等）");
  }
}

$("customSaveBtn").onclick = () => {
  if (!customDraft) return;
  const cleanEdges = customDraft.schema.edgeTypes.filter(t => t.name.trim());
  if (!cleanEdges.length) { notify("至少保留一个有效名称的关系类别"); return; }
  for (const t of cleanEdges) t.name = t.name.trim();
  const cleanGroups = customDraft.schema.groups.filter(g => g.name.trim());
  for (const g of cleanGroups) g.name = g.name.trim();
  const cleanFields = customDraft.schema.customFields.filter(f => f.label.trim());
  for (const f of cleanFields) f.label = f.label.trim();

  pushHistory("自定义样式与字段");
  doc.title = customDraft.title.trim() || doc.title;
  doc.subtitle = customDraft.subtitle.trim();
  doc.schema = { ...customDraft.schema, edgeTypes: cleanEdges, groups: cleanGroups, customFields: cleanFields };
  document.title = $("title").textContent = doc.title;
  api.setWindowTitle(doc.title + (currentPassword ? " [已加密]" : ""));

  rebuildIndexes();
  refreshSchemaUI();
  refreshSegments();
  syncFilter();
  if (tableMode) renderTable();
  $("customizeDlg").close();
  markDirtyAndSave();
  wake(20);
  notify("自定义设置已实时生效！");
};

function refreshSchemaUI() {
  // 1. 左侧关系图例 + 关系编辑下拉
  $("legend").replaceChildren();
  $("kind").replaceChildren();
  for (const t of doc.schema.edgeTypes) {
    const row = el("label", "", "toggle-row", $("legend"));
    const input = el("input", "", "", row);
    input.type = "checkbox"; input.value = t.id; input.onchange = saveEdgeControls;
    const mark = el("i", "", "swatch", row);
    mark.style.borderColor = t.color;
    mark.style.borderTopStyle = t.style === "dashed" ? "dashed" : t.style === "dotted" ? "dotted" : "solid";
    row.append(t.name);
    el("option", t.name, "", $("kind")).value = t.id;
  }

  // 2. 分组筛选下拉 + 人物分组下拉
  const fillGroupSelect = (sel, emptyLabel) => {
    const prev = sel.value;
    sel.replaceChildren();
    el("option", emptyLabel, "", sel).value = "";
    for (const g of doc.schema.groups) el("option", g.name, "", sel).value = g.id;
    sel.value = prev;
  };
  fillGroupSelect($("fGroup"), "全部分组");
  fillGroupSelect($("pgroup"), "未分组");

  // 3. 节点颜色面板
  $("colorBySelect").value = doc.schema.colorBy || "group";
  const colorBox = $("nodeColors");
  colorBox.replaceChildren();
  if (doc.schema.colorBy === "group") {
    for (const g of doc.schema.groups) {
      const row = el("label", g.name, "color-row", colorBox);
      const inp = el("input", "", "", row);
      inp.type = "color"; inp.value = g.color;
      inp.oninput = () => { g.color = inp.value; rebuildIndexes(); wake(); };
      inp.onchange = markDirtyAndSave;
    }
  } else {
    for (const [key, title, def] of DEFAULT_AGE_PALETTE) {
      const row = el("label", title, "color-row", colorBox);
      const inp = el("input", "", "", row);
      inp.type = "color"; inp.value = doc.colors?.[key] || def;
      inp.oninput = () => { (doc.colors ??= {})[key] = inp.value; wake(); };
      inp.onchange = markDirtyAndSave;
    }
  }

  // 4. 教会登记 Tab 可见性 & 表格列选择器
  $("tabChurchReg").hidden = !doc.schema.showChurchReg || !!doc.anonymous;
  drawColumnPicker();
  syncEdgeControls();
}

$("colorBySelect").onchange = () => {
  doc.schema.colorBy = $("colorBySelect").value;
  refreshSchemaUI();
  refreshSegments();
  wake();
  markDirtyAndSave();
};

/* ===================== 5. 加密、备份与关于/更新弹窗 ===================== */
$("menuEncrypt").onclick = () => {
  closeFileMenu();
  $("encPass1").value = ""; $("encPass2").value = ""; $("encError").textContent = "";
  $("encryptStateBox").textContent = currentPassword
    ? "🔒 当前项目已启用 AES-256-GCM 密码保护。你可以在下方输入新密码以修改，或点击左下角「取消加密」。"
    : "🔓 当前项目尚未加密（明文保存）。设置密码后，文件内容将立即使用 AES-256-GCM 加密写入磁盘。";
  $("encRemoveBtn").hidden = !currentPassword;
  $("encryptDlg").showModal();
  $("encPass1").focus();
};
$("encRemoveBtn").onclick = async () => {
  if (!confirm("确定取消该项目的密码保护并以明文保存吗？")) return;
  currentPassword = null;
  $("encryptDlg").close();
  await persistProject(false, true);
  notify("已取消密码加密，文件已以普通格式保存。");
};
$("encryptForm").onsubmit = async e => {
  e.preventDefault();
  const p1 = $("encPass1").value, p2 = $("encPass2").value;
  if (p1 !== p2) { $("encError").textContent = "两次输入的密码不一致，请核对。"; return; }
  if (p1 && p1.length < 4) { $("encError").textContent = "为了数据安全，密码请至少设置 4 位字符。"; return; }
  currentPassword = p1 || null;
  $("encryptDlg").close();
  const ok = await persistProject(!currentFilePath, true);
  if (ok) notify(currentPassword ? "🔒 已启用 AES-256 强加密并保存文件！" : "已取消加密并保存文件。");
};

// 自动备份弹窗
async function renderBackupModal() {
  appConfig = await api.getConfig();
  const bk = appConfig.autoBackup;
  $("bkEnabled").checked = !!bk.enabled;
  $("bkOnSave").checked = !!bk.onSave;
  $("bkInterval").value = bk.intervalMinutes || 10;
  $("bkMaxKeep").value = bk.maxKeep || 20;

  const list = await api.listBackups(doc.title);
  const box = $("backupList");
  box.replaceChildren();
  if (!list.length) {
    el("p", "当前项目还没有历史备份快照。点击上方「立即创建一份快照」即可生成。", "muted", box);
    return;
  }
  for (const item of list) {
    const row = el("div", "", "review-item", box);
    const info = el("div", "", "review-info", row);
    const dt = new Date(item.mtime).toLocaleString("zh-Hans");
    el("strong", (item.encrypted ? "🔒 " : "📦 ") + dt, "", info);
    const kb = (item.size / 1024).toFixed(1) + " KB";
    const meta = item.nodes != null ? `${item.nodes} 人 · ${item.edges} 边 · ${kb}` : `加密快照 · ${kb}`;
    el("small", `${item.name}（${meta}）`, "muted", info);
    const ops = el("div", "", "review-ops", row);
    btn(ops, "恢复此版本", async () => {
      if (!confirm(`确定用备份「${dt}」覆盖当前工作区内容吗？（恢复后仍可用 Ctrl+Z 撤销）`)) return;
      try {
        const res = await api.openProject(item.path, item.encrypted ? currentPassword : null);
        if (res.needsPassword) {
          const pw = prompt("该历史备份使用了不同的密码，请输入当时密码：");
          if (!pw) return;
          const res2 = await api.openProject(item.path, pw);
          pushHistory("恢复历史备份");
          applyDocSnapshot(res2.doc, "已从历史备份恢复");
        } else {
          pushHistory("恢复历史备份");
          applyDocSnapshot(res.doc, "已从历史备份恢复");
        }
        $("backupDlg").close();
      } catch (err) {
        notify("恢复失败：" + (err.message || err));
      }
    }, "primary");
  }
}
const saveBackupConfig = async () => {
  appConfig = await api.updateConfig({
    autoBackup: {
      enabled: $("bkEnabled").checked,
      onSave: $("bkOnSave").checked,
      intervalMinutes: Math.max(1, Number($("bkInterval").value) || 10),
      maxKeep: Math.max(3, Number($("bkMaxKeep").value) || 20)
    }
  });
  startAutoBackupLoop();
};
for (const id of ["bkEnabled", "bkOnSave", "bkInterval", "bkMaxKeep"]) $(id).onchange = saveBackupConfig;
$("bkNowBtn").onclick = async () => {
  savePositions();
  await api.createBackupNow(doc.title, doc, currentPassword);
  await renderBackupModal();
  notify("已创建最新历史快照！");
};
$("bkOpenFolderBtn").onclick = () => api.openBackupFolder(doc.title);
$("menuBackups").onclick = async () => { closeFileMenu(); await renderBackupModal(); $("backupDlg").showModal(); };

// 关于与内置检查更新
async function openAboutDialog() {
  closeFileMenu();
  appConfig = await api.getConfig();
  $("aboutVer").textContent = appInfo.displayVersion;
  $("aboutAuthor").textContent = appInfo.author;
  $("aboutDataPath").textContent = "便携数据目录：" + appInfo.dataDir;
  $("updateUrlInput").value = appConfig.updateUrl || "";
  $("autoCheckUpdateChk").checked = !!appConfig.autoCheckUpdate;
  $("updateResult").textContent = "";
  $("aboutDlg").showModal();
}
$("welcomeAbout").onclick = openAboutDialog;
$("menuAbout").onclick = openAboutDialog;
$("aboutOpenDataBtn").onclick = () => api.openDataFolder();
$("openDataDirBtn").onclick = () => api.openDataFolder();
$("aboutShortcutBtn").onclick = async () => {
  const res = await api.createDesktopShortcut();
  notify(res.ok ? "已在桌面创建《关系星图 Atlas》快捷方式！" : (res.message || "创建快捷方式失败"));
};
$("updateUrlInput").onchange = async () => {
  appConfig = await api.updateConfig({ updateUrl: $("updateUrlInput").value.trim() });
};
$("autoCheckUpdateChk").onchange = async () => {
  appConfig = await api.updateConfig({ autoCheckUpdate: $("autoCheckUpdateChk").checked });
};
$("copyVersionSchemaBtn").onclick = async () => {
  const sample = JSON.stringify({
    version: "1.1.0",
    date: "2026-12-20",
    notes: ["新增更多模板样式", "优化大图渲染性能"],
    downloadUrl: "https://example.com/relation-atlas-v1.1.zip"
  }, null, 2);
  try { await navigator.clipboard.writeText(sample); notify("已复制 version.json 范例到剪贴板"); }
  catch { notify("复制失败，请手动查看说明"); }
};
async function runCheckUpdate(silent = false) {
  const url = $("updateUrlInput").value.trim() || appConfig.updateUrl;
  if (!silent) {
    appConfig = await api.updateConfig({ updateUrl: url });
    $("updateResult").textContent = "正在连接更新服务器…";
  }
  const res = await api.checkUpdate(url);
  if (silent) {
    if (res.status === "available") notify(`发现新版本 v${res.latestVersion}！`, "查看更新", openAboutDialog);
    return;
  }
  const box = $("updateResult");
  box.replaceChildren();
  if (res.status === "unconfigured") {
    box.textContent = "尚未填写更新清单 URL。你可将 version.json 放到 GitHub / Gitee / 静态空间并填入上方地址，即可一键检查更新。";
  } else if (res.status === "latest") {
    el("strong", `✅ 当前已是最新版本（v${res.currentVersion}）`, "", box).style.color = "var(--accent)";
  } else if (res.status === "available") {
    el("strong", `🎉 发现新版本 v${res.latestVersion}（发布日期：${res.date || "最新"}）`, "", box).style.color = "var(--accent)";
    if (res.notes?.length) {
      const ul = el("ul", "", "", box); ul.style.margin = "6px 0";
      for (const line of res.notes) el("li", line, "", ul);
    }
    if (res.downloadUrl) btn(box, "前往下载新版", () => api.openExternal(res.downloadUrl), "primary");
  } else {
    el("span", "检查更新失败：" + (res.message || "未知错误"), "error", box);
  }
}
$("checkUpdateBtn").onclick = () => runCheckUpdate(false);

/* ===================== 6. 外观与主题 ===================== */
const FONT_STYLES = {
  mixed:  ['var(--font-sans)', 'var(--font-serif)'],
  wenkai: ['var(--font-serif)', 'var(--font-serif)'],
  sans:   ['var(--font-sans)', 'var(--font-sans)'],
  song:   ['"Songti SC","SimSun","Noto Serif CJK SC",serif', '"Songti SC","SimSun",serif']
};
const DEFAULT_LOOK = { theme: "night", pattern: "stars", font: "mixed", labelSize: 13, tableFontSize: 14 };
let currentLook = { ...DEFAULT_LOOK };

function renderAppearance(settings = {}) {
  const v = { ...DEFAULT_LOOK, ...settings };
  currentLook = v;
  const root = document.documentElement;
  root.dataset.palette = v.theme;
  root.dataset.pattern = v.pattern;
  const [bodyFont, displayFont] = FONT_STYLES[v.font] || FONT_STYLES.mixed;
  root.style.setProperty("--font", bodyFont);
  root.style.setProperty("--font-display", displayFont);
  root.style.setProperty("--table-size", v.tableFontSize + "px");
  const icon = v.theme === "paper" ? "🌙" : "☀️";
  $("themeToggle").textContent = $("welcomeTheme").textContent = icon;
  $("lookTheme").value = v.theme;
  $("lookPattern").value = v.pattern;
  $("lookFont").value = v.font;
  $("lookLabelSize").value = v.labelSize; $("labelSizeOut").textContent = v.labelSize + "px";
  $("lookTableSize").value = v.tableFontSize; $("tableSizeOut").textContent = v.tableFontSize + "px";
  wake();
}
function updateLook(patch, save = true) {
  if (!doc) { renderAppearance({ ...currentLook, ...patch }); return; }
  doc.appearance = { ...(doc.appearance || {}), ...patch };
  renderAppearance(doc.appearance);
  if (save) markDirtyAndSave();
}
$("themeToggle").onclick = $("welcomeTheme").onclick = () => updateLook({ theme: currentLook.theme === "paper" ? "night" : "paper" });
$("lookTheme").onchange = e => updateLook({ theme: e.target.value });
$("lookPattern").onchange = e => updateLook({ pattern: e.target.value });
$("lookFont").onchange = e => updateLook({ font: e.target.value });
$("lookLabelSize").oninput = e => updateLook({ labelSize: Number(e.target.value) }, false);
$("lookLabelSize").onchange = markDirtyAndSave;
$("lookTableSize").oninput = e => updateLook({ tableFontSize: Number(e.target.value) }, false);
$("lookTableSize").onchange = markDirtyAndSave;
$("resetLook").onclick = () => { if (!doc) return; delete doc.appearance; renderAppearance({}); markDirtyAndSave(); notify("已恢复默认外观"); };

/* ===================== 7. 星图物理、渲染与交互 ===================== */
const canvas = $("world"), ctx = canvas.getContext("2d");
const miniCanvas = $("minimap"), miniCtx = miniCanvas.getContext("2d");
let points = new Map(), segments = [], circleImages = new Map();
let selected = null, chosen = null, hoveredNode = null, hoveredEdge = null;
let w = 1, h = 1, scale = 1, ox = 0, oy = 0, heat = 0, frame = 0, cameraAnim = null;
let pointsInitialized = false, minimapHidden = false, minimapBounds = null;
const pointers = new Map();
let gesture = null, two = null, lastTap = { id: null, time: 0 };
let pathPickOrigin = null, activePathNodes = new Set(), activePathEdges = new Set(), hopFilterMode = 0;

function clearPathState() {
  pathPickOrigin = null; activePathNodes.clear(); activePathEdges.clear(); $("pathBanner").hidden = true;
}
$("clearPath").onclick = () => { clearPathState(); wake(); };

function findShortestPath(startId, endId) {
  if (startId === endId) return { nodes: [startId], edges: [] };
  const adj = new Map();
  for (const e of graphEdges) {
    if (!edgeShown(e) || !visible(e.a) || !visible(e.b)) continue;
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a).push({ to: e.b, edge: e });
    adj.get(e.b).push({ to: e.a, edge: e });
  }
  const q = [startId], prev = new Map([[startId, null]]);
  while (q.length) {
    const cur = q.shift();
    if (cur === endId) break;
    for (const step of adj.get(cur) || []) {
      if (!prev.has(step.to)) { prev.set(step.to, { from: cur, edge: step.edge }); q.push(step.to); }
    }
  }
  if (!prev.has(endId)) return null;
  const nodes = [], edges = [];
  let cur = endId;
  while (cur) { nodes.unshift(cur); const p = prev.get(cur); if (p) { edges.unshift(p.edge); cur = p.from; } else break; }
  return { nodes, edges };
}
function startPathPick(originId) {
  const origin = person(originId); if (!origin) return;
  pathPickOrigin = originId; activePathNodes.clear(); activePathEdges.clear();
  $("pathText").innerHTML = `正在查询 <strong>${escapeHtml(origin.name)}</strong> 的关系路径 — 请点击星图上的另一位人物`;
  $("pathBanner").hidden = false;
}
function completePathPick(targetId) {
  const startId = pathPickOrigin; pathPickOrigin = null;
  if (startId === targetId) { clearPathState(); return; }
  const res = findShortestPath(startId, targetId);
  if (!res) {
    $("pathText").innerHTML = `<strong>${escapeHtml(person(startId).name)}</strong> 与 <strong>${escapeHtml(person(targetId).name)}</strong> 在当前可见连线中暂无连通路径`;
    $("pathBanner").hidden = false; wake(); return;
  }
  activePathNodes = new Set(res.nodes); activePathEdges = new Set(res.edges);
  $("pathText").innerHTML = `最短路径（${res.edges.length} 步）：` + res.nodes.map((id, i) => {
    const nm = `<strong>${escapeHtml(person(id).name)}</strong>`;
    return i === res.nodes.length - 1 ? nm : `${nm} <small>(${escapeHtml(edgeName(res.edges[i]))})</small> → `;
  }).join("");
  $("pathBanner").hidden = false;
  fitIds(res.nodes); wake();
}

const pinnedSet = () => new Set(doc?.pinned || []);
const isPinned = id => !!doc?.pinned?.includes(id);
function togglePin(id) {
  const set = pinnedSet();
  if (set.has(id)) set.delete(id); else set.add(id);
  doc.pinned = [...set];
  markDirtyAndSave();
  notify(set.has(id) ? `已固定「${person(id)?.name}」位置` : `已取消固定「${person(id)?.name}」`);
  if (selected === id) profile(id, false);
  wake();
}

function setupPoints(resetLayout = false) {
  const adj = new Map(doc.nodes.map(n => [n.id, []]));
  for (const e of doc.edges) if (adj.has(e.a) && adj.has(e.b)) { adj.get(e.a).push(e.b); adj.get(e.b).push(e.a); }
  const seen = new Set(), groups = [];
  for (const n of doc.nodes) {
    if (seen.has(n.id)) continue;
    const g = [n.id]; seen.add(n.id);
    for (const id of g) for (const b of adj.get(id)) if (!seen.has(b)) { seen.add(b); g.push(b); }
    groups.push(g);
  }
  groups.sort((a, b) => b.length - a.length);
  const pinned = pinnedSet();
  for (let i = 0; i < groups.length; i++) {
    const a = i * 2.399963, r = 56 * Math.sqrt(i);
    groups[i].forEach((id, j) => {
      const keep = !resetLayout ? doc.layout?.[id] : (pinned.has(id) ? [points.get(id)?.x, points.get(id)?.y] : null);
      const t = 2 * Math.PI * j / groups[i].length;
      points.set(id, { id, x: keep?.[0] ?? (Math.cos(a) * r + Math.cos(t) * 28), y: keep?.[1] ?? (Math.sin(a) * r + Math.sin(t) * 28), vx: 0, vy: 0 });
    });
  }
  refreshSegments();
}

function connectedComponentCount() {
  const adj = new Map(doc.nodes.map(n => [n.id, []]));
  for (const e of graphEdges) { adj.get(e.a)?.push(e.b); adj.get(e.b)?.push(e.a); }
  const seen = new Set(); let cnt = 0;
  for (const n of doc.nodes) {
    if (seen.has(n.id)) continue;
    const q = [n.id]; seen.add(n.id);
    for (const id of q) for (const b of adj.get(id)) if (!seen.has(b)) { seen.add(b); q.push(b); }
    if (q.length > 1) cnt++;
  }
  return cnt;
}

function refreshSegments() {
  if (!doc) return;
  graphEdges = buildGraphEdges();
  degreeMap = new Map(doc.nodes.map(n => [n.id, 0]));
  for (const e of graphEdges) {
    degreeMap.set(e.a, (degreeMap.get(e.a) || 0) + 1);
    degreeMap.set(e.b, (degreeMap.get(e.b) || 0) + 1);
  }
  segments = graphEdges.map(e => ({ e, a: points.get(e.a), b: points.get(e.b), direction: familyDirection(e) })).filter(s => s.a && s.b);
  const inf = graphEdges.filter(e => e.inferred).length;
  $("count").textContent = `${doc.subtitle ? doc.subtitle + " · " : ""}${doc.nodes.length} 人 · ${graphEdges.length} 条关联 · ${connectedComponentCount()} 个群组`;
  $("inferredBadge").textContent = String(inf);
  $("inferredBadge").hidden = inf === 0;
}

function physics() {
  const all = Array.from(points.values()), repel = 100 + (doc.rep ?? 80) * 29, spring = 0.002 + (doc.pull ?? 43) * 0.00051, pinned = pinnedSet();
  for (let i = 0; i < all.length; i++) {
    const p = all[i]; p.vx -= p.x * 0.0023; p.vy -= p.y * 0.0023;
    for (let j = i + 1; j < all.length; j++) {
      const q = all[j]; let dx = p.x - q.x, dy = p.y - q.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.01) { dx = 0.4; dy = -0.3; }
      const d2 = dx * dx + dy * dy; if (d2 > 220000) continue;
      const cl = Math.max(36, d2), f = Math.min(1.4, repel / (cl * Math.sqrt(cl)));
      p.vx += dx * f; p.vy += dy * f; q.vx -= dx * f; q.vy -= dy * f;
    }
  }
  for (const { a, b } of segments) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(1, Math.hypot(dx, dy)), f = (d - 70) * spring / d;
    a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
  }
  for (const p of all) {
    if (gesture?.node === p || pinned.has(p.id)) { p.vx = p.vy = 0; continue; }
    p.vx *= 0.69; p.vy *= 0.69;
    p.x += Math.max(-10, Math.min(10, p.vx)); p.y += Math.max(-10, Math.min(10, p.vy));
  }
}

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let waveTime = 0, lastTick = 0;
const waveLevel = () => doc ? (doc.wave ?? (reduceMotion.matches ? 0 : 38)) : 0;
const waveRunning = () => !!doc && waveLevel() > 0 && !doc.wavePaused && !document.hidden;

function animate(now) {
  if (!doc || tableMode || !$("welcomeView").hidden) { frame = 0; return; }
  frame = 0;
  if (document.hidden) { lastTick = 0; return; }
  let animCam = false;
  if (cameraAnim) {
    const t = Math.min(1, (now - cameraAnim.start) / cameraAnim.dur), ease = 1 - Math.pow(1 - t, 3);
    scale = cameraAnim.s0 + (cameraAnim.s1 - cameraAnim.s0) * ease;
    ox = cameraAnim.x0 + (cameraAnim.x1 - cameraAnim.x0) * ease;
    oy = cameraAnim.y0 + (cameraAnim.y1 - cameraAnim.y0) * ease;
    if (t >= 1) cameraAnim = null; else animCam = true;
  }
  const moving = waveRunning();
  if (heat > 0 || animCam || !moving || !lastTick || now - lastTick >= 33) {
    if (moving && lastTick) waveTime += Math.min(now - lastTick, 64) / 1000;
    lastTick = now;
    if (heat > 0) { physics(); heat--; }
    paint();
    if (!minimapHidden) paintMinimap();
  }
  if (heat > 0 || moving || animCam) frame = requestAnimationFrame(animate);
}
function wake(n = 0) { heat = Math.max(heat, n); if (!frame && doc && !tableMode && $("welcomeView").hidden) frame = requestAnimationFrame(animate); }
function animateCamera(s1, x1, y1, dur = 260) {
  if (reduceMotion.matches || dur <= 0) { scale = s1; ox = x1; oy = y1; cameraAnim = null; wake(); return; }
  cameraAnim = { start: performance.now(), dur, s0: scale, x0: ox, y0: oy, s1, x1, y1 };
  wake();
}
function projectPoints() {
  const str = waveLevel() * 0.14 * Math.min(1.2, Math.max(0.5, Math.sqrt(scale))), pinned = pinnedSet();
  for (const p of points.values()) {
    const k = (gesture?.node === p && gesture.moved) || pinned.has(p.id) ? 0 : str, ph = p.x * 0.006 + p.y * 0.003;
    p.sx = ox + p.x * scale + k * (0.53 * Math.cos(ph - waveTime * 0.72) + 0.17 * Math.sin(p.y * 0.01 + waveTime * 0.54));
    p.sy = oy + p.y * scale + k * (0.86 * Math.sin(ph - waveTime * 0.72) + 0.19 * Math.sin(p.y * 0.008 - waveTime * 0.91));
  }
}
function size() {
  if (!doc) return;
  const r = canvas.getBoundingClientRect(), ratio = Math.min(devicePixelRatio || 1, 2);
  w = Math.max(1, r.width); h = Math.max(1, r.height);
  canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (!pointsInitialized) { if (points.size) fit(false); else { ox = w / 2; oy = h / 2; } pointsInitialized = true; }
  wake();
}
function fitIds(ids, smooth = true) {
  const arr = ids.map(id => points.get(id)).filter(Boolean);
  if (!arr.length) { animateCamera(1, w / 2, h / 2, smooth ? 200 : 0); return; }
  const xs = arr.map(p => p.x), ys = arr.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const left = displaySnapshot ? 32 : (w > 850 && $("panel").open ? 268 : 28);
  const ns = Math.max(0.08, Math.min(2.2, (w - left - 50) / Math.max(120, x1 - x0), (h - 110) / Math.max(120, y1 - y0)));
  animateCamera(ns, (w + left - 30) / 2 - ns * (x0 + x1) / 2, h / 2 - ns * (y0 + y1) / 2, smooth ? 280 : 0);
}
const fit = (smooth = true) => fitIds([...points.values()].filter(p => visible(p.id)).map(p => p.id), smooth);
function zoom(k, x = w / 2, y = h / 2) {
  cameraAnim = null; const next = Math.max(0.06, Math.min(7, k));
  ox = x - (x - ox) * next / scale; oy = y - (y - oy) * next / scale; scale = next; wake();
}
function focusNode(id) {
  const p = points.get(id); if (!p) return;
  const ns = Math.max(scale, 1.45);
  animateCamera(ns, w / 2 - p.x * ns, (w < 661 ? h * 0.28 : h * 0.36) - p.y * ns, 280);
}
function picture(n) {
  if (!n.photo) return null;
  let im = circleImages.get(n.id);
  if (!im || im.src !== n.photo) { im = new Image(); im.onload = () => wake(); im.src = n.photo; circleImages.set(n.id, im); }
  return im.complete && im.naturalWidth ? im : null;
}

function convexHull(pts) {
  if (pts.length <= 2) return pts;
  const s = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo = [], hi = [];
  for (const p of s) { while (lo.length >= 2 && cross(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (let i = s.length - 1; i >= 0; i--) { const p = s[i]; while (hi.length >= 2 && cross(hi.at(-2), hi.at(-1), p) <= 0) hi.pop(); hi.push(p); }
  hi.pop(); lo.pop(); return lo.concat(hi);
}
function getThemeCanvasColors() {
  const isPaper = currentLook.theme === "paper";
  return {
    bg: isPaper ? "#f5f2ea" : "#0b1520",
    ink: isPaper ? "#1e332b" : "#e8f2ef",
    accent: isPaper ? "#1f6b53" : "#7ce0c3",
    pillBg: isPaper ? "rgba(255,253,248,0.94)" : "rgba(18,35,48,0.92)",
    pillBorder: isPaper ? "rgba(45,78,66,0.22)" : "rgba(130,174,192,0.28)",
    leader: isPaper ? "#7a9489" : "#65828b",
    auraFill: isPaper ? "rgba(31,107,83,0.065)" : "rgba(124,224,195,0.06)",
    auraStroke: isPaper ? "rgba(31,107,83,0.18)" : "rgba(124,224,195,0.16)"
  };
}
function getNodeRadius(n, main, isHovered) {
  const deg = degreeMap.get(n.id) || 0, degBoost = Math.min(5, Math.sqrt(deg) * 1.45);
  const im = (scale > 1.05 || main) ? picture(n) : null;
  if (im) return main ? 19 : isHovered ? 16 : 14;
  return Math.max(3.8, Math.min(8.5, 4.0 * Math.sqrt(scale))) + degBoost * Math.min(1, Math.sqrt(scale)) + (main ? 3.5 : isHovered ? 2 : 0);
}
function computeHighlightSet() {
  const close = new Set();
  if (activePathNodes.size) { for (const id of activePathNodes) close.add(id); return close; }
  const focusId = selected || (!chosen && hoveredNode?.id) || null;
  if (focusId) {
    close.add(focusId);
    const hop1 = [];
    for (const e of neighbors(focusId)) {
      if (!edgeShown(e) || !visible(e.a) || !visible(e.b)) continue;
      const peer = other(e, focusId); close.add(peer); hop1.push(peer);
    }
    if (hopFilterMode === 2 && selected === focusId) {
      for (const id of hop1) for (const e of neighbors(id)) if (edgeShown(e) && visible(e.a) && visible(e.b)) close.add(other(e, id));
    }
  } else if (chosen && edgeShown(chosen)) { close.add(chosen.a); close.add(chosen.b); }
  else if (hoveredEdge && edgeShown(hoveredEdge)) { close.add(hoveredEdge.a); close.add(hoveredEdge.b); }
  return close;
}
function drawCurvedEdge(c, x1, y1, x2, y2, sign = 1) {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  if (len < 2) return { cx: x1, cy: y1, mx: x1, my: y1 };
  const bend = Math.min(18, len * 0.085) * sign;
  const cx = (x1 + x2) / 2 - (dy / len) * bend, cy = (y1 + y2) / 2 + (dx / len) * bend;
  c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo(cx, cy, x2, y2); c.stroke();
  return { cx, cy, mx: 0.25 * x1 + 0.5 * cx + 0.25 * x2, my: 0.25 * y1 + 0.5 * cy + 0.25 * y2 };
}
function roundRect(c, x, y, wd, ht, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + wd, y, x + wd, y + ht, r); c.arcTo(x + wd, y + ht, x, y + ht, r);
  c.arcTo(x, y + ht, x, y, r); c.arcTo(x, y, x + wd, y, r); c.closePath();
}

function paint(targetCtx = ctx, canvasW = w, canvasH = h) {
  if (!doc) return;
  if (targetCtx === ctx) projectPoints();
  const colors = getThemeCanvasColors();
  const displayFont = getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim() || "sans-serif";
  const sansFont = getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || "sans-serif";
  $("zoomReadout").textContent = Math.round(scale * 100) + "%";
  targetCtx.clearRect(0, 0, canvasW, canvasH);

  // 空星图温柔引导提示
  if (!doc.nodes.length) {
    targetCtx.save();
    targetCtx.fillStyle = colors.ink; targetCtx.globalAlpha = 0.55; targetCtx.textAlign = "center";
    targetCtx.font = `600 18px ${displayFont}`;
    targetCtx.fillText("星图目前为空 — 点击右上「＋ 人物」或「批量导入」添加第一批节点", canvasW / 2, canvasH / 2 - 10);
    targetCtx.font = `13px ${sansFont}`;
    targetCtx.fillText("点击「🎨 自定义」可随时可视化修改关系类别、连线颜色、节点分组与档案字段", canvasW / 2, canvasH / 2 + 18);
    targetCtx.restore();
    return;
  }

  // 1. 底纹
  if (doc.showAura !== false && scale > 0.32) {
    targetCtx.save();
    const pad = Math.max(14, 18 * Math.min(1.4, scale));
    for (const grp of auraGroups) {
      const pts = grp.ids.filter(visible).map(id => points.get(id)).filter(Boolean).map(p => ({ x: p.sx, y: p.sy }));
      if (pts.length < 2) continue;
      targetCtx.fillStyle = grp.color ? grp.color + "14" : colors.auraFill;
      targetCtx.strokeStyle = grp.color ? grp.color + "38" : colors.auraStroke;
      targetCtx.lineWidth = 1.2;
      targetCtx.beginPath();
      if (pts.length === 2) {
        const [a, b] = pts, ang = Math.atan2(b.y - a.y, b.x - a.x);
        targetCtx.arc(a.x, a.y, pad, ang + Math.PI / 2, ang + Math.PI * 1.5);
        targetCtx.arc(b.x, b.y, pad, ang - Math.PI / 2, ang + Math.PI / 2);
        targetCtx.closePath();
      } else {
        const hull = convexHull(pts);
        const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length, cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;
        const exp = hull.map(p => { const d = Math.hypot(p.x - cx, p.y - cy) || 1; return { x: p.x + (p.x - cx) / d * pad, y: p.y + (p.y - cy) / d * pad }; });
        for (let i = 0; i < exp.length; i++) {
          const cur = exp[i], nxt = exp[(i + 1) % exp.length];
          if (i === 0) targetCtx.moveTo((exp.at(-1).x + cur.x) / 2, (exp.at(-1).y + cur.y) / 2);
          targetCtx.quadraticCurveTo(cur.x, cur.y, (cur.x + nxt.x) / 2, (cur.y + nxt.y) / 2);
        }
        targetCtx.closePath();
      }
      targetCtx.fill(); targetCtx.stroke();
    }
    targetCtx.restore();
  }

  const close = computeHighlightSet();
  const labels = [];
  const labelFz = Math.max(10, currentLook.labelSize - 1);
  targetCtx.font = `${labelFz}px ${sansFont}`;
  targetCtx.textBaseline = "middle";

  // 2. 连线（支持自定义颜色、实线/虚线/点线、箭头）
  for (const s of segments) {
    const { e, a, b } = s;
    if (!edgeShown(e) || !visible(e.a) || !visible(e.b)) continue;
    if (Math.max(a.sx, b.sx) < -40 || Math.min(a.sx, b.sx) > canvasW + 40 || Math.max(a.sy, b.sy) < -40 || Math.min(a.sy, b.sy) > canvasH + 40) continue;

    const et = edgeTypeOf(e.kind);
    const isPathEdge = activePathEdges.has(e);
    const on = isPathEdge || (!activePathEdges.size && (
      selected === e.a || selected === e.b || chosen === e || hoveredEdge === e ||
      (!selected && !chosen && hoveredNode && (hoveredNode.id === e.a || hoveredNode.id === e.b)) ||
      (hopFilterMode === 2 && selected && close.has(e.a) && close.has(e.b))
    ));

    targetCtx.globalAlpha = isPathEdge ? 1 : on ? 0.95 : close.size ? 0.11 : (e.inferred ? 0.66 : 0.85);
    targetCtx.strokeStyle = isPathEdge ? colors.accent : et.color;
    targetCtx.lineWidth = isPathEdge ? 3.2 : on ? 2.4 : (et.style === "dotted" ? 1.3 : 1.8);
    if (e.inferred || et.style === "dashed") targetCtx.setLineDash([7, 4]);
    else if (et.style === "dotted") targetCtx.setLineDash([2.5, 4]);
    else targetCtx.setLineDash([]);

    const { cx, cy, mx, my } = drawCurvedEdge(targetCtx, a.sx, a.sy, b.sx, b.sy, e.a < e.b ? 1 : -1);
    if (s.direction) {
      const target = s.direction.from === a.id ? b : a;
      const dx = target.sx - cx, dy = target.sy - cy, len = Math.hypot(dx, dy);
      if (len > 14) {
        const ux = dx / len, uy = dy / len;
        const inset = Math.min(len * 0.35, getNodeRadius(person(target.id), target.id === selected, false) + 4);
        const tx = target.sx - inset * ux, ty = target.sy - inset * uy, head = Math.min(on ? 9.5 : 7.5, len * 0.28);
        targetCtx.fillStyle = targetCtx.strokeStyle;
        targetCtx.beginPath();
        targetCtx.moveTo(tx, ty);
        targetCtx.lineTo(tx - head * ux - head * 0.46 * uy, ty - head * uy + head * 0.46 * ux);
        targetCtx.lineTo(tx - head * ux + head * 0.46 * uy, ty - head * uy - head * 0.46 * ux);
        targetCtx.closePath(); targetCtx.fill();
      }
    }
    if (on || (!close.size && scale > 2.1)) labels.push({ x: mx, y: my, text: edgeName(e), color: isPathEdge ? colors.accent : et.color });
  }
  targetCtx.setLineDash([]); targetCtx.globalAlpha = 1;

  // 3. 边标签
  const occupied = [], labelHalf = Math.max(9, Math.ceil(labelFz * 0.72));
  for (const id of close) {
    if (!visible(id)) continue;
    const p = points.get(id), n = person(id); if (!p || !n) continue;
    occupied.push([p.sx - 10, p.sy - 11, p.sx + 16 + targetCtx.measureText(n.name).width, p.sy + 11]);
  }
  for (const l of labels) {
    const tw = targetCtx.measureText(l.text).width;
    for (const off of [0, -16, 16, -33, 33, -50, 50]) {
      const y = l.y + off, box = [l.x - tw / 2 - 6, y - labelHalf, l.x + tw / 2 + 6, y + labelHalf];
      if (occupied.some(r => r[0] < box[2] && r[2] > box[0] && r[1] < box[3] && r[3] > box[1])) continue;
      occupied.push(box);
      if (Math.abs(off) > 18) { targetCtx.strokeStyle = colors.leader; targetCtx.lineWidth = 0.8; targetCtx.beginPath(); targetCtx.moveTo(l.x, l.y); targetCtx.lineTo(l.x, y); targetCtx.stroke(); }
      targetCtx.fillStyle = colors.pillBg; targetCtx.strokeStyle = colors.pillBorder; targetCtx.lineWidth = 1;
      roundRect(targetCtx, box[0], box[1], tw + 12, labelHalf * 2, 6); targetCtx.fill(); targetCtx.stroke();
      targetCtx.fillStyle = l.color; targetCtx.textAlign = "center"; targetCtx.fillText(l.text, l.x, y + 0.5);
      break;
    }
  }

  // 4. 节点与姓名
  targetCtx.textAlign = "left";
  const pinned = pinnedSet(), visNodes = [];
  for (const n of doc.nodes) {
    const p = points.get(n.id);
    if (!p || !visible(n.id) || p.sx < -80 || p.sy < -30 || p.sx > canvasW + 40 || p.sy > canvasH + 30) continue;
    visNodes.push({ n, p, active: close.has(n.id), main: n.id === selected, isHov: hoveredNode?.id === n.id, deg: degreeMap.get(n.id) || 0 });
  }
  for (const it of visNodes) {
    const { n, p, active, main, isHov } = it, x = p.sx, y = p.sy, rad = getNodeRadius(n, main, isHov), col = nodeColor(n);
    it.rad = rad;
    targetCtx.globalAlpha = close.size && !active ? 0.22 : 1;
    if (main || isHov || activePathNodes.has(n.id) || (!close.size && it.deg >= 4)) {
      const grad = targetCtx.createRadialGradient(x, y, rad * 0.6, x, y, rad + (main ? 12 : 7));
      grad.addColorStop(0, main ? colors.accent + "66" : col + "44"); grad.addColorStop(1, "transparent");
      targetCtx.fillStyle = grad; targetCtx.beginPath(); targetCtx.arc(x, y, rad + (main ? 12 : 7), 0, Math.PI * 2); targetCtx.fill();
    }
    const im = (scale > 1.05 || main) ? picture(n) : null;
    targetCtx.fillStyle = col; targetCtx.beginPath(); targetCtx.arc(x, y, rad, 0, Math.PI * 2); targetCtx.fill();
    if (im) { targetCtx.save(); targetCtx.clip(); targetCtx.drawImage(im, x - rad, y - rad, rad * 2, rad * 2); targetCtx.restore(); targetCtx.strokeStyle = col; targetCtx.lineWidth = 2.2; targetCtx.stroke(); }
    if (main || isHov || activePathNodes.has(n.id)) { targetCtx.strokeStyle = colors.accent; targetCtx.lineWidth = main ? 2.2 : 1.5; targetCtx.beginPath(); targetCtx.arc(x, y, rad + 3, 0, Math.PI * 2); targetCtx.stroke(); }
    if (pinned.has(n.id)) { targetCtx.fillStyle = colors.accent; targetCtx.beginPath(); targetCtx.arc(x + rad * 0.72, y - rad * 0.72, 2.8, 0, Math.PI * 2); targetCtx.fill(); }
  }
  visNodes.sort((a, b) => (b.main - a.main) || (b.isHov - a.isHov) || (b.active - a.active) || (b.deg - a.deg));
  const nameBoxes = [];
  for (const { n, p, active, main, isHov, rad } of visNodes) {
    if (!(main || isHov || active || scale > 0.78 || (scale > 0.5 && (degreeMap.get(n.id) || 0) >= 4))) continue;
    const fz = currentLook.labelSize + (main ? 2 : 0);
    targetCtx.font = `${main || isHov ? "600 " : ""}${fz}px ${displayFont}`;
    const tx = p.sx + rad + 5, ty = p.sy, tw = targetCtx.measureText(n.name).width;
    const box = [tx - 2, ty - fz * 0.58, tx + tw + 3, ty + fz * 0.58];
    if (!main && !isHov && !active && nameBoxes.some(r => r[0] < box[2] && r[2] > box[0] && r[1] < box[3] && r[3] > box[1])) continue;
    nameBoxes.push(box);
    targetCtx.globalAlpha = close.size && !active ? 0.25 : 1;
    targetCtx.strokeStyle = colors.bg; targetCtx.lineWidth = 3.2; targetCtx.lineJoin = "round"; targetCtx.strokeText(n.name, tx, ty);
    targetCtx.fillStyle = main || isHov ? colors.accent : colors.ink; targetCtx.fillText(n.name, tx, ty);
  }
  targetCtx.globalAlpha = 1;
}

function paintMinimap() {
  const mw = miniCanvas.width, mh = miniCanvas.height;
  miniCtx.clearRect(0, 0, mw, mh);
  const arr = [...points.values()].filter(p => visible(p.id)); if (!arr.length) return;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of arr) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  x0 -= 40; x1 += 40; y0 -= 40; y1 += 40;
  const s = Math.min((mw - 12) / Math.max(100, x1 - x0), (mh - 12) / Math.max(100, y1 - y0));
  const mx0 = (mw - (x1 - x0) * s) / 2, my0 = (mh - (y1 - y0) * s) / 2;
  minimapBounds = { x0, y0, s, mx0, my0 };
  const colors = getThemeCanvasColors();
  miniCtx.strokeStyle = colors.pillBorder; miniCtx.lineWidth = 1;
  for (const seg of segments) {
    if (!edgeShown(seg.e) || !visible(seg.e.a) || !visible(seg.e.b)) continue;
    miniCtx.beginPath(); miniCtx.moveTo(mx0 + (seg.a.x - x0) * s, my0 + (seg.a.y - y0) * s); miniCtx.lineTo(mx0 + (seg.b.x - x0) * s, my0 + (seg.b.y - y0) * s); miniCtx.stroke();
  }
  for (const p of arr) {
    miniCtx.fillStyle = p.id === selected ? colors.accent : nodeColor(person(p.id));
    miniCtx.beginPath(); miniCtx.arc(mx0 + (p.x - x0) * s, my0 + (p.y - y0) * s, p.id === selected ? 3.5 : 2, 0, Math.PI * 2); miniCtx.fill();
  }
  const vx0 = (-ox) / scale, vy0 = (-oy) / scale, vx1 = (w - ox) / scale, vy1 = (h - oy) / scale;
  miniCtx.strokeStyle = colors.accent; miniCtx.lineWidth = 1.5; miniCtx.fillStyle = colors.accent + "1a";
  miniCtx.fillRect(mx0 + (vx0 - x0) * s, my0 + (vy0 - y0) * s, (vx1 - vx0) * s, (vy1 - vy0) * s);
  miniCtx.strokeRect(mx0 + (vx0 - x0) * s, my0 + (vy0 - y0) * s, (vx1 - vx0) * s, (vy1 - vy0) * s);
}
function jumpFromMinimap(e) {
  if (!minimapBounds) return;
  const r = miniCanvas.getBoundingClientRect();
  const px = (e.clientX - r.left) * (miniCanvas.width / r.width), py = (e.clientY - r.top) * (miniCanvas.height / r.height);
  cameraAnim = null;
  ox = w / 2 - ((px - minimapBounds.mx0) / minimapBounds.s + minimapBounds.x0) * scale;
  oy = h / 2 - ((py - minimapBounds.my0) / minimapBounds.s + minimapBounds.y0) * scale;
  wake();
}
let miniDrag = false;
miniCanvas.onpointerdown = e => { miniDrag = true; miniCanvas.setPointerCapture(e.pointerId); jumpFromMinimap(e); };
miniCanvas.onpointermove = e => { if (miniDrag) jumpFromMinimap(e); };
miniCanvas.onpointerup = miniCanvas.onpointercancel = () => { miniDrag = false; };
$("toggleMinimap").onclick = () => { minimapHidden = !minimapHidden; $("minimapBox").hidden = minimapHidden; if (!minimapHidden) paintMinimap(); };

const localPt = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
function hitNode(v) { let best = 18, hit = null; for (const p of points.values()) { if (!visible(p.id)) continue; const d = Math.hypot(v.x - p.sx, v.y - p.sy); if (d < best) { best = d; hit = p; } } return hit; }
function hitEdge(v) { let best = 9, hit = null; for (const { e, a, b } of segments) { if (!edgeShown(e) || !visible(e.a) || !visible(e.b)) continue; const dx = b.sx - a.sx, dy = b.sy - a.sy; const t = Math.max(0, Math.min(1, ((v.x - a.sx) * dx + (v.y - a.sy) * dy) / (dx * dx + dy * dy || 1))); const d = Math.hypot(v.x - a.sx - t * dx, v.y - a.sy - t * dy); if (d < best) { best = d; hit = e; } } return hit; }
function showTooltip(v, titleText, subText) {
  const tip = $("tooltip"); tip.replaceChildren(); el("strong", titleText, "", tip);
  if (subText) el("small", subText, "", tip);
  tip.hidden = false; tip.style.left = Math.min(w - 220, Math.max(12, v.x + 16)) + "px"; tip.style.top = Math.min(h - 68, Math.max(12, v.y - 12)) + "px";
}
function hideTooltip() { $("tooltip").hidden = true; }
function updateHover(v) {
  const hn = hitNode(v), he = hn ? null : hitEdge(v), changed = hn !== hoveredNode || he !== hoveredEdge;
  hoveredNode = hn; hoveredEdge = he;
  canvas.classList.toggle("pointing", !!(hn || he));
  if (hn) {
    const n = person(hn.id), age = memberAge(n), gName = n.group ? groupMap.get(n.group)?.name : "";
    const sub = [gName, n.code, age != null ? age + "岁" : "", `${degreeMap.get(n.id) || 0} 条关联`, isPinned(n.id) ? "已固定" : ""].filter(Boolean).join(" · ");
    showTooltip(v, n.name, sub);
  } else if (he) {
    showTooltip(v, `${person(he.a)?.name} ↔ ${person(he.b)?.name}`, `${edgeTypeOf(he.kind).name} · ${edgeName(he)}`);
  } else hideTooltip();
  if (changed) wake();
}
const touchPair = () => { const [a, b] = [...pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }; };
canvas.onpointerdown = e => {
  if (e.button !== 0 || !doc) return;
  closeFileMenu(); canvas.setPointerCapture(e.pointerId); const v = localPt(e); pointers.set(e.pointerId, v); cameraAnim = null;
  if (pointers.size === 2) { if (gesture?.moved && gesture.node) { wake(50); markDirtyAndSave(); } two = touchPair(); gesture = null; return; }
  if (pointers.size === 1) { gesture = { v, x: ox, y: oy, node: hitNode(v), moved: false }; canvas.classList.add("dragging"); }
};
canvas.onpointermove = e => {
  if (!doc) return;
  const v = localPt(e);
  if (!pointers.has(e.pointerId)) { if (e.pointerType === "mouse") updateHover(v); return; }
  pointers.set(e.pointerId, v);
  if (pointers.size >= 2 && two) { const q = touchPair(); ox += q.x - two.x; oy += q.y - two.y; zoom(scale * q.d / two.d, q.x, q.y); two = q; return; }
  if (!gesture) return;
  const dx = v.x - gesture.v.x, dy = v.y - gesture.v.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
  gesture.moved = true; hideTooltip();
  if (gesture.node) { gesture.node.x = (v.x - ox) / scale; gesture.node.y = (v.y - oy) / scale; wake(40); }
  else { ox = gesture.x + dx; oy = gesture.y + dy; wake(); }
};
function endPointer(e, cancelled) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId); canvas.classList.remove("dragging");
  if (two) { if (pointers.size < 2) two = null; gesture = null; return; }
  if (!gesture) return;
  const g = gesture; gesture = null;
  if (g.moved && g.node) { wake(40); markDirtyAndSave(); if (selected === g.node.id) profile(selected); }
  else if (!g.moved && !cancelled) {
    if (g.node) {
      if (pathPickOrigin) { completePathPick(g.node.id); return; }
      const now = Date.now();
      if (lastTap.id === g.node.id && now - lastTap.time < 320) { togglePin(g.node.id); lastTap = { id: null, time: 0 }; return; }
      lastTap = { id: g.node.id, time: now }; profile(g.node.id);
    } else { const line = hitEdge(localPt(e)); if (line) showEdge(line); else hideCard(); }
  }
}
canvas.onpointerup = e => endPointer(e, false);
canvas.onpointercancel = e => endPointer(e, true);
canvas.onpointerleave = () => { hoveredNode = hoveredEdge = null; hideTooltip(); wake(); };
canvas.onwheel = e => { if (!doc) return; e.preventDefault(); const v = localPt(e); zoom(scale * Math.exp(-e.deltaY * 0.0014), v.x, v.y); };
$("plus").onclick = () => zoom(scale * 1.32);
$("minus").onclick = () => zoom(scale / 1.32);
$("fit").onclick = () => { hideCard(); fit(true); };
$("relayout").onclick = () => { if (!doc) return; setupPoints(true); wake(130); markDirtyAndSave(); notify("已重新排布星图布局"); };

/* ===================== 8. 筛选与物理滑块 ===================== */
let visibleIds = null;
const FILTER_IDS = ["fGroup", "fAge", "fMarriage", "fActivity", "fLife", "fRel"];
const visible = id => !visibleIds || visibleIds.has(id);
const edgeShown = e => doc?.edgeDisplay?.enabled !== false && !doc?.edgeDisplay?.hiddenKinds?.includes(e.kind);

function syncFilter() {
  if (!doc) return;
  const grp = $("fGroup").value, age = $("fAge").value, mar = $("fMarriage").value, act = $("fActivity").value, life = $("fLife").value, rel = $("fRel").value;
  const hasAny = grp || age || mar || act || life || rel;
  visibleIds = hasAny ? new Set(doc.nodes.filter(n =>
    (!grp || n.group === grp) && (!age || ageBand(n) === age) && (!mar || n.marriage === mar) &&
    (!act || (n.activity || "待补") === act) && (!life || lifeStatus(n) === life) &&
    (!rel || (rel === "isolated" ? (degreeMap.get(n.id) || 0) === 0 : (degreeMap.get(n.id) || 0) > 0))
  ).map(n => n.id)) : null;
  $("fCount").textContent = visibleIds ? `符合条件 ${visibleIds.size} / ${doc.nodes.length} 人` : "";
  if ((selected && !visible(selected)) || (chosen && (!visible(chosen.a) || !visible(chosen.b)))) hideCard();
  if (!$("matches").hidden) runSearch();
  if (tableMode) renderTable();
  wake();
}
function initStaticFilterOptions() {
  const addOpts = (id, list) => { for (const [v, t] of list) el("option", t, "", $(id)).value = v; };
  addOpts("fAge", [...DEFAULT_AGE_BANDS.map(b => [b[0], b[1]]), ["unknown", "年龄待补"]]);
  for (const [k, list] of Object.entries(RECORD_FIELDS)) {
    const entries = list.map(v => [v, v]);
    addOpts(k, entries);
    addOpts("f" + k[0].toUpperCase() + k.slice(1), entries);
  }
  addOpts("fActivity", [["待补", "待补"]]);
  for (const id of FILTER_IDS) $(id).onchange = syncFilter;
  $("clearFilters").onclick = () => { for (const id of FILTER_IDS) $(id).value = ""; syncFilter(); };
  $("edgeMaster").onchange = saveEdgeControls;
  $("auraToggle").onchange = () => { if (!doc) return; doc.showAura = $("auraToggle").checked; wake(); markDirtyAndSave(); };
}
function syncControls() {
  for (const id of ["rep", "pull"]) {
    $(id).value = doc[id] ?? (id === "rep" ? 80 : 43); $(id + "Out").textContent = $(id).value;
    $(id).oninput = () => { doc[id] = Number($(id).value); $(id + "Out").textContent = doc[id]; wake(110); };
    $(id).onchange = markDirtyAndSave;
  }
}
function syncEdgeControls() {
  const saved = doc.edgeDisplay, enabled = saved?.enabled !== false;
  $("edgeMaster").checked = enabled; $("edgeKinds").disabled = !enabled; $("auraToggle").checked = doc.showAura !== false;
  for (const inp of $("edgeKinds").querySelectorAll("input")) inp.checked = !saved?.hiddenKinds?.includes(inp.value);
}
function saveEdgeControls() {
  if (!doc) return;
  doc.edgeDisplay = { enabled: $("edgeMaster").checked, hiddenKinds: [...$("edgeKinds").querySelectorAll("input")].filter(i => !i.checked).map(i => i.value) };
  syncEdgeControls(); if (chosen && !edgeShown(chosen)) hideCard(); wake(); markDirtyAndSave();
}
function syncWave() {
  const lvl = waveLevel(); $("wave").value = lvl; $("waveOut").textContent = lvl;
  $("pauseWave").textContent = doc?.wavePaused ? "继续波动" : "暂停波动";
  $("pauseWave").disabled = lvl === 0;
}
$("wave").oninput = () => { if (!doc) return; doc.wave = Number($("wave").value); doc.wavePaused = false; syncWave(); lastTick = 0; wake(); };
$("wave").onchange = markDirtyAndSave;
$("pauseWave").onclick = () => { if (!doc) return; doc.wavePaused = !doc.wavePaused; syncWave(); lastTick = 0; wake(); markDirtyAndSave(); };

/* ===================== 9. 简卡、档案、编辑人物与关系 ===================== */
function hideCard() { selected = chosen = null; hopFilterMode = 0; $("card").hidden = true; wake(); }
$("close").onclick = hideCard;
function openCard(typeText) { $("cardType").textContent = typeText; $("card").hidden = false; $("cardBody").replaceChildren(); return $("cardBody"); }

function summaryFields(n) {
  const age = memberAge(n), c = doc.anonymous ? {} : (n.contacts || {});
  const phone = [["手机", c.mobile], ["住宅", c.homePhone], ["其他", c.extraPhone]].filter(([, v]) => v).map(([l, v]) => l + " " + v).join(" · ");
  const customTop = (doc.schema.customFields || []).slice(0, 2).map(f => [f.label, n.custom?.[f.id] || ""]);
  return [
    ["年龄", age == null ? "" : age + " 岁"], ["编号", n.code],
    ...customTop,
    ...(customTop.length < 2 ? [["活跃状态", n.activity]] : []),
    ["电话号码", phone]
  ].slice(0, 6);
}
function valuesList(body, entries, cls = "registration-values") {
  const list = el("dl", "", cls, body);
  for (const [label, value] of entries) {
    const item = el("div", "", "", list);
    el("dt", label, "", item);
    el("dd", value || "待补", value ? "" : "muted", item);
  }
}

function profile(id, center = false) {
  if (!visible(id)) return;
  selected = id; chosen = null;
  const n = person(id); if (!n) return;
  const body = openCard("人物简卡"), grid = el("div", "", "card-grid", body), left = el("div", "", "", grid);
  const headRow = el("div", "", "card-header-row", left);
  const face = el("div", "", "portrait-mini", headRow);
  if (n.photo) { const im = el("img", "", "", face); im.src = n.photo; } else face.textContent = (n.name || "?").slice(0, 1);
  el("h2", n.name, "", headRow);
  if (n.group && groupMap.has(n.group)) {
    const g = groupMap.get(n.group), tag = el("span", "", "group-tag", headRow);
    el("i", "", "", tag).style.background = g.color; tag.append(g.name);
  }
  valuesList(left, summaryFields(n), "summary-values");
  const actions = el("div", "", "summary-actions", left);
  btn(actions, "完整档案", () => fullProfile(id), "primary");
  btn(actions, "＋ 关系", () => relationDialog(id));
  btn(actions, "查关系路径", () => startPathPick(id));
  btn(actions, hopFilterMode === 2 ? "显示1度" : "看2度圈", () => { hopFilterMode = hopFilterMode === 2 ? 0 : 2; profile(id, false); wake(); });
  btn(actions, isPinned(id) ? "取消固定" : "固定位置", () => togglePin(id));

  const right = el("div", "", "card-rels", grid), rels = neighbors(id);
  el("h3", `人物关系 · ${rels.length}`, "", right);
  if (rels.length) {
    const chips = el("div", "", "rel-chips", right);
    for (const e of rels) {
      const peer = person(other(e, id)); if (!peer) continue;
      const roleText = e.inferred ? e.caption : ((id === e.a ? e.atA : e.atB) || edgeName(e));
      const chip = btn(chips, "", () => visible(peer.id) ? profile(peer.id, true) : notify(`${peer.name} 当前被筛选隐藏`), "rel-chip");
      el("span", "", "chip-dot", chip).style.background = edgeTypeOf(e.kind).color;
      el("span", peer.name, "", chip); el("small", roleText, "", chip);
    }
  } else el("p", "暂无登记关系，点「＋ 关系」即可建立连线。", "muted", right);
  if (center) focusNode(id); wake();
}

function showEdge(e) {
  if (tableMode) setMode(false);
  if ($("detailDlg").open) $("detailDlg").close();
  selected = null; chosen = e;
  const body = openCard(e.inferred ? "程序推定关系" : "关系档案"), et = edgeTypeOf(e.kind), d = familyDirection(e);
  el("h2", d ? `${person(d.from).name} → ${person(d.to).name}` : `${person(e.a).name} ↔ ${person(e.b).name}`, "", body);
  const title = el("p", `${et.name} · ${edgeName(e)}`, "", body); title.style.color = et.color; title.style.margin = "6px 0";
  if (e.inferred) el("p", "推定依据：" + e.reasons.join("；"), "muted", body);
  const actions = el("div", "", "summary-actions", body); actions.style.marginTop = "10px";
  btn(actions, e.inferred ? "确认转为正式关系" : "编辑关系", () => relationDialog(e.a, e), "primary");
  if (e.inferred) {
    btn(actions, "忽略此推定", () => {
      pushHistory("忽略推定"); (doc.dismissedFamily ??= []).push(legacyPairKey(e.a, e.b) + "|" + e.caption);
      refreshSegments(); profile(e.a); markDirtyAndSave();
    });
  } else btn(actions, "删除关系", () => deleteEdge(e), "danger");
  for (const id of [e.a, e.b]) btn(actions, "查看 " + person(id).name, () => profile(id, true));
  wake();
}

function deleteEdge(edge) {
  if (!edge || edge.inferred) return;
  const na = person(edge.a)?.name || "", nb = person(edge.b)?.name || "";
  if (!confirm(`确定删除「${na}」与「${nb}」的关系吗？`)) return;
  pushHistory(`删除关系 ${na}-${nb}`);
  doc.edges = doc.edges.filter(x => x !== edge && pairKey(x.a, x.b) !== pairKey(edge.a, edge.b));
  hideCard(); refreshSegments(); syncFilter();
  if ($("detailDlg").open && detailId) fullProfile(detailId);
  if ($("edgeDlg").open) $("edgeDlg").close();
  markDirtyAndSave(); wake(35);
  notify(`已删除关系`, "撤销", doUndo);
}

function deletePerson(id) {
  const n = person(id); if (!n) return;
  const relCount = doc.edges.filter(e => e.a === id || e.b === id).length;
  if (!confirm(`确定删除「${n.name}」吗？${relCount ? `将同时移除 ${relCount} 条已录入关系。` : ""}`)) return;
  pushHistory(`删除人物 ${n.name}`);
  doc.nodes = doc.nodes.filter(x => x.id !== id);
  doc.edges = doc.edges.filter(e => e.a !== id && e.b !== id);
  if (doc.layout) delete doc.layout[id];
  if (doc.pinned) doc.pinned = doc.pinned.filter(x => x !== id);
  points.delete(id); circleImages.delete(id);
  rebuildIndexes();
  if ($("personDlg").open) $("personDlg").close();
  if ($("detailDlg").open) $("detailDlg").close();
  hideCard(); refreshSegments(); syncFilter(); markDirtyAndSave(); wake(35);
  notify(`已删除「${n.name}」`, "撤销", doUndo);
}

let detailId = null;
function fullProfile(id) {
  detailId = id; const n = person(id); if (!n) return;
  const body = $("detailBody"); body.replaceChildren();
  $("detailName").textContent = n.name + " · 完整档案";

  const top = el("section", "", "", body), hero = el("div", "", "profile-hero", top);
  const face = el("div", "", "portrait", hero);
  if (n.photo) { const im = el("img", "", "", face); im.src = n.photo; } else face.textContent = (n.name || "?").slice(0, 1);
  const hText = el("div", "", "", hero);
  el("h3", labelOf(n), "", hText);
  if (n.group && groupMap.has(n.group)) el("small", "分组：" + groupMap.get(n.group).name, "muted", hText);
  const actions = el("div", "", "buttons", hero);
  btn(actions, "编辑档案", () => personDialog(id), "primary");
  btn(actions, "＋ 添加关系", () => relationDialog(id));
  btn(actions, "星图定位", () => { $("detailDlg").close(); setMode(false, id); });
  btn(actions, "删除", () => deletePerson(id), "danger");

  const age = memberAge(n);
  valuesList(top, [["年龄", age == null ? "" : age + " 岁"], ["编号", n.code], ["婚姻状况", n.marriage], ["在世情况", lifeStatus(n)], ["活跃状态", n.activity]]);

  if (doc.schema.customFields.length) {
    const cfSec = el("section", "", "", body); el("h3", "自定义档案字段", "", cfSec);
    valuesList(cfSec, doc.schema.customFields.map(f => [f.label, n.custom?.[f.id] || ""]));
  }

  if (!doc.anonymous) {
    const cSec = el("section", "", "", body); el("h3", "联系方式", "", cSec);
    const dl = el("dl", "", "contact-values", cSec), c = n.contacts || {};
    for (const [k, t] of CONTACT_FIELDS) {
      if (k === "extraPhone" && !c[k]) continue;
      el("dt", t, "", dl);
      const dd = el("dd", c[k] || "暂无资料", c[k] ? "" : "muted", dl);
      if (k === "address" && c.addressScan) {
        const entry = el("details", "", "address-source", dd); el("summary", "查看原表地址扫描图", "", entry);
        entry.ontoggle = () => { if (entry.open && !entry.querySelector("img")) { const im = el("img", "", "", entry); im.src = c.addressScan; } };
      }
    }
    if (doc.schema.showChurchReg) {
      for (const [title, fields] of REG_SECTIONS) {
        const g = el("section", "", "", body); el("h3", title, "", g);
        valuesList(g, fields.map(([k, lbl, t]) => [lbl, t === "status" ? baptismStatus(n) : t === "checkbox" ? (n.registration?.[k] ? "已收" : "未登记") : n.registration?.[k]]));
      }
    }
  }

  const notes = el("section", "", "", body); el("h3", "备注与同住信息", "", notes);
  if (n.memo) el("p", n.memo, "note", notes);
  const home = housemates.get(id);
  if (home) el("p", "同住家庭：" + [...home].filter(p => p !== id).map(p => person(p)?.name).filter(Boolean).join("、"), "muted", notes);
  if (!n.memo && !home) el("p", "暂无备注。", "muted", notes);

  const relSec = el("section", "", "", body), related = neighbors(id);
  el("h3", "人物关系 · " + related.length, "", relSec);
  const list = el("div", "", "relations", relSec);
  for (const e of related) {
    const peer = person(other(e, id)); if (!peer) continue;
    const entry = el("div", "", "relation-row", list), row = btn(entry, "", () => fullProfile(peer.id));
    el("strong", peer.name, "", row);
    const tag = el("small", e.inferred ? e.caption : ((id === e.a ? e.atA : e.atB) || edgeName(e)), "", row);
    tag.style.color = edgeTypeOf(e.kind).color;
    btn(entry, e.inferred ? "查看推定" : "编辑", () => e.inferred ? showEdge(e) : relationDialog(id, e), "row-edit");
    if (!e.inferred) btn(entry, "删除", () => deleteEdge(e), "row-edit");
  }
  if (!related.length) el("p", "尚未登记关系。", "muted", relSec);
  if (!$("detailDlg").open) $("detailDlg").showModal();
  $("detailBody").scrollTop = 0;
}

let editing = null;
function switchPersonTab(name) {
  for (const b of $("personTabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const p of $("personDlg").querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== name;
}
$("personTabs").onclick = e => { const b = e.target.closest("button[data-tab]"); if (b) switchPersonTab(b.dataset.tab); };

function personDialog(id) {
  editing = id; const n = id ? person(id) : null;
  $("personForm").reset();
  $("personTitle").textContent = n ? `编辑档案 · ${n.name}` : "新增人物";
  $("pname").value = n?.name || ""; $("pcode").value = n?.code || ""; $("pgroup").value = n?.group || "";
  $("age").value = n?.age ?? "";
  for (const k of Object.keys(RECORD_FIELDS)) $(k).value = k === "life" ? lifeStatus(n) : (n?.[k] || "");
  $("memo").value = n?.memo || "";
  $("removeWrap").hidden = !n?.photo; $("pDelete").hidden = !n; $("pError").textContent = "";

  // 自定义字段表单
  const cfBox = $("customFieldsEdit"); cfBox.replaceChildren();
  const customTabBtn = $("personTabs").querySelector('[data-tab="custom"]');
  customTabBtn.hidden = doc.schema.customFields.length === 0;
  for (const f of doc.schema.customFields) {
    const lbl = el("label", f.label, "", cfBox);
    let inp;
    if (f.type === "select") {
      inp = el("select", "", "", lbl);
      el("option", "待补", "", inp).value = "";
      for (const o of f.options || []) el("option", o, "", inp).value = o;
    } else if (f.type === "textarea") {
      inp = el("textarea", "", "", lbl); inp.rows = 2;
    } else {
      inp = el("input", "", "", lbl); inp.type = f.type || "text";
    }
    inp.dataset.cfid = f.id;
    inp.value = n?.custom?.[f.id] ?? "";
  }

  // 联系方式表单
  const cWrap = $("contactEdit"); cWrap.replaceChildren();
  $("personTabs").querySelector('[data-tab="contact"]').hidden = !!doc.anonymous;
  if (!doc.anonymous) {
    for (const [k, t] of CONTACT_FIELDS) {
      const lbl = el("label", t, "", cWrap);
      const inp = el(k === "address" ? "textarea" : "input", "", "", lbl);
      inp.id = "contact-" + k; inp.value = n?.contacts?.[k] || ""; if (k === "address") inp.rows = 3;
    }
  }

  // 教会登记表单
  const rWrap = $("registrationEdit"); rWrap.replaceChildren();
  $("tabChurchReg").hidden = !doc.schema.showChurchReg || !!doc.anonymous;
  if (doc.schema.showChurchReg && !doc.anonymous) {
    for (const [title, fields] of REG_SECTIONS) {
      const sec = el("div", "", "", rWrap);
      el("h4", title, "", sec).style.cssText = "color:var(--accent);margin:6px 0 8px;font-size:13.5px";
      const grid = el("div", "", "member-fields", sec);
      for (const [key, label, type = "text"] of fields) {
        const wrap = el("label", label, type === "checkbox" ? "checkbox-inline" : "", grid);
        const inp = el(type === "status" ? "select" : "input", "", "", wrap); inp.id = "reg-" + key;
        if (type === "status") { for (const v of BAPTISM_CHOICES) el("option", v, "", inp); inp.value = baptismStatus(n); continue; }
        inp.type = type;
        if (type === "checkbox") inp.checked = n?.registration?.[key] === true;
        else inp.value = n?.registration?.[key] || "";
      }
    }
  }
  switchPersonTab("basic"); $("personDlg").showModal(); $("pname").focus();
}
$("add").onclick = () => personDialog(null);
$("pDelete").onclick = () => { if (editing) deletePerson(editing); };

async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const side = Math.min(img.width, img.height); if (!side) throw Error();
    const c = document.createElement("canvas"); c.width = c.height = Math.min(360, side);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.82);
  } finally { URL.revokeObjectURL(url); }
}

$("personForm").onsubmit = async e => {
  e.preventDefault();
  const name = $("pname").value.trim(), code = $("pcode").value.trim();
  if (!name) { $("pError").textContent = "请填写姓名或称呼。"; return; }
  if (code && doc.nodes.some(x => x.id !== editing && x.code === code)) { $("pError").textContent = "该编号已被使用。"; return; }
  const old = editing ? person(editing) : null, file = $("photo").files[0];
  $("pSave").disabled = true; $("pError").textContent = "";
  try {
    let photo = old?.photo ?? null;
    if (file) photo = await readPhoto(file); else if ($("removePhoto").checked) photo = null;
    const custom = { ...(old?.custom || {}) };
    for (const inp of $("customFieldsEdit").querySelectorAll("[data-cfid]")) custom[inp.dataset.cfid] = inp.value.trim();
    const contacts = doc.anonymous ? old?.contacts : Object.fromEntries(CONTACT_FIELDS.map(([k]) => [k, $("contact-" + k).value.trim()]));
    if (!doc.anonymous && old?.contacts?.addressScan && old.contacts.address === contacts.address) contacts.addressScan = old.contacts.addressScan;
    let registration = old?.registration;
    if (doc.schema.showChurchReg && !doc.anonymous) {
      registration = { ...(old?.registration || {}) };
      for (const [, fields] of REG_SECTIONS) for (const [k, , t] of fields) {
        const inp = $("reg-" + k); if (inp) registration[k] = t === "checkbox" ? inp.checked : inp.value.trim();
      }
      if (registration.birthDate && registration.deathDate && registration.deathDate < registration.birthDate) {
        $("pError").textContent = "去世日期早于出生日期，请核对。"; return;
      }
    }

    pushHistory(old ? `编辑 ${name}` : `新增 ${name}`);
    const n = old || { id: uid() };
    Object.assign(n, {
      name, code, group: $("pgroup").value, memo: $("memo").value.trim(), photo, custom,
      age: $("age").value === "" ? null : Number($("age").value),
      life: $("life").value, marriage: $("marriage").value, activity: $("activity").value
    });
    if (!doc.anonymous) { n.contacts = contacts; if (registration) n.registration = registration; }
    if (!old) { doc.nodes.push(n); points.set(n.id, { id: n.id, x: (w / 2 - ox) / scale + 6, y: (h / 2 - oy) / scale + 6, vx: 0, vy: 0 }); }
    rebuildIndexes(); circleImages.delete(n.id); refreshSegments(); $("personDlg").close();
    if (tableMode) tablePerson = n.id; syncFilter();
    if (!tableMode && visible(n.id)) profile(n.id, true);
    if ($("detailDlg").open) fullProfile(detailId);
    markDirtyAndSave(); wake(55);
  } catch { $("pError").textContent = "照片读取失败，请选择 JPEG / PNG 图片。"; }
  finally { $("pSave").disabled = false; }
};

// 关系编辑弹窗
let edgeStart = null, edgeOriginal = null, autoField = null, loadedPeer = null;
const findPair = id => doc.edges.find(e => (e.a === edgeStart && e.b === id) || (e.b === edgeStart && e.a === id));
const optionText = n => n.name + (n.code ? " · " + n.code : "");

function fillRelation(id, edge) {
  edgeOriginal = edge; const forward = !edge || edge.a === id;
  $("kind").value = edge?.kind || doc.schema.edgeTypes[0]?.id || "other";
  $("caption").value = edge ? eConfirmedLabel(edge) : "";
  $("asA").value = (forward ? edge?.atA : edge?.atB) || "";
  $("asB").value = (forward ? edge?.atB : edge?.atA) || "";
  autoField = edge?.autoRole ? ((edge.autoRole === "a") === forward ? "asA" : "asB") : null;
  $("eDelete").hidden = !edge || !!edge.inferred;
}
function updateTerms(field) {
  const peer = field === "asA" ? "asB" : "asA", inp = $(field).value.trim();
  if (autoField === field) autoField = null;
  if (autoField === peer) { $(peer).value = ""; autoField = null; }
  if (!$(peer).value.trim() && inp && TERMS.get(inp)?.inverse) { $(peer).value = TERMS.get(inp).inverse; autoField = peer; }
  const second = $(peer).value.trim(), sug = inferTerms(inp, second);
  if (sug?.kind && edgeTypeMap.has(sug.kind)) $("kind").value = sug.kind;
  const preview = { a: "s", b: "p", atA: $("asA").value.trim(), atB: $("asB").value.trim(), kind: $("kind").value };
  $("caption").value = familyDirection(preview)?.role || sug?.caption || inp || second;
}
for (const f of ["asA", "asB"]) {
  $(f).addEventListener("input", e => { if (!e.isComposing) updateTerms(f); });
  $(f).addEventListener("compositionend", () => updateTerms(f));
}
function resolveTarget(q) {
  if (!q) return { error: "请填写另一位人物的姓名。" };
  const key = q.normalize("NFKC").toLowerCase();
  const matches = doc.nodes.filter(n => [n.name, n.code, optionText(n)].some(v => v && v.normalize("NFKC").trim().toLowerCase() === key));
  if (matches.length > 1) return { error: "有多位同名人物，请从下拉列表选取带编号的那一位。" };
  if (matches.length) return matches[0].id === edgeStart ? { error: "不能与自己连线。" } : { peer: matches[0] };
  return { name: q };
}
function renderTargetPicker() {
  const box = $("targetList"), q = $("target").value.trim().toLowerCase();
  if ($("target").disabled) { box.hidden = true; return; }
  const cands = doc.nodes.filter(n => n.id !== edgeStart && (!q || matchPersonQuery(n, q))).slice(0, 12);
  box.replaceChildren(); if (!cands.length) { box.hidden = true; return; }
  for (const n of cands) {
    const b = btn(box, "", () => { $("target").value = optionText(n); box.hidden = true; onTargetChange(); });
    el("span", n.name, "", b); el("small", [n.code, n.group ? groupMap.get(n.group)?.name : ""].filter(Boolean).join(" · "), "muted", b);
  }
  box.hidden = false;
}
function onTargetChange() {
  const q = $("target").value.trim(), res = resolveTarget(q);
  $("eError").textContent = "";
  $("targetHint").textContent = res.name ? `保存时将自动新增「${res.name}」并建立连线。` : q ? (res.error || `已匹配：${labelOf(res.peer)}`) : "搜索现有人物，或直接输入新姓名创建。";
  if (!res.peer) { if (edgeOriginal) fillRelation(edgeStart, null); loadedPeer = null; return; }
  if (loadedPeer === res.peer.id) return;
  const edge = findPair(res.peer.id);
  if (!loadedPeer && ($("asA").value.trim() || $("asB").value.trim() || $("caption").value.trim())) edgeOriginal = edge || null;
  else if (edge || loadedPeer) fillRelation(edgeStart, edge);
  loadedPeer = res.peer.id;
}
$("target").oninput = () => { renderTargetPicker(); onTargetChange(); };
$("target").onfocus = renderTargetPicker;
document.addEventListener("click", e => { if (!e.target.closest(".picker-wrap")) $("targetList").hidden = true; });

function relationDialog(id, edge = null) {
  edgeStart = id; edgeOriginal = edge; $("edgeForm").reset(); $("eError").textContent = ""; $("targetList").hidden = true;
  $("edgeHeading").textContent = edge ? (edge.inferred ? "确认推定关系" : "编辑关系") : "添加关系";
  $("origin").textContent = `起点人物：${labelOf(person(id))}`;
  $("target").disabled = !!edge; $("target").value = edge ? optionText(person(other(edge, id))) : "";
  loadedPeer = edge ? other(edge, id) : null; fillRelation(id, edge);
  $("roleA").textContent = person(id).name + " 称对方为"; $("roleB").textContent = "对方称 " + person(id).name + " 为";
  $("edgeDlg").showModal(); (edge ? $("asA") : $("target")).focus();
}
$("eDelete").onclick = () => { if (edgeOriginal && !edgeOriginal.inferred) deleteEdge(edgeOriginal); };
$("edgeForm").onsubmit = e => {
  e.preventDefault();
  const res = $("target").disabled ? { peer: person(loadedPeer) } : resolveTarget($("target").value.trim());
  if (res.error) { $("eError").textContent = res.error; return; }
  const peer = res.peer || { id: uid(), name: res.name, code: "" }, existing = res.peer && findPair(peer.id);
  pushHistory(`编辑关系 ${person(edgeStart).name}-${peer.name}`);
  const line = existing || { a: edgeStart, b: peer.id, facts: [] };
  line.kind = $("kind").value; line.caption = $("caption").value.trim();
  line.atA = (line.a === edgeStart ? $("asA") : $("asB")).value.trim();
  line.atB = (line.a === edgeStart ? $("asB") : $("asA")).value.trim();
  line.manualCaption = !!line.caption; line.categoryReviewed = true;
  if (!res.peer) {
    const o = points.get(edgeStart); doc.nodes.push(peer); rebuildIndexes();
    points.set(peer.id, { id: peer.id, x: (o?.x || 0) + 56, y: (o?.y || 0) + 24, vx: 0, vy: 0 });
  }
  if (!existing) doc.edges.push(line);
  $("edgeDlg").close(); refreshSegments(); syncFilter();
  if ($("detailDlg").open) fullProfile(detailId); else if (tableMode) renderTable(); else if (visible(peer.id)) showEdge(line); else profile(edgeStart);
  markDirtyAndSave(); wake(85);
};

/* ===================== 10. 洞察统计与推定批量审核 ===================== */
let currentStatsTab = "overview";
$("openStats").onclick = () => { renderStatsTab(); $("statsDlg").showModal(); };
$("statsTabs").onclick = e => { const b = e.target.closest("button[data-stab]"); if (b) { currentStatsTab = b.dataset.stab; renderStatsTab(); } };

function renderStatsTab() {
  for (const b of $("statsTabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.stab === currentStatsTab));
  const body = $("statsBody"); body.replaceChildren();
  const inferred = graphEdges.filter(e => e.inferred), isolated = doc.nodes.filter(n => (degreeMap.get(n.id) || 0) === 0);

  if (currentStatsTab === "overview") {
    const kpi = el("div", "", "kpi-grid", body);
    for (const [num, lbl] of [[doc.nodes.length, "总人物数"], [doc.edges.length, "已录入关系"], [inferred.length, "待审核推定"], [connectedComponentCount(), "连通群组"], [isolated.length, "孤立人物"]]) {
      const c = el("div", "", "kpi-card", kpi); el("div", String(num), "kpi-num", c); el("div", lbl, "kpi-label", c);
    }
    const drawBars = (title, items) => {
      el("h3", title, "", body).style.cssText = "font-size:14px;color:var(--accent);margin:14px 0 6px";
      const list = el("div", "", "bar-list", body), max = Math.max(1, ...items.map(x => x[1]));
      for (const [name, cnt, col] of items) {
        const row = el("div", "", "bar-row", list); el("span", name, "", row);
        const fill = el("div", "", "bar-fill", el("div", "", "bar-track", row));
        fill.style.width = (cnt / max * 100) + "%"; if (col) fill.style.background = col;
        el("span", `${cnt} 人`, "muted num", row).style.textAlign = "right";
      }
    };
    if (doc.schema.groups.length) {
      drawBars("自定义分组分布", [
        ...doc.schema.groups.map(g => [g.name, doc.nodes.filter(n => n.group === g.id).length, g.color]),
        ["未分组", doc.nodes.filter(n => !n.group).length, "#8fa8b0"]
      ]);
    }
    drawBars("关系类别分布", doc.schema.edgeTypes.map(t => [t.name, graphEdges.filter(e => e.kind === t.id).length, t.color]));
    drawBars("年龄段分布", [...DEFAULT_AGE_BANDS.map(([k, t, , c]) => [t, doc.nodes.filter(n => ageBand(n) === k).length, c]), ["年龄待补", doc.nodes.filter(n => ageBand(n) === "unknown").length, "#7ec2bd"]]);
  } else if (currentStatsTab === "inferred") {
    if (!inferred.length) { el("p", doc.schema.enableKinshipInference ? "当前没有待审核的推定关系！" : "当前项目未开启亲属自动推定（可在「🎨 自定义 → 项目设置」中开启）。", "muted", body); return; }
    const bar = el("div", "", "summary-actions", body); bar.style.marginBottom = "12px";
    const nonHome = inferred.filter(e => e.caption !== "同住家庭");
    if (nonHome.length) {
      btn(bar, `一键确认全部亲属推定 (${nonHome.length})`, () => {
        if (!confirm(`确认将这 ${nonHome.length} 条推定关系转为正式关系吗？`)) return;
        pushHistory(`批量确认 ${nonHome.length} 条推定`);
        for (const e of nonHome) {
          const ex = doc.edges.find(x => pairKey(x.a, x.b) === pairKey(e.a, e.b));
          const ln = ex || { a: e.a, b: e.b, facts: e.facts || [] };
          Object.assign(ln, { kind: e.kind, atA: e.atA || "", atB: e.atB || "", caption: eConfirmedLabel(e), manualCaption: false, categoryReviewed: true });
          if (!ex) doc.edges.push(ln);
        }
        refreshSegments(); renderStatsTab(); markDirtyAndSave(); wake();
      }, "primary");
    }
    for (const e of inferred) {
      const item = el("div", "", "review-item", body), info = el("div", "", "review-info", item);
      const na = person(e.a)?.name || "", nb = person(e.b)?.name || "";
      const hd = el("div", "", "", info); el("strong", `${na} ↔ ${nb}`, "", hd);
      el("span", " · " + edgeName(e), "", hd).style.color = edgeTypeOf(e.kind).color;
      el("small", e.reasons.join("；"), "muted", info);
      const ops = el("div", "", "review-ops", item);
      btn(ops, "确认", () => {
        pushHistory(`确认推定`);
        const ex = doc.edges.find(x => pairKey(x.a, x.b) === pairKey(e.a, e.b));
        const ln = ex || { a: e.a, b: e.b, facts: e.facts || [] };
        Object.assign(ln, { kind: e.kind, atA: e.atA || "", atB: e.atB || "", caption: eConfirmedLabel(e), manualCaption: false, categoryReviewed: true });
        if (!ex) doc.edges.push(ln);
        refreshSegments(); renderStatsTab(); markDirtyAndSave(); wake();
      }, "primary");
      btn(ops, "忽略", () => {
        pushHistory(`忽略推定`); (doc.dismissedFamily ??= []).push(legacyPairKey(e.a, e.b) + "|" + e.caption);
        refreshSegments(); renderStatsTab(); markDirtyAndSave(); wake();
      });
      btn(ops, "定位", () => { $("statsDlg").close(); showEdge(e); }, "ghost");
    }
  } else {
    const chips = el("div", "", "rel-chips", body); chips.style.maxHeight = "none";
    if (!isolated.length) el("p", "太棒了，所有人物都已建立关联！", "muted", body);
    for (const n of isolated) {
      btn(chips, labelOf(n), () => { $("statsDlg").close(); if (tableMode) { tablePerson = n.id; renderTable(); } else profile(n.id, true); }, "rel-chip");
    }
  }
}

/* ===================== 11. 搜索、表格视图（动态兼容自定义字段） ===================== */
function matchPersonQuery(n, q) {
  if (!q) return true;
  const c = doc.anonymous ? {} : (n.contacts || {});
  const customVals = Object.values(n.custom || {});
  const grp = n.group ? groupMap.get(n.group)?.name : "";
  return [n.name, n.code, grp, n.registration?.englishName, c.mobile, c.homePhone, c.address, n.memo, ...customVals]
    .filter(Boolean).join(" ").toLowerCase().includes(q);
}
function runSearch() {
  const box = $("matches"), q = $("search").value.trim().toLowerCase();
  box.replaceChildren(); box.hidden = !q || tableMode;
  if (!q || tableMode) return;
  const matches = doc.nodes.filter(n => visible(n.id) && matchPersonQuery(n, q)).slice(0, 15);
  for (const n of matches) {
    const b = btn(box, "", () => { box.hidden = true; profile(n.id, true); });
    el("span", n.name, "", b);
    const g = n.group ? groupMap.get(n.group)?.name : "";
    el("span", [g, n.code, memberAge(n) != null ? memberAge(n) + "岁" : ""].filter(Boolean).join(" · "), "match-sub", b);
  }
  if (!matches.length) el("small", "没有找到匹配人物", "muted", box).style.cssText = "display:block;padding:8px 10px";
}
$("search").oninput = () => { runSearch(); if (tableMode) renderTable(); };
$("search").onfocus = runSearch;
$("search").onkeydown = e => { if (e.key === "Enter") $("matches").querySelector("button")?.click(); if (e.key === "Escape") { $("matches").hidden = true; $("search").blur(); } };
document.addEventListener("click", e => { if (!e.target.closest(".search")) $("matches").hidden = true; });

let tableMode = false, tablePerson = null, expandedPerson = null, priorGraphPerson = null, sortCol = "编号", sortDir = 1;
const rosterOrder = new Intl.Collator("zh-Hans", { numeric: true, sensitivity: "base" });
const inlineDrafts = new Map();

function allTableColumns() {
  const customCols = (doc?.schema?.customFields || []).map(f => f.label);
  const base = ["编号", "姓名", "分组", "年龄", "关系数", ...customCols];
  if (!doc?.anonymous) base.push("电话号码", "居住地址", "电邮");
  base.push("婚姻", "在世情况", "活跃状态");
  if (doc?.schema?.showChurchReg && !doc?.anonymous) base.push("洗礼情况", "所属教会");
  base.push("备注");
  return [...new Set(base)];
}
function defaultTableColumns() {
  const customCols = (doc?.schema?.customFields || []).slice(0, 3).map(f => f.label);
  const cols = ["编号", "姓名", ...(doc.schema.groups.length ? ["分组"] : []), "年龄", "关系数", ...customCols];
  if (!doc.anonymous) cols.push("电话号码", "居住地址");
  if (doc.schema.showChurchReg && !doc.anonymous) cols.push("洗礼情况");
  return [...new Set(cols)];
}
function visibleColumns() {
  const avail = allTableColumns();
  const chosenCols = avail.filter(k => doc.tableColumns?.includes(k));
  return chosenCols.length ? chosenCols : defaultTableColumns();
}
function drawColumnPicker() {
  const box = $("columnChoices"), chosenCols = visibleColumns();
  box.replaceChildren();
  for (const title of allTableColumns()) {
    const lbl = el("label", "", "", box), inp = el("input", "", "", lbl);
    inp.type = "checkbox"; inp.checked = chosenCols.includes(title);
    inp.disabled = inp.checked && chosenCols.length === 1;
    lbl.append(" " + title);
    inp.onchange = () => {
      const sel = new Set(visibleColumns());
      if (inp.checked) sel.add(title); else sel.delete(title);
      doc.tableColumns = [...sel]; drawColumnPicker(); renderTable(); markDirtyAndSave();
    };
  }
}
$("resetColumns").onclick = () => { delete doc.tableColumns; drawColumnPicker(); renderTable(); markDirtyAndSave(); };

function getColumnValue(n, col) {
  const cf = doc.schema.customFields.find(f => f.label === col);
  if (cf) return n.custom?.[cf.id] || "";
  switch (col) {
    case "编号": return n.code || "";
    case "姓名": return n.name || "";
    case "分组": return n.group ? (groupMap.get(n.group)?.name || "") : "";
    case "年龄": return memberAge(n) ?? "";
    case "关系数": return degreeMap.get(n.id) || 0;
    case "婚姻": return n.marriage || "";
    case "在世情况": return lifeStatus(n) || "";
    case "活跃状态": return n.activity || "";
    case "电话号码": return CONTACT_FIELDS.slice(0, 3).filter(([k]) => n.contacts?.[k]).map(([k, l]) => l + " " + n.contacts[k]).join("\n");
    case "居住地址": return n.contacts?.address || "";
    case "电邮": return n.contacts?.email || "";
    case "洗礼情况": { const s = baptismStatus(n); return s === "已受洗" ? s + "\n" + (n.registration?.baptismDate || "日期待补") : s; }
    case "所属教会": return n.registration?.church || "";
    case "备注": return n.memo || "";
    default: return "";
  }
}

function rosterMembers(all = false) {
  const q = $("search").value.trim().toLowerCase();
  const list = doc.nodes.filter(n => all || (visible(n.id) && matchPersonQuery(n, q)));
  return list.sort((a, b) => {
    let va = getColumnValue(a, sortCol), vb = getColumnValue(b, sortCol);
    if (va === "") va = sortCol === "年龄" ? -1 : "\uffff";
    if (vb === "") vb = sortCol === "年龄" ? -1 : "\uffff";
    const cmp = (typeof va === "number" && typeof vb === "number") ? (va - vb) : rosterOrder.compare(String(va), String(vb));
    return (cmp * sortDir) || rosterOrder.compare(a.name, b.name);
  });
}

function renderTable() {
  if (!doc) return;
  const shown = visibleColumns(), columns = [...shown, "操作"];
  const scroller = $("tableScroll"), top = scroller.scrollTop, left = scroller.scrollLeft;
  const table = scroller.querySelector("table");
  table.style.minWidth = Math.min(2000, columns.length * 112) + "px";
  table.style.setProperty("--name-left", shown.includes("编号") ? "68px" : "0px");
  const pin = t => t === "编号" ? "pin-code" : t === "姓名" ? "pin-name" : "";

  const header = el("tr");
  for (const c of columns) {
    const th = el("th", c, pin(c), header);
    if (c !== "操作" && c !== "电话号码" && c !== "居住地址") {
      th.classList.add("sortable");
      if (sortCol === c) el("span", sortDir > 0 ? "▲" : "▼", "sort-arrow", th);
      th.onclick = () => { if (sortCol === c) sortDir *= -1; else { sortCol = c; sortDir = 1; } renderTable(); };
    }
  }
  $("tableHead").replaceChildren(header);
  const members = rosterMembers();
  $("rosterCount").textContent = `名录 · ${members.length} 人`;
  const rows = document.createDocumentFragment();

  for (const n of members) {
    const row = el("tr", "", "", rows); row.dataset.id = n.id;
    if (n.id === tablePerson) row.classList.add("current");
    const cell = (t, cls = "") => el("td", "", [cls, pin(t)].filter(Boolean).join(" "), row);

    for (const col of shown) {
      const td = cell(col, col === "电话号码" ? "phones" : col === "居住地址" ? "addr" : "");
      const val = getColumnValue(n, col);
      const cf = doc.schema.customFields.find(f => f.label === col);
      if (col === "关系数") { el("span", String(val), "num muted", td); continue; }
      if (col === "分组") {
        const sel = el("select", "", "cell-choice", td);
        el("option", "未分组", "", sel).value = "";
        for (const g of doc.schema.groups) el("option", g.name, "", sel).value = g.id;
        sel.value = n.group || "";
        sel.onchange = () => { pushHistory("更改分组"); n.group = sel.value; refreshSegments(); markDirtyAndSave(); wake(); };
        continue;
      }
      if (["婚姻", "在世情况", "活跃状态"].includes(col)) {
        const key = col === "婚姻" ? "marriage" : col === "在世情况" ? "life" : "activity";
        const sel = el("select", "", "cell-choice", td);
        for (const v of ["", ...RECORD_FIELDS[key]]) el("option", v || "待补", "", sel).value = v;
        sel.value = key === "life" ? lifeStatus(n) : (n[key] || "");
        sel.onchange = () => { pushHistory("修改状态"); n[key] = sel.value; refreshSegments(); syncFilter(); markDirtyAndSave(); };
        continue;
      }
      // 点击行内快捷编辑或自定义字段快速编辑
      const trigger = btn(td, String(val || "待补"), () => {
        if (cf) {
          const nextVal = prompt(`编辑「${n.name}」的「${cf.label}」：`, n.custom?.[cf.id] || "");
          if (nextVal == null) return;
          pushHistory(`编辑 ${n.name}`);
          (n.custom ??= {})[cf.id] = nextVal.trim();
          renderTable(); markDirtyAndSave();
        } else if (["姓名", "编号", "年龄", "居住地址", "电邮", "备注"].includes(col)) {
          const nextVal = prompt(`编辑「${n.name}」的「${col}」：`, String(val || ""));
          if (nextVal == null) return;
          const v = nextVal.trim();
          if (col === "姓名" && !v) { notify("姓名不能为空"); return; }
          pushHistory(`编辑 ${n.name}`);
          if (col === "姓名") n.name = v;
          else if (col === "编号") n.code = v;
          else if (col === "年龄") n.age = v === "" ? null : Number(v);
          else if (col === "居住地址") (n.contacts ??= {}).address = v;
          else if (col === "电邮") (n.contacts ??= {}).email = v;
          else if (col === "备注") n.memo = v;
          refreshSegments(); syncFilter(); renderTable(); markDirtyAndSave();
        } else {
          personDialog(n.id);
        }
      }, "cell-value");
      if (!val) trigger.classList.add("muted");
    }

    const ops = cell("操作", "row-tools");
    btn(ops, "档案", () => fullProfile(n.id));
    btn(ops, expandedPerson === n.id ? "收起" : `关系(${degreeMap.get(n.id) || 0})`, () => { expandedPerson = expandedPerson === n.id ? null : n.id; renderTable(); });
    btn(ops, "星图", () => setMode(false, n.id));

    if (expandedPerson === n.id) {
      const detail = el("tr", "", "expanded", rows), box = el("td", "", "", detail); box.colSpan = columns.length;
      const chips = el("div", "", "rel-chips", box);
      for (const e of neighbors(n.id)) {
        const peer = person(other(e, n.id)); if (!peer) continue;
        const c = btn(chips, "", () => fullProfile(peer.id), "rel-chip");
        el("span", "", "chip-dot", c).style.background = edgeTypeOf(e.kind).color;
        el("span", peer.name, "", c); el("small", (e.inferred ? "推定·" : "") + ((n.id === e.a ? e.atA : e.atB) || edgeName(e)), "", c);
      }
      btn(chips, "＋ 添加关系", () => relationDialog(n.id), "primary");
    }
  }
  if (!members.length) el("td", "没有符合条件的人物。", "muted", el("tr", "", "", rows)).colSpan = columns.length;
  $("tableBody").replaceChildren(rows); scroller.scrollTop = top; scroller.scrollLeft = left;
}

// 视图切换与全屏
let displaySnapshot = null;
function enterDisplay(isTable) {
  if (displaySnapshot || isTable !== tableMode) return;
  displaySnapshot = { table: isTable, scale, ox, oy, w, h, selected, chosen };
  if (!isTable) hideCard();
  document.body.classList.add("atlas-focus"); $("exitDisplay").hidden = false; size(); if (!isTable) fit(true);
}
function exitDisplay() {
  if (!displaySnapshot) return;
  const saved = displaySnapshot; displaySnapshot = null;
  document.body.classList.remove("atlas-focus"); $("exitDisplay").hidden = true; size();
  if (!saved.table) animateCamera(saved.scale, saved.ox + (w - saved.w) / 2, saved.oy + (h - saved.h) / 2, 220);
}
$("fullGraph").onclick = () => enterDisplay(false);
$("fullTable").onclick = () => enterDisplay(true);
$("exitDisplay").onclick = exitDisplay;

function setMode(useTable, target = null) {
  if (displaySnapshot && useTable !== tableMode) exitDisplay();
  const prev = selected; tableMode = useTable;
  $("roster").hidden = !useTable;
  $("mapView").setAttribute("aria-pressed", String(!useTable));
  $("tableView").setAttribute("aria-pressed", String(useTable));
  $("panel").hidden = useTable; $("toolsBar").hidden = useTable; $("minimapBox").hidden = useTable || minimapHidden;
  canvas.style.visibility = useTable ? "hidden" : "visible"; $("matches").hidden = true;
  if (useTable) {
    priorGraphPerson = prev; $("tableFilters").append($("filters"));
    tablePerson = target || prev || tablePerson; hideCard(); renderTable();
  } else {
    $("edgeOptions").after($("filters"));
    if (target && visible(target)) profile(target, true);
    else if (priorGraphPerson && visible(priorGraphPerson)) profile(priorGraphPerson);
    lastTick = 0; wake();
  }
}
$("mapView").onclick = () => setMode(false, tableMode && tablePerson !== priorGraphPerson ? tablePerson : null);
$("tableView").onclick = () => setMode(true);

/* ===================== 12. 批量导入（人物 CSV + 关系 CSV） ===================== */
let currentImportTab = "people", parsedPeopleCsv = [], parsedEdgesCsv = [];

function switchImportTab(tab) {
  currentImportTab = tab;
  for (const b of $("importTabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.itab === tab));
  $("impPeoplePane").hidden = tab !== "people";
  $("impEdgesPane").hidden = tab !== "edges";
  $("csvDoImport").disabled = tab === "people" ? !parsedPeopleCsv.length : !parsedEdgesCsv.length;
}
$("importTabs").onclick = e => { const b = e.target.closest("button[data-itab]"); if (b) switchImportTab(b.dataset.itab); };
$("menuBatchImport").onclick = () => {
  closeFileMenu();
  parsedPeopleCsv = []; parsedEdgesCsv = [];
  $("csvPeopleFile").value = ""; $("csvEdgesFile").value = "";
  $("csvPeoplePreview").hidden = true; $("csvEdgesPreview").hidden = true;
  switchImportTab("people");
  $("importDlg").showModal();
};

const BASE_CSV_MAP = {
  "姓名": "name", "名字": "name", "编号": "code", "分组": "group", "所属分组": "group",
  "年龄": "age", "婚姻": "marriage", "在世情况": "life", "活跃状态": "activity", "会友状况": "activity",
  "手机": "mobile", "住家电话": "homePhone", "其他电话": "extraPhone", "电邮": "email", "地址": "address", "居住地址": "address",
  "备注": "memo"
};

$("csvPeopleFile").onchange = async () => {
  const f = $("csvPeopleFile").files[0]; if (!f) return;
  const rows = parseCsv(await f.text());
  const box = $("csvPeoplePreview"); box.hidden = false;
  if (rows.length < 2) { box.textContent = "CSV 内容为空或缺少数据行。"; parsedPeopleCsv = []; $("csvDoImport").disabled = true; return; }
  const cfByLabel = new Map(doc.schema.customFields.map(cf => [cf.label, cf.id]));
  const headers = rows[0].map(h => BASE_CSV_MAP[h] ? { base: BASE_CSV_MAP[h] } : cfByLabel.has(h) ? { cf: cfByLabel.get(h) } : null);
  if (!headers.some(h => h?.base === "name")) { box.textContent = "第一行表头未找到「姓名」列。"; parsedPeopleCsv = []; $("csvDoImport").disabled = true; return; }
  parsedPeopleCsv = rows.slice(1).map(r => {
    const rec = { custom: {} };
    headers.forEach((h, i) => {
      if (!h || !r[i]) return;
      if (h.base) rec[h.base] = r[i]; else rec.custom[h.cf] = r[i];
    });
    return rec;
  }).filter(r => r.name);
  box.textContent = `✅ 已识别 ${parsedPeopleCsv.length} 位人物记录，匹配列：${rows[0].filter((_, i) => headers[i]).join("、")}`;
  $("csvDoImport").disabled = !parsedPeopleCsv.length;
};

$("csvEdgesFile").onchange = async () => {
  const f = $("csvEdgesFile").files[0]; if (!f) return;
  const rows = parseCsv(await f.text());
  const box = $("csvEdgesPreview"); box.hidden = false;
  if (rows.length < 2) { box.textContent = "关系 CSV 为空或缺少数据行。"; parsedEdgesCsv = []; $("csvDoImport").disabled = true; return; }
  const h = rows[0];
  const iA = h.findIndex(x => /人物A|起点|甲方|来源/.test(x));
  const iB = h.findIndex(x => /人物B|终点|乙方|目标/.test(x));
  if (iA < 0 || iB < 0) { box.textContent = "表头需包含「人物A」和「人物B」两列。"; parsedEdgesCsv = []; $("csvDoImport").disabled = true; return; }
  const iAtA = h.findIndex(x => /A称B|称谓A|正向/.test(x));
  const iAtB = h.findIndex(x => /B称A|称谓B|反向/.test(x));
  const iKind = h.findIndex(x => /关系类别|类别|类型/.test(x));
  const iCap = h.findIndex(x => /线上标签|标签|关系名/.test(x));
  parsedEdgesCsv = rows.slice(1).map(r => ({
    a: r[iA], b: r[iB], atA: iAtA >= 0 ? (r[iAtA] || "") : "", atB: iAtB >= 0 ? (r[iAtB] || "") : "",
    kindName: iKind >= 0 ? (r[iKind] || "") : "", caption: iCap >= 0 ? (r[iCap] || "") : ""
  })).filter(r => r.a && r.b && r.a !== r.b);
  box.textContent = `✅ 已解析 ${parsedEdgesCsv.length} 条关系连线记录，点击「确认导入」即可批量建图！`;
  $("csvDoImport").disabled = !parsedEdgesCsv.length;
};

$("csvDownloadSample").onclick = async () => {
  if (currentImportTab === "people") {
    const customCols = doc.schema.customFields.map(f => f.label);
    const cols = ["编号", "姓名", "分组", "年龄", "手机", "地址", ...customCols, "备注"];
    const sampleRow = ["P001", "示例人物A", doc.schema.groups[0]?.name || "", "32", "13800138000", "示例地址", ...customCols.map(() => "示例值"), "备注内容"];
    await api.saveTextFile("人物批量导入范例.csv", [{ name: "CSV 表格", extensions: ["csv"] }], "\uFEFF" + cols.join(",") + "\n" + sampleRow.join(",") + "\n");
  } else {
    const sample = `\uFEFF人物A,人物B,A称B,B称A,关系类别,线上标签\n示例人物A,示例人物B,朋友,朋友,${doc.schema.edgeTypes[0]?.name || "朋友"},挚友\n`;
    await api.saveTextFile("关系批量导入范例.csv", [{ name: "CSV 表格", extensions: ["csv"] }], sample);
  }
  notify("已导出 CSV 范例模板");
};

$("csvDoImport").onclick = () => {
  if (currentImportTab === "people") {
    const skipDup = $("csvSkipDup").checked;
    const names = new Set(doc.nodes.map(n => n.name)), codes = new Set(doc.nodes.map(n => n.code).filter(Boolean));
    const grpByName = new Map(doc.schema.groups.map(g => [g.name, g.id]));
    let added = 0, skipped = 0;
    pushHistory("CSV 批量导入人物");
    for (const r of parsedPeopleCsv) {
      if (skipDup && (names.has(r.name) || (r.code && codes.has(r.code)))) { skipped++; continue; }
      const n = {
        id: uid(), name: r.name, code: r.code || "", group: grpByName.get(r.group) || "",
        age: r.age && /^\d+$/.test(r.age) ? Number(r.age) : null,
        marriage: r.marriage || "", life: r.life || "在世", activity: r.activity || "", memo: r.memo || "",
        custom: r.custom || {},
        contacts: { mobile: r.mobile || "", homePhone: r.homePhone || "", extraPhone: r.extraPhone || "", email: r.email || "", address: r.address || "" }
      };
      doc.nodes.push(n); names.add(n.name); if (n.code) codes.add(n.code);
      points.set(n.id, { id: n.id, x: (Math.random() - 0.5) * 260, y: (Math.random() - 0.5) * 260, vx: 0, vy: 0 });
      added++;
    }
    rebuildIndexes(); refreshSegments(); syncFilter(); markDirtyAndSave(); wake(85);
    $("importDlg").close();
    notify(`成功导入 ${added} 位人物` + (skipped ? `（跳过重复 ${skipped} 位）` : ""), "撤销", doUndo);
  } else {
    const autoCreate = $("csvAutoCreateNode").checked;
    const findNode = key => doc.nodes.find(n => n.name === key || (n.code && n.code === key));
    let addedEdges = 0, addedNodes = 0;
    pushHistory("CSV 批量导入关系");
    for (const r of parsedEdgesCsv) {
      let na = findNode(r.a), nb = findNode(r.b);
      if (!na && autoCreate) {
        na = { id: uid(), name: r.a, code: "" }; doc.nodes.push(na); addedNodes++;
        points.set(na.id, { id: na.id, x: (Math.random() - 0.5) * 260, y: (Math.random() - 0.5) * 260, vx: 0, vy: 0 });
      }
      if (!nb && autoCreate) {
        nb = { id: uid(), name: r.b, code: "" }; doc.nodes.push(nb); addedNodes++;
        points.set(nb.id, { id: nb.id, x: (Math.random() - 0.5) * 260, y: (Math.random() - 0.5) * 260, vx: 0, vy: 0 });
      }
      if (!na || !nb || na.id === nb.id) continue;
      let kindId = doc.schema.edgeTypes.find(t => t.name === r.kindName || t.id === r.kindName)?.id;
      if (!kindId && r.kindName) {
        // 遇到新关系类别名自动创建！
        kindId = "rel_" + uid().slice(0, 6);
        doc.schema.edgeTypes.push({ id: kindId, name: r.kindName, color: PALETTE_SWATCHES[doc.schema.edgeTypes.length % PALETTE_SWATCHES.length], style: "solid", arrow: false });
      }
      kindId = kindId || doc.schema.edgeTypes[0]?.id || "other";
      const ex = doc.edges.find(e => pairKey(e.a, e.b) === pairKey(na.id, nb.id));
      const ln = ex || { a: na.id, b: nb.id, facts: [] };
      ln.kind = kindId; ln.atA = r.atA; ln.atB = r.atB; ln.caption = r.caption || r.atA || r.kindName; ln.manualCaption = !!ln.caption;
      if (!ex) { doc.edges.push(ln); addedEdges++; }
    }
    rebuildIndexes(); refreshSchemaUI(); refreshSegments(); syncFilter(); markDirtyAndSave(); wake(100);
    $("importDlg").close();
    notify(`导入完成：新增 ${addedEdges} 条关系` + (addedNodes ? `，自动新增 ${addedNodes} 位人物` : ""), "撤销", doUndo);
  }
};

/* ===================== 13. Excel / Word / PDF / PNG / HTML 导出 ===================== */
let officeFormat = "xlsx";
function updateOfficeCount() {
  const cnt = rosterMembers($("officeScope").value === "all").length, cols = visibleColumns();
  $("officeCount").textContent = `${cnt} 人 · ${cols.length} 列 · ${cols.join("、")}`;
  $("officeDownload").disabled = !cnt;
}
function startOfficeExport(fmt) {
  officeFormat = fmt;
  $("officeHeading").textContent = fmt === "xlsx" ? "导出 Excel (.xlsx)" : fmt === "docx" ? "导出 Word (.docx)" : "导出 PDF 文档";
  $("officeTitle").value = doc.title + " 名录";
  $("officeScope").value = "filtered";
  updateOfficeCount();
  $("officeDlg").showModal();
}
$("rosterExcel").onclick = () => startOfficeExport("xlsx");
$("rosterWord").onclick = () => startOfficeExport("docx");
$("rosterPdf").onclick = () => startOfficeExport("pdf");
$("officeScope").onchange = updateOfficeCount;

$("officeDownload").onclick = async () => {
  const cols = visibleColumns(), members = rosterMembers($("officeScope").value === "all");
  if (!members.length) return;
  const title = cleanXmlText($("officeTitle").value.trim()) || "人物名录";
  const widths = cols.map(k => ({ "编号": 10, "姓名": 16, "分组": 14, "年龄": 8, "关系数": 9, "电话号码": 26, "居住地址": 42, "备注": 42 }[k] || 18));
  const rows = members.map(n => cols.map(k => cleanXmlText(getColumnValue(n, k) || "—")));
  const data = { columns: cols, rows, widths, title, date: new Date().toLocaleDateString("zh-Hans"), landscape: widths.reduce((a, b) => a + b, 0) > 100 };

  $("officeDlg").close();
  try {
    let savedPath = null;
    if (officeFormat === "xlsx") {
      savedPath = await api.saveBinaryFile(safeFilename(title) + ".xlsx", [{ name: "Excel 工作簿 (*.xlsx)", extensions: ["xlsx"] }], buildXlsxBase64(data));
    } else if (officeFormat === "docx") {
      savedPath = await api.saveBinaryFile(safeFilename(title) + ".docx", [{ name: "Word 文档 (*.docx)", extensions: ["docx"] }], buildDocxBase64(data));
    } else {
      savedPath = await api.printHtmlToPdf(buildPdfHtml(data), title, data.landscape);
    }
    if (savedPath) notify("导出成功：" + savedPath);
  } catch (err) {
    notify("导出失败：" + (err.message || err));
  }
};

$("menuExportPng").onclick = async () => {
  closeFileMenu();
  if (tableMode) { notify("请先切换到「星图」视图再导出图片。"); return; }
  const out = document.createElement("canvas"), ratio = 2;
  out.width = Math.round(w * ratio); out.height = Math.round(h * ratio);
  const c = out.getContext("2d"); c.scale(ratio, ratio);
  c.fillStyle = getThemeCanvasColors().bg; c.fillRect(0, 0, w, h);
  paint(c, w, h);
  c.font = `600 15px ${getComputedStyle(document.documentElement).getPropertyValue("--font-display")}`;
  c.fillStyle = getThemeCanvasColors().ink; c.globalAlpha = 0.72;
  c.fillText(`${doc.title} · ${doc.nodes.length}人 · 关系星图 Atlas`, 18, h - 18);
  const b64 = out.toDataURL("image/png").split(",")[1];
  const fp = await api.saveBinaryFile(safeFilename(doc.title) + "-星图.png", [{ name: "PNG 图片", extensions: ["png"] }], b64);
  if (fp) notify("星图图片已保存：" + fp);
};

async function exportHtmlShare(anonymous) {
  closeFileMenu();
  savePositions();
  let payload = copy(doc);
  if (anonymous) {
    const list = doc.nodes.slice();
    const ids = new Map(list.map((n, i) => [n.id, "m" + String(i + 1).padStart(3, "0")]));
    payload = {
      ...payload, key: uid(), anonymous: true, title: doc.title + "（匿名分享版）",
      nodes: list.map(n => ({ id: ids.get(n.id), name: "成员 " + ids.get(n.id).slice(1), group: n.group })),
      edges: doc.edges.map(e => ({ a: ids.get(e.a), b: ids.get(e.b), kind: e.kind, caption: e.caption })),
      layout: Object.fromEntries(list.map(n => [ids.get(n.id), doc.layout?.[n.id]]).filter(([, v]) => v))
    };
  }
  const html = buildStandaloneViewerHtml(payload);
  const fp = await api.saveTextFile(safeFilename(doc.title) + (anonymous ? "-匿名分享.html" : "-网页浏览版.html"), [{ name: "HTML 文件", extensions: ["html"] }], html);
  if (fp) notify("单文件 HTML 已导出，可发给手机或电脑直接打开查看！");
}
$("menuExportHtml").onclick = () => exportHtmlShare(false);
$("menuExportAnon").onclick = () => exportHtmlShare(true);

/* ===================== 14. 菜单、快捷键与启动 ===================== */
function closeFileMenu() { $("fileMenu").hidden = true; $("fileMenuBtn").setAttribute("aria-expanded", "false"); }
$("fileMenuBtn").onclick = e => { e.stopPropagation(); const open = $("fileMenu").hidden; $("fileMenu").hidden = !open; $("fileMenuBtn").setAttribute("aria-expanded", String(open)); };
document.addEventListener("click", e => { if (!e.target.closest(".menu-wrap")) closeFileMenu(); });

$("welcomeOpenFile").onclick = async () => { const fp = await api.chooseOpenProject(); if (fp) await tryOpenProjectPath(fp); };
$("welcomeImportHtml").onclick = () => handleImportLegacyHtml(null);
$("goHomeBtn").onclick = $("menuHome").onclick = () => { closeFileMenu(); showWelcomeView(); };
$("menuOpen").onclick = async () => { closeFileMenu(); const fp = await api.chooseOpenProject(); if (fp) await tryOpenProjectPath(fp); };
$("menuSaveAs").onclick = () => { closeFileMenu(); persistProject(true, true); };
$("menuImportHtml").onclick = () => { closeFileMenu(); handleImportLegacyHtml(null); };
$("saveBtn").onclick = () => persistProject(!currentFilePath, true);
$("undoBtn").onclick = doUndo;
$("redoBtn").onclick = doRedo;
for (const b of document.querySelectorAll("[data-dismiss]")) b.onclick = () => b.closest("dialog").close();

document.addEventListener("keydown", e => {
  if (!$("welcomeView").hidden) return;
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  const modalOpen = !!document.querySelector("dialog[open]");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); persistProject(!currentFilePath, true); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("search").focus(); $("search").select(); return; }
  if ((e.ctrlKey || e.metaKey) && !inInput && !modalOpen && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
  if ((e.ctrlKey || e.metaKey) && !inInput && !modalOpen && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); return; }
  if (e.key === "Escape" && !e.isComposing && !modalOpen) {
    if (!$("fileMenu").hidden) { closeFileMenu(); return; }
    if (pathPickOrigin || activePathNodes.size) { clearPathState(); wake(); return; }
    if (displaySnapshot) { e.preventDefault(); exitDisplay(); return; }
    if (!$("card").hidden) { hideCard(); return; }
  }
  if (inInput || modalOpen) return;
  if (e.key === "/") { e.preventDefault(); $("search").focus(); $("search").select(); }
  else if (!tableMode && (e.key === "+" || e.key === "=")) zoom(scale * 1.25);
  else if (!tableMode && e.key === "-") zoom(scale / 1.25);
  else if (!tableMode && e.key === "0") { hideCard(); fit(true); }
  else if (!tableMode && e.key === " ") { e.preventDefault(); $("pauseWave").click(); }
});

async function boot() {
  initStaticFilterOptions();
  appInfo = await api.getAppInfo();
  appConfig = await api.getConfig();
  renderAppearance(DEFAULT_LOOK);
  new ResizeObserver(size).observe($("space"));
  window.addEventListener("resize", size);
  await showWelcomeView();
  if (appConfig.autoCheckUpdate && appConfig.updateUrl) runCheckUpdate(true);
}
boot();
})();
