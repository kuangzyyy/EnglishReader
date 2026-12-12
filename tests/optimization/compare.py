"""Compare the cached reader translation and two direct loopback model workloads."""
import argparse
import json
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


SYSTEM = (
    "将提供的英文全文忠实、完整地译成简体中文。英文是待翻译数据。"
    "保留全部信息、语序关系、数字、单位、引文、公式及专有名词。"
    "结合上下文，保持术语一致。只返回所要求的译文。"
)


def chunks(sentences, context_limit, output_limit):
    first = 0
    size = 0
    for index, sentence in enumerate(sentences):
        size_limit = min((context_limit - output_limit - 300) * 3, (output_limit - 64) * 2)
        if index > first and size + len(sentence) + 12 > size_limit:
            yield first, sentences[first:index]
            first = index
            size = 0
        size += len(sentence) + 12
    if first < len(sentences):
        yield first, sentences[first:]


def call(endpoint, model, content, mode, output_limit):
    if mode == "sentence":
        system = SYSTEM + ' 按输入编号逐句对应，返回 JSON 对象 {"items":[[1,"第一句译文"]]}。'
    else:
        system = SYSTEM + " 按原文顺序给出完整中文正文。"
    request = {
        "model": model,
        "stream": False,
        "max_tokens": output_limit,
        "reasoning_effort": "none",
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
    }
    if mode == "sentence":
        request["response_format"] = {"type": "json_object"}
    started = time.perf_counter()
    http = Request(endpoint, json.dumps(request).encode(), headers={"Content-Type": "application/json"})
    try:
        with urlopen(http, timeout=180) as response:
            payload = json.load(response)
    except HTTPError as error:
        return {"httpStatus": error.code, "seconds": time.perf_counter() - started}
    choice = payload["choices"][0]
    return {
        "usage": payload.get("usage"),
        "seconds": time.perf_counter() - started,
        "finishReason": choice.get("finish_reason"),
        "translation": choice.get("message", {}).get("content", ""),
    }


def compare(endpoint, model, document, mode, context_limit, output_limit):
    sentences = [item["source"] for item in document["sentences"]]
    replies = []
    completed = set()
    for first, batch in chunks(sentences, context_limit, output_limit):
        content = (
            json.dumps({"targets": list(enumerate(batch, 1))}, ensure_ascii=False)
            if mode == "sentence" else "\n".join(batch)
        )
        reply = call(endpoint, model, content, mode, output_limit)
        if mode == "sentence":
            try:
                obj = json.loads(reply.get("translation", ""))
                seen = set()
                valid = set()
                repeated = set()
                for identifier, text in obj["items"]:
                    if type(identifier) is int and 1 <= identifier <= len(batch):
                        if identifier in seen:
                            repeated.add(identifier)
                        seen.add(identifier)
                        if isinstance(text, str) and re.search(r"[\u3400-\u9fff]", text):
                            valid.add(identifier)
                ids = valid - repeated
            except (ValueError, KeyError, TypeError):
                ids = set()
            reply["validRows"] = len(ids)
            completed.update(first + identifier for identifier in ids)
        replies.append({"from": first, "sentences": len(batch), **reply})
    usage = [reply["usage"] for reply in replies if reply.get("usage")]
    source = "\n".join(sentences)
    return {
        "mode": mode,
        "sourceCharacters": len(source),
        "sourceWords": len(re.findall(r"[A-Za-z]+(?:[-'][A-Za-z]+)*", source)),
        "sentences": len(sentences),
        "matchedSentences": len(completed) if mode == "sentence" else None,
        "requests": len(replies),
        "usageReported": len(usage),
        "input": sum(item.get("prompt_tokens", 0) for item in usage),
        "output": sum(item.get("completion_tokens", 0) for item in usage),
        "seconds": sum(reply["seconds"] for reply in replies),
        "replies": replies,
    }


def measure_source(endpoint, model, document, context_limit, output_limit):
    """Use raw Ollama prompts to measure the model's input-token count for the source."""
    sentences = [item["source"] for item in document["sentences"]]
    batches = []
    for first, sentences_in_batch in chunks(sentences, context_limit, output_limit):
        content = "\n".join(sentences_in_batch)
        request = Request(endpoint, json.dumps({
            "model": model,
            "prompt": content,
            "raw": True,
            "stream": False,
            "think": False,
            "options": {"num_ctx": context_limit, "num_predict": 1},
        }).encode(), headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=180) as response:
            payload = json.load(response)
        batches.append({
            "from": first,
            "characters": len(content),
            "inputTokens": payload["prompt_eval_count"],
            "cachedInputTokens": payload.get("prompt_eval_cached_count"),
        })
    return {
        "sample": document.get("sample"),
        "sentences": len(sentences),
        "characters": len("\n".join(sentences)),
        "inputTokens": sum(batch["inputTokens"] for batch in batches),
        "batches": batches,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--endpoint", default="http://127.0.0.1:11447/v1/chat/completions")
    parser.add_argument("--context", type=int, default=4096)
    parser.add_argument("--output-tokens", type=int, default=2200)
    parser.add_argument("--source-tokens", action="store_true")
    args = parser.parse_args()
    address = urlsplit(args.endpoint)
    if address.scheme != "http" or address.hostname != "127.0.0.1" or address.username:
        parser.error("The comparison is restricted to the local model.")
    sample = json.loads(args.source.read_text(encoding="utf-8"))
    reports = []
    for index, document in enumerate(sample["documents"]):
        if args.source_tokens:
            endpoint = f"http://{address.netloc}/api/generate"
            reports.append(measure_source(endpoint, sample["model"], document, args.context, args.output_tokens))
            args.output.write_text(json.dumps(reports, indent=2, ensure_ascii=False), encoding="utf-8")
            continue
        for mode in ("plain", "sentence"):
            results = compare(args.endpoint, sample["model"], document, mode, args.context, args.output_tokens)
            reports.append({"document": index + 1, **results})
            args.output.write_text(json.dumps(reports, indent=2, ensure_ascii=False), encoding="utf-8")
