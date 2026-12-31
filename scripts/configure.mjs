// GitHub Actions Secrets / Workers Builds 可设置 D1_DATABASE_ID，无需提交数据库 ID。
// 这里只设置资源标识；绝不读取或打印 Cloudflare API 密钥。
import { readFileSync, writeFileSync } from 'node:fs';
const path = new URL('../wrangler.jsonc', import.meta.url);
const source = readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, '');
const config = JSON.parse(source);
const database = config.d1_databases?.find(item => item.binding === 'DB');
if (!database) throw new Error('wrangler.jsonc 中缺少 DB 绑定。');
const id = process.env.D1_DATABASE_ID || database.database_id;
if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id || '') || id === '00000000-0000-0000-0000-000000000000') {
  throw new Error('请在 GitHub Actions Secrets 或 Workers Builds 添加 D1_DATABASE_ID，或把 wrangler.jsonc 中的 database_id 替换成真实 D1 数据库 ID。');
}
database.database_id = id;
writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
console.log('✓ Workers D1 绑定 DB 已配置');
