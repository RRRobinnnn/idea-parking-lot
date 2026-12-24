# Idea Parking Lot · 灵感停车场

写一句，点「保存」。来源、下一步和标签都可以等有需要再加。支持语音输入、AI 整理、复制提示词，以及导出 Markdown、TXT 和 Word。

**2.2.0 车库视图**。每个停车区最多显示六条灵感。点击车辆就能编辑对应的记录。只想写字时，点「收起车库」。点右上角头像可切换浅色、深色或跟随系统。

每条记录旁边都可以点「归档」或「删除」。归档的记录可在「已归档」中移回；删除后可立即撤销，也可到「回收站」恢复到原来的位置。

点「我的灵感」里的一颗星即可置顶，再点一次取消。星标按账号保存在当前设备的应用或浏览器里，断网也能用。

## 安装

- **Mac**（Apple Silicon，macOS 14 或以上）：打开 DMG，把应用拖到「应用程序」。[下载 Mac 安装包](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest/download/Idea-Parking-Lot-macOS-arm64.dmg)
- **Windows**（Windows 10/11 x64）：双击下载的 Setup.exe 安装。[下载 Windows 安装包](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest/download/Idea-Parking-Lot-Windows-x64-Setup.exe)

Mac 版尚未公证，Windows 版尚未使用发布者证书签名，首次打开时系统可能提示无法验证开发者。每个版本都提供文件校验值。[查看发行说明和 SHA-256](https://github.com/RRRobinnnn/idea-parking-lot/releases/latest)

第一次打开时，在自己的电脑上注册工作区账号。默认将灵感保存在本机，换一台电脑注册同一邮箱会得到一个独立的工作区。

## AI 整理

**连接 DeepSeek 或 OpenAI**（2.2.0 本机版）。点输入框旁的「接入 API」，选择服务。确认输入框上方显示的是对应服务商后，粘贴自己的 API Key，点「验证并连接」。验证只查询模型列表。选择可用的文字模型后点「完成」。每位用户使用自己的密钥，无需下载文字模型。公网网页和局域网访问不提供密钥设置。

每次调用前会显示服务商、模型和准备发送的文字。只有点「确认发送」才会传给服务商处理，可能产生费用。语音先在本机转成文字。多条提纲可能包含所选条目的标签、来源、下一步和推进笔记，请核对后再发送。选中的云服务不可用时，应用会提示重新连接。

本机服务按登录会话在内存中保留密钥，浏览器仅记住选择的服务和模型。在「AI 设置」里选对应服务，点「断开并清除密钥」即可移除。退出账号、会话到期或重启本机服务都会清除连接。只关掉网页可能保留登录会话。请勿把密钥放进灵感、源码、安装包或聊天记录。

输入文字或完成语音转写后，点「AI 整理」。如果一段里有多个独立想法，可以分别修改、勾选并保存，或点「保留为一条」返回整段。每条拆出的灵感都会保留整段原文。

要把已有灵感整理成提纲，点「多选」，勾选至少两条，再点「生成提纲」。默认先显示原文提纲，可切换到「AI 提纲」。筛选后只保留仍然可见的勾选项。提纲可以直接编辑并导出 Markdown，原来的灵感会保留。

**本机整理**。在「AI 设置」里选择 Ollama、LM Studio 或内置离线模型。已有 Ollama 或 LM Studio 时，请打开本机服务并加载模型。也可以点「获取离线模型」，查看大小并确认后再下载。Qwen2.5-1.5B-Instruct 和 llama.cpp 共约 **1.15 GB**，完成后断网也能整理。你可以预览、采用或撤销整理结果，原话随灵感保存。下载用时取决于网络，生成速度取决于电脑。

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
