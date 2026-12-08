(function publishPractice() {
  const commonJs = typeof module !== "undefined" && module.exports;
  const bank = commonJs ? require("./practice-bank.js") : globalThis.NLPproBank;
  const grade = commonJs
    ? require("../nlp-course-learning-assistant/assets/offline-feedback.js").evaluateOfflineFeedback
    : evaluateOfflineFeedback;
  const stages = ["practice", "transfer", "review"];
  const version = 1;

  function getPair(pairId) {
    return bank.find(pair => pair.id === pairId) ?? bank[0];
  }

  function blankAttempt() {
    return {
      input: "", reason: "", submissions: 0, hintsUsed: 0,
      message: null, status: "idle", branchId: null, lastRetryBranch: null, offeredHint: null,
      hintText: null, shownHints: [], revealed: false, independent: false,
    };
  }

  function createSession(pairId) {
    return { version, pairId: getPair(pairId).id, stage: "practice", attempts: [blankAttempt(), blankAttempt()] };
  }

  function canAdvance(attempt) {
    return attempt.status === "correct" || attempt.revealed;
  }

  function nextHint(problem, attempt) {
    if (canAdvance(attempt)) return null;
    const hint = attempt.offeredHint ?? problem.hint;
    return attempt.shownHints.includes(hint) ? null : hint;
  }

  function withResult(attempt, result) {
    return {
      ...attempt,
      status: result.status,
      branchId: result.branchId,
      lastRetryBranch: result.status === "retry" ? result.branchId : null,
      message: result.message,
      offeredHint: result.hint,
    };
  }

  function restoreAttempt(problem, saved) {
    if (!saved || typeof saved !== "object") return blankAttempt();
    const attempt = {
      ...blankAttempt(),
      input: typeof saved.input === "string" ? saved.input.slice(0, 256) : "",
      reason: typeof saved.reason === "string" ? saved.reason.slice(0, 500) : "",
      submissions: Number.isSafeInteger(saved.submissions) ? Math.min(9999, Math.max(0, saved.submissions)) : 0,
      revealed: saved.revealed === true,
    };
    if (saved.status === "idle" && attempt.submissions && problem.feedback.branches.some(
      branch => branch.status === "retry" && branch.id === saved.lastRetryBranch
    )) attempt.lastRetryBranch = saved.lastRetryBranch;
    const validHints = new Set([problem.hint, ...problem.feedback.branches.map(branch => branch.hint).filter(Boolean)]);
    if (Array.isArray(saved.shownHints)) {
      attempt.shownHints = [...new Set(saved.shownHints.filter(hint => validHints.has(hint)))];
      attempt.hintsUsed = attempt.shownHints.length;
      attempt.hintText = attempt.shownHints.includes(saved.hintText) ? saved.hintText : null;
    }
    if (saved.status !== "idle" && (attempt.submissions || saved.status === "empty")) {
      const result = grade(problem.feedback, attempt.input);
      if (result.status === saved.status) {
        attempt.independent = result.status === "correct" && saved.independent === true
          && attempt.submissions === 1 && attempt.hintsUsed === 0;
        return withResult(attempt, result);
      }
    }
    return attempt;
  }

  function restoreSession(pairId, saved) {
    const fresh = createSession(pairId);
    if (!saved || saved.version !== version || saved.pairId !== fresh.pairId
        || !Array.isArray(saved.attempts) || !stages.includes(saved.stage)) {
      return fresh;
    }

    const pair = getPair(fresh.pairId);
    const attempts = pair.problems.map((problem, index) => restoreAttempt(problem, saved.attempts[index]));
    if (!canAdvance(attempts[0])) return { ...fresh, attempts: [attempts[0], blankAttempt()] };
    if (saved.stage === "review" && !canAdvance(attempts[1])) {
      return { ...fresh, stage: "transfer", attempts };
    }
    return { ...fresh, stage: saved.stage, attempts };
  }

  function summaryLabel(attempt) {
    if (attempt.independent) return "独立答对";
    if (attempt.status !== "correct") return "查看解析后继续";
    return attempt.revealed ? "查看解析后答对" : "提示或重试后答对";
  }

  function view(session) {
    const { id, title, focus, problems } = getPair(session.pairId);
    const pair = { id, title, focus };
    if (session.stage === "review") {
      const summary = problems.map((item, index) => {
        const attempt = session.attempts[index];
        return { title: item.title, label: summaryLabel(attempt),
          submissions: attempt.submissions, hintsUsed: attempt.hintsUsed };
      });
      return { pair, problem: null, attempt: null, canAdvance: false, canHint: false, solution: null, summary };
    }

    const index = stages.indexOf(session.stage);
    const { id: problemId, title: promptTitle, context, columns, prompt, inputHint, solution } = problems[index];
    const problem = { id: problemId, title: promptTitle, context, columns, prompt, inputHint };
    const attempt = session.attempts[index];
    const { offeredHint, shownHints, lastRetryBranch, ...publicAttempt } = attempt;
    const check = !attempt.revealed && problems[index].tableChecks?.[lastRetryBranch];
    const tableCheck = check ? {
      title: check.title, prompt: check.prompt,
      terms: columns.filter(column => !check.zeroOnly || column.count === 0).map(column => column.term),
    } : null;
    return {
      pair, problem, tableCheck, attempt: publicAttempt, canAdvance: canAdvance(attempt),
      canHint: Boolean(nextHint(problems[index], attempt)),
      solution: attempt.revealed ? solution : null, summary: [],
    };
  }

  function edit(attempt, action) {
    const input = typeof action.input === "string" ? action.input.slice(0, 256) : attempt.input;
    const reason = typeof action.reason === "string" ? action.reason.slice(0, 500) : attempt.reason;
    if (input !== attempt.input) {
      return { ...attempt, input, reason, status: "idle", message: null,
        branchId: null, offeredHint: null, independent: false };
    }
    return reason === attempt.reason ? attempt : { ...attempt, reason };
  }

  function submit(problem, attempt, action) {
    const updated = edit(attempt, action);
    if (updated.status !== "idle") return updated;
    const result = grade(problem.feedback, updated.input);
    if (result.status === "empty") return withResult(updated, result);
    const independent = result.status === "correct" && updated.submissions === 0
      && updated.hintsUsed === 0 && !updated.revealed;
    return withResult({
      ...updated,
      independent,
      submissions: Math.min(9999, updated.submissions + 1),
    }, result);
  }

  function applyToAttempt(problem, attempt, action) {
    switch (action.type) {
      case "edit":
        return edit(attempt, action);
      case "submit":
        return submit(problem, attempt, action);
      case "hint": {
        const hintText = nextHint(problem, attempt);
        if (!hintText) return attempt;
        const shownHints = [...attempt.shownHints, hintText];
        return { ...attempt, hintText, shownHints, hintsUsed: shownHints.length };
      }
      case "reveal":
        return attempt.revealed ? attempt : { ...attempt, revealed: true };
      default:
        return attempt;
    }
  }

  function perform(session, action) {
    if (action.type === "restart") return createSession(session.pairId);
    if (session.stage === "review") return session;

    const index = stages.indexOf(session.stage);
    const attempt = session.attempts[index];
    if (action.type === "advance") {
      return canAdvance(attempt) ? { ...session, stage: stages[index + 1] } : session;
    }

    const problem = getPair(session.pairId).problems[index];
    const updated = applyToAttempt(problem, attempt, action);
    if (updated === attempt) return session;
    const attempts = session.attempts.map((item, position) => position === index ? updated : item);
    return { ...session, attempts };
  }

  const practice = { createSession, restoreSession, view, perform };
  if (commonJs) {
    module.exports = practice;
  } else {
    globalThis.NLPproPractice = practice;
  }
}());
