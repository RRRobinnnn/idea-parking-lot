# Windows 桌面版

从仓库的 Releases 下载 `Idea-Parking-Lot-Windows-x64-Setup.exe`，双击安装。适用 64 位 Windows 10、11。注册信息和笔记保存在 `%APPDATA%\Idea Parking Lot\data`。卸载程序保留这些私人数据。安装包内含运行时和多语言语音模型。文字整理可在应用内下载推荐模型（首次需联网，约 1.15 GB），也可连接本机运行的 Ollama 或 LM Studio。

## 从源码构建

在 Windows x64 上准备 Python 3.11 或更新版本、Node.js（含 npm）和 NSIS 3 Unicode。PowerShell 中进入仓库，然后执行：

```powershell
.\windows\build.ps1
```

脚本从 Python.org 获取 CPython 3.14.10 嵌入式运行时，从 Electron 官方 GitHub Release 获取 44.9.3 的 Windows x64 ZIP，从 Hugging Face 获取固定版本的 Systran Faster Whisper tiny。所有安装包输入的 SHA-256 在 `build.py` 与 `speech-wheels.lock` 中。构建不会读取现有账号、笔记或模型偏好。

安装包位于 `dist\<版本>\Idea-Parking-Lot-Windows-x64-Setup.exe`，版本来自 `windows/package.json`。支持 `-NsisPath` 指定构建器。脚本还使用嵌入式 Windows Python 测试窗口连接、账号持久化，以及 Whisper 语音和静音检测模型加载。安装后使用开始菜单「灵感停车场」启动。开发用回归测试可在仓库根目录运行：

```powershell
python -B -m unittest windows.test_desktop test_server test_web_transcribe
```

语音解码单测需要开发环境安装 PyAV 和 NumPy。成品中的转写环境独立打包。Windows 安装包当前未使用发布者证书签名。
