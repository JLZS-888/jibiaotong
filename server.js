/* ============================================================
   计标通 · 后端服务（零依赖 Node.js 18+）
   启动：node server.js  （可用 PORT 环境变量指定端口，默认 3000）
   同时提供 REST API 与前端静态资源托管，单进程运行
   ============================================================ */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db = require("./lib/db");
const collectors = require("./lib/collectors");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".csv": "text/csv; charset=utf-8"
};

function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32).toString("hex");
}
function makeToken() { return crypto.randomBytes(24).toString("hex"); }

function authUser(username, password) {
  const database = db.load();
  const cfg = database.config;
  if (username === cfg.adminUser && password === cfg.adminPass) {
    return { username, role: "admin", name: "管理员" };
  }
  const u = database.users.find(x => x.username === username);
  if (u && u.hash === hashPass(password, u.salt)) {
    return { username, role: u.role || "user", name: u.name || username };
  }
  return null;
}

function issueToken(user) {
  const database = db.load();
  const token = makeToken();
  database.tokens.push({ token, username: user.username, role: user.role, expire: Date.now() + 30 * 86400000 });
  if (database.tokens.length > 200) database.tokens = database.tokens.slice(-200);
  db.save();
  return token;
}

function verifyToken(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  const database = db.load();
  const t = database.tokens.find(x => x.token === token && x.expire > Date.now());
  return t ? { username: t.username, role: t.role } : null;
}

function send(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Cache-Control": "no-store"
  }, extraHeaders));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", c => { raw += c; if (raw.length > 5e6) req.destroy(); });
    req.on("end", () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error("请求体 JSON 格式错误")); }
    });
    req.on("error", reject);
  });
}

function filterNotices(database, q) {
  let list = database.notices.slice();
  if (q.keyword) {
    const kw = q.keyword.toLowerCase();
    list = list.filter(it => [it.title, it.projectCode, it.buyer, it.agency, it.summary, it.region, (it.tags || []).join(" "), it.winner || ""].join(" ").toLowerCase().includes(kw));
  }
  if (q.type) list = list.filter(it => it.type === q.type);
  if (q.category) list = list.filter(it => it.category === q.category);
  if (q.regions) {
    const rs = q.regions.split(",").filter(Boolean);
    if (rs.length) list = list.filter(it => rs.some(r => (it.region || "").includes(r.replace(/(省|市|自治区)$/, ""))));
  }
  if (q.method) list = list.filter(it => it.method === q.method);
  if (q.budget) {
    const [lo, hi] = q.budget.split("-").map(Number);
    list = list.filter(it => (Number(it.budget) || 0) >= lo && (Number(it.budget) || 0) <= hi);
  }
  if (q.time) {
    const days = Number(q.time);
    const cutoff = Date.now() - days * 86400000;
    list = list.filter(it => new Date((it.publishDate || "") + "T00:00:00").getTime() >= cutoff);
  }
  if (q.source) list = list.filter(it => it.source === q.source);
  if (q.sort === "budget") list.sort((a, b) => (b.budget || 0) - (a.budget || 0));
  else if (q.sort === "deadline") list.sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  else list.sort((a, b) => (b.publishDate || "").localeCompare(a.publishDate || ""));
  return list;
}

function publicConfig(cfg) {
  const sources = {};
  Object.keys(cfg.sources).forEach(k => {
    const s = cfg.sources[k];
    sources[k] = { name: s.name, enabled: s.enabled, endpoint: s.endpoint, hasKey: !!s.apiKey, note: s.note };
  });
  return { keywords: cfg.keywords, coveredRegions: cfg.coveredRegions, syncIntervalMin: cfg.syncIntervalMin, sources };
}

async function handleApi(req, res, url) {
  const database = db.load();
  const p = url.pathname;
  const method = req.method;
  const q = Object.fromEntries(url.searchParams.entries());

  if (method === "OPTIONS") return send(res, 200, {});

  // 健康检查
  if (p === "/api/health" && method === "GET") {
    return send(res, 200, { ok: true, mode: "server", notices: database.notices.length, sources: Object.keys(database.config.sources).length, time: new Date().toISOString() });
  }

  // 登录
  if (p === "/api/auth/login" && method === "POST") {
    const body = await readBody(req);
    const user = authUser(body.username, body.password);
    if (!user) return send(res, 401, { error: "账号或密码不正确" });
    return send(res, 200, { token: issueToken(user), user });
  }

  // 注册普通用户
  if (p === "/api/auth/register" && method === "POST") {
    const body = await readBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (username.length < 3 || password.length < 6) return send(res, 400, { error: "账号至少3位，密码至少6位" });
    if (username === database.config.adminUser || database.users.some(u => u.username === username)) {
      return send(res, 409, { error: "该账号已存在" });
    }
    const salt = crypto.randomBytes(8).toString("hex");
    const user = { username, name: body.name || username, role: "user", salt, hash: hashPass(password, salt) };
    database.users.push(user);
    db.save();
    return send(res, 200, { token: issueToken(user), user: { username, role: "user", name: user.name } });
  }

  // 校验登录态
  if (p === "/api/auth/me" && method === "GET") {
    const user = verifyToken(req);
    return user ? send(res, 200, { user }) : send(res, 401, { error: "未登录" });
  }

  // 公告列表
  if (p === "/api/notices" && method === "GET") {
    const all = filterNotices(database, q);
    const page = Math.max(1, Number(q.page || 1));
    const pageSize = Math.min(5000, Math.max(1, Number(q.pageSize || 8)));
    return send(res, 200, { total: all.length, page, pageSize, items: all.slice((page - 1) * pageSize, page * pageSize) });
  }

  // 单条公告
  const mDetail = p.match(/^\/api\/notices\/([^/]+)$/);
  if (mDetail && method === "GET") {
    const it = database.notices.find(x => x.id === decodeURIComponent(mDetail[1]));
    return it ? send(res, 200, { item: it }) : send(res, 404, { error: "公告不存在" });
  }

  // 需要管理员权限的写操作（/api/sync 额外支持 SYNC_TOKEN 供定时任务调用）
  if (p.startsWith("/api/") && ["POST", "PUT", "DELETE"].includes(method)) {
    const syncToken = process.env.SYNC_TOKEN;
    const auth = req.headers.authorization || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const isSyncWithToken = p === "/api/sync" && syncToken && bearer === syncToken;
    if (!isSyncWithToken) {
      const user = verifyToken(req);
      if (!user || user.role !== "admin") return send(res, 401, { error: "需要管理员登录" });
    }
  }

  if (p === "/api/notices" && method === "POST") {
    const body = await readBody(req);
    if (!body.title) return send(res, 400, { error: "标题不能为空" });
    const item = Object.assign({ id: "JB-" + Date.now(), isDemo: false }, body);
    database.notices.unshift(item);
    db.save();
    return send(res, 200, { item });
  }
  if (mDetail && method === "PUT") {
    const idx = database.notices.findIndex(x => x.id === decodeURIComponent(mDetail[1]));
    if (idx < 0) return send(res, 404, { error: "公告不存在" });
    const body = await readBody(req);
    database.notices[idx] = Object.assign({}, database.notices[idx], body, { id: database.notices[idx].id, isDemo: false });
    db.save();
    return send(res, 200, { item: database.notices[idx] });
  }
  if (mDetail && method === "DELETE") {
    const id = decodeURIComponent(mDetail[1]);
    database.notices = database.notices.filter(x => x.id !== id);
    db.save();
    return send(res, 200, { ok: true });
  }

  // 配置读取/更新
  if (p === "/api/config" && method === "GET") return send(res, 200, { config: publicConfig(database.config) });
  if (p === "/api/config" && method === "PUT") {
    const body = await readBody(req);
    const cfg = database.config;
    if (Array.isArray(body.keywords)) cfg.keywords = body.keywords.map(String).filter(Boolean);
    if (Array.isArray(body.coveredRegions)) cfg.coveredRegions = body.coveredRegions.map(String).filter(Boolean);
    if (body.syncIntervalMin) cfg.syncIntervalMin = Math.max(5, Number(body.syncIntervalMin));
    if (body.sources) {
      Object.keys(body.sources).forEach(k => {
        if (!cfg.sources[k]) return;
        const s = body.sources[k];
        if (typeof s.enabled === "boolean") cfg.sources[k].enabled = s.enabled;
        if (typeof s.apiKey === "string") cfg.sources[k].apiKey = s.apiKey.trim();
        if (typeof s.endpoint === "string") cfg.sources[k].endpoint = s.endpoint.trim();
      });
    }
    db.save();
    return send(res, 200, { config: publicConfig(cfg) });
  }

  // 手动触发采集
  if (p === "/api/sync" && method === "POST") {
    const body = await readBody(req);
    const report = await collectors.runCollectors(body.source);
    return send(res, 200, { report });
  }
  if (p === "/api/logs" && method === "GET") return send(res, 200, { items: database.logs.slice(0, 30) });
  if (p === "/api/export" && method === "GET") return send(res, 200, { items: database.notices });

  // 订阅（服务端共享）
  if (p === "/api/subscriptions" && method === "GET") {
    return send(res, 200, { items: database.subscriptions });
  }
  if (p === "/api/subscriptions" && method === "POST") {
    const body = await readBody(req);
    const kw = String(body.keyword || "").trim();
    if (!kw) return send(res, 400, { error: "关键词不能为空" });
    if (!database.subscriptions.includes(kw)) { database.subscriptions.push(kw); db.save(); }
    return send(res, 200, { items: database.subscriptions });
  }
  if (p === "/api/subscriptions" && method === "DELETE") {
    const kw = q.keyword;
    database.subscriptions = database.subscriptions.filter(x => x !== kw);
    db.save();
    return send(res, 200, { items: database.subscriptions });
  }

  return send(res, 404, { error: "接口不存在: " + p });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  // 安全：禁止路径穿越与访问后端文件
  if (rel.includes("..") || /^\/(server\.js|config\.json|data\/|lib\/|package\.json)/.test(rel)) {
    res.writeHead(403); return res.end("Forbidden");
  }
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Not Found");
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    console.error("[server]", e);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`计标通服务已启动: http://localhost:${PORT}`);
  const cfg = db.load().config;
  console.log(`采集周期: 每 ${cfg.syncIntervalMin} 分钟 | 覆盖地区: ${cfg.coveredRegions.length ? cfg.coveredRegions.join("、") : "全国"}`);
});

// 定时采集调度
let timer = null;
function schedule() {
  if (timer) clearInterval(timer);
  const min = Number(db.load().config.syncIntervalMin || 60);
  timer = setInterval(() => {
    console.log("[scheduler] 执行定时采集...");
    collectors.runCollectors().then(r => console.log("[scheduler] 新增", r.added, "更新", r.updated)).catch(e => console.error("[scheduler]", e.message));
  }, min * 60000);
}
schedule();

module.exports = { server, schedule };
