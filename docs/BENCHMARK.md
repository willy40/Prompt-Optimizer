# Benchmark: Impact of Prompt Optimization on Token Usage and Agent Behavior

A comparison of Claude Agent SDK execution across three configurations for the exact same user query:
1. **Without optimization** — raw Polish prompt sent directly to Claude.
2. **With Cloud Optimizer (`gemini-3.5-flash-lite`, Free tier)** — translated into concise technical English, preserving question intent (`How to...`), enforcing concise output, and adding a targeted code-graph symbol lookup hint.
3. **With Local Optimizer (`gemma3:4b` via Ollama, RTX 2060 6 GB)** — 100% offline/local pre-processing running entirely on GPU (`100% GPU`) with zero external API calls.

---

## 1. Prompt Comparison

* **Original (PL):**
  > `jak sprawdzic czy sortowanie faktycznie ma sens i działa w cache_index.c`
* **Optimized — Cloud (`gemini-3.5-flash-lite`):**
  > `How to verify if sorting logic in cache_index.c is effective and working correctly. Be concise, use bullet points only, and skip intro or outro. Prefer code graph or symbol lookup MCP tools over grep.`
* **Optimized — Local (`gemma3:4b` on RTX 2060):**
  > Preserves question intent (`How to...` / `Estimate...`), file paths, and concise bullet-point constraints completely offline (`100% GPU`, <1s latency), while smaller `4.5B` models (`Bielik-4.5B`, `Qwen2.5-7B`, `Phi-4-mini`) showed higher variance on multi-clause prompts or offloaded ~19–22% of layers to CPU.

---

## 2. Cost & Token Usage (Claude Execution)

| Metric                    | Cloud Optimizer (`flash-lite`) | Without Optimizer (Raw PL) | Difference             |
| :------------------------ | :---------------------------: | :------------------------: | :--------------------- |
| **Optimizer Cost**        | **$0.00** (Free tier)         | —                          | —                      |
| **Claude Turn Cost**      | **$0.0892**                   | **$0.3659**                | **4.1× more expensive** |
| **Input Tokens**          | 6                             | 16                         | 2.7× more              |
| **Output Tokens**         | 2,000                         | 4,191                      | **2.1× more**          |
| **Cache Read Tokens**     | 157,814                       | 398,440                    | 2.5× more              |
| **Cache Creation Tokens** | 13,351                        | 70,997                     | **5.3× more**          |
| **Subagents & Other**     | 0                             | 1,313                      | —                      |

---

## 3. Tool Calls Breakdown

### With Optimizer: **1 tool call**
* `code_graph_explore` (MCP) × 1

### Without Optimizer: **10+ tool calls**
* `code_graph_explore` (MCP) × 3
* `Read` × 2 (`src/cache_index.c`, `scripts/benchmark.sh`)
* `Bash` × 5+ (`grep`, `ls`, `git log`, copying the repository via `tar` to `/tmp`, compiling and running tests via `make -C tests` and `./scripts/benchmark.sh`)

---

## 4. Local vs. Cloud Optimizer Comparison (RTX 2060 6 GB VRAM)

| Engine / Model                  | Execution     | GPU/CPU Split | Speed   | Polish/Slang & Intent Accuracy |
| :------------------------------ | :------------ | :-----------: | :-----: | :----------------------------- |
| **`gemini-3.5-flash-lite`**     | Cloud (Free)  | —             | < 1s    | Highest (best multi-clause split & MCP hints) |
| **`gemma3:4b` (Ollama)**        | Local (6 GB)  | **100% GPU**  | < 1s    | High (best local balance, zero cloud traffic) |
| **`Bielik-4.5B-v3.0` (`Q5/Q8`)**| Local (6 GB)  | 100% / 81% GPU| ~1–2s   | Great Polish idioms, drifts on complex multi-clause prompts |
| **`qwen2.5:7b` (`num_ctx 2048`)**| Local (6 GB) | 84% GPU       | ~2s     | Literal idiom translation, slower due to CPU offload |
| **`phi4-mini` (3.8B)**          | Local (6 GB)  | 100% GPU      | < 1s    | Poor Polish comprehension      |

---

## 5. Key Takeaways & Behavioral Differences

* **Intent Preservation (Question vs. Command):** The raw Polish prompt was interpreted as an imperative instruction to perform a full verification. The agent copied the repository to `/tmp`, temporarily modified source code (mutation test), compiled the project, and ran benchmarks. The optimized prompt (`How to verify...`) preserved the question intent and returned an actionable verification checklist without touching any files.
* **Tool Selection:** Appending `Prefer code graph or symbol lookup MCP tools over grep` allowed the agent to locate functions and test invariants in a single `code_graph_explore` call instead of scanning files with `grep` and `Read`.
* **Cloud vs. Local Flexibility:** `gemini-3.5-flash-lite` provides the highest accuracy at $0.00 on the free tier, while `gemma3:4b` on Ollama runs 100% on a 6 GB GPU for fully offline/confidential repositories.
* **Methodological Note on Savings:** While the observed turn cost dropped by **75.6%** (`$0.0892` vs. `$0.3659`), most of that difference comes from **preventing unintended execution** (live compilation and 8 benchmark runs in `/tmp`) rather than pure text compression alone. On tasks with identical execution scope, realistic token/cost savings from translation and concise formatting are typically **15–30%**.
