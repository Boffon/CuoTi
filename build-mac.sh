#!/usr/bin/env bash
# 在 macOS 上构建「知错」安装包（Apple Silicon / 通用二进制）
#
# 用法（在 Mac 上，项目目录内）：
#   chmod +x build-mac.sh
#   ./build-mac.sh              # M 系列芯片（arm64）原生包，体积小（推荐）
#   ./build-mac.sh universal    # Intel + M 芯片通用包，体积翻倍、编译更久
#
# 前置条件（只需一次）：
#   1. Xcode Command Line Tools  -> xcode-select --install
#   2. Node.js 20 LTS 或更高     -> brew install node
#   3. Rust                      -> curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
#
# 注意：不要在 Mac 上直接复用 Windows 拷来的 node_modules 与 src-tauri/target，
# 脚本检测到会自己清掉重装 / 重编。

set -euo pipefail
cd "$(dirname "$0")"

MODE="${1:-arm64}"
red()  { printf '\033[31m%s\033[0m\n' "$*"; }
grn()  { printf '\033[32m%s\033[0m\n' "$*"; }
ylw()  { printf '\033[33m%s\033[0m\n' "$*"; }
info() { printf '\033[36m%s\033[0m\n' "$*"; }

if [ "$(uname -s)" != "Darwin" ]; then
  red "这个脚本只能在 macOS 上运行（Tauri 的 Mac 包无法在 Windows 上交叉编译）。"
  exit 1
fi

if [ "$MODE" != "arm64" ] && [ "$MODE" != "universal" ]; then
  red "参数只能是 arm64 或 universal，收到：$MODE"
  exit 1
fi

# ---------- 环境检查 ----------
info "==> 检查构建环境"
if ! xcode-select -p >/dev/null 2>&1; then
  red "缺少 Xcode Command Line Tools，请先执行：xcode-select --install"
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  red "缺少 Node.js，请先安装 Node 20 LTS 或更高版本（brew install node）"
  exit 1
fi
NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  red "Node.js 版本过低（当前 $(node -v)），Vite 6 需要 18 以上，建议 20 LTS"
  exit 1
fi
if ! command -v cargo >/dev/null 2>&1; then
  red "缺少 Rust，请先执行：curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
  exit 1
fi
info "Node $(node -v) / npm $(npm -v) / $(rustc --version)"

# ---------- 清掉 Windows 带来的产物 ----------
# Windows 的 node_modules 里是 win32 原生二进制（esbuild / rollup），在 Mac 上必然报错
if [ -d node_modules ]; then
  if [ -d node_modules/@esbuild/win32-x64 ] && [ ! -d node_modules/@esbuild/darwin-arm64 ]; then
    ylw "检测到 Windows 版依赖，删除后按 Mac 平台重装…"
    rm -rf node_modules
  fi
fi
# Rust 的 target 目录平台相关且体积很大，跨平台复用会报 "can't find crate for `std`"
if [ -d src-tauri/target ]; then
  if ! find src-tauri/target -maxdepth 2 -name '*apple-darwin*' -print -quit 2>/dev/null | grep -q .; then
    ylw "src-tauri/target 看起来不是 macOS 编译产物，删除后重编（首次约 10~20 分钟）…"
    rm -rf src-tauri/target
  fi
fi

# ---------- 依赖 ----------
info "==> 安装前端依赖（npm ci 严格按 package-lock 安装）"
if ! npm ci; then
  ylw "npm ci 失败（多为锁文件与 package.json 不同步），改用 npm install 兜底"
  npm install
fi

# ---------- 目标架构 ----------
FINAL_ARCH=""
if [ "$MODE" = "universal" ]; then
  TARGET="universal-apple-darwin"
  FINAL_ARCH="x86_64 + arm64"
  info "==> 添加交叉编译目标（Intel + Apple Silicon）"
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
else
  TARGET="aarch64-apple-darwin"
  FINAL_ARCH="arm64"
  info "==> 添加 Apple Silicon 编译目标"
  rustup target add aarch64-apple-darwin
fi

# ---------- 构建 ----------
# 只构建 .app；DMG 在下方用 hdiutil 生成（Tauri 自带的 bundle_dmg.sh 在新版 macOS 上
# 会因 grep 正则报 “brackets ([ ]) not balanced” 中断，导致拿不到 DMG）。
info "==> 编译 Rust 并打包 .app（首次约 10~20 分钟，之后增量 1~3 分钟）"
npx tauri build --target "$TARGET" --bundles app

OUT="src-tauri/target/$TARGET/release/bundle"
APP_PATH="$(ls -d "$OUT"/macos/*.app 2>/dev/null | head -1 || true)"
if [ -z "$APP_PATH" ]; then
  red "没有找到构建产物 .app，请查看上面的编译日志"
  exit 1
fi

# ---------- 签名 ----------
# 配置了 Developer ID 时，Tauri 已在构建阶段完成正式签名与（按环境变量）公证，此处不再覆盖；
# 没有证书时补一次 ad-hoc 签名，避免 .app 因签名不完整在 M 系列芯片上直接闪退。
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
  info "==> 已配置 Developer ID，保留 Tauri 的正式签名"
  if codesign --verify --deep --strict "$APP_PATH" >/dev/null 2>&1; then
    grn "签名校验通过"
  else
    ylw "签名校验未通过，请检查证书与钥匙串权限"
  fi
else
  info "==> ad-hoc 签名并校验 $APP_PATH"
  codesign --force --deep --sign - "$APP_PATH" >/dev/null 2>&1 || ylw "ad-hoc 签名失败（仍可分发，但可能触发 Gatekeeper）"
  if codesign --verify --deep --strict "$APP_PATH" >/dev/null 2>&1; then
    grn "签名校验通过"
  else
    ylw "签名校验未通过，安装后按下方提示清除隔离属性"
  fi
fi
xattr -cr "$APP_PATH" 2>/dev/null || true

# ---------- 生成 DMG ----------
VERSION="$(node -p "require('./package.json').version")"
if [ "$MODE" = "universal" ]; then
  ARCH_SUFFIX="universal"
else
  ARCH_SUFFIX="aarch64"
fi
DMG_DIR="$OUT/dmg"
DMG_PATH="$DMG_DIR/cuoti_${VERSION}_${ARCH_SUFFIX}.dmg"
info "==> 生成 DMG 安装包（${FINAL_ARCH}）"
STAGE="$(mktemp -d)"
cp -R "$APP_PATH" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
cat > "$STAGE/安装说明.txt" <<'TXT'
知错 · 一对一错题本（macOS）

安装方法：
1. 把 cuoti.app 拖到左侧的 Applications（应用程序）文件夹。
2. 首次打开若提示“无法验证开发者 / 无法打开”：
   · 打开「系统设置 → 隐私与安全性」，在底部“安全性”处点「仍要打开」；
   · 或打开「终端」，执行：
     xattr -dr com.apple.quarantine /Applications/cuoti.app
   然后再从「应用程序」里打开。

说明：本安装包为 Apple Silicon（M 系列芯片）原生版本，已完成 ad-hoc 签名；
      因未使用 Apple Developer 证书公证，系统首次打开前会要求手动确认。
TXT
mkdir -p "$DMG_DIR"
rm -f "$DMG_PATH"
hdiutil create -volname "知错 ${VERSION}" -srcfolder "$STAGE" -ov -format UDZO -fs HFS+ "$DMG_PATH" >/dev/null
rm -rf "$STAGE"

# ---------- 结果 ----------
echo
grn "==> 构建完成（目标：${TARGET}，架构：${FINAL_ARCH}）"
ls -lh "$DMG_PATH"
du -sh "$APP_PATH"

cat <<EOF

产物位置：
  .app  -> ${APP_PATH}
  .dmg  -> ${DMG_PATH}

安装：
  1. 双击 .dmg，把「cuoti.app」拖进「应用程序」（DMG 里也附了 安装说明.txt）；
  2. 未做 Apple 公证，首次打开会被 Gatekeeper 拦，任选其一：
       · macOS 15 及以上：「系统设置 → 隐私与安全性」底部点「仍要打开」
       · 或终端执行：xattr -dr com.apple.quarantine /Applications/cuoti.app
  3. 本包为 ${FINAL_ARCH} 架构，M 系列芯片（M1/M2/M3/M4）可直接运行。

想做成下载即开、无需提示的正式包，需要 Apple Developer 账号（99 美元/年）：
  在 https://developer.apple.com 生成 Developer ID Application 证书并导入钥匙串，
  然后设置环境变量再构建，公证由 Tauri 自动完成：
    export APPLE_SIGNING_IDENTITY="Developer ID Application: 你的名字 (TEAMID)"
    export APPLE_ID="你的 Apple ID"
    export APPLE_PASSWORD="App 专用密码"
    export APPLE_TEAM_ID="TEAMID"
EOF
