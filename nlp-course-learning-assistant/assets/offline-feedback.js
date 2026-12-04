function normalizeOfflineAnswer(value) {
  return value.normalize("NFKC").replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, "").toLowerCase();
}

function evaluateOfflineFeedback(feedback, rawAnswer) {
  const answer = normalizeOfflineAnswer(rawAnswer);
  if (!answer) {
    return { status: "empty", branchId: null, message: "先提交一个答案。", hint: null };
  }

  const branch = feedback.mode === "choice"
    ? feedback.branches.find(candidate => candidate.id === answer)
    : feedback.branches.find(candidate =>
        candidate.answers.some(alias => normalizeOfflineAnswer(alias) === answer));

  if (!branch) {
    return {
      status: "unrecognized",
      branchId: null,
      message: feedback.fallback ?? "这个写法暂时无法判定。可以按题目要求的格式重试，或打开本步核对。",
      hint: null,
    };
  }

  return {
    status: branch.status,
    branchId: branch.id,
    message: branch.message,
    hint: branch.hint ?? null,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { evaluateOfflineFeedback };
}
