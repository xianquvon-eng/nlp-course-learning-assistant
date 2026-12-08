(() => {
  const find = id => document.getElementById(`homework-${id}`);
  const macBridge = globalThis.webkit?.messageHandlers?.homework;
  const windowsBridge = globalThis.chrome?.webview;
  const native = macBridge ?? windowsBridge;
  const core = globalThis.NLPproHomeworkCore;
  const sizeLimit = 12 * 1024 * 1024;
  const textLimit = 120_000;
  const supported = /\.(pdf|docx|txt|md|markdown|png|jpe?g|heic|tiff?)$/i;
  const elements = {
    practice: document.getElementById("practice-workspace"),
    drop: find("drop"), pick: find("pick"), input: find("file-input"), open: find("open"),
    sidebarName: find("sidebar-name"), sidebarCount: find("sidebar-count"),
    workspace: find("workspace"), heading: find("heading"), engine: find("engine"),
    name: find("name"), status: find("status"), error: find("error"), model: find("model-status"),
    actions: find("actions"), recheck: find("recheck"), clear: find("clear"), warnings: find("warnings"),
    map: find("map"), questions: find("questions"), questionTitle: find("question-title"),
    questionLocation: find("question-location"), questionText: find("question-text"), matches: find("matches"),
  };

  let view = "practice";
  let fileName = "";
  let result = null;
  let selected = 0;
  let working = false;
  let status = "拖入一份作业，或从左侧选择文件。";
  let error = "";
  let model = "";
  let modelAvailable = false;
  let engine = "";
  let serial = 0;

  function create(tag, value, className) {
    const element = document.createElement(tag);
    if (typeof value === "string") element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function line(element, value) {
    element.textContent = value;
    element.hidden = !value;
  }

  function render() {
    const count = result?.questions.length ?? 0;
    elements.practice.hidden = view === "homework";
    elements.workspace.hidden = view !== "homework";
    elements.workspace.dataset.engine = engine;
    elements.workspace.dataset.modelQuestionCount = String(result?.usedModelCount ?? 0);
    elements.drop.dataset.working = String(working);
    elements.pick.disabled = working;
    elements.open.hidden = !fileName;
    elements.sidebarName.textContent = fileName;
    elements.sidebarCount.textContent = count ? `${count} 题` : working ? "识别中" : "已导入";
    if (view === "homework") elements.open.setAttribute("aria-current", "true");
    else elements.open.removeAttribute("aria-current");
    line(elements.name, fileName);
    line(elements.status, status);
    line(elements.error, error);
    line(elements.model, model);
    line(elements.engine, engine);
    elements.actions.hidden = !fileName && !working;
    elements.recheck.hidden = !native || !result || !modelAvailable;
    elements.recheck.disabled = working;
    elements.clear.textContent = working ? "取消并移除" : "从工作台移除";

    elements.warnings.replaceChildren(...(result?.warnings ?? []).map(note => create("li", note)));
    elements.warnings.hidden = !elements.warnings.childElementCount;
    elements.map.hidden = count === 0;
    if (count) renderQuestion();
    else {
      elements.questions.replaceChildren();
      elements.questionTitle.textContent = "";
      line(elements.questionLocation, "");
      elements.questionText.textContent = "";
      elements.matches.replaceChildren();
    }
  }

  function matchCard(card) {
    const article = create("article", undefined, "homework-knowledge-card");
    article.append(create("h3", card.title), create("p", card.summary));
    if (typeof card.reason === "string" && card.reason) {
      article.append(create("p", card.reason, "homework-match-reason"));
    }
    if (Array.isArray(card.checks) && card.checks.length) {
      const checks = create("ul", undefined, "homework-checks");
      checks.append(...card.checks.map(check => create("li", check)));
      article.append(checks);
    }
    if (card.source?.url && card.source?.title) {
      const source = create("a", card.source.title, "homework-source");
      try {
        const url = new URL(card.source.url);
        if (url.protocol === "https:" && !url.username && !url.password) {
          source.href = url.href;
          source.rel = "noreferrer";
          if (!native) source.target = "_blank";
          article.append(source);
        }
      } catch {
        // Leave the optional link out when its URL is malformed.
      }
    }
    return article;
  }

  function renderQuestion() {
    const questions = result.questions;
    elements.questions.replaceChildren(...questions.map((question, index) => {
      const item = create("li");
      const button = create("button", undefined, "homework-question-button");
      button.type = "button";
      button.dataset.question = question.id ?? String(index);
      button.setAttribute("aria-controls", "homework-question-text");
      if (index === selected) button.setAttribute("aria-current", "true");
      const preview = question.text?.trim().split(/\r?\n/u)[0]
        ?.replace(/^\s*(?:#{1,6}\s+)?(?:[0-9０-９]+[.．、)）]|第\s*[0-9０-９]+\s*题[：:]?)\s*/u, "");
      button.append(create("span", String(index + 1), "homework-index"),
        create("span", preview || question.title, "homework-list-title"),
        create("span", question.location, "homework-list-location"));
      button.addEventListener("click", () => {
        selected = index;
        renderQuestion();
        elements.questionTitle.focus();
      });
      item.append(button);
      return item;
    }));
    const question = questions[selected];
    elements.questionTitle.textContent = question.title;
    line(elements.questionLocation, question.location ?? "");
    elements.questionText.textContent = question.text;
    const matches = question.matches ?? [];
    elements.matches.replaceChildren(...(matches.length ? matches.map(matchCard) : [
      create("p", "当前知识库未找到可靠的对应内容。可以根据题目原文核对考查范围。", "homework-no-match"),
    ]));
  }

  function showHomework(focus = true) {
    view = "homework";
    document.getElementById("picker-toggle").setAttribute("aria-expanded", "false");
    render();
    if (focus) elements.heading.focus();
  }

  function showPractice() {
    view = "practice";
    render();
  }

  function begin(name) {
    fileName = name;
    result = null;
    selected = 0;
    working = true;
    status = "正在读取作业文件…";
    error = "";
    engine = "";
    showHomework(view !== "homework");
  }

  function reportError(message) {
    working = false;
    status = "";
    error = message;
    showHomework(view !== "homework");
  }

  function setResult(event) {
    if (!core || typeof core.analyze !== "function" || !event.document) {
      reportError("题目识别组件未加载。请打开完整的 NLPpro 应用。");
      return;
    }
    let analysis;
    try {
      analysis = core.analyze(event.document, event.modelQuestions);
    } catch {
      reportError("暂时无法整理这份作业。可以重新导入，或尝试导入文字版作业。");
      return;
    }
    const previous = result?.questions[selected];
    const questions = Array.isArray(analysis.questions) ? analysis.questions : [];
    const sameQuestion = previous ? questions.findIndex(question => question.text === previous.text &&
      question.location === previous.location) : -1;
    selected = sameQuestion >= 0 ? sameQuestion : Math.min(selected, Math.max(0, questions.length - 1));
    fileName = event.document.name ?? fileName;
    result = {
      questions,
      usedModelCount: Number.isSafeInteger(analysis.usedModelCount) ? analysis.usedModelCount : 0,
      warnings: [...new Set([...(event.document.warnings ?? []), ...(analysis.warnings ?? []), ...(event.warnings ?? [])])],
    };
    working = event.refining === true;
    error = "";
    engine = working ? "规则初步识别" : result.usedModelCount > 0 ? (event.engine ?? "本地模型识别") : "本地规则识别";
    if (working) status = questions.length ? `已找到 ${questions.length} 道题，本地模型正在复核。` : "本地模型正在寻找题目。";
    else status = questions.length ? `已整理 ${questions.length} 道题。选择题目查看原文和知识点。` : "没有识别到明确的题目。请核对文件是否包含可读取的题干。";
    render();
  }

  function receive(event) {
    if (!event || typeof event !== "object") return;
    if (event.type === "status") {
      model = typeof event.message === "string" ? event.message : "";
      modelAvailable = event.available === true;
      render();
      return;
    }
    if (event.type === "progress") {
      if (event.name && !working) begin(event.name);
      if (!working) return;
      if (typeof event.message === "string") status = event.message;
      render();
      return;
    }
    if (event.type === "result" && working) setResult(event);
    if (event.type === "error") reportError(event.message ?? "这份作业暂时无法读取。");
  }

  function post(message) {
    native?.postMessage(message);
  }

  function readFiles(files) {
    if (!files?.length || working) return;
    if (files.length > 1) {
      reportError("一次导入一份作业，请只选择一个文件。");
      return;
    }
    const file = files[0];
    if (!supported.test(file.name)) {
      reportError("请选择 PDF、DOCX、TXT、Markdown，或 PNG、JPEG、HEIC、TIFF 图片。");
      return;
    }
    if (!file.size || file.size > sizeLimit) {
      reportError(file.size ? "文件超过 12 MB。可以拆成几份后分别导入。" : "这个文件没有内容。请选择一份有效作业。");
      return;
    }
    if (!native && !/\.(txt|md|markdown)$/i.test(file.name)) {
      reportError("请在 NLPpro 桌面应用中导入 PDF、Word 和图片；页面预览支持 TXT 和 Markdown。");
      return;
    }
    begin(file.name);
    const readSerial = ++serial;
    if (native) {
      const reader = new FileReader();
      reader.addEventListener("load", () => {
        if (readSerial !== serial) return;
        const encoded = typeof reader.result === "string" ? reader.result.split(",")[1] : "";
        if (encoded) post({ action: "import", name: file.name, data: encoded });
        else reportError("未能读取文件内容。请选择文件重试。");
      });
      reader.addEventListener("error", () => {
        if (readSerial === serial) reportError("未能读取文件内容。请选择文件重试。");
      });
      reader.readAsDataURL(file);
      return;
    }
    file.text().then(text => {
      if (readSerial !== serial) return;
      if (!text.trim()) {
        reportError("没有读取到文本。请选择一份包含题干的作业。");
        return;
      }
      setResult({ document: {
        name: file.name,
        sections: [{ location: "文件正文", text: text.slice(0, textLimit) }],
        warnings: text.length > textLimit ? ["文件较长，已读取前 120,000 个字符。"] : [],
      }, engine: "本地规则识别" });
    }).catch(() => { if (readSerial === serial) reportError("未能读取文件内容。请选择文件重试。"); });
  }

  elements.pick.addEventListener("click", () => {
    if (macBridge) post({ action: "pick" });
    else elements.input.click();
  });
  elements.input.addEventListener("change", () => {
    readFiles(elements.input.files);
    elements.input.value = "";
  });
  elements.open.addEventListener("click", () => showHomework());
  elements.recheck.addEventListener("click", () => {
    working = true;
    error = "";
    status = "正在用内置模型重新复核…";
    render();
    post({ action: "recheck" });
  });
  elements.clear.addEventListener("click", () => {
    serial += 1;
    post({ action: "clear" });
    fileName = "";
    result = null;
    selected = 0;
    working = false;
    status = "拖入一份作业，或从左侧选择文件。";
    error = "";
    engine = "";
    showHomework();
  });

  function hasFiles(event) { return Array.from(event.dataTransfer?.types ?? []).includes("Files"); }
  elements.drop.addEventListener("dragover", event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = working ? "none" : "copy";
    if (!working) elements.drop.dataset.dragging = "true";
  });
  elements.drop.addEventListener("dragleave", event => {
    if (!elements.drop.contains(event.relatedTarget)) delete elements.drop.dataset.dragging;
  });
  elements.drop.addEventListener("drop", event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    delete elements.drop.dataset.dragging;
    readFiles(event.dataTransfer.files);
  });
  // Keep a dropped file from navigating the app window when it misses the target.
  document.addEventListener("dragover", event => { if (hasFiles(event)) event.preventDefault(); });
  document.addEventListener("drop", event => { if (hasFiles(event)) event.preventDefault(); });

  globalThis.NLPproHomeworkUI = { receive, showPractice };
  windowsBridge?.addEventListener("message", event => receive(event.data));
  render();
  post({ action: "status" });
})();
