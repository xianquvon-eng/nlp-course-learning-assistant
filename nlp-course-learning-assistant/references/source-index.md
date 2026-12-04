# NLP 补充来源索引

某个概念、算例或工具步骤缺少依据时使用。先确定学生要完成的动作，再选直接相关的章节或小节。需要网络而当前无法访问时，按可核对的材料继续，并标明待确认点。

| 学生卡点 | 来源与定位 | 用法 |
|---|---|---|
| Bigram 计数、句概率、加一平滑 | Jurafsky 与 Martin 的 [《Speech and Language Processing》第 3 章](https://web.stanford.edu/~jurafsky/slp3/3.pdf) | 用于拆解分母、对照句首句末约定和设计可验和的小语料。 |
| 词向量、Skip-gram 与上下文训练样本 | 同一教材的[第 5 章 Embeddings](https://web.stanford.edu/~jurafsky/slp3/5.pdf) | 用于核对预测方向和训练样本。具体索引、窗口和批处理规则按课程教程。 |
| Transformer 的结构、注意力与模型类型 | [Hugging Face 官方课程](https://huggingface.co/learn/llm-course/chapter1/4) | 用于补结构直觉。再用课程讲义的符号和范围安排练习。 |
| PyTorch 数据读取、张量和训练循环 | [PyTorch 官方 Learn the Basics](https://docs.pytorch.org/tutorials/beginner/basics/intro.html) | 按具体任务选择张量、数据加载、模型或优化小节。核对 Notebook 的版本、设备和输入输出。 |
| 候选聚合与工具调用循环 | [Self-Consistency 原论文](https://arxiv.org/abs/2203.11171)及 [ReAct 原论文](https://arxiv.org/abs/2210.03629) | 用于核对候选聚合和动作观察的机制。合成案例中的工具、重试、成本与停止条件按案例题设说明。 |

- 正式交付、考试范围、评分、课程符号及约定优先核对当期题面、公告、讲义和教程。外部解释与本课约定有差异时，指出具体差异，并按题面口径解题。
- 引用外部材料时记录作者或机构、章节或小节、可访问的链接。相关时注明教材版本、文档版本或论文版本。自编的数据、例题和模拟轨迹标明为练习。
- 增补索引时优先补学生反复卡住的环节。保存可定位的引用和简短用途。需要随离线指南提供内容时，写出完成练习所需的解释和可核算示例，并遵循来源的许可。
