# 从源码构建 Mac 版

构建和验收在 Apple Silicon Mac 上运行，需要 Xcode Command Line Tools 提供的 Swift 编译器、系统 SDK 和打包工具。当前发行目标是 macOS 14 及以上。构建使用仓库的 Swift、Python、网页资源、数据库结构和图标。构建机上的用户数据库、录音和已下载模型都不打入包内。

## 准备 Python 运行时

使用 Astral 的 CPython 3.12.15 发行版 **20261003**。本次使用的架构是 `aarch64-apple-darwin`。从上游下载 `cpython-3.12.15+20261003-aarch64-apple-darwin-install_only.tar.gz`，核对 SHA-256 为 `316a463172740e71d8dca1f2730784e325f3f720941137b5d674d5801a632213`。解压后将 `PARKING_PYTHON_RUNTIME` 指向含 `bin/python3.12` 的目录。也可使用已安装的同版本 uv 受管 Python。[上游发行清单](https://github.com/astral-sh/python-build-standalone/releases/tag/20261003) · [上游发行包结构](https://gregoryszorc.com/docs/python-build-standalone/main/distributions.html)

## 构建与验证

CPython 标准库的上游许可随包保存在 `Contents/Resources/runtime/lib/python3.12/LICENSE.txt`。仓库的 `mac/licenses/python-build-standalone-20261003/` 存有该构建完整发行归档中 `python/licenses/` 的全部 19 项许可原文。封包将其一同复制到 `Contents/Resources/licenses/`。上游对应归档为 `cpython-3.12.15+20261003-aarch64-apple-darwin-pgo+lto-full.tar.zst`，SHA-256 为 `a23a0baff73a5f10c820841cc1889a5b7fc12048fe8c0622f6a481ab82ea367b`。[上游发行清单](https://github.com/astral-sh/python-build-standalone/releases/tag/20261003)

在仓库根目录运行以下命令。将运行时路径换成上一步解压得到的目录。

```sh
PARKING_PYTHON_RUNTIME="/path/to/python" zsh mac/build.sh
/usr/bin/python3 -B mac/verify_release.py
```

构建和验收使用同一文件 `dist/<版本>/Idea-Parking-Lot-macOS-arm64.dmg`，版本来自 `mac/Info.plist`。脚本从仓库读取 `mac/Parking.icns`。更换应用图标时，可用 `PARKING_ICON_PNG` 指向从 `public/icon.svg` 导出的 1024 像素透明 PNG，重建图标再封包。可选的 `PARKING_SITE_URL` 只接受 HTTPS 站点首页，默认打开应用自带的本机服务。

验收会将 DMG 只读挂载，复制到临时 Applications 目录，卸载磁盘后运行副本。验收账号和数据库均为临时数据。用 `PARKING_VERIFY_LLAMA` 指向已经校验的 Apple Silicon `llama-completion` 时，验收还会用内置 Python 启动它的版本检查。另可传入 `PARKING_VERIFY_MODEL_FILE` 与 `PARKING_VERIFY_RUNTIME_ARCHIVE`，分别指向对应的 GGUF 和原版运行时压缩包。验收会在私有临时目录重新校验两份文件、模拟续传完成，并通过应用自己的 HTTP 接口离线整理一条人工样例。

脚本使用 ad-hoc 签名校验本机产物。Developer ID 签名、公证和发布需要发行者自己的授权流程。模型和推理引擎的获取发生在用户明确选择安装之后，下载地址、校验值及版本以同一源码版本的 `managed_model.py` 为准。
