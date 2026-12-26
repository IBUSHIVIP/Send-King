# Send King

打开即入圈的跨端局域网文件互传工具。不需要建群、扫码或注册账号：**同一局域网下的设备打开 Send King 后会自动出现在同一个虚拟 Send-圈里**，圈内设备互为客体、可以互相传文件；发送时可在「一传多」和「指定设备」两个标签间切换，先到先得排队，**同一时间只有一台设备持有「发送权」**。

- 仓库：<https://github.com/IBUSHIVIP/Send-King>
- 下载：<https://github.com/IBUSHIVIP/Send-King/releases>
- 支持平台：**Windows · Android**（当前 Release 仅构建这两个平台；macOS / Linux / iOS 工程与代码保留，暂不打包）
- Windows 为**安装版（NSIS 安装包）**：安装向导可选择安装路径（默认 `%LOCALAPPDATA%\Programs\Send King`，无需管理员权限；也可安装到其它有写入权限的目录），并可勾选是否**随 Windows 开机自启动**；安装后生成开始菜单与桌面快捷方式。接收的文件仍默认保存到**桌面**
- 数据随安装目录（v1.8.0）：安装版把设置、传输记录、Chromium 会话缓存、日志、崩溃转储、临时文件与更新安装包统一放在 **`<安装目录>\data`** 下，不再散落在 `%APPDATA%` 或 `%TEMP%`；首次启动自动把旧便携版留在 `%APPDATA%\Send King` 的设备设置与传输记录迁移过来，并清理旧版便携缓存（`%LOCALAPPDATA%\SendKing`、`%TEMP%\send-king-update` 等）。设置 → 关于 会显示当前数据目录并可一键打开
- 启动自动检查更新：打包版桌面端与移动端打开约 1.5 秒后自动检查新版本，发现新版本会弹出带更新说明的升级询问弹窗（可「稍后」或「立即更新」；下载中显示进度，完成后一键「重启并更新」）；Windows 安装版更新时会静默覆盖安装到**原安装目录**，保留全部数据，无需卸载重装；也可在 设置 → 软件更新 手动「检查更新」
- 主题：设置 → 外观 可选 **随系统 / 明亮 / 黑暗 / 清新** 四种主题，桌面端同步原生标题栏与窗口底色
- 单实例定位：软件已打开时再次启动不会多开或报错，而是直接恢复并聚焦已打开窗口（含最小化状态）
- 三栏界面：桌面宽屏下 Send-圈页按「顶部通栏 + 左侧圈内设备 + 中间发送栏 + 右侧完整正圆 Send-圈」排布（v1.7.0 起圈内设备列放在最左、发送列居中、Send-圈在最右），窄屏与手机自动折回单列「Send-圈 → 发送 → 圈内设备」；圈内所有设备（含本机）等权分布在同一内环，不再固定本机居中
- 一步发送（v1.7.0）：空闲时点「发送文件」直接打开文件选择器，选好文件就立即发给圈内设备并等待对方确认；桌面端把文件拖进窗口同样自动发布。只发给部分设备用次要按钮「指定设备发送」；他人持权时选好的文件会暂存排队，轮到自己时自动发布
- 局域网信息卡：Send-圈左下角实时显示当前局域网类型（Wi-Fi / 有线）、网络名（可读取时显示 SSID）、本机 IP 与网卡名，未联网时给出提示
- 圈内设备详情：点按圈内设备气泡或右侧设备行（带回弹 + 涟漪点击动画）弹出详情卡，展示设备类型、IP 地址、端口、所在网络或接收方式；窄屏为底部卡片，Esc / 点击外部关闭
- 新手引导只在首次打开时自动出现一次（已读状态保存在本机设置中，重启 / 更新后不再重复弹出），之后想再看可在 设置 → 帮助 →「重新查看」
- 轻量：运行时零第三方依赖，Windows 版用打包钩子裁剪 `dxcompiler.dll`（约 24.6 MB）；v1.4.0 已移除导致 Windows 真机白屏的 `--in-process-gpu` 开关，保持原生 GPU 进程稳定渲染
- 稳定性：v1.7.0 修复 v1.6.0 Android 打开即闪退（`scripts/build-mobile.mjs` 的移动端核心拷贝清单漏了 `network-info.js`，内嵌 Node 启动报 `MODULE_NOT_FOUND`），并在移动端资源准备阶段加入相对 `require` 完整性检查，漏拷贝会直接让构建失败而不是带病发版

![四台设备在圈内](docs/screenshots/02-circle-4devices-light.png)

## 核心规则

| 规则 | 实现 |
| --- | --- |
| 打开即入圈 | 打开软件即自动发现（UDP `53320` 广播 + 局域网单播扫描兜底），无需配对；退出即离圈 |
| 单实例自动定位 | 桌面端重复启动不会开出第二个进程，也不会弹出「启动失败」错误：第二个实例立即退出，已打开（含最小化或被其他窗口遮挡）的窗口会自动恢复并带到最前；macOS 关闭窗口但应用仍在运行时再次启动会重新打开窗口 |
| Windows 安装版 | 通过 NSIS 安装向导安装到本地硬盘：可自由修改安装路径（仅当前用户，无需管理员权限，默认 `%LOCALAPPDATA%\Programs\Send King`）；安装向导额外提供「登录 Windows 后自动启动 Send King」复选项（全新安装默认不勾选，再次运行安装包时沿用注册表里上次的选择） |
| 数据跟随安装目录 | 安装版的 `userData`、`sessionData`、日志、崩溃转储、临时目录与更新包目录全部重定向到 `<安装目录>\data`；首次启动迁移旧便携版设置与记录并清理旧缓存；设置 → 关于 显示数据目录路径 |
| 开机自启动 | 安装向导与 设置 → 本机 →「开机自启动」开关共用注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `SendKing` 值；软件内切换即时生效，卸载时自动移除 |
| 安装版静默更新 | 下载新版 Setup 到 `<安装目录>\data\updates` →「重启并更新」→ 退出后无窗口 VBS 等待旧进程退出，以 `Setup.exe /S /D=<原安装目录>` 覆盖安装，安装期间保留 `data` 目录，完成后清理安装包并重新启动 |
| 圈内才能互传 | 只有被同一局域网发现并加入当前圈的在线设备才能收发 |
| 接收者自行决定 | 收到分享时弹出确认弹窗：可勾选文件（默认全选）、倒计时、可开启「信任此设备，以后自动接收」、可「接收所选」或「拒绝」，Esc 即拒绝 |
| 同一时间只有一台发送 | 「发送权」是带租约的互斥锁：空闲时点「发送文件」直接选文件，选定后自动取得发送权并立即发布（60 秒租约）；其他设备只能看到「XX 正在发送」并点「排队发送」，设备气泡显示「排队第 N 位」角标 |
| 一步发送 | 选完文件 / 拖入窗口即自动以「一传多」发布，无需再点一次「发布分享」；准备面板仍保留「发布分享」与「指定设备发送」入口。排队时选好的文件会暂存在本机，轮到发送权时自动发布（仍受对方接收确认约束） |
| 先到先得 | 发送队列 FIFO；持有者完成、取消或超时后自动顺延给队首 |
| 一传多 / 指定设备 | 准备发送面板提供两个左右切换的 tag 标签：「一传多」同时发给圈内所有其他设备；「指定设备」只发给选中设备（可在 Send-圈里直接点按气泡，或在右栏「圈内设备」里勾选，可多选）。每个接收者独立决定接收哪些文件，互不影响 |
| 等权 Send-圈 | 圈内没有中心设备：圈里只有本机 1 台时居中显示；2 台及以上时所有设备（含本机）同样大小、等距分布在同一条内环上，本机只用外环与「本机」小角标区分；单页最多 6 台（超窄屏 5 台），更多设备自动分页 |
| 设备详情 | 普通模式下点按圈内气泡或右栏设备行即可查看详情（设备类型、IP、端口、本机所在网络或对方接收方式），带点按动画并支持键盘 Enter / Space 打开、Esc 关闭；「指定设备」模式下点按其他设备气泡仍用于勾选，本机气泡仍可查看详情 |
| 二次确认弹窗 | 清空记录、放弃发送、退出排队、取消发送 / 接收、移除信任设备、安装更新等操作统一使用弹窗确认；危险操作默认聚焦「取消」，Esc 取消，Tab 焦点循环。「放弃发送？」弹窗提供「每次放弃发送前都询问」复选框（默认勾选）：取消勾选并确认后，下次放弃发送直接释放，不再弹窗；也可随时在 设置 → 隐私与接收 →「放弃发送前确认」重新开启 |
| 新手引导 | **只在首次打开时自动展示一次** 4 步卡片式引导（打开即入圈 / 一传多与指定设备 / 接收由你决定 / 一次只有一台发送），可跳过；关闭后已读状态写入本机设置（`onboardingSeen`），重启或更换随机端口都不会再弹出；之后可在 设置 → 帮助 中重新查看 |
| 主题 | 设置 → 外观 提供「随系统 / 明亮 / 黑暗 / 清新」四个主题预设，选择后即时生效并持久保存；桌面端同时把主题同步给 Electron 原生标题栏按钮与窗口背景色 |

## 下载与安装

安装包由 GitHub Actions 在打 tag 时自动构建并发布到 [Releases](https://github.com/IBUSHIVIP/Send-King/releases)（**本地不打包**）：

| 平台 | Release 产物 | 安装说明 |
| --- | --- | --- |
| Windows 10/11 x64 | `Send-King-Setup-<版本>-win-x64.exe` | **安装版（NSIS 安装向导）**：可指定安装目录（默认 `%LOCALAPPDATA%\Programs\Send King`，仅当前用户、不需要管理员权限；也可改为 `D:\Apps\Send King` 等任意有写入权限的目录），向导提供「登录 Windows 后自动启动 Send King」选项；安装完成后软件数据、缓存、日志与更新包全部保存在安装目录下的 `data` 文件夹。接收文件仍默认保存到桌面。支持应用内更新（静默覆盖原安装目录） |
| Android | `Send-King-<版本>-android.apk` | 仅含 `arm64-v8a`（现代安卓手机），体积大幅缩小；自签名发布证书，下载后允许「安装未知应用」即可安装 |

> 平台范围：当前只构建 **Windows 与 Android**（当前 Release 仅构建这两个平台）；macOS、Linux、iOS 暂不打包（不再生成 dmg / zip / AppImage / deb / ipa），后续需要时再把对应 job 加回 workflow。旧版本 Release 仍保留当时的多端产物。
>
> 说明：所有产物均未经商业代码签名（没有 Microsoft 开发者证书），因此 Windows SmartScreen 可能提示「未知发布者」，选「仍要运行」即可。
>
> 从旧版免安装版（v1.7.0 及更早）升级：可以直接下载并运行 `Send-King-Setup-1.8.0-win-x64.exe` 安装新版，首次启动会自动迁移 `%APPDATA%\Send King` 里的设置与传输记录；迁移完成后旧便携版 exe 与 `%LOCALAPPDATA%\SendKing` 缓存可以手动删除。旧便携版里点「立即更新」也会下载这个 Setup 并拉起安装向导（安装路径可自行选择）。

## 软件内更新（启动自动检查 + 设置 → 软件更新）

从 **v1.4.0** 起，打包版桌面端与移动端启动约 1.5 秒后会自动检查一次新版本：发现新版本时弹出 **升级询问弹窗**，展示新版本号、当前版本、安装包名与大小、格式化后的更新说明（标题 / 列表 / 加粗 / 行内代码，所有内容先转义再渲染），提供 **「稍后」** 与 **「立即更新」**：Windows（安装版 / 旧免安装版）与 Android 点击后直接应用内下载并显示进度条，下载完成按钮变为「重启并更新 / 安装更新」；其余平台按钮为「前往下载」。点「稍后」收起弹窗不会打断使用，若后台下载完成会再次询问是否立即重启更新；检查失败保持静默，不打扰正常使用。

「设置」页「软件更新」一栏仍提供 **「检查更新」** 按钮，手动检查发现新版本时同样弹出这个带更新说明的询问弹窗。**Windows 安装版无需卸载重装**，更新会静默覆盖安装到原安装目录并保留全部数据；Android 同样在应用内完成覆盖安装。

| 平台 / 运行方式 | 更新方式 |
| --- | --- |
| Windows 安装版（NSIS，`mode: nsis`） | 应用内更新：点「重启并更新」→ 下载新版 `Send-King-Setup-<版本>-win-x64.exe` 到 `<安装目录>\data\updates` 并显示进度 → 确认后退出，由无窗口 VBScript（`wscript.exe`）等待旧进程退出，再执行 `Setup.exe /S /D=<当前安装目录>` 静默覆盖安装（安装脚本在 `${isUpdated}` 时只清理程序文件、保留 `data` 目录，同时刷新或删除自启动项）；安装完成后删除安装包并自动启动新版本，全程不弹命令行窗口、无需卸载，设置、记录、缓存全部保留 |
| Windows 旧免安装版（portable，历史兼容） | 仍保留 `mode: portable` 的原地替换逻辑，便于旧版本过渡；v1.8.0 起 Release 不再提供便携版，新安装请使用 Setup 安装包 |
| Android | 应用内更新：点「下载更新」→ 应用内下载新版 APK 并显示进度 →「安装更新」→ 系统安装程序覆盖安装；首次需允许 Send King「安装未知应用」。签名证书固定一致，数据保留，无需卸载、全程不跳浏览器 |
| macOS / Linux / iOS（暂不打包） | 代码中仍保留 `manual` 通道：显示新版本并「前往下载」；当前新版本 Release 不再提供这些平台的安装包，需要时先恢复构建 |
| 开发模式 / 尚未发布任何 Release | 检查后显示「已是最新版本」；网络异常时显示错误并可重试 |

实现位于 `src/main/updater.js`（`UpdateManager`）：v1.8.0 起 `UpdateManager` 支持四种模式：`nsis`（Windows 安装版静默覆盖更新）、`portable`（旧免安装版兼容）、`apk`（Android 应用内更新）与 `manual`（其余平台或开发模式显示新版本并「前往下载」）。Windows 资产选择优先匹配文件名带 `Setup` 的 `.exe`，下载保存到 `<安装目录>\data\updates`（不再落到 `%TEMP%`），并清理上一次遗留的安装包；点「重启并更新」后由 `data\updates\apply-update.vbs` 调用 `wscript.exe`（GUI 子系统，无控制台窗口）等待旧进程退出，再通过环境变量传入路径（兼容中文 / 空格）执行 `Setup.exe /S /D=<当前安装目录>`；新版本启动时还会自动清理旧进程留下的 `SK_DATA_DIR` / `SK_VERSION` 环境变量，使安装版重新按自身安装目录推导数据路径。旧便携版仍保留原有的 `.new` / `.old` 原地替换 VBS 链路（`portableUpdateScript`）作为兼容。Android 版以 `mode: "apk"` 运行，下载 `send-king-update.apk` 到应用私有目录 `updates/`，再由 `MainActivity` 的 `SendKingAndroid.installApk()` 原生桥通过 `FileProvider` + 系统安装程序完成覆盖安装；v1.2.4 起更新进程不再继承旧版 `SK_VERSION` 环境变量（避免重启后界面仍显示旧版本号），并提供 `GET /api/diag` 诊断接口（返回网卡、原生网卡提示、广播目标、发现收发计数），在手机浏览器打开 `http://127.0.0.1:45871/api/diag` 即可查看。v1.3.0 起已移除 `electron-updater` 依赖与自动分支，运行时零第三方依赖。iOS 与其余桌面构建统一使用 GitHub Releases API（`/repos/IBUSHIVIP/Send-King/releases/latest`）检查并按当前平台/架构挑选对应安装包。桌面端与移动端启动约 1.5 秒后都会自动检查一次，发现新版本由渲染层弹出带更新说明的升级询问弹窗（`maybeUpdatePrompt`）；启动时若首次新手引导尚未完成，会先展示引导，关闭后再弹更新询问；接收确认弹窗优先级更高，会临时让更新弹窗避让，处理完再恢复。

## 发布新版本（打包只在 GitHub 上进行）

本地只跑开发、测试与移动端资源准备，**不执行任何打包命令**。发布流程：

```powershell
# 1. 修改 package.json 的 version（例如 1.1.1），提交
# 2. 打 tag 并推送（tag 必须是 v<version>）
git tag v1.1.1
git push origin main --tags
```

推送 tag 后 `.github/workflows/release.yml` 自动执行 **Windows 与 Android** 两个 job 并发布到同一个 GitHub Release（每次新版本产出 2 个主要资产：Windows Setup 安装包与 Android APK）：

- **windows（windows-latest，`Windows Installer`）**：`npm ci` → `npx electron-builder --win nsis --x64 --publish always`，使用 `package.json` 的 `nsis` 配置与 `build/installer.nsh` 自定义安装脚本（可修改安装目录、当前用户免管理员权限、自启动选项页、更新时保留 `data`、清理 LocalAppData 安装包缓存）；启用最高压缩（`compression: maximum`）、`asar` 打包且只保留 `zh-CN` / `en-US` 语言包；Windows 构建执行 `afterPack` 钩子（`scripts/after-pack.cjs`）删除 WebGPU 用的 `dxcompiler.dll`（约 24.6 MB）以减小体积。只产出 `Send-King-Setup-<版本>-win-x64.exe`。
- **android（ubuntu-latest）**：`mobile:prepare` → `cap sync android` → `./gradlew assembleRelease`（仅打 `arm64-v8a` ABI，用仓库内 `android/sendking-release.keystore` 签名）→ 上传 `Send-King-<版本>-android.apk`。
- macOS、Linux、iOS 暂不打包，对应 job 已从 workflow 移除；相关工程配置（`package.json` 的 mac / linux 段、`ios/` 工程、`mobile:prepare` / `ci-set-version.mjs` 的同步逻辑）仍然保留，后续需要时把 job 加回即可。

也可以在 Actions 页面手动 `workflow_dispatch`：只构建并把产物上传为 workflow artifacts，不发 Release。

## 多端架构

**同一套协议核心 + 同一套界面**，桌面和移动只是外壳不同：

```
┌──────────────────────────── 桌面端（Windows / macOS / Linux）────────────────────────────┐
│  Electron 主进程 (Node 22)                              BrowserWindow（Apple 风格 UI）      │
│  src/main/main.js ──► SendKingApp                        index.html / styles.css / app.js    │
│    discovery · token · transfer · http(+SSE) · updater        ▲ fetch / EventSource          │
│    preload.js（文件对话框、拖拽取路径、打开文件、打开外链）          │                            │
└──────────────────────────────┬────────────────────────────────────────────────────────────┘
                               │  共用的核心代码：src/main/{util,config,discovery,token,transfer,http,network-info,app,updater,version}
┌──────────────────────────────┴────────────────────────────────────────────────────────────┐
│  移动端（Android / iOS）  Capacitor 壳 + @capawesome/capacitor-nodejs（内嵌 Node.js 24 运行时）│
│  Capacitor WebView 壳页面 (src/mobile/shell) ──探测本地服务──► http://127.0.0.1:45871/    │
│  Node 运行时入口 (src/mobile/node) ──► SendKingApp（与桌面完全相同的协议核心）              │
│  界面仍是同一套 index.html / styles.css / app.js（窄屏布局、触屏按钮、系统文件选择器上传）    │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **桌面端**：Electron 45，主进程只使用 Node 内置模块（`http` / `dgram` / `fs`），**运行时零第三方依赖**（v1.3.0 已移除 `electron-updater`）。渲染层从 `http://127.0.0.1:<随机端口>/` 加载，通过 SSE `/api/events` 接收状态快照。
- **轻量化**：桌面主进程只使用 Node 内置模块，运行时零第三方依赖；Windows 打包后裁剪仅 WebGPU 使用的 `dxcompiler.dll`（约 24.6 MB）。v1.3.0 曾启用 `--in-process-gpu` 把 GPU 合并进主进程（进程 4 → 3），但在 Windows 真机桌面上会导致窗口整窗白屏（页面 DOM 与离屏截图正常、实际窗口空白），**v1.4.0 已回退该开关**：现在 Electron 正常运行 4 个进程（主进程 / GPU / 网络服务 Utility / 渲染进程），这是 Chromium 多进程架构的正常组成，也是 Electron 的进程而非线程；稳定性优先，不再用 GPU 进程内合并换取少一个进程。若要把体积降到 10 MB 级并显著减少进程，需要改用系统 WebView 外壳（如 Tauri + WebView2），当前版本未更换外壳。
- **移动端**：Capacitor 9 生成 `android/` 与 `ios/` 原生工程；`@capawesome/capacitor-nodejs` 在应用启动时拉起嵌入的 Node.js 24 运行时（nodejs-mobile），执行 `mobile/www/nodejs/index.js` → 启动同一个 `SendKingApp`（固定本地端口 `45871`，界面文件由该服务提供）。Capacitor 壳页面轮询 `http://127.0.0.1:45871/api/state` 就绪后跳转过去，之后与桌面端走完全相同的 HTTP API。`capacitor.config.json` 的 `server.allowNavigation` 显式放行 `127.0.0.1` 与 `localhost`，保证本地服务页面始终留在应用 WebView 内，不会被 Capacitor 当作外部链接丢给系统浏览器。
- **移动端差异适配**（渲染层 `IS_MOBILE`）：
  - 选文件 / 选文件夹改用系统文件选择器（`<input type="file">` / `webkitdirectory`），文件以原始字节 `POST /api/draft/upload` 上传到应用数据目录的 `outbox/` 并进入草稿（保留相对路径）；核心代码 `TransferManager.addUploaded` 注册草稿项。
  - 隐藏桌面专属操作（打开保存目录、打开文件所在位置等），「保存位置」显示为应用内目录。
- **发现协议增强**：除 UDP 广播外，`discovery.js` 每 3 个心跳（约 4.5 秒）对本地子网做一次单播扫描，并把 `hello` / 发送权状态 / 活动广播以单播补发给已知设备 —— 这使得收不到广播包的手机（Android Wi-Fi 过滤、iOS 组播限制）也能被发现和参与协调。每个物理网卡地址各自使用绑定该地址的 UDP 发送套接字（`_ensureSender`），定向广播和子网单播都从真实 Wi-Fi / 以太网网卡发出；即使电脑或手机同时开启 VPN / 代理（TUN 虚拟网卡存在），发现包也不会走错网卡。
- **VPN / 代理（梯子）兼容**：
  - `util.js` 识别并跳过 VPN / 虚拟网卡（Clash、Mihomo、sing-box、WireGuard、Tailscale、ZeroTier、TUN/TAP、Hyper-V / WSL、VMware / VirtualBox、Docker 等）以及 `198.18.0.0/15` 假 IP 段、`169.254/16`、回环地址；广播只发往物理网卡的定向广播地址，单播扫描也只扫物理网卡子网；仅当机器没有任何物理网卡时才回退使用虚拟网卡。
  - 每台设备的 `hello` 会附带自己的物理局域网 IPv4 列表（`ips`），接收方用 `choosePeerAddress` 优先选择与自己在同一物理子网的地址，避免经 VPN 虚拟网卡听到广播后拿到不可达的假 IP。
  - 节点间 API 调用（发现协调、发送请求、文件流）使用 `node:http` 直连指定 IP，不经过 `fetch` 或环境代理；Electron 侧额外设置 `--no-proxy-server` 并对默认 session 执行 `setProxy({ mode: 'direct' })`，保证开启系统代理 / TUN 时本地界面与传输链路不受影响。
- **Android 原生补丁**：`MainActivity.java` 持有 `WifiManager.MulticastLock` 以便稳定接收局域网广播，注册 `SendKingAndroid.installApk()` JavaScript 接口供应用内更新调起系统安装程序，并在启动时动态申请 Android 17（API 37）强制要求的 `ACCESS_LOCAL_NETWORK` 本地网络权限（未授权时界面会显示「允许访问本地网络」引导按钮，而不是静默空圈）；同时把系统识别到的真实 Wi-Fi / 以太网 IPv4 写入应用私有目录 `android-network.json`，弥补部分机型 `os.networkInterfaces()` 返回不全的问题；并把系统真实设备名写入 `device-info.json`（优先读取系统设置里的设备名称 `Settings.Global.DEVICE_NAME`，读不到时回退到厂商 + 型号，如 `vivo V2183A`）；同时把当前 Wi-Fi 的 SSID 与网络传输类型（Wi-Fi / 有线）一并写入 `android-network.json`，供左下角局域网信息卡显示。`util.js` 的虚拟网卡过滤同时排除 Android 蜂窝网卡（`ccmni*` / `rmnet*`）。`capacitor.config.json` 将 `Nodejs.startMode` 设为 `manual`：壳页面只有在本地网络权限已授予后才调用 `Capacitor.Plugins.Nodejs.start()` 启动内嵌 Node，避免在无权限状态下创建出永久失效的 UDP 套接字；`AndroidManifest.xml` 增加 Wi-Fi 状态、组播锁、`REQUEST_INSTALL_PACKAGES`、`ACCESS_LOCAL_NETWORK` 权限及 `usesCleartextTraffic`；`file_paths.xml` 增加 `files-path updates/` 供 `FileProvider` 暴露下载好的 APK。
- **真实设备名**：首次启动优先使用系统真实设备名（Android 原生写入 `device-info.json`，iOS 由 `AppDelegate.swift` 写入 `UIDevice.name` / 本机 hostName，读不到时回退到机型）；旧版本保存的「我的手机 / 我的设备 / localhost」等占位名在升级后会自动替换为真实设备名，用户手动改过的名字保持不变。
- **iOS 原生补丁**：`Info.plist` 增加 `NSLocalNetworkUsageDescription` 与 `NSAllowsLocalNetworking`（允许访问本地 HTTP 服务）；`AppDelegate.swift` 启动时把系统设备名写入 `Documents/device-info.json` 供内嵌 Node 读取。

## 界面

整体采用 **顶部工具栏导航**（Send-圈 / 传输记录 / 设置），桌面宽屏为一行三栏、窄屏自动折为两行；界面组件统一为 **圆角矩形** 语言（卡片、按钮、输入框、标签、弹窗），Send-圈 的设备节点为 **圆形气泡**（与完整正圆相呼应），开关滑块与状态点保留圆形。界面保持精简，不提供多余的列表视图切换。

Send-圈页在桌面宽屏（≥ 1024px）下排成三栏：**顶部通栏**放品牌、主导航与本机标识；**左侧窄栏**是「圈内设备」——顶部显示同频台数与操作提示，下面列出圈内全部设备（本机带「本机」标签，点击任意设备可查看详情；「指定设备」模式下可直接在左侧勾选接收设备）与最近 3 条传输记录，并可一键跳到「传输记录」页；**中间窄栏**是发送面板，只负责发送流程（空闲一步发送、准备、排队、传输进度与接收中卡片都在这里，主按钮「发布分享」常驻栏底）；**右侧**是尽量占满高度的完整正圆 Send-圈，**左下角**显示当前局域网信息卡（Wi-Fi / 有线类型、SSID、本机 IP 与网卡名）。窄屏与手机（< 1024px）自动折回单列：Send-圈 → 发送 → 圈内设备。左右两栏不再重复发送权状态与设备选择列表：发送准备、发送进度与排队状态只在顶部状态胶囊、圈内气泡和中间发送栏出现，设备台数只在左栏副标题出现一次。

| 视图 | 说明 |
| --- | --- |
| **Send-圈**（主界面） | 路由器组网风格的大圆视图：淡蓝渐变填充 + 蓝色描边的 **完整正圆** 内嵌一层细点阵，圆圈尽量占满舞台且宽高恒等。**所有设备（含本机）等权分布**：只有 1 台时居中显示；2 台及以上时本机与其他设备作为同样大小的圆形气泡等距排在内环上，本机仅用白色间隔 + 蓝色描边与顶部「本机」小胶囊标识（每页最多 6 台含本机，超窄屏 5 台，超出在圆内底部显示胶囊分页器）；每台设备的图标、名称（最多两行省略）与状态都居中显示在气泡里，气泡直径、图标与字号按大圆半径等比缩放，避免「设备框太大、外圈太小」。准备 / 发送 / 接收通过白色间隔外环、状态文字与气泡外缘的弧形进度环共同区分（不只靠颜色）；选中接收设备时显示圆形勾选角标，排队中显示位次圆形角标，新设备入圈有缩放淡入与涟漪动画；点击气泡会有回弹 + 涟漪反馈并弹出设备详情浮层。空圈用 4 个虚线圆形占位气泡与底部「静候同频」提示；圈视图不再重复页头标题，首屏更专注，权限受阻时仍给出具体的授权按钮。**左下角局域网信息卡**以颜色与图标区分 Wi-Fi / 有线，标题为 SSID（读不到时显示 Wi-Fi / 有线）与 `IP · 网卡名`，离线时显示未连接提示 |
| **发送面板**（中间栏；窄屏在圈下方） | 四种形态：空闲（主按钮「发送文件」直接选文件并立即发送、次要按钮「指定设备发送」、简要说明，不重复状态胶囊）/ 我持权准备（圆角文件卡列表、添加文件·文件夹、「一传多 / 指定设备」滑动 tag、「发布分享」底部常驻；设备在左侧设备栏勾选或在圈里点按，发送栏只显示提示与已选数量）/ 他人持权或我排队 / 我发布或传输中（总进度、速度、剩余时间、逐设备状态、取消本次发送）。桌面栏内纵向排布，长标签自动换行且不出现横向滚动条 |
| **圈内设备**（左栏；窄屏在发送面板下方） | 同频台数与操作提示（「点按查看详情」/「点按设备勾选目标」）、全部设备列表（图标、名称、类型与 IP，本机带「本机」标签且只显示设备类型；指定设备模式下可多选）、最近 3 条传输记录与「全部」入口。实时发送 / 接收状态只在圈内气泡和中间发送栏进度里展示，不再与发送栏重复 |
| **设备详情浮层** | 点按圈内气泡或右栏设备行弹出：设备图标、名称、实时状态、2×2 信息格（设备类型 / IP 地址 / 端口 / 所在网络或接收方式）。桌面端按锚点定位并自动避开视口边缘，窄屏变为底部卡片；带淡入 / 上滑动画，Esc、关闭按钮或点击外部关闭，打开时焦点移至关闭按钮、关闭后回到触发元素 |
| **接收确认弹窗** | 居中模态（窄屏为底部圆角弹层）：分享者与文件数、倒计时、可勾选文件列表、信任开关、接收所选 / 拒绝；Esc 拒绝、Tab 焦点循环 |
| **二次确认弹窗** | 统一 `alertdialog`：图标 + 标题 + 说明 + 取消 / 确认，危险操作使用红色实心按钮并默认聚焦「取消」，带淡入与焦点陷阱；「放弃发送？」弹窗附带「每次放弃发送前都询问」复选框（圆角行、44px 触控高度，支持键盘 Space 切换） |
| **升级询问弹窗** | 启动自动检查或手动检查发现新版本时居中弹出（窄屏为底部弹层）：新版本号、当前版本、安装包名与大小、格式化更新说明、下载进度条与底部「稍后 / 立即更新（或前往下载）」。下载中按钮显示百分比并禁用，完成后变为「重启并更新 / 安装更新」；Esc 稍后，Tab 焦点循环；优先级低于二次确认与接收确认弹窗 |
| **新手引导** | 4 步卡片式引导：顶部场景插图 + 步骤标题与说明 + 圆角进度点 + 上一步 / 下一步 / 开始使用，可跳过或按 Esc 关闭。**只在首次打开时自动出现一次**，关闭（跳过 / Esc / 完成）即把已读标记写入本机 `settings.json`，重启不再重复弹出；需要时可在设置 → 帮助 中手动「重新查看」 |
| **接收中卡片** | 接收时在发送栏下方显示进度卡片（窄屏在发送面板内），可随时取消接收 |
| **传输记录** | 按日期分组的收发历史：方向、对象、文件数、首文件名、总大小、时间、送达详情；可「打开」（桌面端）、「清空」（弹窗确认） |
| **设置** | **外观（主题：随系统 / 明亮 / 黑暗 / 清新）**、设备名称、接收保存位置、圈内地址、**开机自启动**（仅 Windows 安装版，写入 / 读取 `HKCU\...\Run\SendKing`）、隐身模式、信任设备自动接收、**放弃发送前确认**、信任设备列表、**软件更新**、帮助（重新查看新手引导）、关于（版本 / 设备 ID / 发现端口 / 仓库地址 / **数据与缓存目录**，安装版可点击「打开」） |

主题预设由 CSS 令牌（`:root[data-theme="light|dark|fresh"]` 与默认跟随系统的 `prefers-color-scheme`）驱动，设置页「外观」分组用分段单选控件展示四个选项（带色板预览），切换即时生效、写入 `settings.json` 并在桌面端同步原生标题栏按钮颜色与窗口底色；「随系统」会跟随操作系统深浅色自动切换，「清新」使用薄荷绿强调色与浅绿分组背景（`freshcontrast.mjs` 校验 7 组文本对比度均 ≥ 4.5）。UI 按 Apple Human Interface Guidelines 设计：系统字体栈与重新校准的字号层级（大标题 28px、正文 16px、辅助说明 13px、最小字号 11px），分组圆角列表、顶部毛玻璃工具栏、Apple 蓝强调色、深色模式与窄屏自适应。动效采用统一的 `ease-sheet` / `ease-out` 缓动：顶部导航与「一传多 / 指定设备」标签使用滑动指示块，发送 / 接收面板切换有克制的上浮淡入，Send-圈 气泡随窗口尺寸平滑缩放布局；同时支持 `prefers-reduced-motion`、`prefers-reduced-transparency` 与 `prefers-contrast` 降级；文字与状态对比度全部 ≥ 4.5:1（`npm run contrast` 校验）。应用图标以 `build/icon.svg` 为唯一源文件（浅蓝渐变圆角底、蓝色局域网圆环、手机 / 电脑节点、上下传输箭头、中间金色文件与底部紫金渐变 Send King 字标），由 `scripts/make_icons.cjs`（Electron / Chromium 离屏渲染，无需 Python）生成桌面 / Android / iOS 全套图标、自适应图标与启动页，并同步内置窗口图标 `src/main/icon.ico`。Windows 窗口图标显式绑定该文件，同时任务栏 AppUserModelID 由图标文件哈希派生：图标不变时 AppID 稳定，图标更新时自动换用新 AppID，避免便携版原地覆盖后任务栏仍显示旧图标缓存。

## 截图

全部验收截图（共 24 张）位于 `docs/screenshots/`，由 `scripts/capture.js`（演示模式 `SK_NETWORK_DEMO=1`）在真实 Electron 窗口中自动跑完整流程截取（首次启动引导 → 空圈 → 四台设备入圈 → 点击设备详情浮层 → 准备 / 放弃确认弹窗 / 排队 / 指定设备 → 发布与接收 → 记录 / 弹窗 / 设置 / 主题切换 → 升级询问弹窗与下载进度 → 深色与深色更新弹窗 → 窄屏）。

| | |
| --- | --- |
| ![新手引导](docs/screenshots/00-onboarding-light.png) 首次启动的新手引导 | ![空圈](docs/screenshots/01-empty-circle-light.png) 空圈：静候同频与左下局域网信息卡 |
| ![四台设备](docs/screenshots/02-circle-4devices-light.png) 四台设备等权分布在圈内 | ![设备详情](docs/screenshots/03-device-detail-light.png) 点按气泡弹出设备详情浮层 |
| ![准备发送](docs/screenshots/04-preparing-light.png) 准备发送：「一传多 / 指定设备」两个 tag | ![指定设备](docs/screenshots/06-preparing-pick-light.png) 指定设备：只发给选中的设备 |
| ![排队](docs/screenshots/05-queued-light.png) 他人持权时排队第 1 位 | ![接收确认](docs/screenshots/08-incoming-light.png) 接收确认弹窗 |
| ![传输中](docs/screenshots/09-transferring-light.png) 传输中（一发多、逐设备状态） | ![接收中](docs/screenshots/10-receiving-light.png) 接收中 |
| ![传输记录](docs/screenshots/11-history-light.png) 传输记录 | ![设置](docs/screenshots/12-settings-light.png) 设置（顶部「外观」主题分组，含「软件更新」与新手引导入口） |
| ![二次确认](docs/screenshots/18-confirm-dialog-light.png) 统一二次确认弹窗 | ![放弃发送确认](docs/screenshots/23-abandon-confirm-light.png) 放弃发送确认弹窗：可选是否每次询问 |
| ![清新主题](docs/screenshots/19-theme-fresh-light.png) 清新主题（设置 → 外观 选中「清新」） | ![等待确认](docs/screenshots/07-waiting-light.png) 发布后等待对方确认 |
| ![升级询问弹窗](docs/screenshots/20-update-prompt-light.png) 升级询问弹窗（新版本、大小与更新说明） | ![更新下载中](docs/screenshots/21-update-downloading-light.png) 弹窗内下载更新与进度 |
| ![深色更新弹窗](docs/screenshots/22-update-prompt-dark.png) 深色模式：手动检查更新同样弹出询问 | ![深色](docs/screenshots/13-circle-dark.png) 深色模式 Send-圈 |
| ![深色准备](docs/screenshots/14-preparing-dark.png) 深色模式：准备发送 | ![深色接收](docs/screenshots/15-incoming-dark.png) 深色模式：接收确认 |
| ![窄屏](docs/screenshots/16-narrow-circle.png) 窄屏：顶部两行导航与圆形气泡 Send-圈 | ![窄屏底部弹层](docs/screenshots/17-narrow-incoming.png) 窄屏 / 手机尺寸底部弹层 |

## 本地开发与运行

环境要求：Node.js 22+（本地运行与测试）；**Node.js 24+**（运行 Capacitor CLI：`mobile:prepare` 之后的 `cap sync` 需要）；Electron 45（已安装于 `node_modules/`）。

```powershell
cd 'C:\Users\16515\Desktop\Send King'
npm install            # 安装开发依赖（Electron、electron-builder、Capacitor…；运行时零第三方依赖）
npm start              # 桌面端开发运行（等价于双击「启动 Send King.bat」）
npm run start:headless # 无界面后台运行（只提供本地 API 并参与发现）
```

`启动 Send King.bat`：首次若缺少依赖会自动 `npm install`，然后启动 Electron。

### 移动端资源准备（不打包）

```powershell
npm run mobile:prepare   # = node scripts/build-mobile.mjs：复制同一套核心 + 界面到 mobile/www（Capacitor webDir）
npx cap sync android     # 需要 Node.js 24+；把 web 资源与插件同步进 android/ 工程
npx cap sync ios         # 需要在 macOS 上执行（Symlink 权限 + 下载 iOS 运行时）
```

本地**不需要也不能**在这里生成 APK / IPA：真正的构建全部发生在 GitHub Actions（见「发布新版本」）。

### 试一下（两台设备）

1. 两台设备连接同一个 Wi-Fi（同一局域网、未开启 AP 隔离）。
2. 都打开 Send King（桌面端运行软件，Android 装 APK，iOS 自签安装 IPA），几秒内会在正圆 Send-圈里看到对方的圆形设备气泡。首次打开会先看到 4 步新手引导，可点右上角跳过。
3. 任意一台上点「发送文件」（桌面端也可直接把文件 / 文件夹拖进窗口），选好文件后立即以「一传多」发布并等待对方确认，无需再点一次「发布分享」；只想发给部分设备时点「指定设备发送」，勾选目标后再发布。
4. 对方弹出接收确认弹窗：勾选后点「接收所选」；传输完成后设备气泡与记录显示「已送达 / 已接收」。
5. 想体验排队：A 取得发送权后先不发布，B 点「发送文件」选好文件后会进入「排队第 1 位」并暂存文件，A 完成 / 取消 / 放弃后自动顺延给 B，B 的文件会自动发布；A 点「放弃发送权」时可在弹窗里取消勾选「每次放弃发送前都询问」，之后放弃将直接释放；清空记录、退出排队等操作仍会先弹出确认弹窗。

## 数据与配置

- **桌面端数据目录（v1.8.0 安装版）**：全部保存在 **`<安装目录>\data`**（`src/main/locations.js`），包括：
  - `data\settings.json`（设备 ID、名称、保存位置、主题 `theme`、新手引导已读 `onboardingSeen`、放弃发送确认 `confirmAbandon`、信任设备等；开机自启动状态由系统注册表维护，不写入此文件）
  - `data\history.json`（最多 200 条传输记录）
  - `data\session`（Chromium `sessionData`：缓存、Local Storage、IndexedDB 等）
  - `data\logs`、`data\crashDumps`、`data\temp`（日志、崩溃转储、临时文件）
  - `data\updates`（应用内更新下载的 Setup 安装包与更新脚本；启动时自动清理上次残留，下载新版本时清理旧安装包）
  - 主进程在 `app.requestSingleInstanceLock()` 与 `app ready` 之前调用 `app.setPath('userData' | 'sessionData' | 'logs' | 'crashDumps' | 'temp', ...)` 完成重定向，同时以进程环境变量 `SK_DATA_DIR` / `SK_UPDATE_DIR` / `TEMP` / `TMP` 指向安装目录下的对应目录；首次启动迁移 `%APPDATA%\Send King`（以及旧 `%APPDATA%\send-king`）的 `settings.json` / `history.json`，并清理 `%LOCALAPPDATA%\SendKing`、`%LOCALAPPDATA%\send-king-updater`、`%TEMP%\send-king-update` 等旧缓存；开发模式仍使用 Electron 默认 `userData`，可用 `SK_DATA_DIR` 覆盖；旧免安装版仍使用 `%APPDATA%\Send King`。
- **移动端数据目录**：`nodejs-mobile` 提供的应用私有 `datadir`（`settings.json`、`history.json`、`outbox/`、`Send King/` 接收目录）。
- **接收保存位置**：桌面端默认**系统桌面**（Electron 传入 `app.getPath('desktop')`，可正确处理 OneDrive / 中文桌面等重定向），可在设置中更改；从 v1.1.0 升级时，若旧设置仍是旧的默认目录 `~/Downloads/Send King` 会自动迁移到桌面，用户自定义过的目录保持不变。接收到的文件仍按用户此前要求默认保存到桌面，不放进安装目录的 `data` 中。

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `SK_DATA_DIR` | 数据目录；设置后允许同机启动多个实例（每个实例独立数据） |
| `SK_UPDATE_DIR` | 安装版更新包目录（默认随安装目录自动设为 `<安装目录>\data\updates`，一般无需手动设置） |
| `SK_MULTI` | 设为 `1` 跳过单实例锁，便于同机多开演示 |
| `SK_NAME` | 本机设备名（优先于设置文件） |
| `SK_KIND` | 设备类型（气泡图标）：`laptop` / `phone` / `desktop` / `tablet` |
| `SK_SAVE_DIR` | 接收文件保存目录 |
| `SK_PORT` | 固定本地 HTTP 端口（桌面默认随机；移动端固定 `45871`） |
| `SK_DISCOVERY_PORT` | 覆盖自动发现 UDP 端口（默认 53320；测试 / 截图使用其他端口避免串圈） |
| `SK_NO_SWEEP` | 设为 `1` 关闭局域网单播扫描兜底（默认开启） |
| `SK_THEME` | `light` / `dark` 强制截图用原生明暗主题（普通用户请在 设置 → 外观 选择主题） |
| `SK_DECISION_WINDOW_MS` / `SK_INCOMING_WINDOW_MS` | 发布后等待对方确认的时长（默认 45000ms） |
| `SK_BOOT_TIMING` | 设为 `1` 时把主进程各启动阶段耗时追加写入 `%TEMP%\sendking-boot.log`，用于排查启动慢；默认不产生任何开销 |

同机多开示例（PowerShell，用独立发现端口避免与正在运行的正式客户端互相发现）：

```powershell
$exe = '.\node_modules\electron\dist\electron.exe'
$env:SK_MULTI='1'; $env:SK_DISCOVERY_PORT='53331'
$env:SK_DATA_DIR="$env:TEMP\sk-demo-a"; $env:SK_NAME='MateBook'; $env:SK_KIND='laptop'; Start-Process $exe -ArgumentList '.'
$env:SK_DATA_DIR="$env:TEMP\sk-demo-b"; $env:SK_NAME='小米 15'; $env:SK_KIND='phone'; Start-Process $exe -ArgumentList '.'
$env:SK_DATA_DIR="$env:TEMP\sk-demo-c"; $env:SK_NAME='办公 PC'; $env:SK_KIND='desktop'; Start-Process $exe -ArgumentList '.'
```

## 项目结构

```
├─ src/
│  ├─ main/                 桌面 Electron 主进程 + 共享协议核心（CJS，零第三方运行时依赖）
│  │  main.js / preload.js / standalone.js
│  │  app.js / http.js / discovery.js / token.js / transfer.js / config.js / util.js / network-info.js / updater.js / version.js
│  │  main.js（桌面外壳）/ locations.js（安装版数据目录重定向、迁移与清理）/ autostart.js（Windows 开机自启动注册表控制）
│  ├─ renderer/             共享界面（无框架）：index.html / styles.css / app.js / brand.png
│  └─ mobile/
│     ├─ shell/index.html   Capacitor 启动壳（探测本地服务并跳转）
│     └─ node/index.js      移动端 Node 运行时入口（bridge.datadir → SendKingApp）
├─ scripts/
│  ├─ build-mobile.mjs      组装移动端 webDir + nodejs 项目（mobile:prepare），并检查内嵌 Node 的相对 require 是否齐全
│  ├─ ci-set-version.mjs    CI 同步版本号到 Android / iOS 工程
│  ├─ after-pack.cjs        electron-builder 打包钩子（Windows 裁剪 dxcompiler.dll 瘦身）
│  ├─ patch-portable.cjs    旧便携版 NSIS 模板补丁（仅历史兼容保留；v1.8.0 起不再使用便携版）
│  ├─ make_icons.cjs        以 build/icon.svg 为源生成桌面 / Android / iOS 图标与启动页
│  ├─ capture.js            Electron 截图验收脚本
│  └─ contrast.mjs          Apple HIG 对比度与 token 校验
├─ android/                 Capacitor Android 工程（含 MulticastLock、签名配置、sendking-release.keystore）
├─ ios/                     Capacitor iOS 工程（SPM 模式，Info.plist 本地网络权限；暂不打包）
├─ capacitor.config.json    appId com.sendking.app，webDir mobile/www，Nodejs 插件 nodeDir=nodejs
├─ build/                   electron-builder 图标资源（icon.svg 源文件 / icon.png / icon.ico）与 NSIS 安装脚本 installer.nsh
├─ .github/workflows/release.yml   构建与发布流水线（仅 Windows / Android）
├─ docs/screenshots/        24 张界面验收截图
└─ tests/integration.test.js  三实例集成测试 + 移动端上传 + 更新器（Chromium net.fetch 证书兼容）/ 便携版与安装版更新 / Android 应用内更新 + VPN 网卡兼容 + 默认路径 + v1.2.8 UI + v1.3.0 主题 / 新手引导一次 / 轻量化 + v1.4.0 白屏回归 / 圆形气泡几何 / 自动检查更新弹窗 + v1.4.1 单实例聚焦已有窗口 + v1.5.0 三栏布局 / 启动缓存与 CI 范围 / 截图结构测试 + v1.6.0 局域网信息 / 等权无中心 / 左右栏分工 / 设备详情与点击动画 + v1.7.0 安卓启动修复 / 三栏重排 / 放弃确认偏好 / 一步发送与排队自动发布 + v1.8.0 Windows 安装包 / 安装目录数据与迁移清理 / 开机自启动 / 安装版静默覆盖更新
```

## 测试与验收

```powershell
npm test                 # 26 项测试（~20s）：A/B/C 三实例集成测试（发现、发送权 FIFO 排队与顺延、一发多子集、SHA-256 校验、拒绝、取消、隐身、第四台 D 自动入圈）、移动端 /api/draft/upload、更新器版本比较/安装包选择、VPN 虚拟网卡过滤、桌面默认保存目录迁移、便携版与安装版下载更新、Android 应用内更新与本地网络权限、Windows 更新 VBS、设备名迁移、图标同步、v1.2.8 UI 结构，v1.3.0 新手引导持久化 / 四主题预设与对比 / 轻量化（零 runtime 依赖、afterPack 裁剪、回退 in-process-gpu），v1.4.0 启动自动检查更新弹窗 / 圆形气泡 Send-圈布局几何约束，v1.4.1 单实例重复启动不再 boot / 聚焦已有窗口，v1.5.0 三栏布局 / 圈内设备 / 仅 Windows+Android 发布范围与截图验收，v1.6.0 局域网信息卡（分类 / SSID 解析 / 演示快照 / state.network / Android 原生字段）/ 等权无中心排布 / 左右栏去重 / 设备详情浮层与点击动画，v1.7.0 移动端核心依赖完整性防回归（实际运行 build-mobile 并加载内嵌模块图）/ 三栏顺序重排 / 放弃发送确认偏好与设置持久化 / 选完即发与排队转正自动发布，以及 v1.8.0 Windows NSIS 安装配置与安装向导脚本（自启动选项页、强制当前用户、更新保留 data、清理 LocalAppData 缓存）/ 安装目录数据布局与旧便携版迁移清理 / 注册表开机自启动控制与设置接口 / nsis 更新模式、Setup 资产优先与无窗口静默覆盖脚本 / 渲染层文案与设置入口（24 张截图）
npm run contrast         # Apple HIG 对比度校验（全部 ≥ 4.5:1）
node scripts\make_icons.cjs   # 重新生成全套图标与启动页（Electron 离屏渲染，无需 Python）
```

重新生成界面截图（短暂弹出 4 个真实窗口约 40 秒，结束后自动关闭）：

```powershell
$p = Start-Process -FilePath '.\node_modules\electron\dist\electron.exe' -ArgumentList 'scripts\capture.js' -PassThru
$p.WaitForExit(260000); "exit=$($p.ExitCode)"
Get-Content (Join-Path $env:TEMP 'sendking-capture.log') -Encoding UTF8 -Tail 25
```

## 已知限制

- **移动端未经真机验证**：Android 工程、原生补丁、CI 构建脚本已就绪，但打包只在 GitHub Actions 上进行；本机没有 Android SDK，**没有在真机上跑过**。首次 tag 推送后的 Actions 运行结果与真机表现（尤其是局域网发现与权限弹窗）需要以实际构建为准，如构建报错请查看 Actions 日志。iOS 暂不打包，相关说明与工程保留供后续恢复。
- **iOS 限制最多**：产物是未签名 IPA，需要自签工具安装；iOS 14+ 对 UDP 广播 / 组播需要 Multicast Networking 权限（需 Apple 审核），本项目改用「子网单播扫描」兜底发现，但仍受系统本地网络权限与 Wi-Fi 省电策略影响，两/多台 iOS 设备之间能否稳定互发现需实测；iOS 无法自动更新，只能用自签工具重装新版。
- **macOS / Linux / iOS**：v1.5.0 起暂不打包，新版本 Release 不提供对应安装包；代码中的 `manual` 更新通道保留，恢复构建后即可继续使用（检查到新版本后显示「前往下载」，下载对应安装包覆盖安装即可，不丢数据）。Windows 安装版与 Android APK 仍为应用内更新。
- **平台范围（v1.5.0 起）**：目前只构建并发布 Windows（v1.8.0 起为 NSIS 安装版，不再提供免安装便携版）与 Android APK；macOS、Linux、iOS 暂不打包（不再产出 dmg / zip / AppImage / deb / ipa），相关工程与 `manual` 更新分支保留在仓库中，后续需要时再恢复 workflow job。旧版本 Release 仍保留当时的多端产物。
- **Windows 安装目录与权限**：安装向导以当前用户身份运行（无需管理员权限），默认安装到 `%LOCALAPPDATA%\Programs\Send King`；如需装到 `D:\Apps\Send King` 等自定义目录，请确保当前用户对该目录有写入权限（`C:\Program Files` 默认无写入权限，不建议选择）。安装后的程序文件、`data` 目录与卸载程序都在该目录内；卸载时会删除整个安装目录（包括 `data` 中的设置与记录），升级 / 覆盖安装则保留 `data`。安装包由 NSIS 生成，首次启动可能被 SmartScreen 提示「未知发布者」，选「仍要运行」即可。
- **体积与进程（Electron 架构下限）**：v1.3.0 已移除 `electron-updater` 并在 Windows 打包时裁剪 `dxcompiler.dll`（约 24.6 MB）；v1.4.0 因 Windows 真机白屏回退了 `--in-process-gpu`，Electron 正常为 4 个进程（主进程 / GPU / Utility 网络服务 / 渲染进程，这是进程不是线程，来自 Chromium 多进程架构）。Electron 本身仍带来约 90 MB 量级的体积；如果要求 10 MB 级安装包并显著减少进程，需要把外壳换成 Tauri + 系统 WebView 重写，本项目当前未更换。
- **Android 本地网络权限（Android 17+）**：项目 `targetSdk = 37`，在 Android 17 上系统默认禁止访问本地网络（UDP 广播 / 单播、局域网 TCP 都会被拦截并返回 `EPERM`，只有 `127.0.0.1` 回环不受影响），表现为每台设备都只看到自己、各自像一个独立空圈。v1.2.2 已声明并在启动时申请 `ACCESS_LOCAL_NETWORK` 运行时权限；v1.2.3 进一步将内嵌 Node 改为权限授予后再手动启动（`startMode: manual`），配合原生网卡信息与逐网卡广播，确保授权后内嵌服务从第一刻起就拥有可用的局域网套接字。若首次弹窗被拒绝，圈内空状态会显示「允许访问本地网络」按钮（再次拒绝后自动跳到本应用的系统权限设置页），授权后 1–2 秒内同一 Wi-Fi 下的设备就会自动加入同一个 Send-圈。
- **Windows 更新窗口**：v1.2.2 及更早版本使用 cmd 批处理，首次升级到 v1.2.3 时可能闪烁一次命令行窗口；v1.2.3 之后便携版与 v1.8.0 安装版的应用内更新都通过 `wscript.exe` 执行无窗口 VBS 脚本（安装版内部以 `/S` 静默覆盖安装），不会弹出命令行窗口。更新过程中软件会退出并在约 1–3 秒后自动重新启动新版本。
- **Android 存储**：接收的文件保存在应用私有目录（`应用内「Send King」文件夹`），暂不支持更改保存位置或在系统文件选择器中直接浏览；发送端可从系统文件选择器选取任意文件 / 文件夹上传。Android 应用内更新首次需要允许 Send King「安装未知应用」，按系统提示覆盖安装即可（数据保留）。
- **移动端文件上传**：选中的文件会先复制到应用 `outbox/` 再发送（不保留原路径，保留文件名与文件夹相对路径）。
- **网络**：依赖同一局域网；跨网段、AP 隔离、公司 Wi-Fi 客户端隔离下可能互相发现不到。首次运行 Windows 防火墙可能询问是否放行专用网络（若弹窗被误点拒绝，请在「Windows 防火墙 → 允许应用通过防火墙」中放行 Send King）。开启梯子（Clash / Mihomo / WireGuard / Tailscale 等）时软件会自动跳过虚拟网卡、优先物理局域网地址并直连传输；但如果代理开启了「全局 TUN + 劫持局域网 / 私有网段」之类的强力规则，仍需在代理规则中把局域网网段设为 `DIRECT`（或将本机局域网地址加入绕过列表）。
- **局域网信息卡读取范围**：通过系统物理网卡读取当前局域网类型、IP、网段前缀与网卡名，并自动跳过 VPN / 代理虚拟网卡；Windows 读取 Wi-Fi 名称（SSID）需要系统定位权限，Android 读取 SSID 也需要定位权限，未授权或读取失败时信息卡只显示「Wi-Fi」/「有线」类型与 IP，不影响文件传输。
- **传输安全**：局域网明文 HTTP，无 TLS 加密与断点续传（同一分享内单个文件失败会自动重试并续传剩余字节）；完整性由逐文件 SHA-256 校验保证。
- **更新检查与加速器 / 抓包工具**：v1.2.9 起桌面端更新检查与安装包下载改走 Electron 的 Chromium 网络栈（`net.fetch`），会使用操作系统证书库并遵循系统代理，因此即使开着 Steam++ / Watt Toolkit、Fiddler、Charles 等用本机根证书接管 GitHub 流量的工具也能正常检查和下载更新。v1.2.8 及更早版本使用 Node 自带的根证书库，遇到这类工具会报 `无法连接 GitHub：unable to verify the first certificate` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE`；遇到时请手动下载一次 v1.2.9 覆盖旧版，之后即可在应用内正常更新（新版本也会把证书类错误翻译成可操作的中文提示）。
- **历史记录**：最多保留最近 200 条。