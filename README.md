# Idea Parking Lot · 灵感停车场

写一句，点「保存」。来源、下一步和标签都可以等有需要再加。支持语音输入、本地 AI 整理、复制提示词，以及导出 Markdown、TXT 和 Word。

每条记录旁边都可以点「归档」或「删除」。归档的记录可在「已归档」中移回；删除后可立即撤销，也可到「回收站」恢复到原来的位置。

点「我的灵感」里的一颗星即可置顶，再点一次取消。星标按账号保存在当前设备的应用或浏览器里，断网也能用。

## 安装

- **Mac**（Apple Silicon，macOS 14 或以上）：打开 DMG，把应用拖到「应用程序」。[下载 Mac 安装包](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest/download/Idea-Parking-Lot-macOS-arm64.dmg)
- **Windows**（Windows 10/11 x64）：双击下载的 Setup.exe 安装。[下载 Windows 安装包](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest/download/Idea-Parking-Lot-Windows-x64-Setup.exe)

Mac 版尚未公证，Windows 版尚未使用发布者证书签名，首次打开时系统可能提示无法验证开发者。每个版本都提供文件校验值。[查看发行说明和 SHA-256](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest)

第一次打开时，在自己的电脑上注册工作区账号。默认将灵感保存在本机，换一台电脑注册同一邮箱会得到一个独立的工作区。

## AI 整理

输入文字或完成语音转写后，点「AI 整理」。如果一段里有多个独立想法，可以分别修改、勾选并保存，或点「保留为一条」返回整段。每条拆出的灵感都会保留整段原文。

要把已有灵感整理成提纲，点「管理」，勾选至少两条，再点「生成提纲」。预览中可以直接改写，点「导出 Markdown」即可下载。生成和编辑提纲都不会改动原来的灵感。

电脑已有 Ollama 或 LM Studio 时，打开其本机服务并加载模型，应用会优先使用它。第一次使用 AI 的朋友可以写下一句话，点「AI 整理」→「获取离线模型」。界面会显示下载大小，点「下载到这台电脑」才会联网。下载 Qwen2.5-1.5B-Instruct 和 llama.cpp 共约 **1.15 GB**，完成后即使断网也能整理。你可以预览、采用或撤销整理结果，原话随灵感保存。下载用时取决于网络，生成速度取决于电脑。

直接保存、编辑、导出和复制提示词都不需要下载文字模型。Mac 的本机听写使用可用的本地语音资源，Windows 安装包自带一个小型语音转写模型。[Qwen 模型](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) · [llama.cpp 运行时](https://github.com/ggml-org/llama.cpp/releases/tag/b8112)

## 交给 Codex 或 WorkBuddy

把下面这句话和仓库链接发给可以在你电脑上运行命令的助手即可。

> 请帮我安装 https://github.com/RRRobinnnn/idea-parking-lot 。先检查我的系统与架构，优先从这个仓库的 Releases 下载匹配的安装包，用同一版本的 SHA256SUMS.txt 校验后安装。若没有匹配的安装包，按 README 从源码运行。安装后打开登录页，并把注册和可选的模型下载留给我操作。

## 从源码运行

准备 Python 3.11 或以上，在仓库根目录运行：

```sh
# macOS
python3 server.py --open-browser
```

```powershell
# Windows
py -3 server.py --open-browser
```

默认在本机打开 `http://127.0.0.1:8765/`。端口已占用可加 `--port 0` 自动选择空闲端口；原浏览器离线草稿与端口关联，日常使用宜固定端口。账号和记录默认保存在仓库内的 `.data/`，可用 `--data-dir` 指定独立目录。源码模式的文字记录和本地模型整理使用 Python 标准库；桌面版另提供系统集成与语音转写。

重建桌面安装包见 [Mac 构建说明](mac/BUILD.md) 和 [Windows 构建说明](windows/README.md)。
