'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Windows 打包后裁剪：dxcompiler.dll（约 24.6 MB）只用于 WebGPU / DirectX 着色器编译（Dawn）。
 * Send King 的界面是纯 DOM/CSS，不请求 WebGPU；在无该 DLL 的运行环境中已实测可正常启动、渲染与截图。
 * 裁剪后能直接减小 Windows 免安装 exe 压缩前的体积，其它平台不包含此文件。
 */
module.exports = async function afterPack(context) {
  if (!context || context.electronPlatformName !== 'win32') return;
  const target = path.join(context.appOutDir, 'dxcompiler.dll');
  try {
    fs.rmSync(target, { force: true });
  } catch {
    /* ignore */
  }
  // Windows 便携版在 afterPack 之后才由 NSIS 目标读取 portable.nsi 模板；
  // 这里给模板打上「解压目录缓存」补丁，避免每次打开都重新解压约 300 MB。
  const { patchPortableTemplate } = require('./patch-portable.cjs');
  patchPortableTemplate();
};