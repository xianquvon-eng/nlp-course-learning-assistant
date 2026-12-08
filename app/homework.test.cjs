const assert = require("node:assert/strict");
const test = require("node:test");
const knowledge = require("./homework-knowledge.js");
const { analyze } = require("./homework-core.js");

function makeDocument(...pages) {
  return {
    name: "synthetic-homework.pdf",
    sections: pages.map((text, index) => ({ location: `第 ${index + 1} 页`, text })),
    warnings: [],
  };
}

function topicIds(question) {
  return question.matches.map(card => card.id);
}

test("knowledge IDs, checks and HTTPS sources are complete and unique", () => {
  assert.equal(knowledge.length, 13);
  assert.equal(new Set(knowledge.map(card => card.id)).size, knowledge.length);
  for (const card of knowledge) {
    assert.match(card.id, /^[a-z][a-z-]*$/);
    assert.ok(card.title && card.summary && card.modelCue && card.checks.every(Boolean));
    assert.equal(new URL(card.source.url).protocol, "https:");
    assert.ok(card.keywords.length > 5);
  }
});

test("keeps numbered source text, nested subparts and page order", () => {
  const first = "第 1 题：Bigram 条件概率。\n（1）计算‘雨’之后的概率。\n（2）解释加一平滑如何改变分母。";
  const second = "Problem 2. Explain the role of TF–IDF.";
  const third = "3. The decoder must block future positions.\nWhich causal mask applies?";
  const result = analyze(makeDocument("# 作业 2\n\n" + first + "\n\n" + second, third));
  assert.deepEqual(result.questions.map(question => question.text), [first, second, third]);
  assert.deepEqual(result.questions.map(question => question.location), ["第 1 页", "第 1 页", "第 2 页"]);
  assert.ok(topicIds(result.questions[0]).includes("smoothing"));
  assert.ok(topicIds(result.questions[0]).includes("ngram"));
  assert.equal(topicIds(result.questions[1])[0], "tfidf");
  assert.equal(topicIds(result.questions[2])[0], "attention-mask");
  assert.equal(result.usedModelCount, 0);
});

test("keeps lettered subparts under their numbered task", () => {
  const heading = "题目 1：该题涉及实体标注。";
  const parts = ["数据为两个公司名和一个地名。", "（a）写出 BIO 标签。", "（b）解释实体边界。"];
  const next = "题目 2：解释 TF-IDF。";
  const first = [heading, ...parts].join("\n");
  const proposals = parts.map(originalText => ({sectionIndex: 0, originalText, topicIds: ["ner-bio"]}));
  const result = analyze(makeDocument([first, next].join("\n")), proposals);
  assert.deepEqual(result.questions.map(question => question.text), [first, next]);
  assert.equal(result.usedModelCount, 1);
});

test("valid model excerpts survive PDF whitespace differences and retain surrounding conditions", () => {
  const full = "Q1. All candidates include the unseen successor.\nCalculate its probability after\nadd-one smoothing.";
  const result = analyze(makeDocument(full), [
    { sectionIndex: 0, originalText: "Calculate its probability after add-one smoothing.", title: "Extra model text", topicIds: ["smoothing", "crf", "fabricated"] },
    { sectionIndex: 0, originalText: "add-one smoothing.", topicIds: ["smoothing"] },
  ]);
  assert.equal(result.questions.length, 1);
  assert.equal(result.usedModelCount, 1);
  assert.equal(result.questions[0].text, full);
  assert.equal(result.questions[0].title, "题目 1");
  assert.deepEqual(topicIds(result.questions[0]), ["smoothing"]);
  assert.equal(result.questions[0].matches[0].reason, "本地模型匹配");
});

test("uses a known topic for a grounded semantic paraphrase without explicit keywords", () => {
  const source = "Découper le mot inconnu en unités réutilisables.";
  const result = analyze(makeDocument(source), [
    { sectionIndex: 0, originalText: "Découper le mot inconnu en unités réutilisables.", topicIds: ["tokenization", "missing-topic"] },
  ]);
  assert.equal(result.usedModelCount, 1);
  assert.equal(result.questions[0].text, source);
  assert.deepEqual(topicIds(result.questions[0]), ["tokenization"]);
});

test("keeps a model-matched topic with a literal cue alongside stronger rule matches", () => {
  const source = "解释 Bigram 条件概率如何处理同一个前词的后继计数。使用加一平滑。";
  const [question] = analyze(makeDocument(source), [
    { sectionIndex: 0, originalText: source, topicIds: ["smoothing"] },
  ]).questions;
  assert.deepEqual(topicIds(question), ["smoothing", "ngram"]);
  assert.equal(question.matches[0].reason, "本地模型匹配");
});

test("rejects rewritten/fabricated excerpts and out-of-range pages without losing fallback questions", () => {
  const actual = "第1题：给出 CRF 配分函数的含义。";
  const result = analyze(makeDocument(actual), [
    { sectionIndex: 0, originalText: "给出 CRF 训练的含义。", topicIds: ["crf"] },
    { sectionIndex: 8, originalText: actual, topicIds: ["crf"] },
    { sectionIndex: "0", originalText: actual, topicIds: ["crf"] },
  ]);
  assert.equal(result.usedModelCount, 0);
  assert.equal(result.questions[0].text, actual);
  assert.equal(topicIds(result.questions[0])[0], "crf");
  assert.match(result.warnings[0], /3/);
});

test("does not merge multiple locally identified questions into one model block", () => {
  const first = "1. Explain skip-gram and CBOW.";
  const second = "2. Explain Viterbi backtracking.";
  const block = `${first}\n${second}`;
  const result = analyze(makeDocument(block), [{ sectionIndex: 0, originalText: block, topicIds: ["ngram"] }]);
  assert.equal(result.usedModelCount, 0);
  assert.deepEqual(result.questions.map(question => question.text), [first, second]);
  assert.deepEqual(result.questions.map(question => topicIds(question)[0]), ["embeddings", "viterbi"]);
});

test("handles consecutive unnumbered tasks, but leaves an out-of-domain task unmapped", () => {
  const first = "What is named entity recognition?";
  const second = "比较两个三角形的面积。";
  const third = "What is the corner of a polygon?";
  const result = analyze(makeDocument(`${first}\n${second}\n\n${third}`));
  assert.deepEqual(result.questions.map(question => question.text), [first, second, third]);
  assert.deepEqual(result.questions.map(question => topicIds(question)), [["ner-bio"], [], []]);
});

test("recognizes ranking cutoffs and avoids unrelated plain-language keyword lookalikes", () => {
  const ranking = "Use the ranked results to compute Precision@5.";
  const unrelated = "Explain how to pay attention in class and draw a smooth curve.";
  const result = analyze(makeDocument(`${ranking}\n\n${unrelated}`));
  assert.deepEqual(result.questions.map(question => question.text), [ranking, unrelated]);
  assert.deepEqual(result.questions.map(topicIds), [["retrieval-ranking"], []]);
});

test("keeps classification samples distinct from ranked search results", () => {
  const classification = "Q1. 标注中有五个真正属于目标类别的样本。系统报出七个同类。计算报出样本中命中的比例。";
  const ranking = "Q2. 检索按名次返回五条样本。根据标注计算 Precision@5。";
  const response = analyze(makeDocument(classification, ranking), [
    { sectionIndex: 0, originalText: classification, topicIds: ["retrieval-ranking", "classification-metrics"] },
    { sectionIndex: 1, originalText: ranking, topicIds: ["retrieval-ranking"] },
  ]);
  assert.deepEqual(response.questions.map(topicIds), [["classification-metrics"], ["retrieval-ranking"]]);
});

test("recovers top-level parenthesized questions and inline OCR numbering", () => {
  const first = "（1）解释什么是词向量？";
  const second = "（2）写出 F1 score 的计算步骤。";
  const third = "１．计算指定词的 TF-IDF。";
  const fourth = "２．解释分词后的 BPE 合并顺序。";
  const result = analyze(makeDocument(`${first}\n${second}`, `${third}${fourth}`));
  assert.deepEqual(result.questions.map(question => question.text), [first, second, third, fourth]);
});

test("separates independent markdown tasks and preserves their original bullets", () => {
  const first = "- Explain the TF–IDF setup.";
  const second = "- Use BPE to tokenize the given text.";
  const result = analyze(makeDocument(`${first}\n${second}`));
  assert.deepEqual(result.questions.map(question => question.text), [first, second]);
  assert.deepEqual(result.questions.map(topicIds), [["tfidf"], ["tokenization"]]);
});

test("skips ambiguous model excerpts repeated under two separate questions", () => {
  const excerpt = "Calculate the loss.";
  const source = makeDocument(`Q1. ${excerpt}\nQ2. ${excerpt}`);
  const result = analyze(source, [{ sectionIndex: 0, originalText: excerpt, topicIds: ["cross-entropy"] }]);
  assert.equal(result.questions.length, 2);
  assert.equal(result.usedModelCount, 0);
  assert.equal(result.warnings.length, 1);
});

test("does not turn school metadata, decimals, references or code into questions", () => {
  const result = analyze({ ...makeDocument("姓名：某同学\nSubmission instructions: PDF only\n1.25\n```js\nlet answer = a ? b : c;\n```\n参考资料：https://example.com"), warnings: ["保留原文件提示。"] });
  assert.equal(result.questions.length, 0);
  assert.equal(result.warnings[0], "保留原文件提示。");
  assert.match(result.warnings[1], /明确题目/);
});

test("ignores report footers and leaves the supplied result arrays unmodified", () => {
  const first = "一、计算 Bigram 句子概率。";
  const source = makeDocument(`${first}\n提交要求：统一命名\n参考资料：第 3 章`);
  const candidates = [{ sectionIndex: 0, originalText: "计算 Bigram 句子概率。", topicIds: ["ngram"] }];
  const old = JSON.stringify([source, candidates]);
  assert.equal(analyze(source, candidates).questions[0].text, first);
  assert.equal(JSON.stringify([source, candidates]), old);
});

test("does not modify model arrays when merging two grounded-only quotes", () => {
  const content = "Découper le mot inconnu. Puis réutiliser ses unités.";
  const source = makeDocument(content);
  const proposals = [
    { sectionIndex: 0, originalText: "Découper le mot inconnu.", topicIds: ["tokenization"] },
    { sectionIndex: 0, originalText: content, topicIds: ["embeddings"] },
  ];
  assert.equal(analyze(source, proposals).questions[0].text, content);
  assert.deepEqual(proposals[0].topicIds, ["tokenization"]);
});
