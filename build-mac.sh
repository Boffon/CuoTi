#!/usr/bin/env bash
# 在 macOS 上构建「知错」安装包（Apple Silicon / 通用二进制）
#
# 用法（在 Mac 上，项目目录内）：
#   chmod +x build-mac.sh
#   ./build-mac.sh              # 只出 M 芯片（arm64）包，体积小
#   ./build-mac.sh universal    # 出 Intel + M 芯片通用包，体积翻倍、编译更久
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
if [ "$MODE" = "universal" ]; then
  TARGET="universal-apple-darwin"
  info "==> 添加交叉编译目标（Intel + Apple Silicon）"
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
else
  TARGET="aarch64-apple-darwin"
  info "==> 添加 Apple Silicon 编译目标"
  rustup target add aarch64-apple-darwin
fi

# ---------- 构建 ----------
info "==> 编译 Rust 并打包（首次约 10~20 分钟，之后增量 1~3 分钟）"
npx tauri build --target "$TARGET" --bundles app,dmg

OUT="src-tauri/target/$TARGET/release/bundle"
APP_PATH="$(ls -d "$OUT"/macos/*.app 2>/dev/null | head -1 || true)"
DMG_PATH="$(ls "$OUT"/dmg/*.dmg 2>/dev/null | head -1 || true)"

# ---------- 本地 ad-hoc 签名 ----------
# 没有 Apple Developer 证书时，Tauri 本身会用 "-"（ad-hoc）签名；这里再补一次，
# 避免个别情况下 .app 因签名不完整在 M 芯片上直接闪退。
if [ -n "$APP_PATH" ]; then
  info "==> ad-hoc 签名并校验 $APP_PATH"
  codesign --force --deep --sign - "$APP_PATH" >/dev/null 2>&1 || ylw "ad-hoc 签名失败（仍可分发，但可能触发 Gatekeeper）"
  if codesign --verify --deep --strict "$APP_PATH" >/dev/null 2>&1; then
    grn "签名校验通过"
  else
    ylw "签名校验未通过，安装后按下方提示清除隔离属性"
  fi
  xattr -cr "$APP_PATH" 2>/dev/null || true
fi

# ---------- 结果 ----------
echo
grn "==> 构建完成（目标：$TARGET）"
[ -n "$DMG_PATH" ] && ls -lh "$DMG_PATH"
[ -n "$APP_PATH" ] && du -sh "$APP_PATH"

cat <<EOF

产物位置：
  .app  -> ${APP_PATH:-$OUT/macos/}
  .dmg  -> ${DMG_PATH:-$OUT/dmg/}

安装：
  1. 双击 .dmg，把「知错」拖进「应用程序」；
  2. 未做 Apple 公证，首次打开可能被 Gatekeeper 拦，任选其一：
       · 右键点 App ->「打开」-> 再点「打开」
       · 或终端执行：xattr -dr com.apple.quarantine /Applications/cuoti.app

想做成下载即开、无需提示的正式包，需要 Apple Developer 账号（99 美元/年）：
  在 https://developer.apple.com 生成 Developer ID Application 证书并导入钥匙串，
  然后设置环境变量再构建，公证由 Tauri 自动完成：
    export APPLE_SIGNING_IDENTITY="Developer ID Application: 你的名字 (TEAMID)"
    export APPLE_ID="你的 Apple ID"
    export APPLE_PASSWORD="App 专用密码"
    export APPLE_TEAM_ID="TEAMID"
EOF
