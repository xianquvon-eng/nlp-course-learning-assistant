#!/usr/bin/env python3
"""Render the bundled offline guide from a JSON file."""

import argparse
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory


TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "study-guide-template.html"
DATA_SCRIPT = re.compile(
    r'(<script type="application/json" id="guide-data">).*?(</script>)',
    re.DOTALL,
)
ID_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_\-]*")


def positive_integer(value):
    return type(value) is int and value > 0


def nonempty_text(value):
    return isinstance(value, str) and bool(value.strip())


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
                        if not isinstance(step, dict) or not all(
                            nonempty_text(step.get(field)) for field in ("prompt", "check")
                        ):
                            raise ValueError(f"{topic_id} 第 {number} 步须填写 prompt 和 check")
                        if "hint" in step and not nonempty_text(step["hint"]):
                            raise ValueError(f"{topic_id} 第 {number} 步的 hint 须为非空文本")
                if "strategy" in example and not nonempty_text(example["strategy"]):
                    raise ValueError(f"{topic_id} 的 strategy 须为非空文本")
                if "transfer" in example:
                    transfer = example["transfer"]
                    if not isinstance(transfer, dict) or not all(
                        nonempty_text(transfer.get(field)) for field in ("question", "answer")
                    ):
                        raise ValueError(f"{topic_id} 的 transfer 须填写 question 和 answer")
                    if "entry" in transfer:
                        entry = transfer["entry"]
                        if not isinstance(entry, dict) or not all(
                            nonempty_text(entry.get(field)) for field in ("prompt", "check", "next")
                        ):
                            raise ValueError(f"{topic_id} 的 transfer.entry 须填写 prompt、check 和 next")
                        if "hint" in entry and not nonempty_text(entry["hint"]):
                            raise ValueError(f"{topic_id} 的 transfer.entry.hint 须为非空文本")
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
        if args.output.resolve() in (args.data.resolve(), TEMPLATE):
            raise ValueError("HTML 输出路径须与 JSON 和模板路径不同")
        guide = json.loads(args.data.read_text(encoding="utf-8"))
        total = validate_guide(guide, args.budget)
        template = TEMPLATE.read_text(encoding="utf-8")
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
