#!/usr/bin/env node
// 在 CI 打包前把 package.json 的版本号同步到 Android / iOS 原生工程（本地开发不运行）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const [major = 0, minor = 0, patch = 0] = String(pkg.version)
  .split(/[-+]/)[0]
  .split('.')
  .map((n) => parseInt(n, 10) || 0);
const versionCode = major * 10000 + minor * 100 + patch;

// ---- Android ----
const gradleFile = path.join(root, 'android', 'app', 'build.gradle');
if (fs.existsSync(gradleFile)) {
  let s = fs.readFileSync(gradleFile, 'utf8');
  s = s.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  s = s.replace(/versionName\s+"[^"]*"/, `versionName "${pkg.version}"`);
  fs.writeFileSync(gradleFile, s, 'utf8');
  console.log(`[ci-set-version] android: versionName ${pkg.version} / versionCode ${versionCode}`);
}

// ---- iOS ----
const pbxFile = path.join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
if (fs.existsSync(pbxFile)) {
  let s = fs.readFileSync(pbxFile, 'utf8');
  s = s.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${pkg.version};`);
  s = s.replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${versionCode};`);
  fs.writeFileSync(pbxFile, s, 'utf8');
  console.log(`[ci-set-version] ios: MARKETING_VERSION ${pkg.version} / CURRENT_PROJECT_VERSION ${versionCode}`);
}