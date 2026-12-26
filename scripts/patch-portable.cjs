'use strict';

/**
 * Windows 便携版模板补丁：把解压目录改为按版本缓存在 LOCALAPPDATA。
 *
 * electron-builder 自带的 portable 目标每次启动都会把约 300 MB 的完整程序重新解压到
 * %TEMP%\SendKing，退出后再整目录删除，实测仅解压就要约 5.5 秒。这里在打包前给
 * app-builder-lib 的 portable.nsi 模板打补丁：
 *   - 解压到 %LOCALAPPDATA%\SendKing\app-<版本>\，写 .sendking-ready 完成标记；
 *   - 完成标记与主程序都存在时直接启动，不再解压；
 *   - 升级到新版本时解压到新目录，并顺手清理旧版本缓存（被占用的目录跳过）；
 *   - 退出时不删除缓存目录，保留 PORTABLE_EXECUTABLE_* 环境变量和 ExecWait 流程，
 *     应用内无感更新仍然通过 PORTABLE_EXECUTABLE_FILE 原地替换 exe。
 *
 * 该脚本幂等：重复执行会直接跳过。找不到预期模板片段时抛错，避免构建出错误安装包。
 */

const fs = require('node:fs');
const path = require('node:path');

const TEMPLATE = path.join(
  __dirname,
  '..',
  'node_modules',
  'app-builder-lib',
  'templates',
  'nsis',
  'portable.nsi'
);
const MARK = 'SENDKING_PORTABLE_CACHE';

function patchPortableTemplate(templatePath = TEMPLATE) {
  let src = fs.readFileSync(templatePath, 'utf8');
  if (src.includes(MARK)) return { patched: false, reason: 'already-patched' };
  src = src.replace(/\r\n/g, '\n');

  const extractAnchor = '  RMDir /r $INSTDIR\n  SetOutPath $INSTDIR\n';
  const envAnchor = '  System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR"';
  const start = src.indexOf(extractAnchor);
  const envAt = src.indexOf(envAnchor, start);
  if (start < 0 || envAt < 0) {
    throw new Error('portable.nsi 模板结构与预期不一致，无法应用启动缓存补丁');
  }

  const prelude = [
    '  StrCpy $INSTDIR "$LOCALAPPDATA\\SendKing\\app-${VERSION}"',
    '',
    '  ; ' + MARK + ': 按版本缓存解压结果，避免每次启动重新解压约 300 MB 到 TEMP',
    '  CreateDirectory "$LOCALAPPDATA\\SendKing"',
    '  FindFirst $9 $8 "$LOCALAPPDATA\\SendKing\\app-*"',
    '  sendking_cache_loop:',
    '    StrCmp $8 "" sendking_cache_done',
    '    StrCmp $8 "app-${VERSION}" sendking_cache_skip',
    '    RMDir /r "$LOCALAPPDATA\\SendKing\\$8"',
    '  sendking_cache_skip:',
    '    FindNext $9 $8',
    '    Goto sendking_cache_loop',
    '  sendking_cache_done:',
    '  FindClose $9',
    '',
    '  IfFileExists "$INSTDIR\\.sendking-ready" 0 sendking_extract_app',
    '  IfFileExists "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" sendking_cache_ready sendking_extract_app',
    'sendking_extract_app:',
    '  RMDir /r $INSTDIR',
    '  SetOutPath $INSTDIR',
    '',
  ].join('\n');

  const outro = [
    '  FileOpen $9 "$INSTDIR\\.sendking-ready" w',
    '  FileWrite $9 "${VERSION}"',
    '  FileClose $9',
    'sendking_cache_ready:',
    '',
  ].join('\n');

  let out = src.slice(0, start) + prelude + src.slice(start + extractAnchor.length, envAt) + outro + src.slice(envAt);
  out = out.replace(/  SetOutPath \$EXEDIR\n\s*RMDir \/r \$INSTDIR\nSectionEnd/, '  SetOutPath $EXEDIR\nSectionEnd');
  if (out.includes('RMDir /r $INSTDIR\nSectionEnd')) {
    throw new Error('portable.nsi 退出清理段未按预期替换');
  }
  fs.writeFileSync(templatePath, out, 'utf8');
  return { patched: true };
}

module.exports = { patchPortableTemplate, TEMPLATE };

if (require.main === module) {
  try {
    const r = patchPortableTemplate();
    console.log(r.patched ? 'portable.nsi 已应用启动缓存补丁' : 'portable.nsi 已打过补丁，跳过');
  } catch (err) {
    console.error(String((err && err.stack) || err));
    process.exit(1);
  }
}