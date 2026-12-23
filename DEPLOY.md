# 计标通 · 云端部署指南

本项目为「计量 · 校准招投标信息聚合平台」，零依赖 Node.js 后端 + 静态前端。
源码仓库：`https://github.com/JLZS-888/jibiaotong`

## 一、架构说明
- **GitHub 仓库**：托管源码 + 定时采集工作流
- **Render Web Service**：运行 `node server.js`，提供前台、管理后台与 REST API，关联 GitHub 自动部署
- **GitHub Actions**：每 6 小时调用后端 `/api/sync` 触发采集，绕过 Render 免费层休眠
- **前台访问**：可直接用 Render 分配的地址访问，也可把现有 CloudStudio 静态前台通过「后端服务连接」指向 Render

## 二、部署后端到 Render（免费层）
1. 打开 https://render.com 注册并登录（可用 GitHub 账号授权）
2. 右上角 **New → Blueprint**
3. 关联 `JLZS-888/jibiaotong` 仓库，Render 会自动读取 `render.yaml`
4. 填写环境变量：
   | 变量 | 说明 | 必填 |
   |---|---|---|
   | `ADMIN_USER` | 管理员账号，如 `admin` | 建议 |
   | `ADMIN_PASS` | 管理员密码，设置强密码 | 建议 |
   | `SYNC_TOKEN` | 自定义一串随机字符串，供定时采集鉴权 | 是 |
   | `ZHAOBIAO_API_KEY` | 招标网数据输出 API 凭证 | 可选 |
   | `XUNBIAO_API_KEY` | 寻标网 / 寻标宝 API Key | 可选 |
5. 点 **Apply**，等待约 2-3 分钟部署完成，得到地址如 `https://jibiaotong.onrender.com`
6. 浏览器打开 `https://jibiaotong.onrender.com/api/health`，返回 `{"ok":true,"mode":"server",...}` 即成功

> 也可以在后台「数据源与采集」面板里填 API 凭证，效果等同环境变量。

## 三、启用定时采集（GitHub Actions）
仓库里的工作流文件为 `.github/workflows/sync.yml`（因生成凭证的权限限制，也可能以 `sync-workflow.yml.template` 模板形式存在）。

1. 在 GitHub 仓库 **Settings → Secrets and variables → Actions → New repository secret** 添加两条：
   - `RENDER_URL` = `https://jibiaotong.onrender.com`（你的 Render 地址，不带末尾 `/`）
   - `SYNC_TOKEN` = 与 Render 环境变量中完全相同的值
2. 确保 `.github/workflows/sync.yml` 存在（若只有模板文件，在仓库网页新建 `.github/workflows/sync.yml`，把 `sync-workflow.yml.template` 内容粘贴进去并提交）
3. 在 **Actions** 标签页可手动点 **Run workflow** 立即测试一次

## 四、前台与后端连接
- 方式 A（最简单）：直接访问 Render 地址 `https://jibiaotong.onrender.com`，前后端一体
- 方式 B：保留 CloudStudio 静态前台，进入管理后台 →「数据源与采集」→「后端服务连接」填入 Render 地址，保存后即切换为「云端共享模式」

## 五、数据持久化说明
- Render 免费层**无持久化磁盘**，服务重启或重新部署会丢失 `data/db.json` 中的采集数据、用户配置与订阅
- 代码已支持 `DB_PATH` 环境变量：升级到 Render 付费磁盘（$7/月起）后，把磁盘挂载目录设为 `DB_PATH`即可持久化
- 如需免费方案，可后续改造 `lib/db.js` 接入免费 PostgreSQL（Neon / Supabase）

## 六、常见命令
```bash
npm start          # 本地启动，默认 http://localhost:3000
PORT=8080 node server.js   # 指定端口
```
本地访问后台：右上角「管理后台」，账号密码见 `config.example.json`（或环境变量 `ADMIN_USER` / `ADMIN_PASS`）。
