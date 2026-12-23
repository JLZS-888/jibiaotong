/* ============================================================
   采集适配器：招标网 / 寻标网 / 中国政府采购网公开检索
   统一字段映射 + 行业关键词过滤 + 地区覆盖过滤 + 去重入库
   ============================================================ */
"use strict";
const db = require("./db");

const INDUSTRY_WORDS = ["计量", "校准", "检定", "标定", "量值", "标准物质", "实验室认可", "CNAS", "CMA", "测试仪器", "检测设备", "测量", "校验", "衡器", "砝码"];

const REGION_ALIASES = [
  "内蒙古", "广西", "西藏", "宁夏", "新疆", "北京", "天津", "上海", "重庆",
  "河北", "山西", "辽宁", "吉林", "黑龙江", "江苏", "浙江", "安徽", "福建",
  "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州",
  "云南", "陕西", "甘肃", "青海", "香港", "澳门", "台湾"
];

function normalizeRegion(raw) {
  if (!raw) return "";
  const s = String(raw);
  for (const r of REGION_ALIASES) {
    if (s.includes(r)) {
      if (r === "内蒙古") return "内蒙古自治区";
      if (r === "广西") return "广西壮族自治区";
      if (r === "西藏") return "西藏自治区";
      if (r === "宁夏") return "宁夏回族自治区";
      if (r === "新疆") return "新疆维吾尔自治区";
      if (["北京", "天津", "上海", "重庆"].includes(r)) return r + "市";
      return r + "省";
    }
  }
  return "";
}

function fitsIndustry(text) {
  const t = String(text || "");
  return INDUSTRY_WORDS.some(w => t.includes(w));
}

function fitsRegion(region, covered) {
  if (!covered || !covered.length) return true;
  if (!region) return true; // 未知地区不强行排除，交由人工判断
  return covered.some(c => region.includes(c.replace(/(省|市|自治区)$/, "")) || c.includes(region.replace(/(省|市|自治区)$/, "")));
}

function guessType(raw) {
  const s = String(raw || "");
  if (/中标|成交|结果公示/.test(s)) return "中标公告";
  if (/更正|变更|澄清|补遗/.test(s)) return "更正公告";
  if (/询价/.test(s)) return "询价公告";
  if (/磋商|谈判/.test(s)) return "竞争性磋商";
  return "招标公告";
}

function guessCategory(text) {
  const s = String(text || "");
  if (/标准物质|标准器|砝码/.test(s)) return "标准物质";
  if (/系统|平台|软件|信息化|LIMS/.test(s)) return "计量信息化";
  if (/能力验证|实验室间比对|测量审核|CNAS|认可|资质/.test(s)) return "能力验证";
  if (/实验室|装置|改造|检定车|设备采购/.test(s)) return "实验室建设";
  if (/检定|强制检定|计量监督/.test(s)) return "计量检定";
  return "仪器校准";
}

function cleanHtml(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim();
}

function toDate(s) {
  if (!s) return "";
  const m = String(s).match(/(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})/);
  if (!m) return "";
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

function parseAmount(raw) {
  if (raw == null || raw === "") return 0;
  if (typeof raw === "number") return raw;
  const s = String(raw).replace(/[,，\s元]/g, "");
  const m = s.match(/([\d.]+)\s*(万|亿)?/);
  if (!m) return 0;
  let n = parseFloat(m[1]) || 0;
  if (m[2] === "万") n *= 10000;
  if (m[2] === "亿") n *= 100000000;
  return Math.round(n);
}

function normalize(item, sourceName) {
  const title = cleanHtml(item.title || item.name || item.bidTitle || "");
  if (!title) return null;
  const summary = cleanHtml(item.summary || item.htmlContent || item.content || item.detail || "").slice(0, 600);
  const regionRaw = item.province || item.region || item.projectRegionProvince || item.area || "";
  const region = normalizeRegion(regionRaw) || "北京市";
  const publishDate = toDate(item.pubTime || item.publishDate || item.publishTime || item.pub_date || item.date);
  const type = guessType(item.type || item.announcementType || item.bidType || title);
  const combined = title + " " + summary;
  return {
    id: "JB-" + (item.id || item.infoId || Date.now() + "-" + Math.floor(Math.random() * 10000)),
    projectCode: item.projectCode || item.code || item.id || "",
    title,
    type,
    category: guessCategory(combined),
    region,
    buyer: item.buyer || item.purchaser || item.caller || item.tenderer || "—",
    agency: item.agency || item.proxy || "",
    budget: parseAmount(item.budget || item.projectBudgetAmount || item.amount || item.totalAmount),
    method: item.method || item.procurementMethod || "公开招标",
    publishDate: publishDate || new Date().toISOString().slice(0, 10),
    deadline: toDate(item.deadline || item.biddingEndTime || item.bidEndTime),
    source: sourceName,
    sourceUrl: item.url || item.link || "",
    tags: Array.isArray(item.tags) ? item.tags : INDUSTRY_WORDS.filter(w => combined.includes(w)).slice(0, 5),
    summary: summary || title,
    winner: item.winner || "",
    contact: item.contact || "",
    phone: item.phone || "",
    isDemo: false
  };
}

async function fetchJson(url, options = {}, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, Object.assign({ signal: ctrl.signal }, options));
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = await res.text();
    try { return JSON.parse(text); } catch (e) { return { _raw: text }; }
  } finally { clearTimeout(timer); }
}

/* ---------- 采集器 1：招标网数据输出 API ---------- */
async function collectZhaobiao(cfg) {
  const s = cfg.sources.zhaobiao;
  if (!s.enabled) return { skipped: "未启用" };
  if (!s.apiKey) return { skipped: "未配置 API Key", hint: "在数据源管理中填入招标网数据输出API凭证" };
  const results = [];
  for (const kw of (cfg.keywords || ["计量", "校准"]).slice(0, 4)) {
    const url = s.endpoint + (s.endpoint.includes("?") ? "&" : "?") +
      "keyword=" + encodeURIComponent(kw) + "&pageSize=30";
    const data = await fetchJson(url, {
      headers: { "Authorization": "Bearer " + s.apiKey, "X-API-Key": s.apiKey, "Accept": "application/json" }
    });
    const arr = Array.isArray(data) ? data : (data.data && (data.data.items || data.data.list || data.data)) || data.items || [];
    for (const it of arr) {
      const n = normalize(it, "招标网");
      if (n && fitsIndustry(n.title + " " + n.summary)) results.push(n);
    }
  }
  return { items: results };
}

/* ---------- 采集器 2：寻标网 / 寻标宝 API ---------- */
async function collectXunbiao(cfg) {
  const s = cfg.sources.xunbiao;
  if (!s.enabled) return { skipped: "未启用" };
  if (!s.apiKey) return { skipped: "未配置 API Key", hint: "在数据源管理中填入寻标网 API Key" };
  const results = [];
  for (const kw of (cfg.keywords || ["计量", "校准"]).slice(0, 4)) {
    const data = await fetchJson(s.endpoint, {
      method: "POST",
      headers: { "X-API-Key": s.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ keywords: [kw], match_modes: ["sm", "title"], page_size: 30, page: 1 })
    });
    const arr = Array.isArray(data) ? data : (data.data && (data.data.items || data.data.list || data.data.bids)) || data.items || [];
    for (const it of arr) {
      const n = normalize(it, "寻标网");
      if (n && fitsIndustry(n.title + " " + n.summary)) results.push(n);
    }
  }
  return { items: results };
}

/* ---------- 采集器 3：中国政府采购网公开检索（免费补充） ---------- */
async function collectCcgp(cfg) {
  const s = cfg.sources.ccgp;
  if (!s.enabled) return { skipped: "未启用" };
  const results = [];
  for (const kw of ["计量", "校准"].slice(0, 2)) {
    const url = s.endpoint + "?searchtype=1&kw=" + encodeURIComponent(kw) + "&page=1";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    let html = "";
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      try { html = new TextDecoder("utf-8").decode(buf); }
      catch (e) { html = new TextDecoder("gb18030").decode(buf); }
    } catch (e) {
      return { skipped: "公开检索暂不可达（" + e.message + "）" };
    } finally { clearTimeout(timer); }
    if (html.includes("频繁访问") || html.includes("验证码") || html.includes("访问受限")) {
      return { skipped: "公开检索触发反爬限制（建议配置招标网/寻标网 API Key）" };
    }
    const re = /<li[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*title="([^"]+)"[^>]*>.*?<span[^>]*>([\d-]+)<\/span>/gs;
    let m;
    while ((m = re.exec(html)) !== null && results.length < 40) {
      const title = cleanHtml(m[2]);
      if (!fitsIndustry(title)) continue;
      results.push(normalize({ title, url: m[1], pubTime: m[3], source: "中国政府采购网" }, "中国政府采购网"));
    }
  }
  return { items: results.filter(Boolean) };
}

const COLLECTORS = {
  zhaobiao: { name: "招标网", fn: collectZhaobiao },
  xunbiao: { name: "寻标网", fn: collectXunbiao },
  ccgp: { name: "中国政府采购网", fn: collectCcgp }
};

async function runCollectors(only) {
  const database = db.load();
  const cfg = database.config;
  const keys = only && COLLECTORS[only] ? [only] : Object.keys(COLLECTORS);
  const report = { time: new Date().toISOString(), sources: [], added: 0, updated: 0, skipped: 0 };
  const existing = new Map();
  database.notices.forEach(n => {
    const k = (n.projectCode || "") + "|" + n.title;
    existing.set(k, n);
  });

  for (const key of keys) {
    const c = COLLECTORS[key];
    try {
      const r = await c.fn(cfg);
      if (r.skipped) {
        report.sources.push({ name: c.name, status: "skipped", message: r.skipped, hint: r.hint || "" });
        report.skipped++;
        continue;
      }
      let added = 0, filtered = 0;
      for (const n of (r.items || [])) {
        if (!n || !fitsIndustry(n.title + " " + n.summary)) { filtered++; continue; }
        if (!fitsRegion(n.region, cfg.coveredRegions)) { filtered++; continue; }
        const k = (n.projectCode || "") + "|" + n.title;
        if (existing.has(k)) {
          const old = existing.get(k);
          Object.assign(old, n, { id: old.id, isDemo: false });
          report.updated++;
        } else {
          database.notices.unshift(n);
          existing.set(k, n);
          added++; report.added++;
        }
      }
      report.sources.push({ name: c.name, status: "ok", fetched: (r.items || []).length, added, filtered });
    } catch (e) {
      report.sources.push({ name: c.name, status: "error", message: e.message });
    }
  }
  db.save();
  db.addLog({ action: "sync", report });
  return report;
}

module.exports = { runCollectors, normalize, fitsIndustry, fitsRegion, COLLECTORS };
