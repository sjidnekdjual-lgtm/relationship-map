(() => {
"use strict";

/* ===================== 零依赖 ZIP / Excel / Word / PDF / CSV / 独立 HTML 导出 ===================== */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipUint8(files) {
  const enc = new TextEncoder();
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    localParts.push(new Uint8Array(lh.buffer), nameBytes, data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    centralParts.push(new Uint8Array(ch.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);

  const all = [...localParts, ...centralParts, new Uint8Array(eocd.buffer)];
  const totalLen = all.reduce((s, a) => s + a.length, 0);
  const merged = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of all) { merged.set(part, pos); pos += part.length; }
  return merged;
}

function uint8ToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

const cleanXmlText = v => Array.from(String(v ?? ""), ch => {
  const n = ch.codePointAt(0);
  return (n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || n >= 0x10000) ? ch : "";
}).join("").replace(/\r\n?/g, "\n");

const xmlEsc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function buildXlsxBase64(data) {
  const { columns, rows, widths, landscape, title } = data;
  const colDefs = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const rowHeight = vals => {
    const lines = vals.map((v, i) => v.split("\n").reduce((acc, line) => {
      const len = Array.from(line).reduce((s, ch) => s + (ch.codePointAt(0) > 255 ? 2 : 1), 0);
      return acc + Math.max(1, Math.ceil(len / Math.max(1, widths[i] - 2)));
    }, 0));
    return Math.min(409, Math.max(22, Math.max(...lines) * 17 + 6));
  };
  const colLetter = i => i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
  const xmlRows = [columns, ...rows].map((cells, r) => {
    const ht = r === 0 ? 28 : rowHeight(cells);
    return `<row r="${r + 1}" ht="${ht}" customHeight="1">` + cells.map((v, c) => {
      const txt = xmlEsc(v.replace(/_x[0-9a-f]{4}_/gi, s => "_x005F_" + s.slice(1)));
      return `<c r="${colLetter(c)}${r + 1}" s="${r === 0 ? 1 : 2}" t="inlineStr"><is><t xml:space="preserve">${txt}</t></is></c>`;
    }).join("") + `</row>`;
  }).join("");

  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="人物名录" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><color rgb="FF1F4B3B"/><name val="Microsoft YaHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDFEDE6"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/></border><border><left style="thin"><color rgb="FFB1C4BA"/></left><right style="thin"><color rgb="FFB1C4BA"/></right><top style="thin"><color rgb="FFB1C4BA"/></top><bottom style="thin"><color rgb="FFB1C4BA"/></bottom></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs></styleSheet>`],
    ["xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="22"/><cols>${colDefs}</cols><sheetData>${xmlRows}</sheetData><pageMargins left="0.35" right="0.35" top="0.65" bottom="0.65" header="0.28" footer="0.28"/><pageSetup paperSize="9" orientation="${landscape ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/><headerFooter><oddHeader>&amp;C${xmlEsc(title.replace(/&/g, "&&"))}</oddHeader><oddFooter>&amp;L&amp;D&amp;R&amp;P / &amp;N</oddFooter></headerFooter></worksheet>`]
  ];
  return uint8ToBase64(buildZipUint8(files));
}

function buildDocxBase64(data) {
  const { columns, rows, widths, landscape, title, date } = data;
  const pageW = landscape ? 16838 : 11906, pageH = landscape ? 11906 : 16838, usable = pageW - 1440;
  const total = widths.reduce((a, b) => a + b, 0);
  const cells = widths.map(w => Math.round(usable * w / total));
  cells[cells.length - 1] += usable - cells.reduce((a, b) => a + b, 0);
  const fontSize = columns.length > 12 ? 16 : columns.length > 8 ? 18 : 20;
  const para = (s, size, bold = false, after = 40) => {
    const runs = s.split("\n").map(v => `<w:t xml:space="preserve">${xmlEsc(v)}</w:t>`).join("<w:br/>");
    return `<w:p><w:pPr><w:spacing w:after="${after}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="Microsoft YaHei"/>${bold ? "<w:b/>" : ""}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>${runs}</w:r></w:p>`;
  };
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(s => `<w:${s} w:val="single" w:sz="4" w:color="B1C4BA"/>`).join("");
  const margins = ["top", "left", "bottom", "right"].map(s => `<w:${s} w:w="65" w:type="dxa"/>`).join("");
  const grid = cells.map(w => `<w:gridCol w:w="${w}"/>`).join("");
  const tblRows = [columns, ...rows].map((row, i) =>
    `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${i ? 420 : 540}" w:hRule="atLeast"/>${i === 0 ? "<w:tblHeader/>" : ""}</w:trPr>` +
    row.map((s, j) => `<w:tc><w:tcPr><w:tcW w:w="${cells[j]}" w:type="dxa"/>${i === 0 ? '<w:shd w:val="clear" w:fill="DFEDE6"/>' : ""}<w:vAlign w:val="center"/></w:tcPr>${para(s, fontSize, i === 0, 0)}</w:tc>`).join("") +
    `</w:tr>`
  ).join("");
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${para(title, 32, true, 60)}${para(`${date}  ·  共 ${rows.length} 人`, 20, false, 140)}<w:tbl><w:tblPr><w:tblW w:w="${usable}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>${margins}</w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${tblRows}</w:tbl><w:sectPr><w:pgSz w:w="${pageW}" w:h="${pageH}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="780" w:right="720" w:bottom="780" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`],
    ["word/document.xml", docXml]
  ];
  return uint8ToBase64(buildZipUint8(files));
}

function buildPdfHtml(data) {
  const { columns, rows, widths, title, date } = data;
  const total = widths.reduce((a, b) => a + b, 0);
  const colsHtml = widths.map(w => `<col style="width:${(w / total * 100).toFixed(2)}%">`).join("");
  const headHtml = columns.map(c => `<th>${xmlEsc(c)}</th>`).join("");
  const bodyHtml = rows.map(r => `<tr>${r.map(v => `<td>${xmlEsc(v)}</td>`).join("")}</tr>`).join("");
  const fz = columns.length > 12 ? "8pt" : columns.length > 8 ? "9pt" : "10pt";
  return `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;color:#1e332b;font:10pt/1.4 "Microsoft YaHei UI","PingFang SC",sans-serif}
    h1{font-size:16pt;margin:0 0 4px}p{margin:0 0 10px;color:#5a7066;font-size:9.5pt}
    table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:${fz}}
    th,td{border:1px solid #9ab0a7;padding:4px 5px;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
    th{background:#dfede6;font-weight:600}thead{display:table-header-group}tr{break-inside:avoid}
  </style></head><body><h1>${xmlEsc(title)}</h1><p>共 ${rows.length} 人 · 导出日期：${xmlEsc(date)} · 由 关系星图 Atlas v1.0 生成</p>
  <table><colgroup>${colsHtml}</colgroup><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></body></html>`;
}

function parseCsv(text) {
  const rows = []; let row = [], cell = "", inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ",") { row.push(cell.trim()); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && src[i + 1] === "\n") i++;
        row.push(cell.trim());
        if (row.some(Boolean)) rows.push(row);
        row = []; cell = "";
      } else cell += ch;
    }
  }
  if (cell.trim() || row.length) { row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); }
  return rows;
}

// 导出可在手机/任意浏览器离线打开的轻量单文件 HTML 浏览版（同时携带完整 script#payload，可随时再导回软件！）
function buildStandaloneViewerHtml(docObj) {
  const raw = JSON.stringify(docObj).replace(/</g, "\\u003c");
  const titleEsc = xmlEsc(docObj.title || "关系星图");
  return `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titleEsc} · 关系星图 Atlas</title>
<style>
*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:#0b1520;color:#e8f2ef;font:14px/1.5 "Microsoft YaHei UI","PingFang SC",system-ui,sans-serif}
header{display:flex;align-items:center;gap:10px;padding:8px 14px;background:#132230;border-bottom:1px solid #2b4454;flex-wrap:wrap}
header h1{margin:0;font-size:17px;margin-right:auto}header input{padding:5px 10px;border-radius:8px;border:1px solid #3c5b6e;background:#1a2f41;color:#fff;width:190px}
header button{padding:5px 10px;border-radius:7px;border:1px solid #3c5b6e;background:#1a2f41;color:#e8f2ef;cursor:pointer}
main{position:relative;height:calc(100dvh - 50px)}canvas{width:100%;height:100%;display:block;touch-action:none}
.card{position:absolute;bottom:14px;left:50%;transform:translateX(-50%);width:min(680px,94vw);max-height:42%;overflow:auto;background:#132230f2;border:1px solid #365668;border-radius:12px;padding:12px 16px;box-shadow:0 12px 36px #0008}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.chip{padding:3px 9px;border-radius:99px;background:#1d3548;border:1px solid #3a5a6d;color:#e8f2ef;cursor:pointer;font-size:12.5px}
.muted{color:#8eaab3;font-size:12.5px}
</style></head><body>
<header><h1>${titleEsc} <small class="muted" id="cnt"></small></h1><input id="q" placeholder="搜索姓名或编号…"><button id="fit">适应画布</button></header>
<main><canvas id="c"></canvas><aside class="card" id="card" hidden></aside></main>
<script type="application/json" id="payload">${raw}</script>
<script>
const doc=JSON.parse(document.getElementById("payload").textContent);
const nodeMap=new Map(doc.nodes.map(n=>[n.id,n]));
const etMap=new Map((doc.schema?.edgeTypes||[]).map(t=>[t.id,t]));
const gpMap=new Map((doc.schema?.groups||[]).map(g=>[g.id,g]));
const pts=new Map();
doc.nodes.forEach((n,i)=>{const l=doc.layout?.[n.id];const a=i*2.3999,r=34*Math.sqrt(i);pts.set(n.id,{id:n.id,x:l?l[0]:Math.cos(a)*r,y:l?l[1]:Math.sin(a)*r})});
document.getElementById("cnt").textContent=doc.nodes.length+" 人 · "+doc.edges.length+" 条关系";
const cv=document.getElementById("c"),ctx=cv.getContext("2d");let w=1,h=1,s=1,ox=0,oy=0,sel=null,drag=null;
function resize(){const r=cv.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);w=r.width;h=r.height;cv.width=w*dpr;cv.height=h*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);draw()}
function fit(){const arr=[...pts.values()];if(!arr.length)return;const xs=arr.map(p=>p.x),ys=arr.map(p=>p.y);const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);s=Math.min(2,(w-60)/Math.max(120,x1-x0),(h-80)/Math.max(120,y1-y0));ox=w/2-s*(x0+x1)/2;oy=h/2-s*(y0+y1)/2;draw()}
function colOf(n){if(n.group&&gpMap.has(n.group))return gpMap.get(n.group).color;return "#7ce0c3"}
function draw(){ctx.clearRect(0,0,w,h);const close=new Set(sel?[sel,...doc.edges.filter(e=>e.a===sel||e.b===sel).map(e=>e.a===sel?e.b:e.a)]:[]);
for(const e of doc.edges){const a=pts.get(e.a),b=pts.get(e.b);if(!a||!b)continue;const on=sel===e.a||sel===e.b;ctx.globalAlpha=on?0.95:close.size?0.12:0.75;ctx.strokeStyle=etMap.get(e.kind)?.color||"#7cb7f4";ctx.lineWidth=on?2.4:1.5;ctx.beginPath();ctx.moveTo(ox+a.x*s,oy+a.y*s);ctx.lineTo(ox+b.x*s,oy+b.y*s);ctx.stroke()}
ctx.globalAlpha=1;for(const n of doc.nodes){const p=pts.get(n.id);const x=ox+p.x*s,y=oy+p.y*s;if(x<-40||x>w+40||y<-30||y>h+30)continue;const on=close.has(n.id);ctx.globalAlpha=close.size&&!on?0.22:1;ctx.fillStyle=colOf(n);ctx.beginPath();ctx.arc(x,y,n.id===sel?8:5.5,0,Math.PI*2);ctx.fill();if(on||s>0.75){ctx.font="13px sans-serif";ctx.fillStyle=n.id===sel?"#7ce0c3":"#e8f2ef";ctx.fillText(n.name,x+9,y+4)}}ctx.globalAlpha=1}
function show(id){sel=id;const n=nodeMap.get(id),card=document.getElementById("card");if(!n){card.hidden=true;draw();return}
const rels=doc.edges.filter(e=>e.a===id||e.b===id);
card.innerHTML="<div style='display:flex;justify-content:space-between'><strong>"+n.name+(n.code?" · "+n.code:"")+"</strong><button onclick='show(null)' style='background:none;border:0;color:#8eaab3;font-size:18px;cursor:pointer'>×</button></div>"+
(n.memo?"<p class='muted' style='margin:6px 0'>"+n.memo.replace(/</g,"&lt;")+"</p>":"")+
"<div class='chips'>"+rels.map(e=>{const pid=e.a===id?e.b:e.a,p=nodeMap.get(pid);return p?"<button class='chip' onclick='focusId(\""+pid+"\")'>"+p.name+" ("+(e.caption||e.atA||e.kind)+")</button>":""}).join("")+"</div>";
card.hidden=false;draw()}
window.focusId=id=>{const p=pts.get(id);if(p){s=Math.max(s,1.3);ox=w/2-p.x*s;oy=h*0.36-p.y*s}show(id)};
cv.onpointerdown=e=>{cv.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,ox,oy,moved:false}};
cv.onpointermove=e=>{if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.hypot(dx,dy)>4)drag.moved=true;if(drag.moved){ox=drag.ox+dx;oy=drag.oy+dy;draw()}};
cv.onpointerup=e=>{if(!drag)return;const moved=drag.moved;drag=null;if(!moved){const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;let best=18,hit=null;for(const p of pts.values()){const d=Math.hypot(x-(ox+p.x*s),y-(oy+p.y*s));if(d<best){best=d;hit=p.id}}show(hit)}};
cv.onwheel=e=>{e.preventDefault();const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top,n=Math.max(.08,Math.min(6,s*Math.exp(-e.deltaY*.0014)));ox=x-(x-ox)*n/s;oy=y-(y-oy)*n/s;s=n;draw()};
document.getElementById("fit").onclick=fit;
document.getElementById("q").oninput=e=>{const q=e.target.value.trim().toLowerCase();if(!q)return;const hit=doc.nodes.find(n=>(n.name+" "+(n.code||"")).toLowerCase().includes(q));if(hit)focusId(hit.id)};
window.onresize=resize;resize();fit();
</script></body></html>`;
}

window.AtlasExporters = {
  cleanXmlText,
  buildXlsxBase64,
  buildDocxBase64,
  buildPdfHtml,
  parseCsv,
  buildStandaloneViewerHtml
};
})();
