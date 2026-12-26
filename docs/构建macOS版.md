# 构建 macOS 版

## 先明确一件事

Mac 包**只能在 macOS 上编译**：Tauri 需要 macOS SDK、`codesign`、`hdiutil` 等系统工具，Windows 上没有可行的交叉编译路径。
所以流程是「把源码拷到 Mac → 在 Mac 上跑一个脚本」，而不是在 Windows 上点一下就出 `.dmg`。

## 一、准备 Mac 环境（只需一次）

打开「终端」，逐条执行：

```bash
# 1. 编译工具链（弹窗点「安装」，约 5~10 分钟）
xcode-select --install

# 2. Node.js 20 LTS（也可以从 nodejs.org 下 pkg 安装）
brew install node

# 3. Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

验证：

```bash
xcode-select -p     # 有输出即 OK
node -v             # v20.x 或更高
cargo --version
```

> Apple Silicon 与 Intel Mac 都能构建；`build-mac.sh universal` 会同时出两种架构。

## 二、把工程拷到 Mac

**不要**拷 Windows 这边的 `node_modules`（里面是 win32 二进制）和 `src-tauri/target`（几个 GB 的 Windows 编译缓存）。
项目里已备好一个纯净源码包：

```
release/cuoti_0.6.1_source.zip     # 约 4 MB，含源码、图标、锁文件、构建脚本
```

传过去（AirDrop / U 盘 / 微信文件传输都行），在 Mac 上解压，进入目录：

```bash
cd ~/Downloads/CuoTi      # 换成你解压后的路径
```

也可以在 Mac 上重新打一份：`npm run pack:src`（会生成同上文件）。

## 三、一条命令构建

```bash
chmod +x build-mac.sh
./build-mac.sh              # M 芯片（arm64），推荐
# 或
./build-mac.sh universal    # Intel + M 芯片通用包，体积约翻倍，编译更久
```

脚本会依次完成：检查环境 → 清掉 Windows 残留依赖 → `npm ci` → `rustup target add` → `tauri build`（只出 `.app`）→ ad-hoc 签名与校验 → 用 `hdiutil` 生成 DMG（附 `安装说明.txt`）→ 打印产物路径。

耗时参考：首次 10~20 分钟（Rust 全量编译），之后改代码增量 1~3 分钟。

## 四、产物与安装

```
src-tauri/target/aarch64-apple-darwin/release/bundle/
├─ macos/cuoti.app
└─ dmg/cuoti_0.7.4_aarch64.dmg      # arm64 为 M 系列原生包；universal 模式文件名后缀不同
```

1. 双击 `.dmg`，把「知错」拖进「应用程序」（DMG 里附了 `安装说明.txt`）。
2. 未做 Apple 公证，首次打开可能被 Gatekeeper 拦：
   - macOS 15 及以上：打开「系统设置 → 隐私与安全性」，在底部「安全性」处点「仍要打开」；
   - 或直接清除隔离属性（见下）。
3. 若提示「已损坏，无法打开」，终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/cuoti.app
```

（`cuoti.app` 是实际名字；不确定就 `ls /Applications | grep -i cuoti` 看一下。）

## 五、数据位置与跨设备

macOS 版数据目录：

```
~/Library/Application Support/com.studysi.cuoti/CuoTiData/cuoti.db
```

Windows 与 macOS 的数据是各自独立的。要共用同一套题库，装好后在「设置 → WebDAV 同步」填同一个网盘地址即可：
**先在一台设备上点「用本地覆盖云端」建立基线，另一台再点「立即同步」**，避免同一学员被当成两条记录。

## 六、想要「下载即开、不弹警告」（可选）

需要 Apple Developer 账号（99 美元/年）。在 developer.apple.com 生成 **Developer ID Application** 证书并导入钥匙串，然后：

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: 你的名字 (TEAMID)"
export APPLE_ID="你的 Apple ID"
export APPLE_PASSWORD="App 专用密码"     # appleid.apple.com 生成
export APPLE_TEAM_ID="TEAMID"
./build-mac.sh
```

Tauri 会自动签名并提交公证（首次多花几分钟）。没有证书时脚本仍能出可用的 ad-hoc 签名包，只是首次打开需要手动放行。

## 七、常见报错对照

| 报错 | 原因与处理 |
|---|---|
| `xcrun: error: invalid active developer path` | 没装 Command Line Tools：`xcode-select --install` |
| `ld: framework not found Security` | 同上，工具链不完整 |
| `npm ci` 报 `@esbuild/...` 平台不匹配 | 拷了 Windows 的 `node_modules`：`rm -rf node_modules && npm ci` |
| `can't find crate for 'std'` | 拷了 Windows 的 `src-tauri/target`：`rm -rf src-tauri/target` 重编 |
| `failed to bundle project: error running bundle_dmg.sh` | 新版 macOS 上 Tauri 自带脚本的 `grep` 正则报错（`bad regex '/dev/diskNs'`）。新脚本已改为只构建 `.app` 再用 `hdiutil` 手动出 DMG，正常不会再遇到；若手动用旧命令构建，先 `hdiutil detach /Volumes/cuoti` 并清掉挂载残留再试 |
| App 打开即闪退（M 芯片） | 签名不完整：先 `xattr -dr com.apple.quarantine`，仍不行改用 `.dmg` 安装而不是直接拷贝 `.app` |
| `ModuleNotFoundError` / `command not found: npx` | Node 没装好或 PATH 未生效，重开终端 |
| 编译卡在 `Downloading crates ...` | 首次拉取依赖较慢，可配国内镜像：`~/.cargo/config.toml` 里 `replace-with = 'rsproxy-sparse'` |

## 八、在没有 Mac 的情况下

可以用 GitHub Actions 的 macOS runner 云端构建（免费额度够用）：

```yaml
name: build-mac
on: [workflow_dispatch]
jobs:
  mac:
    runs-on: macos-14          # Apple Silicon
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm }
      - uses: dtolnay/rust-toolchain@stable
      - run: npm ci
      - run: npx tauri build --target aarch64-apple-darwin --bundles app,dmg
      - uses: actions/upload-artifact@v4
        with:
          name: cuoti-mac
          path: src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/*.dmg
```

把工程推到 GitHub 仓库后手动触发即可，产物在 Actions 的 Artifacts 里下载。
