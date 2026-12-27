"""Fine-tunes a real open LLM on your consented EV conversations with LoRA (PyTorch + PEFT).

This is the high-quality path: a 0.5B-parameter instruct model that keeps general knowledge and picks up your style.
It needs a GPU. Free option: Google Colab (Runtime -> T4 GPU), upload trainer/ and trainer/data/, then:

  pip install "transformers>=4.44" "peft>=0.12" "datasets>=2.20" accelerate
  python finetune_lora.py --epochs 2

Then run it in EV through Ollama (free, local):
  1. Convert:  python llama.cpp/convert_hf_to_gguf.py ev-me-merged --outfile ev-me.gguf --outtype q8_0
  2. Create:   ollama create ev-me -f Modelfile      (Modelfile is written next to the output)
  3. In EV settings: enable Ollama and set the model to ev-me.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"
SYSTEM = "You are E.V., a warm, sharp study partner. Answer briefly, then ask one question that checks understanding."


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="Qwen/Qwen2.5-0.5B-Instruct")
    ap.add_argument("--epochs", type=float, default=2)
    ap.add_argument("--max-tokens", type=int, default=1_000_000, help="stop adding examples past this many tokens")
    ap.add_argument("--out", default="ev-me-merged")
    args = ap.parse_args()

    import torch
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, DataCollatorForLanguageModeling, Trainer, TrainingArguments

    tok = AutoTokenizer.from_pretrained(args.base)
    rows, total = [], 0
    for line in (DATA / "train.jsonl").read_text(encoding="utf-8").splitlines():
        msgs = json.loads(line)["messages"]
        if msgs[0]["role"] != "system":
            msgs = [{"role": "system", "content": SYSTEM}] + msgs
        text = tok.apply_chat_template(msgs, tokenize=False)
        n = len(tok(text).input_ids)
        if total + n > args.max_tokens:
            break
        total += n
        rows.append({"text": text})
    print(f"{len(rows)} conversations, {total:,} tokens")
    ds = Dataset.from_list(rows).map(lambda b: tok(b["text"], truncation=True, max_length=1024), batched=True, remove_columns=["text"])

    model = AutoModelForCausalLM.from_pretrained(args.base, torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32)
    model = get_peft_model(model, LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "up_proj", "down_proj", "gate_proj"], task_type="CAUSAL_LM"))
    model.print_trainable_parameters()
    Trainer(
        model=model,
        args=TrainingArguments(output_dir="lora-out", num_train_epochs=args.epochs, per_device_train_batch_size=4, gradient_accumulation_steps=4,
                               learning_rate=2e-4, lr_scheduler_type="cosine", warmup_ratio=0.05, logging_steps=10, save_strategy="no",
                               fp16=torch.cuda.is_available(), report_to=[]),
        train_dataset=ds,
        data_collator=DataCollatorForLanguageModeling(tok, mlm=False),
    ).train()
    merged = model.merge_and_unload()
    merged.save_pretrained(args.out)
    tok.save_pretrained(args.out)
    Path("Modelfile").write_text(f'FROM ./ev-me.gguf\nSYSTEM """{SYSTEM}"""\nPARAMETER temperature 0.6\nPARAMETER num_ctx 4096\n')
    print(f"Saved {args.out} and Modelfile. Convert to GGUF and run `ollama create ev-me -f Modelfile`.")


if __name__ == "__main__":
    main()
