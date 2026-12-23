/* ============================================================
   计标通 · 计量校准招投标信息平台 主逻辑
   支持双模式：检测到后端 API 时自动切换「服务端共享模式」，
   否则以「本地演示模式」运行（静态部署亦可正常浏览）
   ============================================================ */

(function () {
  "use strict";

  const CFG = window.JBT_CONFIG;
  const TYPES = ["招标公告", "中标公告", "更正公告", "询价公告", "竞争性磋商"];
  const CATEGORIES = ["计量检定", "仪器校准", "实验室建设", "标准物质", "计量信息化", "能力验证"];
  const METHODS = ["公开招标", "竞争性磋商", "询价", "单一来源", "竞争性谈判"];
  const REGIONS = [
    "北京市", "天津市", "河北省", "山西省", "内蒙古自治区", "辽宁省", "吉林省", "黑龙江省",
    "上海市", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省", "河南省",
    "湖北省", "湖南省", "广东省", "广西壮族自治区", "海南省", "重庆市", "四川省", "贵州省",
    "云南省", "西藏自治区", "陕西省", "甘肃省", "青海省", "宁夏回族自治区", "新疆维吾尔自治区"
  ];
  const LS_DATA = "jbt_notices_v1";
  const LS_FAV = "jbt_favorites_v1";
  const LS_SUB = "jbt_subscriptions_v1";
  const SS_ADMIN = "jbt_admin_session";
  const SS_TOKEN = "jbt_admin_token";
  const LS_API_BASE = "jbt_api_base";

  const state = {
    apiBase: "",
    serverMode: false,
    token: "",
    serverConfig: null,
    data: [],
    favs: new Set(),
    subs: [],
    admin: false,
    page: 1,
    pageSize: 8,
    filters: {
      keyword: "", type: "", category: "", regions: [], method: "",
      budget: "", time: "", sort: "date"
    }
  };

  /* ---------- 工具函数 ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  function money(n) {
    n = Number(n || 0);
    if (n >= 100000000) return (n / 100000000).toFixed(2) + " 亿元";
    if (n >= 10000) return (n / 10000).toFixed(n % 10000 === 0 ? 0 : 1) + " 万元";
    return n.toLocaleString("zh-CN") + " 元";
  }
  function today() { return new Date(); }
  function parseDate(s) { return s ? new Date(s + "T00:00:00") : null; }
  function daysAgo(dateStr) {
    const d = parseDate(dateStr);
    if (!d) return 9999;
    return Math.floor((today() - d) / 86400000);
  }
  function daysUntil(dateStr) {
    const d = parseDate(dateStr);
    if (!d) return 9999;
    return Math.ceil((d - today()) / 86400000);
  }
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  /* ---------- API 封装 ---------- */
  async function api(path, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (state.token) headers["Authorization"] = "Bearer " + state.token;
    const res = await fetch(state.apiBase + path, Object.assign({}, opts, { headers }));
    let data = {};
    try { data = await res.json(); } catch (e) { throw new Error("服务响应异常"); }
    if (!res.ok) {
      if (res.status === 401) { state.token = ""; state.admin = false; try { sessionStorage.removeItem(SS_TOKEN); } catch (e) {} }
      throw new Error(data.error || ("HTTP " + res.status));
    }
    return data;
  }

  /* ---------- 数据加载 ---------- */
  function saveData() { localStorage.setItem(LS_DATA, JSON.stringify(state.data)); }
  function loadData() {
    try {
      const raw = localStorage.getItem(LS_DATA);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) { state.data = arr; return; }
      }
    } catch (e) { /* ignore */ }
    state.data = JSON.parse(JSON.stringify(window.JBT_SEED_DATA || []));
    saveData();
  }
  async function refreshData() {
    if (state.serverMode) {
      const r = await api("/api/notices?pageSize=5000");
      state.data = r.items || [];
    } else {
      loadData();
    }
  }
  function loadFavs() {
    try { state.favs = new Set(JSON.parse(localStorage.getItem(LS_FAV) || "[]")); }
    catch (e) { state.favs = new Set(); }
  }
  function saveFavs() { localStorage.setItem(LS_FAV, JSON.stringify([...state.favs])); }
  function loadSubs() {
    try { state.subs = JSON.parse(localStorage.getItem(LS_SUB) || "[]"); }
    catch (e) { state.subs = []; }
  }
  function saveSubs() { localStorage.setItem(LS_SUB, JSON.stringify(state.subs)); }

  function badgeClass(type) {
    return {
      "招标公告": "badge-primary", "中标公告": "badge-green", "更正公告": "badge-orange",
      "询价公告": "badge-purple", "竞争性磋商": "badge-teal"
    }[type] || "badge-gray";
  }
  function highlight(text, kw) {
    const s = esc(text);
    if (!kw) return s;
    const safe = esc(kw).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return s.replace(new RegExp("(" + safe + ")", "gi"), '<mark style="background:#fff2c6;color:#8a4b00;padding:0 2px;border-radius:2px">$1</mark>');
  }
  function matchSub(item) {
    return state.subs.some(k => {
      const hay = (item.title + " " + item.summary + " " + (item.tags || []).join(" ") + " " + item.buyer).toLowerCase();
      return hay.includes(k.toLowerCase());
    });
  }

  /* ---------- 筛选与排序 ---------- */
  function getFiltered() {
    const f = state.filters;
    let list = state.data.filter(it => {
      if (f.keyword) {
        const hay = [it.title, it.projectCode, it.buyer, it.agency, it.summary, it.region, (it.tags || []).join(" "), it.winner || ""].join(" ").toLowerCase();
        if (!hay.includes(f.keyword.toLowerCase())) return false;
      }
      if (f.type && it.type !== f.type) return false;
      if (f.category && it.category !== f.category) return false;
      if (f.regions && f.regions.length) {
        const hit = f.regions.some(r => (it.region || "").includes(r.replace(/(省|市|自治区)$/, "")));
        if (!hit) return false;
      }
      if (f.method && it.method !== f.method) return false;
      if (f.budget) {
        const [lo, hi] = f.budget.split("-").map(Number);
        const b = Number(it.budget || 0);
        if (b < lo || b > hi) return false;
      }
      if (f.time && daysAgo(it.publishDate) > Number(f.time)) return false;
      return true;
    });
    if (f.sort === "budget") list.sort((a, b) => (b.budget || 0) - (a.budget || 0));
    else if (f.sort === "deadline") list.sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
    else list.sort((a, b) => (b.publishDate || "").localeCompare(a.publishDate || ""));
    return list;
  }

  /* ---------- 渲染：筛选控件 ---------- */
  function initFilters() {
    $("filterType").innerHTML = TYPES.map(t => `<button class="chip" data-val="${t}" onclick="toggleChip('type','${t}')">${t}</button>`).join("");
    $("filterCategory").innerHTML = CATEGORIES.map(t => `<button class="chip" data-val="${t}" onclick="toggleChip('category','${t}')">${t}</button>`).join("");
    $("filterRegions").innerHTML = REGIONS.map(r => `<button class="chip" data-val="${r}" onclick="toggleRegion('${r}')">${r.replace(/(省|市|自治区)$/, "")}</button>`).join("");
    $("filterMethod").innerHTML = '<option value="">全部方式</option>' + METHODS.map(m => `<option value="${m}">${m}</option>`).join("");

    $("edType").innerHTML = TYPES.map(t => `<option value="${t}">${t}</option>`).join("");
    $("edCategory").innerHTML = CATEGORIES.map(t => `<option value="${t}">${t}</option>`).join("");
    $("edMethod").innerHTML = METHODS.map(m => `<option value="${m}">${m}</option>`).join("");
    $("edRegion").innerHTML = REGIONS.map(r => `<option value="${r}">${r}</option>`).join("");
  }
  function syncFilterUI() {
    document.querySelectorAll("#filterType .chip").forEach(el => el.classList.toggle("active", el.dataset.val === state.filters.type));
    document.querySelectorAll("#filterCategory .chip").forEach(el => el.classList.toggle("active", el.dataset.val === state.filters.category));
    document.querySelectorAll("#filterRegions .chip").forEach(el => el.classList.toggle("active", state.filters.regions.includes(el.dataset.val)));
    $("filterMethod").value = state.filters.method;
    $("filterBudget").value = state.filters.budget;
    $("filterTime").value = state.filters.time;
    $("sortSelect").value = state.filters.sort;
  }
  function toggleChip(key, val) {
    state.filters[key] = state.filters[key] === val ? "" : val;
    state.page = 1;
    onFilterChange();
  }
  function toggleRegion(r) {
    const arr = state.filters.regions;
    const i = arr.indexOf(r);
    if (i >= 0) arr.splice(i, 1); else arr.push(r);
    state.page = 1;
    onFilterChange();
  }
  function clearRegions() { state.filters.regions = []; state.page = 1; onFilterChange(); }
  function clearRegionOne(r) {
    state.filters.regions = state.filters.regions.filter(x => x !== r);
    state.page = 1; onFilterChange();
  }
  function onFilterChange() {
    state.filters.method = $("filterMethod").value;
    state.filters.budget = $("filterBudget").value;
    state.filters.time = $("filterTime").value;
    state.filters.sort = $("sortSelect").value;
    state.page = 1;
    syncFilterUI();
    renderList();
  }
  function resetFilters() {
    state.filters = { keyword: "", type: "", category: "", regions: [], method: "", budget: "", time: "", sort: "date" };
    $("heroSearchInput").value = "";
    state.page = 1;
    syncFilterUI();
    renderList();
  }
  function applyHeroSearch() {
    state.filters.keyword = $("heroSearchInput").value.trim();
    state.page = 1;
    renderList();
    scrollToList();
  }
  function quickSearch(kw) {
    $("heroSearchInput").value = kw;
    applyHeroSearch();
  }
  function renderActiveTags() {
    const f = state.filters;
    const map = [
      ["keyword", f.keyword ? "关键词：" + f.keyword : ""],
      ["type", f.type], ["category", f.category],
      ...f.regions.map(r => ["region:" + r, r]),
      ["method", f.method],
      ["budget", f.budget ? "预算：" + ({ "0-300000": "30万以下", "300000-1000000": "30-100万", "1000000-3000000": "100-300万", "3000000-999999999": "300万以上" }[f.budget] || "") : ""],
      ["time", f.time ? "近" + f.time + "天" : ""]
    ];
    const active = map.filter(x => x[1]);
    $("activeTags").innerHTML = active.length
      ? active.map(([k, v]) => `<span class="active-tag">${esc(v)} <b onclick="clearTag('${esc(k)}')">×</b></span>`).join("") +
        `<button class="btn-link" style="margin-left:6px" onclick="resetFilters()">清空</button>`
      : "";
  }
  function clearTag(k) {
    if (k.startsWith("region:")) return clearRegionOne(k.slice(7));
    state.filters[k] = "";
    if (k === "keyword") $("heroSearchInput").value = "";
    state.page = 1;
    syncFilterUI();
    renderList();
  }

  /* ---------- 渲染：列表 ---------- */
  function renderList() {
    renderActiveTags();
    const list = getFiltered();
    const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;
    const slice = list.slice((state.page - 1) * state.pageSize, state.page * state.pageSize);

    $("resultCount").textContent = list.length + " 条";
    $("listTitle").textContent = state.filters.type || state.filters.category || "全部招投标信息";

    if (!slice.length) {
      $("noticeList").innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><h3>暂无匹配的公告</h3><p>试试调整筛选条件或搜索关键词</p><button class="btn btn-soft" onclick="resetFilters()">重置筛选</button></div>`;
      $("pagination").innerHTML = "";
      return;
    }

    $("noticeList").innerHTML = slice.map(it => {
      const isFav = state.favs.has(it.id);
      const subHit = matchSub(it);
      const dl = it.deadline ? daysUntil(it.deadline) : null;
      const dlText = it.type === "中标公告" ? "" :
        (it.deadline ? `<span class="${dl !== null && dl <= 7 ? "deadline-soon" : ""}">截止：${esc(it.deadline)}${dl !== null && dl >= 0 && dl <= 7 ? "（剩" + dl + "天）" : ""}</span>` : "");
      return `
      <article class="notice-card type-${esc(it.type)}" onclick="openDetail('${esc(it.id)}')">
        <div class="notice-top">
          <span class="badge ${badgeClass(it.type)}">${esc(it.type)}</span>
          <span class="badge badge-sub">${esc(it.category)}</span>
          ${subHit ? '<span class="badge badge-orange">订阅匹配</span>' : ""}
          <span class="notice-code">编号：${esc(it.projectCode || it.id)}</span>
          <div class="notice-meta-right">
            <span>${esc(it.publishDate)}</span>
            <button class="fav-btn ${isFav ? "on" : ""}" title="${isFav ? "取消收藏" : "收藏"}" onclick="event.stopPropagation();toggleFav('${esc(it.id)}')">${isFav ? "★" : "☆"}</button>
          </div>
        </div>
        <h3 class="notice-title">${highlight(it.title, state.filters.keyword)}</h3>
        <p class="notice-summary">${highlight(it.summary, state.filters.keyword)}</p>
        <div class="notice-tags">${(it.tags || []).map(t => `<span class="tag-mini"># ${esc(t)}</span>`).join("")}</div>
        <div class="notice-bottom">
          <span>📍 <b>${esc(it.region)}</b></span>
          <span>🏛 ${esc(it.buyer)}</span>
          <span>💰 <b class="amount">${it.type === "中标公告" ? "中标 " : "预算 "}${money(it.budget)}</b></span>
          ${it.winner ? `<span class="win">✔ ${esc(it.winner)}</span>` : dlText}
          <span style="margin-left:auto">来源：${esc(it.source || "—")}</span>
        </div>
      </article>`;
    }).join("");

    let pg = `<button class="page-btn" ${state.page === 1 ? "disabled" : ""} onclick="goPage(${state.page - 1})">上一页</button>`;
    for (let i = 1; i <= totalPages; i++) {
      if (i === 1 || i === totalPages || Math.abs(i - state.page) <= 1) {
        pg += `<button class="page-btn ${i === state.page ? "active" : ""}" onclick="goPage(${i})">${i}</button>`;
      } else if (i === state.page - 2 || i === state.page + 2) {
        pg += `<span style="padding:0 4px;color:var(--text-muted)">…</span>`;
      }
    }
    pg += `<button class="page-btn" ${state.page === totalPages ? "disabled" : ""} onclick="goPage(${state.page + 1})">下一页</button>`;
    $("pagination").innerHTML = pg;
  }
  function goPage(n) { state.page = n; renderList(); scrollToList(); }

  /* ---------- 渲染：统计与看板 ---------- */
  function renderStats() {
    const d = state.data;
    $("statTotal").textContent = d.length;
    $("statWeek").textContent = d.filter(it => daysAgo(it.publishDate) <= 7).length;
    const totalBudget = d.reduce((s, it) => s + (Number(it.budget) || 0), 0);
    $("statBudget").textContent = totalBudget >= 100000000 ? (totalBudget / 100000000).toFixed(2) + "亿" : (totalBudget / 10000).toFixed(0) + "万";
    $("statRegions").textContent = new Set(d.map(it => it.region)).size;

    const barChart = (el, key, colors) => {
      const counts = {};
      d.forEach(it => { counts[it[key]] = (counts[it[key]] || 0) + 1; });
      const arr = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      const max = Math.max(1, ...arr.map(x => x[1]));
      el.innerHTML = arr.map(([k, v], i) => `
        <div class="bar-row">
          <span class="bar-label">${esc(k)}</span>
          <div class="bar-track"><div class="bar-fill ${colors ? "c" + ((i % 3) + 1) : ""}" style="width:${(v / max * 100).toFixed(1)}%"></div></div>
          <span class="bar-val">${v}</span>
        </div>`).join("");
    };
    barChart($("chartType"), "type", false);
    barChart($("chartCategory"), "category", true);

    const rc = {};
    d.forEach(it => { rc[it.region] = (rc[it.region] || 0) + 1; });
    const rArr = Object.entries(rc).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const rMax = Math.max(1, ...rArr.map(x => x[1]));
    $("chartRegion").innerHTML = rArr.map(([k, v]) => `
      <div class="region-item">
        <span class="r-name" title="${esc(k)}">${esc(k)}</span>
        <span class="r-track"><span class="r-fill" style="display:block;width:${(v / rMax * 100).toFixed(1)}%"></span></span>
        <span class="r-val">${v}</span>
      </div>`).join("");
  }

  /* ---------- 公告详情 ---------- */
  function openDetail(id) {
    const it = state.data.find(x => x.id === id);
    if (!it) return;
    $("detailTags").innerHTML = `<span class="badge ${badgeClass(it.type)}">${esc(it.type)}</span><span class="badge badge-sub">${esc(it.category)}</span><span class="notice-code">${esc(it.projectCode || it.id)}</span>`;
    const isFav = state.favs.has(it.id);
    let sourceLink = it.sourceUrl || window.JBT_SOURCE_URLS[it.source] || window.JBT_SOURCE_URLS["默认"];
    if (sourceLink.includes("kw=")) sourceLink += encodeURIComponent((it.tags && it.tags[0]) || "计量 校准");

    const qualifiers = it.type === "中标公告"
      ? `<h4>中标信息</h4><p>中标（成交）供应商：<b>${esc(it.winner || "—")}</b>；中标（成交）金额：<b>${money(it.budget)}</b>。现将中标结果予以公示，公示期按相关法律法规执行。</p>`
      : `<h4>申请人资格要求</h4><p>1. 满足《中华人民共和国政府采购法》第二十二条规定；<br>
         2. 具备履行本合同所必需的专业技术能力，涉及计量检定/校准服务的应取得相应法定计量检定机构授权或 CNAS 实验室认可资质，且在有效期内；<br>
         3. 具有依法缴纳税收和社会保障资金的良好记录，参加政府采购活动前三年内无重大违法记录；<br>
         4. 本项目不接受联合体投标（具体要求以原始招标文件为准）。</p>`;

    const isWin = it.type === "中标公告";
    $("detailBody").innerHTML = `
      ${it.isDemo ? '<div class="demo-note">提示：本条为真实公告格式的示例数据，具体条款请以来源平台原始公告为准。</div>' : ""}
      <h2 class="detail-title">${esc(it.title)}</h2>
      <div class="detail-meta">
        <div><span>项目编号：</span><b>${esc(it.projectCode || it.id)}</b></div>
        <div><span>公告类型：</span><b>${esc(it.type)}</b></div>
        <div><span>所在地区：</span><b>${esc(it.region)}</b></div>
        <div><span>业务领域：</span><b>${esc(it.category)}</b></div>
        <div><span>${isWin ? "中标金额" : "预算金额"}：</span><b class="amount">${money(it.budget)}</b></div>
        <div><span>采购方式：</span><b>${esc(it.method || "—")}</b></div>
        <div><span>发布日期：</span><b>${esc(it.publishDate)}</b></div>
        <div><span>投标截止：</span><b>${esc(it.deadline || "—")}</b></div>
        <div><span>采购人：</span><b>${esc(it.buyer)}</b></div>
        <div><span>采购代理：</span><b>${esc(it.agency || "—")}</b></div>
      </div>
      <div class="detail-tags">${(it.tags || []).map(t => `<span class="tag-mini"># ${esc(t)}</span>`).join("")}</div>
      <div class="detail-section"><h4>项目概况 / 采购需求</h4><p>${esc(it.summary)}</p></div>
      <div class="detail-section">${qualifiers}</div>
      ${!isWin ? `<div class="detail-section"><h4>获取文件与递交投标</h4><p>符合资格的供应商可在公告发布之日起至投标截止时间前，通过来源平台获取采购文件并按期递交响应文件。开标时间及地点以采购文件为准。公告期限：自本公告发布之日起 5 个工作日。</p></div>` : ""}
      <div class="detail-section"><h4>联系方式</h4><p>采购人：${esc(it.buyer)}　｜　联系人：${esc(it.contact || "—")}　｜　电话：${esc(it.phone || "—")}<br>地址：${esc(it.address || "—")}</p></div>
      <div class="detail-actions">
        <button class="btn ${isFav ? "btn-soft" : "btn-outline"}" onclick="toggleFav('${esc(it.id)}');openDetail('${esc(it.id)}')">${isFav ? "★ 已收藏" : "☆ 收藏公告"}</button>
        <a class="btn btn-primary" href="${esc(sourceLink)}" target="_blank" rel="noopener">前往来源平台核验 →</a>
        <span style="margin-left:auto;align-self:center;font-size:12px;color:var(--text-muted)">来源：${esc(it.source || "—")}</span>
      </div>`;
    openModal("detailModal");
  }

  /* ---------- 收藏 / 订阅 ---------- */
  function toggleFav(id) {
    if (state.favs.has(id)) { state.favs.delete(id); toast("已取消收藏"); }
    else { state.favs.add(id); toast("已加入收藏"); }
    saveFavs();
    renderList();
  }
  function openFavorites() {
    $("listModalTitle").textContent = "我的收藏";
    const items = state.data.filter(it => state.favs.has(it.id));
    $("listModalBody").innerHTML = items.length ? `
      <div class="simple-list">${items.map(it => `
        <div class="simple-item">
          <div class="simple-item-main" style="cursor:pointer" onclick="closeModal('listModal');openDetail('${esc(it.id)}')">
            <b>${esc(it.title)}</b>
            <small>${esc(it.region)} · ${esc(it.type)} · ${esc(it.publishDate)}</small>
          </div>
          <button class="btn btn-ghost btn-sm" onclick="toggleFav('${esc(it.id)}');openFavorites()">移除</button>
        </div>`).join("")}</div>` : `<div class="simple-empty">还没有收藏的公告，点击公告右侧的 ☆ 即可收藏</div>`;
    openModal("listModal");
  }
  function openSubscribe() {
    $("listModalTitle").textContent = "关键词订阅";
    renderSubscribeBody();
    openModal("listModal");
  }
  function renderSubscribeBody() {
    const add = `<div class="sub-add"><input class="input" id="subInput" placeholder="输入关注关键词，如 压力表、CNAS" onkeydown="if(event.key==='Enter')addSub()" /><button class="btn btn-primary" onclick="addSub()">添加</button></div>`;
    const list = state.subs.length ? `<div class="simple-list">${state.subs.map((k, i) => `
      <div class="simple-item">
        <div class="simple-item-main"><b>${esc(k)}</b><small>匹配公告 ${state.data.filter(it => (it.title + it.summary + (it.tags || []).join(" ")).toLowerCase().includes(k.toLowerCase())).length} 条</small></div>
        <button class="btn btn-ghost btn-sm" onclick="removeSub(${i})">删除</button>
      </div>`).join("")}</div>` : `<div class="simple-empty">暂无订阅关键词，添加后匹配的公告会自动标记「订阅匹配」</div>`;
    $("listModalBody").innerHTML = add + list;
  }
  async function addSub() {
    const v = ($("subInput").value || "").trim();
    if (!v) return;
    if (state.subs.includes(v)) { toast("该关键词已订阅"); return; }
    if (state.serverMode) {
      try { const r = await api("/api/subscriptions", { method: "POST", body: JSON.stringify({ keyword: v }) }); state.subs = r.items || []; }
      catch (e) { toast("订阅失败：" + e.message); return; }
    } else { state.subs.push(v); saveSubs(); }
    renderSubscribeBody(); renderList(); toast("已添加订阅：" + v);
  }
  async function removeSub(i) {
    const kw = state.subs[i];
    if (state.serverMode) {
      try { const r = await api("/api/subscriptions?keyword=" + encodeURIComponent(kw), { method: "DELETE" }); state.subs = r.items || []; }
      catch (e) { toast("删除失败：" + e.message); return; }
    } else { state.subs.splice(i, 1); saveSubs(); }
    renderSubscribeBody(); renderList();
  }

  /* ---------- 后台鉴权 ---------- */
  function openAdminLogin() {
    if (state.admin) { switchView("admin"); return; }
    $("loginError").classList.add("hidden");
    $("loginPass").value = "";
    openModal("loginModal");
    setTimeout(() => $("loginUser").focus(), 60);
  }
  async function submitLogin(e) {
    e.preventDefault();
    const u = $("loginUser").value.trim(), p = $("loginPass").value;
    if (state.serverMode) {
      try {
        const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ username: u, password: p }) });
        state.token = r.token; state.admin = true;
        try { sessionStorage.setItem(SS_TOKEN, r.token); } catch (err) {}
      } catch (err) { $("loginError").textContent = err.message; $("loginError").classList.remove("hidden"); return; }
    } else {
      if (u === CFG.adminUser && p === CFG.adminPass) {
        state.admin = true;
        try { sessionStorage.setItem(SS_ADMIN, "1"); } catch (err) {}
      } else { $("loginError").textContent = "账号或密码不正确"; $("loginError").classList.remove("hidden"); return; }
    }
    closeModal("loginModal");
    switchView("admin");
    toast("登录成功，欢迎进入管理后台");
  }
  function adminLogout() {
    state.admin = false; state.token = "";
    try { sessionStorage.removeItem(SS_ADMIN); sessionStorage.removeItem(SS_TOKEN); } catch (e) {}
    switchView("portal");
    toast("已退出登录");
  }
  function switchView(v) {
    if (v === "admin" && !state.admin) { openAdminLogin(); return; }
    $("portalView").classList.toggle("hidden", v !== "portal");
    $("adminView").classList.toggle("hidden", v !== "admin");
    document.querySelectorAll(".nav-link").forEach(a => a.classList.remove("active"));
    if (v === "portal") {
      document.querySelector('.nav-link[data-nav="home"]').classList.add("active");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      renderAdminTable();
      switchAdminTab("notices");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  /* ---------- 后台标签 ---------- */
  function switchAdminTab(tab) {
    document.querySelectorAll(".admin-tab").forEach(el => el.classList.toggle("active", el.dataset.tab === tab));
    $("adminTabNotices").classList.toggle("hidden", tab !== "notices");
    $("adminTabSources").classList.toggle("hidden", tab !== "sources");
    $("adminTabCoverage").classList.toggle("hidden", tab !== "coverage");
    if (tab === "sources") loadSources();
    if (tab === "coverage") loadCoverage();
  }

  /* ---------- 数据源与采集 ---------- */
  async function loadSources() {
    if (!state.serverMode) {
      $("sourceGrid").innerHTML = `<div class="source-intro"><strong>当前为静态演示模式</strong><p>数据源接入与自动采集需要运行后端服务（<code>node server.js</code>）。启动后端后刷新页面，即可在此配置招标网、寻标网 API 凭证并一键采集。</p></div>`;
      $("syncLogs").innerHTML = `<div class="log-item">暂无采集日志（需后端服务）</div>`;
      return;
    }
    try {
      const r = await api("/api/config");
      state.serverConfig = r.config;
      renderSourceGrid(r.config.sources);
      await loadLogs();
    } catch (e) { toast("加载数据源配置失败：" + e.message); }
  }
  function renderSourceGrid(sources) {
    const order = ["zhaobiao", "xunbiao", "ccgp"];
    $("sourceGrid").innerHTML = order.map(key => {
      const s = sources[key];
      if (!s) return "";
      const status = !s.enabled ? `<span class="source-status off">已停用</span>` :
        s.hasKey || key === "ccgp" ? `<span class="source-status ready">${key === "ccgp" ? "公开可用" : "凭证已配置"}</span>` :
        `<span class="source-status wait">待配置凭证</span>`;
      return `
      <div class="source-card" data-source="${key}">
        <div class="source-card-head">
          <h3>${esc(s.name)}</h3>
          <label class="source-toggle"><input type="checkbox" id="srcEnabled_${key}" ${s.enabled ? "checked" : ""} /> 启用</label>
          ${status}
        </div>
        <p class="source-desc">${esc(s.note || "")}</p>
        <div class="source-field">
          <label>接口地址</label>
          <input class="input" id="srcEndpoint_${key}" value="${esc(s.endpoint || "")}" />
        </div>
        <div class="source-field">
          <label>API Key / 凭证 ${s.hasKey ? "（已保存，留空则保持不变）" : ""}</label>
          <input class="input" id="srcKey_${key}" type="password" placeholder="${key === "ccgp" ? "无需凭证" : "粘贴平台分配的 API Key"}" />
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-soft btn-sm source-save" onclick="saveSource('${key}')">保存配置</button>
          ${s.enabled ? `<button class="btn btn-outline btn-sm" onclick="runSync('${key}')">测试采集</button>` : ""}
        </div>
      </div>`;
    }).join("");
  }
  async function saveSource(key) {
    if (!state.serverMode) { toast("需先启动后端服务"); return; }
    const payload = { sources: {} };
    payload.sources[key] = {
      enabled: $("srcEnabled_" + key).checked,
      endpoint: $("srcEndpoint_" + key).value.trim(),
      apiKey: $("srcKey_" + key).value.trim()
    };
    try {
      const r = await api("/api/config", { method: "PUT", body: JSON.stringify(payload) });
      state.serverConfig = r.config;
      renderSourceGrid(r.config.sources);
      toast("数据源配置已保存");
    } catch (e) { toast("保存失败：" + e.message); }
  }
  async function runSync(source) {
    if (!state.serverMode) { toast("需先启动后端服务"); return; }
    $("syncStatus").textContent = "采集中，请稍候…";
    try {
      const r = await api("/api/sync", { method: "POST", body: JSON.stringify({ source: source || undefined }) });
      const rep = r.report;
      const msg = "新增 " + rep.added + " 条，更新 " + rep.updated + " 条，跳过 " + rep.skipped + " 个渠道";
      $("syncStatus").textContent = msg;
      await refreshData(); renderList(); renderStats(); renderAdminTable();
      await loadLogs();
      toast("采集完成：" + msg);
    } catch (e) { $("syncStatus").textContent = "采集失败"; toast("采集失败：" + e.message); }
  }
  async function loadLogs() {
    if (!state.serverMode) return;
    try {
      const r = await api("/api/logs");
      $("syncLogs").innerHTML = r.items.length ? r.items.map(l => {
        const rep = l.report || {};
        const detail = (rep.sources || []).map(s => `${s.name}: ${s.status === "ok" ? ("抓取" + (s.fetched || 0) + " / 新增" + (s.added || 0)) : (s.message || s.status)}`).join("；");
        return `<div class="log-item"><b>${esc(l.time.replace("T", " ").slice(0, 19))}</b>　新增 ${rep.added || 0} 条 / 更新 ${rep.updated || 0} 条<br>${esc(detail)}</div>`;
      }).join("") : `<div class="log-item">尚无采集记录，点击「立即采集全部」开始</div>`;
    } catch (e) { /* ignore */ }
  }

  /* ---------- 覆盖地区配置 ---------- */
  async function loadCoverage() {
    if (!state.serverMode) {
      $("coverageRegions").innerHTML = `<span style="color:var(--text-muted);font-size:12.5px">需启动后端服务后方可配置采集覆盖地区</span>`;
      return;
    }
    try {
      const r = await api("/api/config");
      state.serverConfig = r.config;
      const sel = r.config.coveredRegions || [];
      $("coverageRegions").innerHTML = REGIONS.map(rg => `<button class="chip ${sel.includes(rg) ? "active" : ""}" data-val="${rg}" onclick="toggleCoverageChip('${rg}')">${rg.replace(/(省|市|自治区)$/, "")}</button>`).join("");
      $("cfgKeywords").value = (r.config.keywords || []).join(", ");
      $("cfgInterval").value = String(r.config.syncIntervalMin || 60);
    } catch (e) { toast("加载配置失败：" + e.message); }
  }
  function toggleCoverageChip(rg) {
    const el = document.querySelector("#coverageRegions .chip[data-val='" + rg + "']");
    if (el) el.classList.toggle("active");
  }
  async function saveApiBase() {
    const v = ($("apiBaseInput").value || "").trim().replace(/\/+$/, "");
    try { localStorage.setItem(LS_API_BASE, v); } catch (e) {}
    state.apiBase = v;
    toast("正在连接后端服务…");
    await init();
  }
  function selectAllCoverage() { document.querySelectorAll("#coverageRegions .chip").forEach(el => el.classList.add("active")); }
  function clearCoverage() { document.querySelectorAll("#coverageRegions .chip").forEach(el => el.classList.remove("active")); }
  async function saveCoverage() {
    if (!state.serverMode) { toast("需先启动后端服务"); return; }
    const regions = [...document.querySelectorAll("#coverageRegions .chip.active")].map(el => el.dataset.val);
    const keywords = $("cfgKeywords").value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const interval = Number($("cfgInterval").value || 60);
    try {
      await api("/api/config", { method: "PUT", body: JSON.stringify({ coveredRegions: regions, keywords, syncIntervalMin: interval }) });
      toast(regions.length ? "已保存：仅采集 " + regions.length + " 个地区" : "已保存：采集全国");
    } catch (e) { toast("保存失败：" + e.message); }
  }

  /* ---------- 后台表格与编辑 ---------- */
  function renderAdminTable() {
    const kw = ($("adminSearch").value || "").trim().toLowerCase();
    const list = state.data.filter(it => !kw || (it.title + it.buyer + it.region + (it.projectCode || "")).toLowerCase().includes(kw))
      .sort((a, b) => (b.publishDate || "").localeCompare(a.publishDate || ""));
    $("adminTotal").textContent = state.data.length;
    $("adminTender").textContent = state.data.filter(x => x.type === "招标公告").length;
    $("adminWin").textContent = state.data.filter(x => x.type === "中标公告").length;
    $("adminDemo").textContent = state.data.filter(x => x.isDemo).length;

    $("adminTableBody").innerHTML = list.map(it => `
      <tr>
        <td class="notice-code">${esc(it.id)}</td>
        <td class="t-title">${esc(it.title)}</td>
        <td><span class="badge ${badgeClass(it.type)}">${esc(it.type)}</span></td>
        <td>${esc(it.region)}</td>
        <td class="amount">${money(it.budget)}</td>
        <td>${esc(it.publishDate)}</td>
        <td>${esc(it.source || "—")}</td>
        <td class="t-ops">
          <button class="btn btn-soft" onclick="openEditor('${esc(it.id)}')">编辑</button>
          <button class="btn btn-danger" onclick="deleteNotice('${esc(it.id)}')">删除</button>
        </td>
      </tr>`).join("") || `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:30px">暂无数据</td></tr>`;
  }
  function openEditor(id) {
    const it = id ? state.data.find(x => x.id === id) : null;
    $("editorTitle").textContent = it ? "编辑公告" : "新增公告";
    $("edId").value = it ? it.id : "";
    $("edTitle").value = it ? it.title : "";
    $("edProjectCode").value = it ? (it.projectCode || "") : "";
    $("edType").value = it ? it.type : "招标公告";
    $("edCategory").value = it ? it.category : "仪器校准";
    $("edRegion").value = it ? it.region : "北京市";
    $("edMethod").value = it ? (it.method || "公开招标") : "公开招标";
    $("edBudget").value = it ? (it.budget || "") : "";
    $("edBuyer").value = it ? it.buyer : "";
    $("edAgency").value = it ? (it.agency || "") : "";
    $("edSource").value = it ? (it.source || "中国政府采购网") : "中国政府采购网";
    $("edPublishDate").value = it ? it.publishDate : new Date().toISOString().slice(0, 10);
    $("edDeadline").value = it ? (it.deadline || "") : "";
    $("edWinner").value = it ? (it.winner || "") : "";
    $("edContact").value = it ? (it.contact || "") : "";
    $("edPhone").value = it ? (it.phone || "") : "";
    $("edTags").value = it ? (it.tags || []).join(", ") : "";
    $("edSummary").value = it ? it.summary : "";
    openModal("editorModal");
  }
  async function submitEditor(e) {
    e.preventDefault();
    const id = $("edId").value;
    const obj = {
      id: id || "JB-" + Date.now(),
      projectCode: $("edProjectCode").value.trim(),
      title: $("edTitle").value.trim(),
      type: $("edType").value,
      category: $("edCategory").value,
      region: $("edRegion").value,
      method: $("edMethod").value,
      budget: Number($("edBudget").value || 0),
      buyer: $("edBuyer").value.trim(),
      agency: $("edAgency").value.trim(),
      source: $("edSource").value.trim() || "中国政府采购网",
      publishDate: $("edPublishDate").value,
      deadline: $("edDeadline").value,
      winner: $("edWinner").value.trim(),
      contact: $("edContact").value.trim(),
      phone: $("edPhone").value.trim(),
      tags: $("edTags").value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      summary: $("edSummary").value.trim(),
      isDemo: false
    };
    try {
      if (state.serverMode) {
        await api(id ? "/api/notices/" + encodeURIComponent(id) : "/api/notices", { method: id ? "PUT" : "POST", body: JSON.stringify(obj) });
        await refreshData();
      } else {
        if (id) { const idx = state.data.findIndex(x => x.id === id); if (idx >= 0) state.data[idx] = obj; }
        else state.data.unshift(obj);
        saveData();
      }
      closeModal("editorModal");
      renderAdminTable(); renderList(); renderStats();
      toast(state.sharedMode
        ? (id ? "公告已更新（仅本地生效，刷新后恢复共享数据）" : "公告已新增（仅本地生效，刷新后恢复共享数据）")
        : (id ? "公告已更新" : "公告已新增"));
    } catch (err) { toast("保存失败：" + err.message); }
  }
  async function deleteNotice(id) {
    if (!confirm("确定删除该条公告？此操作不可撤销。")) return;
    try {
      if (state.serverMode) { await api("/api/notices/" + encodeURIComponent(id), { method: "DELETE" }); await refreshData(); }
      else { state.data = state.data.filter(x => x.id !== id); saveData(); }
      state.favs.delete(id); saveFavs();
      renderAdminTable(); renderList(); renderStats();
      toast("公告已删除");
    } catch (err) { toast("删除失败：" + err.message); }
  }
  async function resetDemoData() {
    if (!confirm("将清空当前数据并恢复为内置示例数据，确定继续？")) return;
    if (state.serverMode) { toast("服务端模式请通过「批量导入」恢复示例数据"); return; }
    state.data = JSON.parse(JSON.stringify(window.JBT_SEED_DATA || []));
    saveData(); renderAdminTable(); renderList(); renderStats();
    toast("已恢复示例数据");
  }

  /* ---------- 导入 / 导出 ---------- */
  const CSV_FIELDS = ["id", "projectCode", "title", "type", "category", "region", "buyer", "agency", "budget", "method", "publishDate", "deadline", "source", "tags", "summary", "winner", "contact", "phone"];
  function csvCell(v) {
    const s = Array.isArray(v) ? v.join("|") : String(v == null ? "" : v);
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function parseCsvLine(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q;
      } else if (c === "," && !q) { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }
  function exportData(fmt) {
    const name = "计标通_招投标数据_" + new Date().toISOString().slice(0, 10);
    let content, blob;
    if (fmt === "json") {
      content = JSON.stringify(state.data, null, 2);
      blob = new Blob(["\ufeff" + content], { type: "application/json;charset=utf-8" });
    } else {
      const lines = [CSV_FIELDS.join(",")];
      state.data.forEach(it => lines.push(CSV_FIELDS.map(f => csvCell(it[f])).join(",")));
      blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name + "." + fmt;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("已导出 " + state.data.length + " 条数据");
  }
  async function handleImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const text = String(reader.result).replace(/^\ufeff/, "");
        let rows = [];
        if (file.name.toLowerCase().endsWith(".json")) {
          const arr = JSON.parse(text);
          if (!Array.isArray(arr)) throw new Error("JSON 需为数组");
          rows = arr;
        } else {
          const lines = text.split(/\r?\n/).filter(l => l.trim());
          const headers = parseCsvLine(lines[0]).map(h => h.trim());
          rows = lines.slice(1).map(l => {
            const vals = parseCsvLine(l); const o = {};
            headers.forEach((h, i) => { o[h] = vals[i]; });
            return o;
          });
        }
        let added = 0;
        for (const r of rows) {
          if (!r.title) continue;
          const obj = {
            id: r.id || "JB-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
            projectCode: r.projectCode || "", title: String(r.title).trim(),
            type: TYPES.includes(r.type) ? r.type : "招标公告",
            category: CATEGORIES.includes(r.category) ? r.category : "仪器校准",
            region: r.region || "北京市", buyer: r.buyer || "—", agency: r.agency || "",
            budget: Number(r.budget || 0), method: r.method || "公开招标",
            publishDate: r.publishDate || new Date().toISOString().slice(0, 10),
            deadline: r.deadline || "", source: r.source || "中国政府采购网",
            tags: String(r.tags || "").split(/[|，,]/).map(s => s.trim()).filter(Boolean),
            summary: r.summary || "", winner: r.winner || "",
            contact: r.contact || "", phone: r.phone || "", isDemo: false
          };
          if (state.serverMode) {
            const exists = state.data.some(x => x.id === obj.id);
            await api(exists ? "/api/notices/" + encodeURIComponent(obj.id) : "/api/notices", { method: exists ? "PUT" : "POST", body: JSON.stringify(obj) });
          } else {
            const idx = state.data.findIndex(x => x.id === obj.id);
            if (idx >= 0) state.data[idx] = obj; else state.data.unshift(obj);
          }
          added++;
        }
        if (state.serverMode) await refreshData(); else saveData();
        renderAdminTable(); renderList(); renderStats();
        toast("成功导入 " + added + " 条公告");
      } catch (err) { toast("导入失败：" + err.message); }
      e.target.value = "";
    };
    reader.readAsText(file, "utf-8");
  }

  /* ---------- 弹窗与滚动 ---------- */
  function openModal(id) { $(id).classList.remove("hidden"); document.body.style.overflow = "hidden"; }
  function closeModal(id) { $(id).classList.add("hidden"); if (!document.querySelector(".modal-backdrop:not(.hidden)")) document.body.style.overflow = ""; }
  function scrollToList() { $("listSection").scrollIntoView({ behavior: "smooth", block: "start" }); }
  function scrollToStats() { $("dashboardSection").scrollIntoView({ behavior: "smooth", block: "start" }); }
  function toggleMobileFilters() { $("filterPanel").classList.toggle("open"); }

  /* ---------- 全局挂载 ---------- */
  Object.assign(window, {
    switchView, resetFilters, scrollToList, scrollToStats, toggleChip, toggleRegion, clearRegions,
    clearTag, onFilterChange, applyHeroSearch, quickSearch, goPage, openDetail, toggleFav,
    openFavorites, openSubscribe, addSub, removeSub, openAdminLogin, submitLogin,
    adminLogout, switchAdminTab, saveSource, runSync, toggleCoverageChip, selectAllCoverage,
    clearCoverage, saveCoverage, saveApiBase, openEditor, submitEditor, deleteNotice, resetDemoData,
    exportData, handleImport, openModal, closeModal, toggleMobileFilters
  });

  /* ---------- 初始化 ---------- */
  async function init() {
    loadFavs(); loadSubs(); initFilters();
    try { state.token = sessionStorage.getItem(SS_TOKEN) || ""; } catch (e) {}
    try { state.apiBase = localStorage.getItem(LS_API_BASE) || ""; } catch (e) {}
    if ($("apiBaseInput")) $("apiBaseInput").value = state.apiBase;
    state.serverMode = false;

    // 探测后端 API
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(state.apiBase + "/api/health", { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const h = await res.json();
        if (h && h.ok && h.mode === "server") state.serverMode = true;
      }
    } catch (e) { /* 静态模式 */ }

    const badge = $("modeBadge");
    if (state.serverMode) {
      badge.innerHTML = "<i></i> 云端共享模式";
      badge.style.color = "var(--green)";
      badge.style.background = "var(--green-bg)";
      try {
        const r = await api("/api/notices?pageSize=5000");
        state.data = r.items || [];
        const sr = await api("/api/subscriptions");
        state.subs = sr.items || [];
      } catch (e) { loadData(); }
      if (state.token) {
        try { await api("/api/auth/me"); state.admin = true; } catch (e) { state.token = ""; }
      }
    } else {
      // 静态模式：优先加载仓库定时更新的共享数据，实现多设备同一份数据
      let sharedLoaded = false;
      try {
        const r = await fetch("shared-data.json?t=" + Date.now(), { cache: "no-store" });
        if (r.ok) {
          const arr = await r.json();
          if (Array.isArray(arr) && arr.length) {
            state.data = arr;
            sharedLoaded = true;
            state.sharedMode = true;
          }
        }
      } catch (e) { /* 无共享文件则回退本地 */ }
      if (!sharedLoaded) loadData();
      badge.innerHTML = sharedLoaded ? "<i></i> 共享数据模式" : "<i></i> 本地演示模式";
      badge.title = sharedLoaded
        ? "数据来自仓库定时采集的共享库，所有设备一致；每 6 小时自动更新"
        : "静态站点模式：启动 node server.js 后可启用云端共享与自动采集";
      try { state.admin = sessionStorage.getItem(SS_ADMIN) === "1"; } catch (e) {}
    }

    syncFilterUI(); renderList(); renderStats();
    if (state.admin) $("adminEntryBtn").textContent = "进入后台";
    // 登录弹窗提示随模式调整
    $("loginDefaultHint").textContent = state.serverMode
      ? "服务端模式：账号以服务器配置为准（默认 admin / jbt2026，可在 config.json 修改）"
      : "本地演示账号：admin / jbt2026（可在 data.js 中修改）";
  }
  init();
})();
