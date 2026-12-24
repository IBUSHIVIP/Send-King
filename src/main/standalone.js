'use strict';

/**
 * Headless entry: `node src/main/standalone.js`
 * Starts the Send King device server without Electron and prints its URL.
 * Env: SK_DATA_DIR, SK_NAME, SK_PORT, SK_SAVE_DIR, SK_KIND, SK_DISCOVERY_PORT
 */

const path = require('node:path');
const os = require('node:os');
const { SendKingApp } = require('./app');

async function main() {
  const dataDir = process.env.SK_DATA_DIR || path.join(os.homedir(), '.send-king');
  const app = new SendKingApp({ dataDir });
  const { port } = await app.start();
  const state = app.getState();
  console.log(`Send King (${state.self.name}) 已启动`);
  console.log(`  界面: http://127.0.0.1:${port}/`);
  console.log(`  地址: ${state.self.addresses.map((a) => `http://${a}:${port}/`).join('  ') || '（未发现局域网地址）'}`);
  console.log('按 Ctrl+C 退出');

  const bye = async () => {
    try {
      await app.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

main().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});