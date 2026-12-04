# NLP 课程学习助手 v2.3.1

打包日期为 2026 年 12 月 4 日。

## 安装

解压后，把最外层的 `nlp-course-learning-assistant/` 文件夹完整复制到目标项目的 `.agents/skills/`。打开新的项目对话，试用 `$nlp-course-learning-assistant`。目录下的 `SKILL.md`、`references/`、`assets/` 和 `scripts/` 需要保持相对位置。

可从一句具体的学习请求开始。例如「我能算 Bigram，但遇到新题不知道先写什么。带我做一步，再换一题让我自己起手」。

## 包内文件

| 路径 | 用途 |
|---|---|
| [nlp-course-learning-assistant/SKILL.md](nlp-course-learning-assistant/SKILL.md) | v2.3.1 的可安装入口。旁边保留模板、渲染脚本和参考文件。 |
| [CHANGELOG.md](CHANGELOG.md) | 六个版本的改进、使用场景和验证依据。 |
| [history/README.md](history/README.md) | 历史版本的来源、原始归档和入口快照。 |
| [history/ENTRYPOINTS.diff](history/ENTRYPOINTS.diff) | 相邻版本的入口文本差异，以及 v2.3.0 到 v2.3.1 的带练规则差异。 |
| [MANIFEST.sha256](MANIFEST.sha256) | 每个包内文件的 SHA-256，可核对复制和解压结果。 |

历史入口统一命名为 `SKILL.snapshot.md`，用于阅读和对照。v1.0.0 与 v2.0.0 各附当时的完整 ZIP。v2.1.0 至 v2.3.0 的材料范围按历史索引标注。
