# NLPpro

NLPpro 是一个采用原创复古像素视觉的开源 NLP 短题带练 App。首版用四组 Bigram 原题和变式，让学生自己写第一步，遇到错因时有一个可执行的检查，换题后再看能否独立作答。

[下载 macOS 安装包](https://github.com/xianquvon-eng/nlp-course-learning-assistant/releases/tag/nlppro-v0.2.0)

## 安装

NLPpro 支持 macOS 13 及以上，安装包包含 Apple 芯片和 Intel 两种架构。打开下载的 `.dmg`，把 `NLPpro.app` 拖进「应用程序」，然后从「应用程序」打开。题库、判题和练习界面都包含在应用内。

此版本使用临时签名，尚未经过 Apple 公证。macOS 可能在首次打开时要求确认发布来源。 [Apple 的打开说明](https://support.apple.com/zh-cn/102445)

## 学生怎么用

打开任一组练习，先看题面条件，然后写下短答。可以把理由记在页面上，展开核对时再检查。支持 `8+4`、`12.0`、`十二` 等等价数值写法。常见误答会收到对应的线索，学生也可以主动看解析并继续。最后一页分别显示两道题是独立做对、经过帮助后做对，还是留待复习。

题目为项目编写的公开练习。答案通过界面按需展开。数值由确定性规则核对，开放理由由学生对照检查。练习记录保存在当前设备，断网后也可以打开应用练习。

## 导入作业

把一份作业拖进左侧「文件导入」，或点「导入作业」。右侧先列出题目，选择一道就能核对原文、页码或行号，以及相关知识卡和来源。知识卡提供概念与起手检查。内置 13 张知识卡，覆盖 N-gram、词向量、TF-IDF、注意力、序列标注和常见评估指标。

支持 PDF、DOCX、TXT、Markdown、PNG、JPEG、HEIC 和 TIFF，每份不超过 12 MB。扫描件使用本机文字识别。很长的文件和较模糊的扫描会显示限制或识别提示。作业内容只用于当前会话，移除文件或退出应用会清除本次结果。

### 使用本地模型

NLPpro 会先用规则给出一版，再在有可用模型时复核题目和知识点。界面显示当前使用的方式。模型提取的题干会与原文核对，知识点只能引用内置卡片。

- **Apple 设备端模型**。在支持 Apple Intelligence 的 macOS 26 或以上设备启用 Apple Intelligence，且系统模型就绪后，NLPpro 会自动使用。 [Apple 模型可用条件](https://developer.apple.com/documentation/FoundationModels/generating-content-and-performing-tasks-with-foundation-models)
- **本地 Qwen**。安装并打开 Ollama，运行 `ollama pull qwen3:4b`。模型就绪后，在 NLPpro 点「用本地模型重新识别」。开发者也可在 `127.0.0.1:8080` 启动 MLX LM，让它从本地权重目录读取模型。 [Ollama 安装说明](https://docs.ollama.com/macos) · [MLX 本地服务](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md)

模型权重由系统或本地运行器管理。NLPpro 只调用设备端 API 或上述回环地址。点开知识卡引用时，来源网站会在系统浏览器打开。

## 从源码运行

在 Mac 上安装 Xcode 或兼容的 macOS 命令行开发工具与 Node.js 22 或更新版本，从仓库根目录运行下列命令。打包脚本将练习文件和通用判题代码嵌入 AppKit 应用，输出 `.app` 和 `.dmg`。

```sh
node --test app/practice.test.cjs app/homework.test.cjs
bash app/desktop/build-macos.sh dist/macos
dist/macos/NLPpro.app/Contents/MacOS/NLPpro --self-test
dist/macos/NLPpro.app/Contents/MacOS/NLPpro --self-test-homework
```

调整界面时可快速预览同一套资源。

```sh
node app/build.cjs dist/nlppro
python3 -m http.server 8787 --directory dist/nlppro
```

HTTP 预览地址为 `http://localhost:8787`。题库在 `practice-bank.js`，练习状态和判题衔接在 `practice.js`，浏览器界面在 `ui.js`。新增题组时，应确认两道题均有充分条件、标准值为规范表示、误答提示有可执行的下一步。

## 许可

NLPpro 的应用源码、题库、原创图标，以及打包用到的 `nlp-course-learning-assistant/assets/answer-equivalence.js` 和 `offline-feedback.js` 按 MIT 许可提供。标题字体是 TakWolf Fusion Pixel 12px 简体中文比例字体的子集，按 SIL Open Font License 1.1 提供。 [MIT 许可文本](LICENSE) · [字体许可](fonts/OFL.txt) · [字体来源](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10)

## 视觉素材

书桌和窗外果园由内置 ImageGen 生成，随安装包离线加载。 [原创插画](art/study-nook.png)

<details>
<summary>插画生成提示词</summary>

> Create a brand-new original illustration asset for NLPpro, a Chinese-language study app, to use in a shallow wide header strip. Authentic late-1990s 16-bit pixel art, crisp visible square pixels and deliberate pixel clusters, no anti-aliasing, no gradient airbrush or vector look. Cozy village study nook at late-afternoon golden hour: a honey-brown wooden reading desk with an open cream notebook, ink bottle and pencil in the foreground, a small terracotta pot with a fern, and a wide window looking out on an orchard, a small low green hill and a few peach-colored clouds. Arrange the notebook and window details around the center-right and middle horizontal band, keep the far left visually quiet, and keep the frame cropped in a wide landscape panorama. Restrained palette of honey oak, warm parchment, sage, forest green, dusty coral and soft golden sky. Calm indoor daylight, unobtrusive so it can sit near interface typography. Entirely original scene and objects. No characters, no branded game world, no recreations of existing art, no interface, no mock-up, no lettering, no logo, no watermark.

</details>
