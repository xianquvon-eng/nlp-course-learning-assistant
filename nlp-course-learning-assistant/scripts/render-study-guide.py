#!/usr/bin/env python3
"""Render the bundled offline guide from a JSON file."""

import argparse
import json
from math import gcd
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from unicodedata import normalize


TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "study-guide-template.html"
FEEDBACK_ENGINE = TEMPLATE.with_name("offline-feedback.js")
EQUIVALENCE_ENGINE = TEMPLATE.with_name("answer-equivalence.js")
FEEDBACK_MARKER = "/*__OFFLINE_FEEDBACK_ENGINE__*/"
DATA_SCRIPT = re.compile(
    r'(<script type="application/json" id="guide-data">).*?(</script>)',
    re.DOTALL,
)
ID_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_\-]*")
BRANCH_ID = re.compile(r"[a-z][a-z0-9-]*")
ANSWER_WHITESPACE = " \t\r\n\f\v"
CANONICAL_INT = r"(?:0|-?[1-9][0-9]*)"
CANONICAL_NUMBER = re.compile(rf"({CANONICAL_INT})(?:/([1-9][0-9]*))?")
CANONICAL_SEQUENCE = re.compile(rf"\[(?:{CANONICAL_INT}(?:,{CANONICAL_INT})*)?\]")
MAX_RATIONAL_TERM = 10 ** 72


def positive_integer(value):
    return type(value) is int and value > 0


def nonempty_text(value):
    return isinstance(value, str) and bool(value.strip())


def normalize_answer(value):
    return normalize("NFKC", value).strip(ANSWER_WHITESPACE).lower()


def canonical_feedback_value(value, match):
    if match == "integer-sequence":
        if not CANONICAL_SEQUENCE.fullmatch(value):
            return False
        entries = value[1:-1].split(",")
        return len(entries) <= 64 and all(len(entry.lstrip("-")) <= 32 for entry in entries)
    number = CANONICAL_NUMBER.fullmatch(value)
    if not number:
        return False
    numerator, denominator = number.groups()
    if any(len(term.lstrip("-")) > 73 for term in (numerator, denominator) if term):
        return False
    top, bottom = int(numerator), int(denominator or "1")
    return (abs(top) <= MAX_RATIONAL_TERM and bottom <= MAX_RATIONAL_TERM
            and (denominator is None or (bottom > 1 and gcd(top, bottom) == 1)))


def validate_feedback(feedback, location):
    if not isinstance(feedback, dict) or feedback.get("mode") not in ("choice", "text"):
        raise ValueError(f"{location} 的 feedback.mode 须为 choice 或 text")
    choice = feedback["mode"] == "choice"
    fields = {"mode", "branches"} if choice else {"mode", "branches", "fallback", "match", "mismatch"}
    if set(feedback) - fields:
        raise ValueError(f"{location} 的 feedback 含未定义字段")
    if "fallback" in feedback and not nonempty_text(feedback["fallback"]):
        raise ValueError(f"{location} 的 feedback.fallback 须为非空文本")
    match = feedback.get("match")
    if "match" in feedback and match not in ("number", "integer-sequence"):
        raise ValueError(f"{location} 的 feedback.match 须为 number 或 integer-sequence")
    if "mismatch" in feedback and (match is None or not nonempty_text(feedback["mismatch"])):
        raise ValueError(f"{location} 的 feedback.mismatch 须用于等值匹配，且为非空文本")
    branches = feedback.get("branches")
    if not isinstance(branches, list) or not branches:
        raise ValueError(f"{location} 的 feedback.branches 须为非空数组")

    ids = set()
    statuses = set()
    answer_owners = {}
    input_field = "label" if choice else "answers"
    for branch in branches:
        allowed = {"id", "status", "message", "hint", input_field}
        if not isinstance(branch, dict) or set(branch) - allowed:
            raise ValueError(f"{location} 的 feedback 分支含未定义字段")
        branch_id = branch.get("id")
        if not isinstance(branch_id, str) or not BRANCH_ID.fullmatch(branch_id) or branch_id in ids:
            raise ValueError(f"{location} 的 feedback 分支 ID 无效或重复 {branch_id!r}")
        ids.add(branch_id)
        status = branch.get("status")
        if status not in ("correct", "retry") or not nonempty_text(branch.get("message")):
            raise ValueError(f"{location} 的 {branch_id} 须填写合法 status 和 message")
        statuses.add(status)
        if "hint" in branch and not nonempty_text(branch["hint"]):
            raise ValueError(f"{location} 的 {branch_id} 须填写非空 hint")
        answers = [branch.get("label")] if choice else branch.get("answers")
        if not isinstance(answers, list) or not answers or not all(nonempty_text(value) for value in answers):
            raise ValueError(f"{location} 的 {branch_id} 须填写合法 {input_field}")
        for value in answers:
            if match and not canonical_feedback_value(value, match):
                raise ValueError(f"{location} 的 {branch_id} 须保存规范的 {match} 值，收到 {value!r}")
            answer = value if match else normalize_answer(value)
            if answer in answer_owners and answer_owners[answer] != branch_id:
                raise ValueError(f"{location} 的 feedback 存在归属不同分支的相同写法 {value!r}")
            answer_owners[answer] = branch_id
    if statuses != {"correct", "retry"}:
        raise ValueError(f"{location} 的 feedback 须提供 correct 和 retry 分支")


def validate_step(step, location, fields):
    if not isinstance(step, dict) or not all(nonempty_text(step.get(field)) for field in fields):
        raise ValueError(f"{location} 须填写 {'、'.join(fields)}")
    if "hint" in step and not nonempty_text(step["hint"]):
        raise ValueError(f"{location} 的 hint 须为非空文本")
    if "feedback" in step:
        validate_feedback(step["feedback"], location)


def validate_guide(guide, budget):
    if not isinstance(guide, dict):
        raise ValueError("指南 JSON 须为对象")
    for field in ("id", "title", "goal", "context", "materials", "sections", "checklist"):
        if field not in guide:
            raise ValueError(f"缺少字段 {field}")
    if not isinstance(guide["materials"], dict):
        raise ValueError("materials 须为资料 ID 对应的对象")
    if not guide["checklist"] or not isinstance(guide["checklist"], list):
        raise ValueError("checklist 须为非空数组")
    if not guide["sections"] or not isinstance(guide["sections"], list):
        raise ValueError("sections 须为非空数组")

    ids = {"app", "guide", "guide-data", "path-heading", "checklist"}
    total = 0
    for section in guide["sections"]:
        reserve_id(section["id"], ids)
        if not section.get("topics") or not isinstance(section["topics"], list):
            raise ValueError(f"{section['id']} 的 topics 须为非空数组")
        for topic in section["topics"]:
            topic_id = topic["id"]
            reserve_id(topic_id, ids)
            if not positive_integer(topic["minutes"]):
                raise ValueError(f"{topic_id} 的 minutes 须为正整数")
            if not isinstance(topic["explanation"], list) or not topic["explanation"]:
                raise ValueError(f"{topic_id} 的 explanation 须为非空数组")
            if not topic["examples"] or not isinstance(topic["examples"], list):
                raise ValueError(f"{topic_id} 需要至少一道可检查的练习")
            for example in topic["examples"]:
                if not example.get("question") or not example.get("answer"):
                    raise ValueError(f"{topic_id} 的练习缺少题目或答案")
                if "steps" in example:
                    steps = example["steps"]
                    if not isinstance(steps, list) or not steps:
                        raise ValueError(f"{topic_id} 的 steps 须为非空数组")
                    for number, step in enumerate(steps, start=1):
                        validate_step(step, f"{topic_id} 第 {number} 步", ("prompt", "check"))
                if "strategy" in example and not nonempty_text(example["strategy"]):
                    raise ValueError(f"{topic_id} 的 strategy 须为非空文本")
                if "transfer" in example:
                    transfer = example["transfer"]
                    if not isinstance(transfer, dict) or not all(
                        nonempty_text(transfer.get(field)) for field in ("question", "answer")
                    ):
                        raise ValueError(f"{topic_id} 的 transfer 须填写 question 和 answer")
                    if "entry" in transfer:
                        validate_step(transfer["entry"], f"{topic_id} 的 transfer.entry", ("prompt", "check", "next"))
            for reference in topic["references"]:
                if reference["source"] not in guide["materials"]:
                    raise ValueError(f"{topic_id} 引用未登记的资料 {reference['source']}")
            total += topic["minutes"]

    if budget is not None and total > budget:
        raise ValueError(f"学习步骤共 {total} 分钟，超过 {budget} 分钟")
    return total


def reserve_id(value, ids):
    if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
        raise ValueError(f"无效的阶段或步骤 ID {value!r}")
    if value in ids:
        raise ValueError(f"重复或保留的 ID {value!r}")
    ids.add(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path, help="Path to guide JSON")
    parser.add_argument("output", type=Path, help="Path to the generated HTML")
    parser.add_argument("--budget", type=int, help="Maximum learning time in minutes")
    args = parser.parse_args()

    try:
        if args.budget is not None and not positive_integer(args.budget):
            raise ValueError("学习时限须为正整数")
        if args.output.resolve() in (args.data.resolve(), TEMPLATE, FEEDBACK_ENGINE, EQUIVALENCE_ENGINE):
            raise ValueError("HTML 输出路径须与 JSON、模板和判定脚本路径不同")
        guide = json.loads(args.data.read_text(encoding="utf-8"))
        total = validate_guide(guide, args.budget)
        template = TEMPLATE.read_text(encoding="utf-8")
        if template.count(FEEDBACK_MARKER) != 1:
            raise ValueError("原模板须包含一个离线判定脚本插槽")
        scripts = [asset.read_text(encoding="utf-8").rstrip() for asset in (EQUIVALENCE_ENGINE, FEEDBACK_ENGINE)]
        template = template.replace(FEEDBACK_MARKER, "\n\n".join(scripts))
        data = json.dumps(guide, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c")
        rendered, count = DATA_SCRIPT.subn(
            lambda match: f"{match[1]}\n{data}\n{match[2]}", template
        )
        if count != 1:
            raise ValueError("原模板须包含一个 guide-data 区块")
        with TemporaryDirectory(dir=args.output.parent, prefix=".nlp-guide-") as staging:
            output = Path(staging) / args.output.name
            output.write_text(rendered, encoding="utf-8")
            output.replace(args.output)
    except (OSError, TypeError, AttributeError, ValueError, KeyError) as error:
        parser.exit(1, f"渲染失败：{error}\n")
    print(f"{args.output} · {total} 分钟")


if __name__ == "__main__":
    main()
