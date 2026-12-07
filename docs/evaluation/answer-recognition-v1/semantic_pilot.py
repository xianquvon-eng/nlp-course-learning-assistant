"""Fit and evaluate a local, rubric-conditioned answer classifier."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import random

import torch
from safetensors.torch import load_file, save_file
from transformers import AutoModelForSequenceClassification, AutoTokenizer


MODEL = "MoritzLaurer/multilingual-MiniLMv2-L6-mnli-xnli"
REVISION = "0a71e92a985b6e1ad1828cf67ce9c459639c1dca"
LABELS = ("correct", "wrong", "uncertain")
NLI = ("entailment", "contradiction", "neutral")
SEED = 47
BATCH = 8
EPOCHS = 4
MAX_TOKENS = 160
THRESHOLDS = (0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.93, 0.95, 0.97, 0.98, 0.99, 1.01)


def load_bank(path):
    source = path.read_bytes()
    cases = json.loads(source)["cases"]
    ids = [case["id"] for case in cases]
    if len(ids) != len(set(ids)):
        raise ValueError(f"Repeated case ID in {path}")
    for case in cases:
        if {answer["label"] for answer in case["answers"]} != set(LABELS):
            raise ValueError(f"{case['id']} needs answers with all three labels")
        if len({answer["text"].strip() for answer in case["answers"]}) != len(case["answers"]):
            raise ValueError(f"{case['id']} contains repeated answers")
    return cases, sha256(source).hexdigest()


def split_training(cases):
    groups = defaultdict(list)
    for case in cases:
        groups[case["topic"]].append(case)
    rng = random.Random(SEED)
    training, dev = [], []
    for topic, group in sorted(groups.items()):
        if len(group) < 2:
            raise ValueError(f"{topic} needs train and dev cases")
        rng.shuffle(group)
        dev.append(group[0])
        training.extend(group[1:])
    return training, dev


def rows(cases):
    return [(case, answer) for case in cases for answer in case["answers"]]


def init_model(model_dir, device):
    tokenizer = AutoTokenizer.from_pretrained(model_dir, local_files_only=True)
    model = AutoModelForSequenceClassification.from_pretrained(
        model_dir, local_files_only=True, use_safetensors=True,
    ).to(device)
    source_labels = {label.lower(): index for index, label in model.config.id2label.items()}
    label_order = [source_labels[label] for label in NLI]
    return tokenizer, model, label_order


def encode(tokenizer, batch, device):
    premise = [f"题目：{case['question']}\n学生作答：{answer['text']}" for case, answer in batch]
    hypothesis = [case["criterion"] for case, _ in batch]
    return tokenizer(premise, hypothesis, max_length=MAX_TOKENS, truncation=True,
                     padding=True, return_tensors="pt").to(device)


@torch.inference_mode()
def probabilities(model, tokenizer, label_order, data, device):
    model.eval()
    distributions = []
    for i in range(0, len(data), BATCH):
        batch = data[i:i + BATCH]
        logits = model(**encode(tokenizer, batch, device)).logits[:, label_order]
        distributions.extend(torch.softmax(logits, dim=-1).cpu().tolist())
    return distributions


def assessment(scores, data, threshold):
    raw_hits = false_accept = wrong_accept = correct_accept = accepted = correct_count = 0
    for values, (_, answer) in zip(scores, data, strict=True):
        predicted = LABELS[max(range(len(LABELS)), key=values.__getitem__)]
        gold = answer["label"]
        raw_hits += predicted == gold
        correct_count += gold == "correct"
        if predicted != "correct" or values[0] < threshold:
            continue
        accepted += 1
        correct_accept += gold == "correct"
        false_accept += gold != "correct"
        wrong_accept += gold == "wrong"
    return {"answers": len(data), "labels": {label: sum(a["label"] == label for _, a in data) for label in LABELS},
            "raw_hits": raw_hits, "accepted": accepted, "accepted_correct": correct_accept,
            "gold_correct": correct_count, "false_accept": false_accept, "wrong_accept": wrong_accept}


def calibrate(scores, dev):
    for threshold in THRESHOLDS:
        if assessment(scores, dev, threshold)["false_accept"] == 0:
            return threshold
    raise AssertionError("Unreachable, final threshold abstains on all answers")


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def state_for_training(model):
    last_layer = len(model.roberta.encoder.layer) - 1
    prefixes = ("classifier.", f"roberta.encoder.layer.{last_layer}.")
    selected = {}
    for name, parameter in model.named_parameters():
        trainable = name.startswith(prefixes)
        parameter.requires_grad_(trainable)
        if trainable:
            selected[name] = parameter
    return selected


def snapshot(parameters):
    return {name: value.detach().cpu().clone() for name, value in parameters.items()}


def train(args):
    random.seed(SEED)
    torch.manual_seed(SEED)
    cases, train_sha = load_bank(args.train)
    train_groups, dev_groups = split_training(cases)
    training, dev = rows(train_groups), rows(dev_groups)
    tokenizer, model, label_order = init_model(args.model_dir, args.device)
    params = state_for_training(model)
    baseline_weights = snapshot(params)
    base_dev = probabilities(model, tokenizer, label_order, dev, args.device)
    optimizer = torch.optim.AdamW(params.values(), lr=4e-5)
    best_hits, best_weights, best_scores, best_epoch = -1, None, None, 0
    dev_curve = []
    for epoch in range(1, EPOCHS + 1):
        model.train()
        random.shuffle(training)
        losses = []
        for i in range(0, len(training), BATCH):
            batch = training[i:i + BATCH]
            labels = torch.tensor([label_order[LABELS.index(a["label"])] for _, a in batch], device=args.device)
            loss = model(**encode(tokenizer, batch, args.device), labels=labels).loss
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            losses.append(loss.detach().item())
        dev_scores = probabilities(model, tokenizer, label_order, dev, args.device)
        hits = assessment(dev_scores, dev, 0)["raw_hits"]
        dev_curve.append({"epoch": epoch, "loss": round(sum(losses) / len(losses), 5), "dev_hits": hits})
        print(dev_curve[-1], flush=True)
        if hits > best_hits:
            best_hits, best_weights, best_scores, best_epoch = hits, snapshot(params), dev_scores, epoch

    args.output.mkdir(parents=True, exist_ok=True)
    checkpoint = args.output / "candidate.safetensors"
    save_file(best_weights, checkpoint)
    base_threshold, trained_threshold = calibrate(base_dev, dev), calibrate(best_scores, dev)
    run = {"model": MODEL, "revision": REVISION, "training_sha256": train_sha, "seed": SEED,
           "device": args.device, "train_groups": len(train_groups), "train_answers": len(training),
           "dev_groups": len(dev_groups), "dev_answers": len(dev), "epochs": EPOCHS,
           "trainable_parameters": sum(p.numel() for p in params.values()), "chosen_epoch": best_epoch,
           "checkpoint_sha256": sha256(checkpoint.read_bytes()).hexdigest(),
           "weights_changed": any(not torch.equal(weight, baseline_weights[k]) for k, weight in best_weights.items()),
           "dev_curve": dev_curve, "dev_base": assessment(base_dev, dev, base_threshold),
           "dev_candidate": assessment(best_scores, dev, trained_threshold),
           "thresholds": {"base": base_threshold, "candidate": trained_threshold}}
    save_json(args.output / "calibration.json", run)

    # Load the sealed evaluation only after fitting, selecting and calibrating the candidate.
    holdout, holdout_sha = load_bank(args.holdout)
    if set(case["id"] for case in cases) & set(case["id"] for case in holdout):
        raise ValueError("Training and evaluation must use different questions")
    training_topics = {case["topic"] for case in cases}
    for case in holdout:
        expected = "seen-topic" if case["topic"] in training_topics else "unseen-topic"
        if case["coverage"] != expected:
            raise ValueError(f"Incorrect topic coverage for {case['id']}")

    run.update(holdout_sha256=holdout_sha, holdout_groups=len(holdout))
    data = rows(holdout)
    for label, weights in (("base", baseline_weights), ("candidate", best_weights)):
        model.load_state_dict(weights, strict=False)
        scores = probabilities(model, tokenizer, label_order, data, args.device)
        threshold = run["thresholds"][label]
        stats = {"all": assessment(scores, data, threshold)}
        for coverage in ("seen-topic", "unseen-topic"):
            paired = [(s, row) for s, row in zip(scores, data, strict=True) if row[0]["coverage"] == coverage]
            stats[coverage] = assessment([s for s, _ in paired], [row for _, row in paired], threshold)
        run[label] = stats
    run["candidate_auto_accept_gate"] = all(
        value["false_accept"] == 0 and value["accepted_correct"] >= 0.6 * value["gold_correct"]
        for coverage, value in run["candidate"].items() if coverage != "all"
    )
    save_json(args.output / "summary.json", run)
    print(json.dumps(run, ensure_ascii=False, indent=2))


def predict(args):
    tokenizer, model, label_order = init_model(args.model_dir, args.device)
    run = json.loads((args.run / "calibration.json").read_bytes())
    model.load_state_dict(load_file(args.run / "candidate.safetensors"), strict=False)
    data = [({"question": args.question, "criterion": args.criterion}, {"text": args.answer})]
    scores, = probabilities(model, tokenizer, label_order, data, args.device)
    suggested = LABELS[max(range(len(LABELS)), key=scores.__getitem__)]
    print(json.dumps({"suggested": suggested, "scores": dict(zip(LABELS, scores)),
                      "candidate_accept_signal": suggested == "correct" and scores[0] >= run["thresholds"]["candidate"],
                      "requires_review": True}, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--device", default="cpu", choices=("cpu", "mps"))
    modes = parser.add_subparsers(dest="mode", required=True)
    training = modes.add_parser("train")
    for name in ("train", "holdout", "output"):
        training.add_argument("--" + name, type=Path, required=True)
    prediction = modes.add_parser("predict")
    prediction.add_argument("--run", type=Path, required=True)
    for name in ("question", "criterion", "answer"):
        prediction.add_argument("--" + name, required=True)
    args = parser.parse_args()
    torch.set_num_threads(4)
    (train if args.mode == "train" else predict)(args)


if __name__ == "__main__":
    main()
