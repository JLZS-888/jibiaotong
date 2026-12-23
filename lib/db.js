/* 轻量 JSON 文件数据库（零依赖，原子写入） */
"use strict";
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
// 支持 DB_PATH 环境变量（云端挂载磁盘或外部存储时指定），默认 data/db.json
const DB_FILE = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(DATA_DIR, "db.json");
const CONFIG_FILE = path.join(__dirname, "..", "config.json");

function ensureDir() {
  const dir = path.dirname(DB_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const DEFAULT_CONFIG = {
  adminUser: "admin",
  adminPass: "jbt2026",
  keywords: ["计量", "校准", "检定", "标准物质", "量值溯源", "实验室认可"],
  coveredRegions: [], // 空数组 = 全国；有值 = 仅采集所选地区
  syncIntervalMin: 60,
  sources: {
    zhaobiao: {
      name: "招标网 (zhaobiao.cn)",
      enabled: true,
      endpoint: "https://hq.zhaobiao.cn/api/search",
      apiKey: "",
      note: "需在招标网开通「数据输出API」并填入凭证"
    },
    xunbiao: {
      name: "寻标网 / 寻标宝",
      enabled: true,
      endpoint: "https://mcp-server.zhiliaobiaoxun.com/api_v2/search_bids",
      apiKey: "",
      note: "需在对应平台申请 API Key（知了标讯新用户赠 200 次免费调用）"
    },
    ccgp: {
      name: "中国政府采购网（公开检索）",
      enabled: true,
      endpoint: "http://search.ccgp.gov.cn/bxsearch",
      apiKey: "",
      note: "公开检索入口，无需凭证，作为免费补充渠道"
    }
  }
};

function defaultDB() {
  // data.js 是前后端共用脚本，将变量挂载到 window
  if (typeof global.window === "undefined") global.window = global;
  require("../data.js");
  return {
    notices: JSON.parse(JSON.stringify(global.window.JBT_SEED_DATA || [])),
    users: [],
    tokens: [],
    subscriptions: [],
    favorites: {},
    logs: [],
    config: JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  };
}

let cache = null;

// 环境变量优先级最高（云端部署通过面板注入，避免凭证写进仓库）
function applyEnvOverrides(cfg) {
  if (process.env.ADMIN_USER) cfg.adminUser = process.env.ADMIN_USER;
  if (process.env.ADMIN_PASS) cfg.adminPass = process.env.ADMIN_PASS;
  if (process.env.ZHAOBIAO_API_KEY && cfg.sources && cfg.sources.zhaobiao) {
    cfg.sources.zhaobiao.apiKey = process.env.ZHAOBIAO_API_KEY;
  }
  if (process.env.XUNBIAO_API_KEY && cfg.sources && cfg.sources.xunbiao) {
    cfg.sources.xunbiao.apiKey = process.env.XUNBIAO_API_KEY;
  }
  return cfg;
}

function load() {
  if (cache) return cache;
  ensureDir();
  if (fs.existsSync(DB_FILE)) {
    try {
      cache = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      // 补齐可能缺失的字段
      if (!cache.config) cache.config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      if (!cache.config.sources) cache.config.sources = JSON.parse(JSON.stringify(DEFAULT_CONFIG.sources));
      if (!Array.isArray(cache.notices)) cache.notices = [];
      if (!Array.isArray(cache.users)) cache.users = [];
      if (!Array.isArray(cache.tokens)) cache.tokens = [];
      if (!Array.isArray(cache.subscriptions)) cache.subscriptions = [];
      if (!Array.isArray(cache.logs)) cache.logs = [];
      if (!cache.favorites || typeof cache.favorites !== "object") cache.favorites = {};
      applyEnvOverrides(cache.config);
      return cache;
    } catch (e) {
      console.error("[db] 读取失败，使用默认数据:", e.message);
    }
  }
  cache = defaultDB();
  // 用 config.json 覆盖默认管理员
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const c = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      if (c.adminUser) cache.config.adminUser = c.adminUser;
      if (c.adminPass) cache.config.adminPass = c.adminPass;
      if (c.sources) Object.assign(cache.config.sources, c.sources);
      if (c.keywords) cache.config.keywords = c.keywords;
      if (c.coveredRegions) cache.config.coveredRegions = c.coveredRegions;
      if (c.syncIntervalMin) cache.config.syncIntervalMin = c.syncIntervalMin;
    } catch (e) { console.error("[db] config.json 解析失败:", e.message); }
  }
  applyEnvOverrides(cache.config);
  save();
  return cache;
}

let saving = false;
function save() {
  if (!cache) return;
  ensureDir();
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), "utf8");
  fs.renameSync(tmp, DB_FILE);
}

function addLog(entry) {
  const db = load();
  db.logs.unshift(Object.assign({ time: new Date().toISOString() }, entry));
  if (db.logs.length > 100) db.logs.length = 100;
  save();
}

module.exports = { load, save, addLog, DEFAULT_CONFIG, DATA_DIR, DB_FILE };
