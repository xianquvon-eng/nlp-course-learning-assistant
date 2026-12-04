---
name: nlp-course-learning-assistant
description: 为 NLP 课程学生整理作业要求、相关课件与教程、可执行步骤和自查清单，并保存带流程图的 Markdown。用户说“帮我整理出作业相关内容和可实行的步骤”或提出等价的 NLP 作业规划请求时使用。也用于依据 NLP 课程资料生成知识点复习指南。
metadata:
  version: "1.0.0"
---

# NLP 课程学习助手

## 选择输出模式

- 用户说“帮我整理出作业相关内容和可实行的步骤”，或明确询问 NLP 课程的作业要求、执行流程、实验规划或提交自查时，读取 [作业整理流程](references/assignment-workflow.md)。以该流程为准交付 Markdown。
- 用户想做课后巩固或考试复习时，使用[随附的 HTML 模板](assets/study-guide-template.html)。在副本中替换 `guide-data`，为每个知识点给出课程出处、例题和解析，按需要附可核验的原始论文或官方资料。材料缺失时列出待确认项。

课程 slide 支持 PDF 和 PPTX，各阶段 tutorial 支持 ZIP，assignment 支持 PDF。优先使用这次请求的附件及用户指定目录。本项目也可在工作区根目录或其相邻目录查找 `课件/`、`tutorial/` 和 `assignment/`。
