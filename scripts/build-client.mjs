import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
const compiled = ts.transpileModule(readFileSync('src/client/app.ts', 'utf8'), {
  fileName: 'app.ts', reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
});
if (compiled.diagnostics?.some(item => item.category === ts.DiagnosticCategory.Error)) throw new Error('浏览器 TypeScript 编译失败');
writeFileSync('public/app.js', '// 此文件由 src/client/app.ts 生成，请勿手动编辑。\n' + compiled.outputText);
console.log('✓ 浏览器 TypeScript 已编译到 public/app.js');
