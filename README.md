# 星屿备案 · Xingyu Index

一个独立的、非官方的个人网站纪念编号系统。参考趣味备案的产品方向，使用原创界面，不是 `icp.gov.moe` 的镜像、关联机构或政府服务。

> **本站编号不能替代工信部 ICP 备案、公安备案、经营许可或其他法律手续。**

## 功能

- 响应式中文首页；按域名、站点名称、编号查询公开名录；真实统计、分页与空状态。
- 邮箱/昵称/密码注册，登录、退出；服务端会话与私有申请记录。
- 提交站点并生成申请编号；通过 DNS TXT 验证域名所有权。
- 管理员审核或驳回；仅通过的站点公开，申请者可以复制页脚链接代码。
- 数据持久保存在 **Cloudflare D1**，不是浏览器 localStorage，也没有伪造的「已收录」示例数据。

## Cloudflare Pages 部署（GitHub 集成，推荐）

### 1. 创建 Pages 项目

在 Cloudflare 控制台进入 **Workers & Pages → Create application → Pages → Connect to Git**，选择本仓库 `wcvjk8tnz8-create/xingyu-icp`。注意选择 **Pages**，不是 Workers 应用，也不要只上传 `public/` 目录（否则不会包含服务器接口）。

| 设置 | 值 |
| --- | --- |
| Production branch | `main` |
| Framework preset | `None` |
| Root directory | 留空（仓库根目录） |
| Build command | `npm run build` |
| Build output directory | `public` |
| 环境变量 | `NODE_VERSION` = `22.23.5` |

`functions/api/[[path]].js` 位于仓库根目录，Pages 会自动构建 Functions。`public/_routes.json` 只将 `/api/*` 交给 Functions，静态页面不会消耗动态调用。网站暂时未绑定数据库时会提示配置问题，不会假装申请成功。

### 2. 创建数据库并初始化

1. 控制台 **Storage & Databases → D1 → Create database**，创建 `xingyu-icp-db`。
2. 进入此数据库的 Console，执行仓库文件 [`migrations/0001.sql`](migrations/0001.sql) 的全部 SQL。
3. 回到 Pages 项目 **Settings → Bindings → Add → D1 database**：
   - Variable name / Binding name：**`DB`**（大写）。
   - Database：选择 `xingyu-icp-db`。
4. 保存后在 Deployments 中 **Retry deployment / Redeploy**。绑定在重新部署后才会生效。

生产环境与 Preview 可分别绑定不同数据库。不要让不可信分支的预览部署访问生产数据库。数据库 ID 是资源标识，不是 API 密钥；本项目运行不需要 GitHub 或 Cloudflare API 令牌。

### 3. 设置管理员

先在部署后的网站注册自己的账号，再回到 D1 Console 执行（换成自己的注册邮箱）：

```sql
UPDATE users SET is_admin = 1 WHERE email = 'owner@example.com';
```

邮箱会按小写保存。退出再登录，进入「审核台」。**首个注册用户不会自动成为管理员**，避免公开部署时被抢占。

申请者添加 `_xingyu-icp.<完整域名>` 的 TXT 记录并完成验证，管理员才可以通过申请。DNS 控制台的主机名通常需要去掉所属 zone 后缀，例如 `notes.example.com` 在 `example.com` 区域中填写 `_xingyu-icp.notes`；TXT 的值从申请记录完整复制。DNS 验证使用固定的 Cloudflare DNS-over-HTTPS 服务，不抓取申请者提供的网址。

## 本地开发与检查

要求 Node.js **22.19+**。

```sh
npm ci
npm test
npm run build
npm run dev
```

`npm run dev` 在 `http://localhost:8788` 启动静态页面和真实接口，使用 Node 内置 SQLite 创建 `local.sqlite`，不需要 Cloudflare 账号。此服务仅用于开发，不是生产运行方式或完整的 Cloudflare 运行时仿真。可通过 `PORT` 与 `LOCAL_DB` 调整端口和本地数据库路径，数据库不会提交到 Git。

也可以在支持 workerd 的常规电脑上使用 `npm run dev:pages`，并用 Wrangler 初始化本地 D1。若使用 Wrangler CLI 管理远端数据库，复制 `wrangler.example.jsonc` 为 `wrangler.jsonc`、填入实际 D1 ID 后运行：

```sh
npx wrangler d1 migrations apply xingyu-icp-db --remote
```

无需创建或提交 `wrangler.jsonc` 就能使用上面的 Pages 控制台部署路径。

## 安全与当前边界

- 密码使用随机盐和 PBKDF2，不保存明文密码；会话令牌只通过 HttpOnly Cookie 返回，数据库存其散列。
- HTTPS 上 Cookie 使用 Secure 和 SameSite；写接口做同源校验，查询使用 SQL 参数绑定。
- 私有接口检查登录与所有权；公开接口不暴露账号邮箱、验证值和待审/驳回数据。
- 当前版本**不进行邮箱验证，也不提供密码找回**，注册页会明确提示；请勿复用重要账户密码。
- 当前版本适合小型站点，不提供用户自助编辑已通过记录、付费选靓号、邮件通知或自动内容审查。
- 对外运营时，建议在 Cloudflare 加上 WAF/速率限制，并补充站点运营方联系方式与实际隐私政策；自行审核违法、侵权及冒用站点。

Cloudflare 文档：[Pages Functions](https://developers.cloudflare.com/pages/functions/) · [D1 绑定](https://developers.cloudflare.com/pages/functions/bindings/#d1-databases)。
