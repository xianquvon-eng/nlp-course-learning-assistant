const assert = require("node:assert/strict");
const { test } = require("node:test");
const bank = require("./practice-bank.js");
const { createSession, restoreSession, view, perform } = require("./practice.js");

const expected = {
  denominator: ["12", "11"],
  "unseen-successor": ["1/9", "1/7"],
  "condition-row": ["1/4", "1/2"],
  "group-probability": ["2/5", "1/3"],
};

test("each original pair has two independent problems with testable solutions", () => {
  assert.equal(bank.length, 4);
  assert.equal(new Set(bank.map(pair => pair.id)).size, 4);
  assert.equal(new Set(bank.flatMap(pair => pair.problems.map(problem => problem.id))).size, 8);
  for (const pair of bank) {
    assert.equal(pair.problems.length, 2);
    let session = createSession(pair.id);
    for (const [index, problem] of pair.problems.entries()) {
      const initial = view(session);
      assert.equal(initial.problem.id, problem.id);
      assert.equal(initial.canAdvance, false);
      assert.equal(initial.solution, null);
      assert.equal("feedback" in initial.problem, false);
      assert.equal("offeredHint" in initial.attempt, false);
      assert.ok(problem.columns.every(item => item.term && Number.isInteger(item.count) && item.count >= 0));
      const mistakes = problem.feedback.branches.filter(branch => branch.status === "retry");
      assert.ok(mistakes.length >= 2);
      for (const branch of mistakes) {
        for (const input of branch.answers) {
          const attempt = view(perform(session, { type: "submit", input })).attempt;
          assert.equal(attempt.status, "retry", input);
          assert.equal(attempt.branchId, branch.id, input);
          assert.notEqual(attempt.message, problem.solution);
        }
      }
      const graded = perform(session, { type: "submit", input: expected[pair.id][index] });
      assert.equal(view(graded).attempt.status, "correct");
      assert.equal(view(graded).solution, null);
      assert.equal(view(graded).canAdvance, true);
      assert.equal(view(graded).attempt.independent, true);
      assert.equal(view(graded).attempt.hintsUsed, 0);
      session = perform(graded, { type: "advance" });
    }
    assert.equal(session.stage, "review");
    const summary = view(session).summary;
    assert.equal(summary.length, 2);
    for (const row of summary) {
      assert.equal(row.label, "独立答对");
      assert.equal(row.submissions, 1);
    }
  }
});

test("accepts exact equivalent forms and gives the expected hint for omitted zero counts", () => {
  for (const input of ["8+4", "12.0", "十二", "２４／２"]) {
    const { attempt } = view(perform(createSession("denominator"), { type: "submit", input }));
    assert.equal(attempt.status, "correct", input);
  }
  for (const input of ["2/8", ".25", "25%", "¼"]) {
    const { attempt } = view(perform(createSession("condition-row"), { type: "submit", input }));
    assert.equal(attempt.status, "correct", input);
  }
  const miss = view(perform(createSession("denominator"), { type: "submit", input: "8+3" }));
  assert.equal(miss.attempt.branchId, "seen-only");
  assert.match(miss.attempt.message, /笔记/);
  assert.equal(miss.canAdvance, false);
});

test("empty attempts and repeated clicks do not inflate counters", () => {
  const fresh = createSession("denominator");
  const empty = perform(fresh, { type: "submit", input: " " });
  assert.equal(view(empty).attempt.status, "empty");
  assert.equal(view(empty).attempt.submissions, 0);
  assert.equal(perform(empty, { type: "submit" }), empty);

  const correct = perform(empty, { type: "submit", input: "12", reason: "我把四项都补一次。" });
  assert.equal(view(correct).attempt.submissions, 1);
  assert.equal(view(correct).attempt.independent, true);
  assert.equal(view(correct).attempt.reason, "我把四项都补一次。");
  assert.equal(perform(correct, { type: "submit" }), correct);
  assert.equal(perform(correct, { type: "advance" }).stage, "transfer");
  assert.equal(perform(fresh, { type: "advance" }), fresh);
});

test("general and targeted hints are separate, appear on demand and count once", () => {
  let session = createSession("denominator");
  session = perform(session, { type: "hint" });
  assert.equal(view(session).attempt.hintsUsed, 1);
  assert.match(view(session).attempt.hintText, /求更新后的总和/);
  assert.equal(perform(session, { type: "hint" }), session);

  session = perform(session, { type: "submit", input: "11" });
  assert.equal(view(session).canAdvance, false);
  assert.equal(view(session).canHint, true);
  session = perform(session, { type: "hint" });
  assert.equal(view(session).attempt.hintsUsed, 2);
  assert.match(view(session).attempt.hintText, /逐个|一项项/);
  assert.equal(perform(session, { type: "hint" }), session);

  session = perform(session, { type: "submit", input: "12" });
  const attempt = view(session).attempt;
  assert.equal(attempt.status, "correct");
  assert.equal(attempt.submissions, 2);
  assert.equal(attempt.independent, false);
  assert.equal(view(session).canHint, false);
});

test("unrecognized and generic-wrong inputs get no credit or automatic advance", () => {
  const fresh = createSession("unseen-successor");
  const unclear = view(perform(fresh, { type: "submit", input: "我不确定要用哪一行" }));
  assert.equal(unclear.attempt.status, "unrecognized");
  assert.equal(unclear.canAdvance, false);
  const rounded = view(perform(fresh, { type: "submit", input: "0.111" }));
  assert.equal(rounded.attempt.status, "retry");
  assert.equal(rounded.attempt.branchId, null);
  assert.equal(rounded.canAdvance, false);
});

test("editing a graded value requires a fresh check and keeps the rationale", () => {
  const correct = perform(createSession("denominator"), { type: "submit", input: "12", reason: "加四次" });
  const reasonEdit = perform(correct, { type: "edit", reason: "四个候选各补一笔" });
  assert.equal(view(reasonEdit).canAdvance, true);
  const numberEdit = perform(reasonEdit, { type: "edit", input: "11" });
  assert.equal(view(numberEdit).canAdvance, false);
  assert.equal(view(numberEdit).attempt.status, "idle");
  assert.equal(view(numberEdit).attempt.reason, "四个候选各补一笔");
  assert.equal(view(correct).attempt.input, "12");
});

test("solutions are gated per problem and an explicit reveal permits a fresh transfer", () => {
  let session = createSession("denominator");
  assert.equal(view(session).solution, null);
  session = perform(session, { type: "reveal" });
  assert.equal(view(session).solution, bank[0].problems[0].solution);
  assert.equal(view(session).canAdvance, true);
  assert.equal(perform(session, { type: "reveal" }), session);

  session = perform(session, { type: "advance" });
  assert.equal(view(session).solution, null);
  assert.equal(view(session).attempt.input, "");
  assert.equal(view(session).attempt.hintsUsed, 0);
  assert.equal(view(session).canAdvance, false);
  session = perform(session, { type: "submit", input: "11" });
  session = perform(session, { type: "advance" });
  assert.deepEqual(view(session).summary.map(row => row.label), ["查看解析后继续", "独立答对"]);

  assert.deepEqual(perform(session, { type: "restart" }), createSession("denominator"));
  assert.equal(perform(session, { type: "advance" }), session);
});

test("storage restores a gated session and re-derives feedback without trusting saved messages", () => {
  let session = perform(createSession("denominator"), { type: "submit", input: "12", reason: "每一个候选都加" });
  session = perform(session, { type: "advance" });
  session = perform(session, { type: "submit", input: "6" });
  session = perform(session, { type: "hint" });
  const saved = JSON.parse(JSON.stringify(session));
  assert.deepEqual(restoreSession("denominator", saved), session);

  saved.attempts[1].message = "incorrect persisted message";
  saved.attempts[1].shownHints.push("unknown hint");
  saved.attempts[1].hintText = "unknown hint";
  saved.stage = "review";
  const restored = restoreSession("denominator", saved);
  assert.equal(restored.stage, "transfer");
  assert.notEqual(view(restored).attempt.message, saved.attempts[1].message);
  assert.equal(view(restored).attempt.hintsUsed, 1);
  assert.equal(view(restored).attempt.hintText, null);
  assert.equal(view(restored).solution, null);

  saved.attempts[0].input = "9";
  assert.equal(restoreSession("denominator", saved).stage, "practice");
  assert.deepEqual(restoreSession("condition-row", saved), createSession("condition-row"));
  assert.deepEqual(restoreSession("denominator", { ...saved, version: 0 }), createSession("denominator"));
});

test("table checks follow the missed evidence as the learner revises an answer", () => {
  let session = perform(createSession("denominator"), { type: "submit", input: "11" });
  assert.deepEqual(view(session).tableCheck.terms, ["笔记"]);
  session = perform(session, { type: "edit", input: "8+" });
  session = restoreSession("denominator", JSON.parse(JSON.stringify(session)));
  assert.deepEqual(view(session).tableCheck.terms, ["笔记"]);
  assert.equal(view(session).canAdvance, false);
  session = perform(session, { type: "submit", input: "8" });
  assert.equal(view(session).tableCheck.terms.length, 4);
  session = perform(session, { type: "submit", input: "12" });
  assert.equal(view(session).tableCheck, null);
  session = perform(session, { type: "advance" });
  assert.equal(view(session).tableCheck, null);
  session = perform(session, { type: "submit", input: "9" });
  assert.deepEqual(view(session).tableCheck.terms, ["地点", "坐标"]);
  assert.equal(view(perform(session, { type: "reveal" })).tableCheck, null);
});
