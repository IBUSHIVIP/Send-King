'use strict';

// 移动端（Android / iOS）Node 运行时入口。
// 由 @capawesome/capacitor-nodejs 在应用启动时自动执行：启动同一套本地 HTTP 服务，
// Capacitor 的 WebView 壳页面（mobile/www/index.html）随后会跳转到
// http://127.0.0.1:<SK_PORT>/ 显示界面。核心协议与桌面端完全共用 src/main 的代码。

const path = require('node:path');

let dataDir = '';
try {
  // 内置于运行时的桥接模块（仅移动端运行时存在）
  const { app } = require('bridge');
  dataDir = app.datadir();
} catch {
  dataDir = process.env.SK_DATA_DIR || path.join(process.cwd(), 'sendking-data');
}

const PORT = Number(process.env.SK_PORT) || 45871;
process.env.SK_PORT = String(PORT);
process.env.SK_DATA_DIR = dataDir;
process.env.SK_SAVE_DIR = process.env.SK_SAVE_DIR || path.join(dataDir, 'Send King');
process.env.SK_RENDERER_DIR = path.join(__dirname, 'renderer');
process.env.SK_KIND = process.env.SK_KIND || 'phone';
process.env.SK_VERSION = require('./package.json').version;
// Android 原生层写入的真实 Wi-Fi / 以太网信息（防止 nodejs-mobile 的 os.networkInterfaces() 返回不全）
process.env.SK_ANDROID_NET_FILE = path.join(dataDir, 'android-network.json');
// 原生层写入的系统设备名（Android/iOS 的 hostname 通常是 localhost，不能直接当设备名）
process.env.SK_DEVICE_INFO_FILE = path.join(dataDir, 'device-info.json');

const { SendKingApp } = require('./app');
const { UpdateManager } = require('./updater');

// nodejs-mobile 上 process.platform 为 android / ios（部分构建可能报 darwin）
const platform = process.platform === 'android' ? 'android' : 'ios';

async function main() {
  const sk = new SendKingApp({ dataDir });
  sk.setUpdater(
    new UpdateManager({
      currentVersion: process.env.SK_VERSION,
      platform,
      arch: process.arch,
      // Android 支持应用内下载 APK 并调起系统安装程序；iOS 仍未签名分发包，只能打开发布页
      apk: platform === 'android',
      updateDir: path.join(dataDir, 'updates'),
      onChange: () => sk.push(),
    })
  );
  const { port } = await sk.start();
  console.log(`[sendking] mobile node runtime ready: http://127.0.0.1:${port}`);
  // 启动后自动检查更新；发现新版本时渲染层会弹出带更新说明的升级询问弹窗，失败保持静默
  setTimeout(async () => {
    try {
      await sk.updater.check();
    } catch {
      /* 静默失败 */
    }
  }, 1500);
  // 兜底：移动端运行时不允许进程退出，保持事件循环常驻
  setInterval(() => {}, 1 << 30);
}

main().catch((err) => {
  console.error('[sendking] mobile runtime failed:', err && err.stack ? err.stack : err);
});