(() => {
"use strict";

/* ===================== 普适版模板、自定义 Schema 与旧版兼容迁移 ===================== */

const DEFAULT_AGE_BANDS = [
  ["child",  "0–14 岁",       14,       "#8cd9e8"],
  ["youth",  "青年 · 15–24",  24,       "#ebc169"],
  ["adult",  "25–40 岁",      40,       "#a3d985"],
  ["middle", "41–60 岁",      60,       "#ef9d89"],
  ["senior", "61–75 岁",      75,       "#bfa7ec"],
  ["elder",  "76 岁及以上",   Infinity, "#7ea7f2"]
];

const DEFAULT_AGE_PALETTE = [
  ...DEFAULT_AGE_BANDS.map(([k, t, , c]) => [k, t, c]),
  ["unknown", "年龄待补", "#7ec2bd"],
  ["deceased", "已故", "#8e99a0"]
];

const DEFAULT_EDGE_TYPES_CHURCH = [
  { id: "direct",  name: "直系亲属", color: "#6de0ad", style: "solid",  arrow: true },
  { id: "sibling", name: "兄弟姐妹", color: "#53d3e0", style: "solid",  arrow: true },
  { id: "grand",   name: "祖孙",     color: "#bddb74", style: "solid",  arrow: true },
  { id: "spouse",  name: "配偶",     color: "#f4b36c", style: "solid",  arrow: false },
  { id: "kin",     name: "其他亲属", color: "#7cb7f4", style: "solid",  arrow: true },
  { id: "church",  name: "教会关系", color: "#c6a3f0", style: "solid",  arrow: false },
  { id: "other",   name: "其他关系", color: "#95b2e0", style: "solid",  arrow: false },
  { id: "clue",    name: "登记线索", color: "#8fa8b0", style: "dotted", arrow: false }
];

const DEFAULT_EDGE_TYPES_GENERAL = [
  { id: "friend",   name: "朋友 / 挚友", color: "#6de0ad", style: "solid",  arrow: false },
  { id: "colleague",name: "同事 / 搭档", color: "#53d3e0", style: "solid",  arrow: false },
  { id: "classmate",name: "同学 / 校友", color: "#bddb74", style: "solid",  arrow: false },
  { id: "family",   name: "家人 / 亲属", color: "#f4b36c", style: "solid",  arrow: true },
  { id: "mentor",   name: "师徒 / 指导", color: "#c6a3f0", style: "solid",  arrow: true },
  { id: "partner",  name: "合作 / 客户", color: "#ef9d89", style: "dashed", arrow: false },
  { id: "other",    name: "其他关系",    color: "#95b2e0", style: "solid",  arrow: false }
];

const DEFAULT_EDGE_TYPES_FAMILY = [
  { id: "direct",  name: "直系亲子", color: "#6de0ad", style: "solid", arrow: true },
  { id: "spouse",  name: "夫妻配偶", color: "#f4b36c", style: "solid", arrow: false },
  { id: "sibling", name: "兄弟姐妹", color: "#53d3e0", style: "solid", arrow: true },
  { id: "grand",   name: "祖孙隔代", color: "#bddb74", style: "solid", arrow: true },
  { id: "kin",     name: "旁系姻亲", color: "#7cb7f4", style: "solid", arrow: true },
  { id: "other",   name: "其他往来", color: "#95b2e0", style: "dashed", arrow: false }
];

const PRESET_TEMPLATES = [
  {
    id: "general",
    icon: "🌐",
    name: "通用人脉 / 社团版",
    subtitle: "人脉与组织关系图",
    desc: "适合社团、团队、校友会、项目人脉或小说人物谱，支持自由分组与自定义字段。",
    schema: {
      preset: "general",
      colorBy: "group",
      enableKinshipInference: false,
      showChurchReg: false,
      edgeTypes: DEFAULT_EDGE_TYPES_GENERAL,
      groups: [
        { id: "core",   name: "核心成员", color: "#7ce0c3" },
        { id: "team",   name: "协作伙伴", color: "#7cb7f4" },
        { id: "mentor", name: "导师顾问", color: "#f4b36c" },
        { id: "friend", name: "外部好友", color: "#c6a3f0" }
      ],
      customFields: [
        { id: "org",    label: "单位 / 组织", type: "text" },
        { id: "role",   label: "职位 / 角色", type: "text" },
        { id: "wechat", label: "微信 / 社交账号", type: "text" },
        { id: "tags",   label: "特长 / 标签", type: "text" }
      ]
    }
  },
  {
    id: "family",
    icon: "🌳",
    name: "家族家谱版",
    subtitle: "家族亲属关系图",
    desc: "开启中文亲属自动推定（自动推导父母、手足、祖孙、姑舅堂表、亲家等）。",
    schema: {
      preset: "family",
      colorBy: "age",
      enableKinshipInference: true,
      showChurchReg: false,
      edgeTypes: DEFAULT_EDGE_TYPES_FAMILY,
      groups: [
        { id: "paternal", name: "父系家族", color: "#7cb7f4" },
        { id: "maternal", name: "母系家族", color: "#ef9d89" },
        { id: "inlaw",    name: "姻亲家族", color: "#f4b36c" }
      ],
      customFields: [
        { id: "generation", label: "辈分 / 字辈", type: "text" },
        { id: "hometown",   label: "祖籍 / 现居地", type: "text" }
      ]
    }
  },
  {
    id: "church",
    icon: "🕊️",
    name: "教会会友版",
    subtitle: "会友通讯与关系图",
    desc: "内置完整受洗、坚信礼、过会礼登记及亲属自动推定，兼容旧版会友 HTML。",
    schema: {
      preset: "church",
      colorBy: "age",
      enableKinshipInference: true,
      showChurchReg: true,
      edgeTypes: DEFAULT_EDGE_TYPES_CHURCH,
      groups: [
        { id: "adult",  name: "成人团契", color: "#a3d985" },
        { id: "youth",  name: "青年团契", color: "#ebc169" },
        { id: "senior", name: "乐龄团契", color: "#bfa7ec" },
        { id: "choir",  name: "诗班 / 同工", color: "#7ce0c3" }
      ],
      customFields: [
        { id: "cellGroup", label: "所属小组", type: "text" },
        { id: "ministry",  label: "服事岗位", type: "text" }
      ]
    }
  },
  {
    id: "blank",
    icon: "✨",
    name: "极简空白版",
    subtitle: "自定义关系图",
    desc: "最精简起点，无任何多余预设，适合自由定义每一类关系、颜色与字段。",
    schema: {
      preset: "blank",
      colorBy: "group",
      enableKinshipInference: false,
      showChurchReg: false,
      edgeTypes: [
        { id: "rel1", name: "强关联", color: "#7ce0c3", style: "solid",  arrow: false },
        { id: "rel2", name: "普通关联", color: "#7cb7f4", style: "solid", arrow: false },
        { id: "rel3", name: "弱关联 / 线索", color: "#f4b36c", style: "dashed", arrow: false }
      ],
      groups: [
        { id: "g1", name: "分组 A", color: "#7ce0c3" },
        { id: "g2", name: "分组 B", color: "#f4b36c" }
      ],
      customFields: []
    }
  }
];

function createProjectFromPreset(presetId, title) {
  const tpl = PRESET_TEMPLATES.find(p => p.id === presetId) || PRESET_TEMPLATES[0];
  const uid = () => crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
  return {
    key: uid(),
    title: title || tpl.name,
    subtitle: tpl.subtitle,
    anonymous: false,
    rep: 80,
    pull: 43,
    wave: 38,
    wavePaused: false,
    showAura: true,
    appearance: { theme: "night", pattern: "stars", font: "mixed", labelSize: 13, tableFontSize: 14 },
    schema: JSON.parse(JSON.stringify(tpl.schema)),
    nodes: [],
    edges: [],
    layout: {},
    pinned: [],
    edgeDisplay: { enabled: true, hiddenKinds: [] }
  };
}

// 兼容升级旧版 HTML 数据，确保无缝拥有新版自定义 Schema
function normalizeDoc(raw) {
  const doc = JSON.parse(JSON.stringify(raw || {}));
  doc.key = doc.key || (crypto.randomUUID?.() || Date.now().toString(36));
  doc.title = doc.title || "人物关系星图";
  doc.subtitle = doc.subtitle || "";
  doc.nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  doc.edges = Array.isArray(doc.edges) ? doc.edges : [];
  doc.layout = doc.layout && typeof doc.layout === "object" ? doc.layout : {};
  doc.pinned = Array.isArray(doc.pinned) ? doc.pinned : [];
  doc.rep = Number.isFinite(doc.rep) ? doc.rep : 80;
  doc.pull = Number.isFinite(doc.pull) ? doc.pull : 43;
  doc.wave = Number.isFinite(doc.wave) ? doc.wave : 38;
  doc.showAura = doc.showAura !== false;
  doc.edgeDisplay = doc.edgeDisplay || { enabled: true, hiddenKinds: [] };

  if (!doc.schema) {
    // 检测是否为教会旧版数据
    const isChurch = /会友|教会|堂|信义|浸信|卫理/.test(doc.title + doc.subtitle) ||
      doc.nodes.some(n => n.registration?.baptismDate || n.registration?.church || n.registration?.confirmationDate);
    const tpl = PRESET_TEMPLATES.find(p => p.id === (isChurch ? "church" : "family"));
    doc.schema = JSON.parse(JSON.stringify(tpl.schema));
  }
  if (!Array.isArray(doc.schema.edgeTypes) || !doc.schema.edgeTypes.length) {
    doc.schema.edgeTypes = JSON.parse(JSON.stringify(DEFAULT_EDGE_TYPES_GENERAL));
  }
  // 确保数据里已使用的所有 edge.kind 都在 schema.edgeTypes 中存在
  const knownIds = new Set(doc.schema.edgeTypes.map(t => t.id));
  for (const e of doc.edges) {
    if (e.kind && !knownIds.has(e.kind)) {
      const fallback = DEFAULT_EDGE_TYPES_CHURCH.find(t => t.id === e.kind);
      doc.schema.edgeTypes.push(fallback ? { ...fallback } : { id: e.kind, name: e.kind, color: "#95b2e0", style: "solid", arrow: false });
      knownIds.add(e.kind);
    }
  }
  doc.schema.groups = Array.isArray(doc.schema.groups) ? doc.schema.groups : [];
  doc.schema.customFields = Array.isArray(doc.schema.customFields) ? doc.schema.customFields : [];
  doc.schema.colorBy = doc.schema.colorBy || (doc.schema.preset === "church" || doc.schema.preset === "family" ? "age" : "group");
  return doc;
}

window.AtlasPresets = {
  DEFAULT_AGE_BANDS,
  DEFAULT_AGE_PALETTE,
  PRESET_TEMPLATES,
  createProjectFromPreset,
  normalizeDoc
};
})();
