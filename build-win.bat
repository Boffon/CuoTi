@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   知错 - Windows 正式版打包
echo ============================================
echo.

rem NSIS / WiX 打包工具默认从 GitHub 下载，国内常被墙。
rem 这里走 GitHub 加速镜像；若你网络可直连 GitHub，删掉下面这行即可。
set TAURI_BUNDLER_TOOLS_GITHUB_MIRROR=https://ghfast.top

echo 正在安装依赖（已有则跳过）...
call npm install
if errorlevel 1 goto fail

echo.
echo 正在编译并打包，首次约 20~30 分钟，请勿关闭窗口...
call npm run tauri -- build --bundles nsis,msi
if errorlevel 1 goto fail

echo.
echo ============================================
echo   打包完成，产物位置：
echo ============================================
echo [NSIS 安装包 - 推荐，无需管理员]
dir /b src-tauri\target\release\bundle\nsis\*.exe
echo.
echo [MSI 安装包 - 需要管理员权限]
dir /b src-tauri\target\release\bundle\msi\*.msi
echo.
echo [免安装单文件版 - 直接双击运行]
echo   src-tauri\target\release\cuoti.exe
echo.
pause
exit /b 0

:fail
echo.
echo [失败] 构建未完成，请把上面的错误信息截图反馈。
pause
exit /b 1
