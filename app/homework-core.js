(function publishHomeworkCore() {
  const isNode = typeof module !== "undefined" && module.exports;
  const knowledge = isNode ? require("./homework-knowledge.js") : globalThis.NLPproKnowledge;
  const byTopic = new Map(knowledge.map(card => [card.id, card]));

  const number = "[0-9０-９一二三四五六七八九十百]+";
  const mark = new RegExp("^(?:\\s{0,3})(?:#{1,6}\\s+)?(?:[-*+]\\s+)?(?:" +
    "(第\\s*" + number + "\\s*[题問问]|(?:(?:题目|题號|问题)\\s*" + number + ")|" +
    "(?:q(?:uestion)?|problem|exercise|task)\\s*#?\\s*[0-9０-９]+)(?![0-9０-９])\\s*[:：.、．)）]?" +
    "|(" + number + ")[.)．、）](?![0-9０-９])" +
    "|[（(](" + number + ")[)）])\\s*", "iu");
  const documentHeading = /^(?:[#\s*_]*(?:课程名称|姓名|学号|作业[一二三四五六七八九十\d]*|题目列表|说明|提交要求|提交说明|提交方式|提交格式|禁止抄袭|评分标准|总分|参考资料|作业截止|截止日期|封面|assignment|homework|student\s+(?:name|id)|instructions?|submission(?:\s+instructions?)?|deadline|due\s+date|cover\s+sheet|references|grading rubric))\s*(?:[：:]|$|\s+(?:\d|\d+\s+points?))/iu;
  const chineseCue = "计算|求出|求解|求(?=[ \\t]*[\\u4e00-\\u9fffA-Za-z(（])|判断|解释|比较|推导|证明|简述|说明|" +
    "给出|写出|列出|估计|讨论|实现|训练|分析|画出|描述|标注|归纳|阅读|如何|为何|为什么|什么是|哪(?:一|个|些)";
  const englishCue = "compute|calculate|estimate|compare|derive|determine|explain|describe|justify|show|implement|" +
    "draw|list|write|use|apply|tokenize|train|tag|predict|classify|evaluate|find|prove|what|which|why|how";
  const taskCue = new RegExp(`(?:^|[。！？!?；;：:\\n]|\\s)[\\s*]*(?:(?:(?:请|试)\\s*)?(?:${chineseCue})|(?:please\\s+)?(?:${englishCue})\\b)`, "iu");

  function normalizedCue(value) {
    return value.normalize("NFKC").toLowerCase().replace(/[‐‑‒–—−]/gu, "-")
      .replace(/\s*-\s*/gu, "-").replace(/\s+/gu, " ");
  }

  const keywordIndex = knowledge.map(card => ({ card, cues: card.keywords.map(keyword => {
    const cue = normalizedCue(keyword);
    const literal = cue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/@k$/u, "@(?:k|[0-9]+)");
    const left = /^[a-z0-9]/u.test(cue) ? "(?:^|[^a-z0-9])" : "";
    const right = /[a-z0-9]$/u.test(cue) ? "(?=$|[^a-z0-9])" : "";
    return { keyword, query: new RegExp(left + literal + right, "u"), weight: Math.min(cue.length, 12) };
  }) }));

  function related(text, topicIds) {
    const normalized = normalizedCue(text);
    const hasLabeledSamples = /(?:样本|正例|类别|labeled|class label|true positive)/u.test(normalized) &&
      /(?:标注|预测|命中|报出|predicted|actual)/u.test(normalized);
    const hasRanking = /(?:检索|排名|名次|相关文档|搜索结果|排序|rank|retriev|documents|@(?:k|\d))/u.test(normalized);
    const suggested = [...new Set(topicIds)].filter(id => byTopic.has(id) &&
      (id !== "retrieval-ranking" || !hasLabeledSamples || hasRanking)).slice(0, 3);
    const scored = keywordIndex.map(({ card, cues }) => {
      const hits = cues.filter(cue => cue.query.test(normalized)).sort((a, b) => b.weight - a.weight);
      return { card, hits, score: hits.length ? hits[0].weight + Math.min(hits.length - 1, 2) : 0 };
    }).filter(entry => entry.score).sort((a, b) => b.score - a.score);
    const threshold = (scored[0]?.score ?? 0) * 0.55;
    const anchors = scored.filter(entry => entry.score >= threshold);
    // Prefer the cues actually present when wording identifies a topic explicitly.
    const selected = anchors.length ? suggested.filter(id => scored.some(entry => entry.card.id === id)) : suggested;
    const matches = selected.map(id => ({ ...byTopic.get(id), reason: "本地模型匹配" }));
    for (const { card, hits } of anchors) {
      if (matches.length === 3) break;
      if (!selected.includes(card.id)) {
        const hints = [...new Set(hits.map(hit => hit.keyword))].slice(0, 2);
        matches.push({ ...card, reason: `题面线索「${hints.join("」「")}」` });
      }
    }
    return matches;
  }

  function trimmedRange(text, start, end) {
    while (start < end && /\s/u.test(text[start])) start++;
    while (start < end && /\s/u.test(text[end - 1])) end--;
    return { start, end };
  }

  function looksLikeTask(text) {
    const content = text.trim();
    return /[\p{L}\p{N}]/u.test(content) && !documentHeading.test(content) &&
      (/[?？]/u.test(content) || taskCue.test(content));
  }

  function visibleLines(text) {
    let insideCode = false;
    const lines = [];
    for (const match of text.matchAll(/[^\r\n]+/gu)) {
      const raw = match[0];
      const fence = /^\s*(```|~~~)/u.test(raw);
      const isProse = !insideCode && !fence;
      const boundaries = [0];
      if (isProse) {
        for (const stop of raw.matchAll(/[。！？!?；;]\s*/gu)) {
          const next = stop.index + stop[0].length;
          if (mark.test(raw.slice(next))) boundaries.push(next);
        }
      }
      boundaries.forEach((offset, index) => {
        const value = raw.slice(offset, boundaries[index + 1]);
        const heading = isProse && documentHeading.test(value);
        const marker = isProse && !heading ? mark.exec(value) : null;
        const bullet = /^\s{0,3}[-*+]\s+/u.exec(value);
        const bulletLength = bullet?.[0].length ?? 0;
        const subpart = isProse ? /^\s*[（(][a-z][)）]\s*/iu.exec(value.slice(bulletLength)) : null;
        const prefixLength = marker?.[0].length ?? bulletLength + (subpart?.[0].length ?? 0);
        lines.push({ start: match.index + offset, value, heading, marker,
          bullet: Boolean(bullet), task: isProse && looksLikeTask(value.slice(prefixLength)) });
      });
      if (fence) insideCode = !insideCode;
    }
    return lines;
  }

  function fallbackRanges(text) {
    const lines = visibleLines(text);
    const marked = lines.filter(line => line.marker);
    // Parenthesized subparts belong to a numbered parent whenever it exists.
    const primary = marked.filter(line => !line.marker[3]);
    const starts = primary.length ? primary : marked;
    if (starts.length) {
      const ranges = [];
      for (let i = 0; i < starts.length; i++) {
        const row = starts[i];
        const next = starts[i + 1]?.start ?? text.length;
        const heading = lines.find(line => line.heading && line.start > row.start && line.start < next);
        const range = trimmedRange(text, row.start, heading?.start ?? next);
        if (lines.some(line => line.start >= row.start && line.start < range.end && line.task)) ranges.push(range);
      }
      if (ranges.length) return ranges;
    }

    const ranges = [];
    let start = null;
    let end = 0;
    let previous = "";
    let hasTask = false;
    function flush() {
      if (start !== null && hasTask) ranges.push(trimmedRange(text, start, end));
      start = null;
      hasTask = false;
    }
    for (const row of lines) {
      const gap = text.slice(end, row.start);
      if (row.heading || /\r?\n\s*\r?\n/u.test(gap) || (row.task && (row.bullet || /[?？]\s*$/u.test(previous)))) flush();
      if (!row.heading && start === null) start = row.start;
      hasTask ||= row.task;
      end = row.start + row.value.length;
      previous = row.value;
    }
    flush();
    return ranges;
  }

  function projectOriginal(text) {
    const graphemes = typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)
      : Array.from(text.matchAll(/\P{M}\p{M}*|\p{M}+/gu), match => ({ segment: match[0], index: match.index }));
    const indices = [];
    const pieces = [];
    for (const { segment, index } of graphemes) {
      const value = segment.normalize("NFC").replace(/\s/gu, "");
      for (let i = 0; i < value.length; i++) indices.push({ start: index, end: index + segment.length });
      pieces.push(value);
    }
    return { text: pieces.join(""), indices };
  }

  function groundedRange(projection, quote) {
    if (typeof quote !== "string") return null;
    const key = quote.normalize("NFC").replace(/\s/gu, "");
    if (key.length < 4 || !/[\p{L}\p{N}]/u.test(key)) return null;
    const index = projection.text.indexOf(key);
    if (index < 0 || projection.text.indexOf(key, index + 1) >= 0) return null;
    return { start: projection.indices[index].start, end: projection.indices[index + key.length - 1].end };
  }

  function analyze(document, modelQuestions) {
    const warnings = Array.isArray(document?.warnings) ? [...document.warnings] : [];
    const sections = Array.isArray(document?.sections) ? document.sections : [];
    const proposals = Array.isArray(modelQuestions) ? modelQuestions : [];
    let rejected = 0;
    let usedModelCount = 0;
    const questions = [];
    sections.forEach((section, sectionIndex) => {
      const text = typeof section?.text === "string" ? section.text : "";
      const rows = fallbackRanges(text).map(range => ({ ...range, topicIds: [] }));
      const local = proposals.filter(proposal => proposal?.sectionIndex === sectionIndex);
      if (local.length) {
        const projection = projectOriginal(text);
        for (const proposal of local) {
          const candidate = groundedRange(projection, proposal.originalText);
          if (!candidate) {
            rejected++;
            continue;
          }
          const overlaps = rows.filter(row => candidate.end > row.start && candidate.start < row.end);
          if (overlaps.length > 1 || (!overlaps.length && documentHeading.test(text.slice(candidate.start, candidate.end)))) {
            rejected++;
            continue;
          }
          const topics = Array.isArray(proposal.topicIds) ? proposal.topicIds : [];
          if (overlaps.length === 1) {
            const row = overlaps[0];
            row.topicIds.push(...topics);
            row.model = true;
            if (row.fromModelOnly) {
              row.start = Math.min(row.start, candidate.start);
              row.end = Math.max(row.end, candidate.end);
            }
          } else rows.push({ ...candidate, topicIds: [...topics], model: true, fromModelOnly: true });
        }
      }
      rows.sort((a, b) => a.start - b.start).forEach(row => {
        usedModelCount += row.model ? 1 : 0;
        const original = text.slice(row.start, row.end);
        questions.push({
          id: `q-${sectionIndex + 1}-${row.start}`,
          title: `题目 ${questions.length + 1}`,
          text: original,
          location: section.location || `第 ${sectionIndex + 1} 段`,
          matches: related(original, row.topicIds),
        });
      });
    });
    rejected += proposals.filter(proposal => !Number.isInteger(proposal?.sectionIndex) ||
      proposal.sectionIndex < 0 || proposal.sectionIndex >= sections.length).length;
    if (rejected) warnings.push(`有 ${rejected} 条模型识别未找到唯一的题面位置，已跳过。`);
    if (!questions.length) warnings.push("没有找到明确题目。可以检查原文件是否有题号、问号或明确的作答要求。");
    return { questions, warnings, usedModelCount };
  }

  if (isNode) module.exports = { analyze };
  else globalThis.NLPproHomeworkCore = { analyze };
})();
