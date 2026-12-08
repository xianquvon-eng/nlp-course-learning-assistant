(() => {
  const bank = globalThis.NLPproBank;
  const practice = globalThis.NLPproPractice;
  const find = id => document.getElementById(id);
  if (!Array.isArray(bank) || !bank.length || !practice) {
    find("startup-error").hidden = false;
    return;
  }

  const storageKey = "nlppro.practice.sessions.v1";
  const stages = ["practice", "transfer", "review"];
  const stageLabels = { practice: "原题", transfer: "变式", review: "复盘" };
  const elements = {
    pairNav: find("pair-nav"), picker: find("picker-toggle"), pairFocus: find("pair-focus"),
    stageItems: Array.from(find("stage-list").children), announcement: find("announcement"),
    exercise: find("exercise"), problemTitle: find("problem-title"), problemContext: find("problem-context"),
    table: find("count-table"), tableWrap: find("table-wrap"), form: find("answer-form"),
    answerLabel: find("answer-label"), answer: find("answer-input"), inputHint: find("input-hint"),
    submit: find("submit-answer"), tableCheck: find("table-check"),
    checkTitle: find("table-check-title"), checkPrompt: find("table-check-prompt"),
    reason: find("reason-input"), reasonSection: find("reason-section"),
    feedback: find("feedback"), hint: find("request-hint"), hintBox: find("hint-box"), hintText: find("hint-text"),
    reveal: find("reveal-solution"), solution: find("solution"), solutionTitle: find("solution-title"),
    solutionText: find("solution-text"), advance: find("advance"), review: find("review"),
    reviewTitle: find("review-title"), reviewFocus: find("review-focus"), reviewList: find("review-list"),
    restart: find("restart"),
  };

  function storedData() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  }

  const saved = storedData();
  const sessions = new Map(bank.map(pair => [pair.id, practice.restoreSession(pair.id, saved.sessions?.[pair.id])]));
  let selectedPair = sessions.has(saved.selectedPair) ? saved.selectedPair : bank[0].id;
  let shownProblem = null;

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ selectedPair, sessions: Object.fromEntries(sessions) }));
    } catch {
      // Continue the current session when browser storage is unavailable.
    }
  }

  function create(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  const navButtons = new Map(bank.map(pair => {
    const button = create("button", undefined, "pair-button");
    const badge = create("span", "", "pair-state");
    button.type = "button";
    button.dataset.pair = pair.id;
    button.append(create("span", pair.title, "pair-title"), badge);
    button.addEventListener("click", () => choosePair(pair.id));
    elements.pairNav.append(button);
    return [pair.id, { button, badge }];
  }));

  function renderNavigator(stage) {
    for (const [id, { button, badge }] of navButtons) {
      const active = id === selectedPair;
      if (active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      badge.textContent = active ? "当前" : sessions.get(id).stage === "review" ? "已完成" : "";
    }
    const index = stages.indexOf(stage);
    for (const [i, item] of elements.stageItems.entries()) {
      if (i === index) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
      item.dataset.complete = String(i < index);
    }
  }

  function renderTable(columns) {
    elements.tableWrap.hidden = !columns.length;
    const head = create("thead");
    const headRow = create("tr");
    const heading = create("th", "后继词");
    heading.scope = "col";
    headRow.append(heading);
    const body = create("tbody");
    const row = create("tr");
    const rowHeading = create("th", "原计数");
    rowHeading.scope = "row";
    row.append(rowHeading);
    for (const { term, count } of columns) {
      const label = create("th", term);
      label.scope = "col";
      headRow.append(label);
      row.append(create("td", String(count)));
    }
    head.append(headRow);
    body.append(row);
    elements.table.replaceChildren(head, body);
  }

  function renderExercise(view, stage) {
    const { pair, problem, attempt, solution, canAdvance, canHint } = view;
    const problemKey = `${pair.id}/${problem.id}`;
    if (shownProblem !== problemKey) {
      shownProblem = problemKey;
      elements.problemTitle.textContent = problem.title;
      elements.problemContext.textContent = problem.context;
      renderTable(problem.columns);
      elements.answerLabel.textContent = problem.prompt;
      elements.inputHint.textContent = problem.inputHint || "可以写整数、分数、小数或算式。";
      elements.reasonSection.open = Boolean(attempt.reason);
    }
    if (elements.answer.value !== attempt.input) elements.answer.value = attempt.input;
    if (elements.reason.value !== attempt.reason) elements.reason.value = attempt.reason;

    const check = view.tableCheck;
    elements.tableCheck.hidden = !check;
    elements.checkTitle.textContent = check?.title || "";
    elements.checkPrompt.textContent = check?.prompt || "";
    for (const [index, column] of problem.columns.entries()) {
      const marked = Boolean(check?.terms.includes(column.term));
      for (const row of elements.table.rows) row.cells[index + 1].classList.toggle("check-cell", marked);
    }
    elements.answer.setAttribute("aria-describedby", check ? "input-hint table-check" : "input-hint");
    elements.submit.textContent = !canAdvance && attempt.submissions ? "再检查一次" : "检查作答";
    elements.feedback.hidden = !attempt.message || Boolean(check);
    elements.feedback.dataset.status = attempt.status;
    elements.feedback.textContent = attempt.message || "";
    elements.hintBox.hidden = !attempt.hintText;
    elements.hintText.textContent = attempt.hintText || "";
    elements.hint.disabled = !canHint;
    elements.hint.textContent = attempt.hintsUsed ? (canHint ? "再给一个提示" : "已查看提示") : "给一个提示";
    elements.reveal.disabled = attempt.revealed;
    elements.reveal.textContent = attempt.revealed ? "已展开解析" : "查看解析";
    elements.reveal.setAttribute("aria-expanded", String(Boolean(solution)));
    elements.solution.hidden = !solution;
    elements.solutionText.textContent = solution || "";
    elements.advance.disabled = !canAdvance;
    elements.advance.textContent = stage === "practice" ? "进入变式" : "查看复盘";
  }

  function renderReview(summary) {
    const submissions = summary.reduce((total, item) => total + item.submissions, 0);
    const hints = summary.reduce((total, item) => total + item.hintsUsed, 0);
    elements.reviewFocus.textContent = `本组提交 ${submissions} 次，主动查看提示 ${hints} 次。`;
    const items = summary.map((item, index) => {
      const row = create("li", undefined, "review-item");
      const details = create("p", undefined, "review-details");
      details.append(create("span", item.label, "review-label"),
        document.createTextNode(`提交 ${item.submissions} 次 · 提示 ${item.hintsUsed} 次`));
      row.append(create("h3", `${stageLabels[stages[index]]} · ${item.title}`), details);
      return row;
    });
    elements.reviewList.replaceChildren(...items);
  }

  function render({ focus = false } = {}) {
    const session = sessions.get(selectedPair);
    const view = practice.view(session);
    const reviewing = session.stage === "review";
    elements.pairFocus.textContent = view.pair.focus;
    elements.exercise.hidden = reviewing;
    elements.review.hidden = !reviewing;
    renderNavigator(session.stage);
    if (reviewing) {
      shownProblem = null;
      renderReview(view.summary);
    } else {
      renderExercise(view, session.stage);
    }
    if (focus) (reviewing ? elements.reviewTitle : elements.problemTitle).focus();
    return view;
  }

  function choosePair(id) {
    selectedPair = id;
    elements.picker.setAttribute("aria-expanded", "false");
    elements.announcement.textContent = "";
    globalThis.NLPproHomeworkUI?.showPractice();
    persist();
    render({ focus: true });
  }

  function dispatch(action) {
    const session = sessions.get(selectedPair);
    sessions.set(selectedPair, practice.perform(session, action));
    persist();
    const view = render({ focus: action.type === "advance" || action.type === "restart" });
    let announcement = "";
    if (action.type === "submit") announcement = view.tableCheck
      ? `${view.tableCheck.title}。${view.tableCheck.terms.join("、")}。${view.tableCheck.prompt}`
      : view.attempt?.message || "";
    if (action.type === "hint" && view.attempt?.hintText) announcement = `提示。${view.attempt.hintText}`;
    if (action.type === "reveal" && view.solution) elements.solutionTitle.focus();
    elements.announcement.textContent = announcement;
  }

  elements.picker.addEventListener("click", () => {
    elements.picker.setAttribute("aria-expanded", String(elements.picker.getAttribute("aria-expanded") !== "true"));
  });
  elements.answer.addEventListener("input", event => dispatch({ type: "edit", input: event.target.value }));
  elements.reason.addEventListener("input", event => dispatch({ type: "edit", reason: event.target.value }));
  elements.form.addEventListener("submit", event => {
    event.preventDefault();
    dispatch({ type: "submit", input: elements.answer.value, reason: elements.reason.value });
  });
  elements.hint.addEventListener("click", () => dispatch({ type: "hint" }));
  elements.reveal.addEventListener("click", () => dispatch({ type: "reveal" }));
  elements.advance.addEventListener("click", () => dispatch({ type: "advance" }));
  elements.restart.addEventListener("click", () => dispatch({ type: "restart" }));
  render();
})();
