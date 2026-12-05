# 没有 Mac，怎么出 macOS 安装包

Mac 包**必须在 Apple 工具链上编译**（需要 macOS SDK、`codesign`、`hdiutil`），Windows 上无法交叉编译。
但「编译」可以借别人的机器做——你不用买 Mac，用 GitHub 免费的 macOS 机器即可，产物是一条 `.dmg`，复制到任何 Mac 上都能装。

## 三条路线怎么选

| 路线 | 成本 | 耗时 | 适合 |
|---|---|---|---|
| **GitHub Actions**（推荐） | 免费（公开仓库无限时长；私有仓库每月约 200 分钟 macOS 额度） | 首次配置 10 分钟，之后每次构建 8~15 分钟 | 长期用，改一次代码出一版 |
| 租云 Mac（MacinCloud / MacStadium） | 约 $1/小时起 | 30~60 分钟 | 只出一次、不想碰 Git |
| 借一台 Mac | 免费 | 20 分钟 | 身边有 Mac 用户 |

三条路用的是同一份源码，区别只在「在哪台机器上敲命令」。

---

## 路线 A：GitHub Actions（免费，一次配置长期可用）

仓库里已经放好两个 workflow，推上去就能用：

- `.github/workflows/build-desktop.yml` —— **手动构建**，选平台出包，产物在 Artifacts 下载（这次主要用它）
- `.github/workflows/release.yml` —— 打 `v*` 标签时自动出三平台包并建 Release

### A1. 把代码放到 GitHub

**① 注册/登录** <https://github.com>（没有账号先注册，免费）。

**② 新建一个空仓库**：右上角 `+` → New repository → 名字随意（如 `cuoti`）→ 可见性选 **Private** 或 Public 都行 → **不要**勾 "Add a README file" → Create。

> 公开仓库的 Actions 时长完全免费；私有仓库每月 2000 分钟，macOS 机器按 10 倍计费，约等于 200 分钟实际构建，够跑 15 次以上。

**③ 把本工程推上去**，两种方式挑一种：

**方式一：GitHub Desktop（图形化，推荐给不常用命令行的人）**

1. 下载安装 <https://desktop.github.com>，用刚才的账号登录；
2. 菜单 `File → Add local repository…`，选择
   `C:\Users\boffon\WorkBuddy\2026-11-21-09-39-53\CuoTi`；
3. 左下角会提示有未提交改动，填一句 summary（如 `CuoTi 0.6.1`）→ **Commit to main**；
4. 顶部 **Publish repository**，取消勾选 "Keep this code private" 即为公开仓库，点 Publish。

**方式二：命令行（Git Bash / PowerShell 均可）**

```bash
cd /c/Users/boffon/WorkBuddy/2026-11-21-09-39-53/CuoTi

# 首次使用 git 才需要，配过可跳过
git config user.name  "你的名字"
git config user.email "你的邮箱"

git remote set-url origin https://github.com/<你的用户名>/cuoti.git
git add -A
git commit -m "CuoTi 0.6.1"
git push -u origin main
```

推送时浏览器会弹 GitHub 登录授权，按提示走即可。仓库只有约 5 MB（`node_modules`、`target`、安装包都在 `.gitignore` 里）。

> 网页拖拽上传也能凑合，但 GitHub 一次最多 100 个文件、且会跳过 `.github` 这类隐藏目录，容易漏文件，不建议。

### A2. 触发构建

1. 打开仓库页面 → **Actions** 标签；
2. 首次会提示 "Workflows aren't being run on this repository"，点 **I understand my workflows, go ahead and enable them**；
3. 左侧选 **构建安装包** → 右侧 **Run workflow**；
4. 下拉里选 `mac-arm64`（M 芯片，推荐），点绿色 **Run workflow**；
5. 等 8~15 分钟（首次没有缓存会久一点），进度条走完变成绿勾。

需要 Intel 也能用时选 `mac-universal`（编译约翻倍时间）。

### A3. 下载产物

1. 点进这次运行 → 页面底部 **Artifacts** → 下载 `cuoti-mac-arm64`（zip）；
2. 解压后里面是：
   - `cuoti_0.6.1_aarch64.dmg` —— 给 Mac 安装用
   - `cuoti-arm64.app.zip` —— 备用（直接放应用文件夹，保住可执行权限）
3. 把 dmg 传到 Mac（微信/网盘/U 盘都行），双击 → 拖进「应用程序」。

首次打开若被 Gatekeeper 拦：右键点 App →「打开」→ 再点「打开」；提示「已损坏」时在 Mac 终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/cuoti.app
```

### A4. 以后改代码怎么再出包

改完 → GitHub Desktop 里 Commit + Push（或 `git add -A && git commit -m "..." && git push`）→ Actions 再点一次 Run workflow。全程不需要 Mac。

---

## 路线 B：租一台云 Mac（只出一次的话）

1. 注册 MacinCloud / MacStadium，选 **Pay-As-You-Go** 的 M 芯片机型（约 $1/小时）；
2. 远程桌面进去后，装好 Xcode Command Line Tools（`xcode-select --install`）；
3. 把 `release/cuoti_0.6.1_source.zip`（4.2 MB，已排除 Windows 依赖与编译缓存）传上去，解压；
4. 终端执行：

   ```bash
   cd ~/Desktop/CuoTi
   npm install                  # 云 Mac 上没有 node_modules，先装依赖
   chmod +x build-mac.sh
   ./build-mac.sh
   ```

   （云机器没装 Rust 的话先跑一次 `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`）
5. 产物在 `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`，通过网盘下载回来，关机退租。

> 注意：云 Mac 上不要跑 `npm ci` 之前又跑 `build-mac.sh` 里的清理逻辑造成重复安装；脚本自身会检测并处理，直接跑脚本也行（它内部会 `npm ci`）。

## 路线 C：借一台 Mac

把 `release/cuoti_0.6.1_source.zip` 拷过去，解压后执行 `chmod +x build-mac.sh && ./build-mac.sh`，20 分钟内拿到 dmg。详细说明见 `docs/构建macOS版.md`。

---

## 常见问题

**Actions 页面找不到「构建安装包」**
`.github/workflows` 没推上去（网页上传容易漏隐藏目录）。用 GitHub Desktop 或命令行重新 push，确认仓库里能看到 `.github/workflows/build-desktop.yml`。

**按钮是灰的 / 提示 workflow 未启用**
新仓库首次需要在 Actions 页面点一次 "I understand my workflows…"；私有仓库还要确认 Settings → Actions → General 里 Allow all actions 未被禁用。

**构建失败在 `npm ci`**
多为 `package-lock.json` 没一起推上去。检查仓库根目录有没有这个文件。

**构建失败在 Rust / linker**
workflow 已固定 `macos-15` + `dtolnay/rust-toolchain`，正常不会缺工具链；若 GitHub 改了 runner 名称，把 `runs-on` 改成当时可用的 `macos-15` / `macos-14` 即可。

**产物下下来是空的**
说明打包步骤没产出 dmg，去运行日志里搜 `error`，通常是 `tauri.conf.json` 的 bundle 配置或磁盘空间问题，把日志发我。

**私有仓库额度不够**
把仓库改成 Public（Settings → General → 最下方 Change visibility），公开仓库的 Actions 不计费。

**能不能在 Windows 上直接出 dmg**
不能。`hdiutil`、`codesign`、macOS SDK 都没有 Windows 版本；用 Docker + osxcross 属于非官方方案且涉及 Apple SDK 授权，不建议。

---

## 顺带一提

dmg 未做 Apple 公证，所以首次打开会有一次「无法验证开发者」的提示。要让别人下载即开，需要 Apple Developer 账号（99 美元/年）配置 Developer ID 证书，`release.yml` 里已预留了签名/公证所需的环境变量注释，填进仓库 Secrets 即可自动签名。
