#!/usr/bin/env node
// 组装移动端（Android / iOS）Capacitor 工程的 Web 资源：
//   mobile/www                 —— Capacitor webDir（启动壳页面）
//   mobile/www/nodejs          —— 内嵌 Node 运行时执行的项目（核心协议 + 渲染层 + package.json）
// 不涉及任何打包动作；真正的 APK / IPA 由 GitHub Actions 构建。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const out = path.join(root, 'mobile', 'www');
const nodeDir = path.join(out, 'nodejs');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(nodeDir, 'renderer'), { recursive: true });

// 1) Capacitor 启动壳
fs.copyFileSync(path.join(root, 'src', 'mobile', 'shell', 'index.html'), path.join(out, 'index.html'));
fs.copyFileSync(path.join(root, 'src', 'mobile', 'shell', 'brand.png'), path.join(out, 'brand.png'));

// 2) 渲染层（与桌面端同一套界面）
for (const f of ['index.html', 'styles.css', 'app.js', 'brand.png']) {
  fs.copyFileSync(path.join(root, 'src', 'renderer', f), path.join(nodeDir, 'renderer', f));
}

// 3) Node 核心协议（与桌面端同一套代码）
const core = ['util.js', 'config.js', 'discovery.js', 'token.js', 'transfer.js', 'http.js', 'network-info.js', 'app.js', 'updater.js', 'version.js'];
for (const f of core) {
  fs.copyFileSync(path.join(root, 'src', 'main', f), path.join(nodeDir, f));
}

// 4) 移动端 Node 入口
fs.copyFileSync(path.join(root, 'src', 'mobile', 'node', 'index.js'), path.join(nodeDir, 'index.js'));

// 4b) @capawesome/capacitor-nodejs 要求的 package.json（main 指向入口脚本）
fs.writeFileSync(
  path.join(nodeDir, 'package.json'),
  JSON.stringify({ name: 'send-king-mobile-node', version: pkg.version, private: true, main: 'index.js' }, null, 2) + '\n'
);

// 防回归：内嵌 Node 运行时没有 npm 安装步骤，所有相对 require 必须在拷贝后的 nodejs 目录里存在
for (const f of [...core, 'index.js']) {
  const src = fs.readFileSync(path.join(nodeDir, f), 'utf8');
  for (const m of src.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
    const req = m[1];
    const candidates = [req, `${req}.js`, path.join(req, 'index.js')].map((p) => path.join(nodeDir, p));
    if (!candidates.some((p) => fs.existsSync(p) && fs.statSync(p).isFile())) {
      throw new Error(`[build-mobile] ${f} requires ./${req}, but it is missing from mobile/www/nodejs`);
    }
  }
}

console.log(`[build-mobile] prepared ${path.relative(root, out)} (v${pkg.version})`);