# NLPpro

NLPpro 是一个采用原创复古像素视觉的开源 NLP 短题带练 App。首版用四组 Bigram 原题和变式，让学生自己写第一步，遇到错因时有一个可执行的检查，换题后再看能否独立作答。

[下载 macOS 安装包](https://github.com/xianquvon-eng/nlp-course-learning-assistant/releases/tag/nlppro-v0.3.0) · [下载 Windows x64 便携包](https://github.com/xianquvon-eng/nlp-course-learning-assistant/releases/tag/nlppro-v0.3.0-windows)

## 安装

### macOS

NLPpro 支持 macOS 13 及以上，安装包包含 Apple 芯片和 Intel 两种架构。打开下载的 `.dmg`，把 `NLPpro.app` 拖进「应用程序」，然后从「应用程序」打开。安装包内含大模型权重、推理引擎、题库和练习界面。权重约 1.28 GB。建议预留至少 3 GB，同时存放安装包和已安装的 App。安装后即可离线导入作业和练习。

此版本使用临时签名，尚未经过 Apple 公证。macOS 可能在首次打开时要求确认发布来源。 [Apple 的打开说明](https://support.apple.com/zh-cn/102445)

### Windows

在 Windows 11 x64 上完整解压 `NLPpro-0.3.0-Windows-x64.zip`，进入 `NLPpro` 文件夹，双击 `NLPpro.exe`。建议预留至少 4 GB，同时存放 ZIP 和解压后的文件。ZIP 包含内置模型权重和 .NET 运行文件。首次打开可能会显示 Windows 的发行者提示。

界面使用系统的 WebView2 Runtime。Windows 11 已预装此组件，遇到缺失提示时可下载安装。 [Microsoft WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)

## 学生怎么用

打开任一组练习，先看题面条件，然后写下短答。可以把理由记在页面上，展开核对时再检查。支持 `8+4`、`12.0`、`十二` 等等价数值写法。常见误答会收到对应的线索，学生也可以主动看解析并继续。最后一页分别显示两道题是独立做对、经过帮助后做对，还是留待复习。

题目为项目编写的公开练习。答案通过界面按需展开。数值由确定性规则核对，开放理由由学生对照检查。练习记录保存在当前设备，断网后也可以打开应用练习。

## 导入作业

把一份作业拖进左侧「文件导入」，或点「导入作业」。右侧先列出题目，选择一道就能核对原文、页码或行号，以及相关知识卡和来源。知识卡提供概念与起手检查。内置 13 张知识卡，覆盖 N-gram、词向量、TF-IDF、注意力、序列标注和常见评估指标。

支持 PDF、DOCX、TXT、Markdown、PNG、JPEG、HEIC 和 TIFF，每份不超过 12 MB。扫描件使用本机文字识别。很长的文件和较模糊的扫描会显示限制或识别提示。作业内容只用于当前会话，移除文件或退出应用会清除本次结果。

Windows 上的图片和扫描件依赖系统文字识别语言。识别中文扫描件前，可以在「设置 → 时间和语言 → 语言和区域」安装简体中文的文字识别功能。HEIC 的读取取决于系统是否具备对应图像解码器。 [Microsoft 语言设置](https://support.microsoft.com/zh-cn/windows/hardware/input-devices/language-packs-for-windows)

### 使用内置模型

导入作业后，工作台先显示规则识别结果，随后用内置的 Qwen3.5-2B（Q4_K_M 量化版）复核题目和匹配的知识卡。模型提取的题干会与原文核对，知识点只从内置卡片中匹配。右侧会显示本次使用的识别方式。

Apple 芯片优先使用 Metal 加速，无法启用时改用 CPU。Intel Mac 和 Windows x64 使用 CPU。模型暂时无法完成复核时，工作台保留规则识别结果。

作业文字和模型推理都在当前电脑上处理。点开知识卡的引用时，来源网站会在系统浏览器打开。

## 从源码运行

首次构建会下载固定版本的推理引擎源码和模型权重，并验证校验和。macOS 构建需要 Node.js 22 或更新版本、CMake，以及 Xcode 或兼容的 macOS 命令行开发工具。从仓库根目录运行下列命令即可生成 `.app` 和 `.dmg`。

```sh
node --test app/practice.test.cjs app/homework.test.cjs
bash app/desktop/build-macos.sh dist/macos
dist/macos/NLPpro.app/Contents/MacOS/NLPpro --self-test
dist/macos/NLPpro.app/Contents/MacOS/NLPpro --self-test-homework
```

Windows 构建需要 PowerShell 7.2 或更新版本、Node.js 22 或更新版本、.NET 10 SDK、CMake 3.25 或更新版本，以及配有 C++ 桌面开发工具的 Visual Studio。在仓库根目录运行下列命令，生成 x64 便携 ZIP。

```powershell
./app/desktop/build-windows.ps1 -Output dist/windows
```

调整界面时可以用浏览器预览 Bigram 带练和文本作业导入。PDF、DOCX、图片文字识别和本地模型可在桌面 App 中验收。

```sh
node app/build.cjs dist/nlppro
python3 -m http.server 8787 --directory dist/nlppro
```

HTTP 预览地址为 `http://localhost:8787`。题库在 `practice-bank.js`，练习状态和判题衔接在 `practice.js`，浏览器界面在 `ui.js`。新增题组时，应确认两道题均有充分条件、标准值为规范表示、误答提示有可执行的下一步。

## 许可

NLPpro 的应用源码、题库、原创图标，以及打包用到的 `nlp-course-learning-assistant/assets/answer-equivalence.js` 和 `offline-feedback.js` 按 MIT 许可提供。标题字体是 TakWolf Fusion Pixel 12px 简体中文比例字体的子集，按 SIL Open Font License 1.1 提供。 [MIT 许可文本](LICENSE) · [字体许可](fonts/OFL.txt) · [字体来源](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10)

Qwen3.5-2B 按 Apache 2.0 许可提供，权重来自 Unsloth 的 GGUF 量化版。推理引擎 llama.cpp b13042 按 MIT 许可提供。 [原始模型与许可证](https://huggingface.co/Qwen/Qwen3.5-2B/tree/15852e8c16360a2fea060d615a32b45270f8a8fc) · [GGUF 量化来源](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/tree/f6d5376be1edb4d416d56da11e5397a961aca8ae) · [llama.cpp 许可证](https://github.com/ggml-org/llama.cpp/blob/b13042/LICENSE)

## 视觉素材

书桌和窗外果园由内置 ImageGen 生成，随安装包离线加载。 [原创插画](art/study-nook.png)

<details>
<summary>插画生成提示词</summary>

> Create a brand-new original illustration asset for NLPpro, a Chinese-language study app, to use in a shallow wide header strip. Authentic late-1990s 16-bit pixel art, crisp visible square pixels and deliberate pixel clusters, no anti-aliasing, no gradient airbrush or vector look. Cozy village study nook at late-afternoon golden hour: a honey-brown wooden reading desk with an open cream notebook, ink bottle and pencil in the foreground, a small terracotta pot with a fern, and a wide window looking out on an orchard, a small low green hill and a few peach-colored clouds. Arrange the notebook and window details around the center-right and middle horizontal band, keep the far left visually quiet, and keep the frame cropped in a wide landscape panorama. Restrained palette of honey oak, warm parchment, sage, forest green, dusty coral and soft golden sky. Calm indoor daylight, unobtrusive so it can sit near interface typography. Entirely original scene and objects. No characters, no branded game world, no recreations of existing art, no interface, no mock-up, no lettering, no logo, no watermark.

</details>
