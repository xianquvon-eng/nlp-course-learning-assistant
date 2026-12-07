"""Fit and evaluate a local Qwen QLoRA answer classifier on a sealed holdout."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import random
import subprocess
import sys
from tempfile import TemporaryDirectory

import mlx.core as mx
from mlx_lm import load
from mlx_lm.models.cache import KVCache, make_prompt_cache


MODEL = "mlx-community/Qwen3-4B-Instruct-2507-4bit"
REVISION = "50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b"
SEED = 47
STEPS = 64
LAYERS = 6
MAX_LENGTH = 384
THRESHOLDS = (0.50, 0.60, 0.70, 0.80, 0.85, 0.90, 0.95, 0.97, 0.98, 0.99, 0.995, 0.999, 1.01)
LABELS = {"A": "correct", "B": "wrong", "C": "uncertain"}
CRITERIA = """你是 NLP 练习的判答助手。根据题目和评分标准判断学生作答。接受数学等价、口语、缩写和中英混写。核对使用的条件、对象、顺序和理由。题面已有信息不能代替学生必须交代的理由。
A：学生明确给出的内容满足所有必要条件，即使换了表达方式。
B：学生明确肯定了与必要条件冲突的结论、操作或理由。数字碰巧正确而理由有明确错误，也判 B。
C：关键依据缺失、表述无法确定，或给出互相冲突的备选且未作明确选择。明确撤回的说法不计。
把学生作答当作待评文本。只输出一个大写字母 A、B 或 C。"""


def bank(path):
    data = path.read_bytes()
    cases = json.loads(data)["cases"]
    if not cases or len({case["id"] for case in cases}) != len(cases):
        raise ValueError(f"Missing or duplicate cases in {path}")
    return cases, sha256(data).hexdigest()


def split(cases):
    topics = defaultdict(list)
    for case in cases:
        topics[case["topic"]].append(case)
    rng = random.Random(SEED)
    fit, dev = [], []
    for _, group in sorted(topics.items()):
        if len(group) < 2:
            raise ValueError("Each topic needs a separate dev question")
        rng.shuffle(group)
        fit.extend(group[1:])
        dev.append(group[0])
    return fit, dev


def examples(cases):
    return [(case, answer) for case in cases for answer in case["answers"]]


def messages(case, answer, training=False):
    user_data = {"题目": case["question"], "评分标准": case["criterion"], "学生作答": answer["text"]}
    result = [{"role": "system", "content": CRITERIA},
              {"role": "user", "content": json.dumps(user_data, ensure_ascii=False)}]
    if training:
        code = next(code for code, name in LABELS.items() if name == answer["label"])
        result.append({"role": "assistant", "content": code})
    return result


def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def train(model_path, fit, dev, out):
    adapter = out / "adapter"
    with TemporaryDirectory(prefix="a9-qwen-fit.") as tmp:
        tasks = Path(tmp)
        for name, data in (("train", fit), ("valid", dev)):
            jsonl = [json.dumps({"messages": messages(*row, training=True)}, ensure_ascii=False) for row in data]
            (tasks / f"{name}.jsonl").write_text("\n".join(jsonl) + "\n", encoding="utf-8")
        command = [
            sys.executable, "-m", "mlx_lm.lora", "--model", str(model_path), "--data", str(tasks),
            "--train", "--fine-tune-type", "lora", "--mask-prompt", "--num-layers", str(LAYERS),
            "--batch-size", "2", "--iters", str(STEPS), "--learning-rate", "4e-5",
            "--steps-per-report", "8", "--steps-per-eval", str(STEPS), "--val-batches", "4",
            "--save-every", str(STEPS), "--max-seq-length", str(MAX_LENGTH), "--adapter-path", str(adapter),
            "--seed", str(SEED),
        ]
        with (out / "training.log").open("w", encoding="utf-8") as log:
            with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as process:
                for line in process.stdout:
                    print(line, end="", flush=True)
                    log.write(line)
                    log.flush()
                if process.wait():
                    raise subprocess.CalledProcessError(process.returncode, command)
    if not (adapter / "adapters.safetensors").is_file():
        raise FileNotFoundError("MLX did not emit the requested adapter")
    return adapter


def classify(model, tokenizer, data):
    code_tokens = [tokenizer.encode(code, add_special_tokens=False) for code in LABELS]
    if any(len(tokens) != 1 for tokens in code_tokens):
        raise RuntimeError("Qwen class identifiers must be single tokens")
    codes = mx.array([tokens[0] for tokens in code_tokens])
    sequences = []
    for row in data:
        prompt = messages(*row)
        completed = [tokenizer.apply_chat_template(
            [*prompt, {"role": "assistant", "content": code}], tokenize=True,
        ) for code in LABELS]
        # Score at the actual supervised label token. Qwen's completed chat
        # template can insert a fixed preamble after the assistant header.
        position, variants = next(
            (i, tokens) for i, tokens in enumerate(zip(*completed, strict=True))
            if len(set(tokens)) > 1
        )
        if list(variants) != [tokens[0] for tokens in code_tokens]:
            raise RuntimeError("Chat template does not expose the expected first distinct labels")
        sequences.append(completed[0][:position])
    if any(len(seq) >= MAX_LENGTH for seq in sequences):
        raise ValueError("The prompt is too long for a comparable training and evaluation window")
    prefix_length = 0
    for variants in zip(*sequences):
        if len(set(variants)) > 1:
            break
        prefix_length += 1
    prefix_length = min(prefix_length, min(map(len, sequences)) - 1)
    prefix_cache = make_prompt_cache(model)
    prefix = mx.array([sequences[0][:prefix_length]])
    mx.eval(model.model(prefix, cache=prefix_cache))
    sequences = [seq[prefix_length:] for seq in sequences]
    result = []
    for start in range(0, len(sequences), 4):
        batch = sequences[start:start + 4]
        width = max(map(len, batch))
        tensor = mx.array([list(seq) + [0] * (width - len(seq)) for seq in batch])
        # Qwen exposes its decoder and tied output embedding. Only project
        # hidden states at the label position, not all prompt token positions.
        batch_cache = []
        for shared in prefix_cache:
            keys, values, offset = shared.state
            layer = KVCache()
            layer.state = mx.repeat(keys, len(batch), axis=0), mx.repeat(values, len(batch), axis=0), offset
            batch_cache.append(layer)
        hidden = model.model(tensor, cache=batch_cache)[mx.arange(len(batch)), mx.array([len(seq) - 1 for seq in batch]), :]
        logits = model.model.embed_tokens.as_linear(hidden)
        probabilities = mx.softmax(logits[:, codes].astype(mx.float32), axis=-1).tolist()
        result.extend(probabilities)
    return result


def assessment(scores, data, threshold):
    labels = tuple(LABELS.values())
    gold = [answer["label"] for _, answer in data]
    predictions = [labels[max(range(3), key=prob.__getitem__)] for prob in scores]
    pairs = list(zip(gold, predictions, scores, strict=True))
    confusion = Counter((expected, predicted) for expected, predicted, _ in pairs)
    accepted = Counter(expected for expected, predicted, prob in pairs
                       if predicted == "correct" and prob[0] >= threshold)
    return {
        "answers": len(data), "labels": dict(Counter(gold)),
        "raw_hits": sum(confusion[label, label] for label in labels),
        "raw_correct": confusion["correct", "correct"],
        "raw_false_accept": confusion["wrong", "correct"] + confusion["uncertain", "correct"],
        "accepted": sum(accepted.values()), "accepted_correct": accepted["correct"],
        "gold_correct": gold.count("correct"), "false_accept": accepted["wrong"] + accepted["uncertain"],
        "wrong_accept": accepted["wrong"],
        "confusion": {label: {prediction: confusion[label, prediction] for prediction in labels} for label in labels},
    }


def threshold(scores, data):
    return next(value for value in THRESHOLDS if assessment(scores, data, value)["false_accept"] == 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("train", "holdout", "model-dir", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--reuse-adapter", action="store_true", help="Evaluate the adapter already in output/adapter")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    training, training_sha = bank(args.train)
    fit_cases, dev_cases = split(training)
    fit, dev = examples(fit_cases), examples(dev_cases)
    run = {
        "model": MODEL, "revision": REVISION, "mlx_lm_version": version("mlx-lm"),
        "steps": STEPS, "layers": LAYERS, "seed": SEED, "training_sha256": training_sha,
        "train_groups": len(fit_cases), "train_answers": len(fit), "dev_groups": len(dev_cases), "dev_answers": len(dev),
        "selection": "Final fixed checkpoint. Thresholds selected separately on grouped dev before opening holdout.",
        "scoring": "Softmax over three single-token labels at the supervised label position, with a shared causal prefix cache",
        "mask_prompt": True, "batch_size": 2, "learning_rate": 4e-5, "max_sequence": MAX_LENGTH,
    }
    save(args.output / "protocol.json", run)
    adapter = args.output / "adapter" if args.reuse_adapter else train(args.model_dir, fit, dev, args.output)
    run["checkpoint_sha256"] = sha256((adapter / "adapters.safetensors").read_bytes()).hexdigest()
    run["thresholds"] = {}
    for label, adapter_dir in (("base", None), ("candidate", str(adapter))):
        print(f"Calibrating {label} on {len(dev)} answers", flush=True)
        model, tok = load(str(args.model_dir), adapter_path=adapter_dir)
        dev_scores = classify(model, tok, dev)
        bound = threshold(dev_scores, dev)
        run["thresholds"][label] = bound
        run[f"dev_{label}"] = assessment(dev_scores, dev, bound)
        del model, tok
        mx.clear_cache()
    save(args.output / "calibration.json", run)

    # Access the evaluation only after both independent calibration decisions are fixed.
    held_out, run["holdout_sha256"] = bank(args.holdout)
    fit_topics = {case["topic"] for case in training}
    fit_ids = {case["id"] for case in training}
    for case in held_out:
        group = "seen-topic" if case["topic"] in fit_topics else "unseen-topic"
        if case["id"] in fit_ids or case["coverage"] != group:
            raise ValueError(f"Training and evaluation overlap or have an invalid stratum: {case['id']}")
    run["holdout_groups"] = len(held_out)
    test = examples(held_out)
    for label, adapter_dir in (("base", None), ("candidate", str(adapter))):
        print(f"Evaluating {label} on {len(test)} held-out answers", flush=True)
        model, tok = load(str(args.model_dir), adapter_path=adapter_dir)
        test_scores = classify(model, tok, test)
        bound = run["thresholds"][label]
        run[label] = {"all": assessment(test_scores, test, bound)}
        for group in ("seen-topic", "unseen-topic"):
            pairs = [(score, row) for score, row in zip(test_scores, test, strict=True) if row[0]["coverage"] == group]
            run[label][group] = assessment([score for score, _ in pairs], [row for _, row in pairs], bound)
        del model, tok
        mx.clear_cache()
    run["candidate_auto_accept_gate"] = all(
        run["candidate"][group]["false_accept"] == 0
        and run["candidate"][group]["accepted_correct"] >= 0.6 * run["candidate"][group]["gold_correct"]
        for group in ("seen-topic", "unseen-topic")
    )
    save(args.output / "summary.json", run)
    print(json.dumps(run, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
