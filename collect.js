#!/usr/bin/env node
/* ============================================================
   计标通 · 定时采集脚本（供 GitHub Actions 调用）
   读取 shared-data.json 作为共享库 -> 运行各采集器 -> 去重合并 -> 写回 shared-data.json
   无需 Render / 数据库，纯 GitHub 即可实现多设备共享与定时更新
   ============================================================ */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const SHARED = path.join(ROOT, "shared-data.json");
const TMP_DB = path.join(ROOT, "data", "collect-db.json");

// 让 db 使用临时库，避免触碰其它文件
process.env.DB_PATH = TMP_DB;

const db = require("./lib/db");
const collectors = require("./lib/collectors");

function loadSharedNotices() {
  if (fs.existsSync(SHARED)) {
    try {
      const arr = JSON.parse(fs.readFileSync(SHARED, "utf8"));
      if (Array.isArray(arr)) return arr;
    } catch (e) { console.error("[collect] shared-data.json 解析失败:", e.message); }
  }
  // 首次运行：用内置示例数据初始化
  if (typeof global.window === "undefined") global.window = global;
  require("./data.js");
  return JSON.parse(JSON.stringify(global.window.JBT_SEED_DATA || []));
}

async function main() {
  const shared = loadSharedNotices();
  if (!fs.existsSync(path.dirname(TMP_DB))) fs.mkdirSync(path.dirname(TMP_DB), { recursive: true });

  // 用共享数据初始化临时库，并在 db 配置里注入环境变量中的 API Key
  const database = db.load();
  database.notices = shared;
  applyEnvKeys(database.config);
  db.save();

  console.log("[collect] 采集前公告数:", database.notices.length);
  const report = await collectors.runCollectors();
  console.log("[collect] 采集报告:", JSON.stringify(report.sources));
  console.log("[collect] 新增:", report.added, "更新:", report.updated);

  // 写回共享库（仅公告数组，供前台直接 fetch）
  fs.writeFileSync(SHARED, JSON.stringify(database.notices, null, 2), "utf8");
  console.log("[collect] 已写入 shared-data.json，共", database.notices.length, "条，更新时间", new Date().toISOString());
}

function applyEnvKeys(cfg) {
  if (process.env.ZHAOBIAO_API_KEY && cfg.sources.zhaobiao) cfg.sources.zhaobiao.apiKey = process.env.ZHAOBIAO_API_KEY;
  if (process.env.XUNBIAO_API_KEY && cfg.sources.xunbiao) cfg.sources.xunbiao.apiKey = process.env.XUNBIAO_API_KEY;
  if (process.env.SYNC_TOKEN) cfg.syncToken = process.env.SYNC_TOKEN;
}

main().catch(e => { console.error("[collect] 失败:", e); process.exit(1); });
