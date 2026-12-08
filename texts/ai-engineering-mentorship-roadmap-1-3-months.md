# Technical roadmap: AI Engineering (1–3 months)

**Audience:** mentee with basic Python (or strong JS/TS willing to work in Python for ML/RAG) and Git.  
**Goal:** ship one **production-shaped** AI feature end-to-end: ingest → retrieve → generate → tools/intents → evals → deploy smoke.  
**Out of scope for this plan:** resume, personal brand, job search.  
**Method:** Lead by Example — every week ends with runnable code + a written “what broke / how we measured it,” reviewed on a live call against contracts and failure modes, not slides.

**Duration options**

| Track | Calendar | Weekly load | Who it fits |
|-------|----------|-------------|-------------|
| **A — intensive** | **8 weeks (~2 months)** | 15–20 h/week | Strong backend / already shipped APIs |
| **B — standard** | **12 weeks (~3 months)** | 10–12 h/week | Solid fundamentals, less AI exposure |
| **C — compressed** | **4–5 weeks (~1 month)** | 25+ h/week | Only if already mid-level engineer; skips deep encoder training |

Default for most students: **Track A (8 weeks)**. Track B stretches the same milestones. Track C merges W1–W2 and W5–W6.

---

## Principles (how we teach)

1. **Build the pipeline by hand before frameworks.** Router → retrieve → generate / tool intents without LangChain-first. Frameworks are optional later as packaging, not as the mental model.
2. **Contracts over vibes.** JSON schemas for plans/actions; typed request/response; explicit degrade paths when RAG/sidecar/LLM is down.
3. **Eval early.** Golden prompts from week 2; regression script before “looks good in chat.”
4. **Product AI ≠ chat demo.** Screen/context awareness, safe `actions[]` (UI intents), no silent wallet/money execution.
5. **Verify like prod.** Smoke scripts, status endpoints, latency/cost notes, honest fallbacks.

---

## Outcome after the program

One repo (student-owned) that includes:

- Document / FAQ corpus + hybrid retrieval (keyword + embeddings)
- Compact plan/router step (intent + retrieve hints + optional tool intents) — local or small model / rules + embeddings
- Cloud LLM answer path with structured output where needed
- Small HTTP service (FastAPI or equivalent) + simple UI (Gradio / minimal web)
- Golden-prompt eval runner + short design note (architecture + failure modes)
- Deployed smoke (Railway / Fly / HF Space / Vercel — any one public URL)

This maps to the same skill stack used in Hyperlinks Space: TinyModel-style routing/RAG, Universal Brain–style chat surface, transmitter-style auto vs pinned model, product `actions[]`.

---

## Week-by-week plan (Track A — 8 weeks)

### Week 1 — LLM API literacy & structured I/O

**Topics**

- Tokens, context window, temperature, cost
- Chat Completions / Responses API; streaming
- System vs user vs tool messages
- Structured JSON: schema, validation (Pydantic / Zod), repair loops
- Failure modes: timeouts, empty content, schema drift

**Practice**

- CLI or tiny FastAPI: `POST /ask` → streamed answer
- Second endpoint: `POST /extract` → validated JSON (e.g. `{ intent, entities, confidence }`)
- Log tokens + latency per call

**Check (mentor)**

- Live demo of both endpoints
- Student explains one failure they forced (bad JSON, timeout) and the recovery path
- Code review: no secrets in repo; env-based keys

---

### Week 2 — Embeddings, chunking, first RAG

**Topics**

- Embeddings as an index (bi-encoder intuition without deep theory)
- Chunking: size, overlap, structure-aware splits, metadata (source, section)
- Vector store options: local FAISS / Chroma / pgvector — pick one and stick
- Answer with **citations**; never treat the LLM as the database

**Practice**

- Ingest 15–50 real docs (product FAQ / README / own notes — not toy lorem)
- `retrieve(query, k)` + generate-with-context
- Build **20 golden Q→expected source/id** pairs

**Check**

- Blind run: mentor picks 5 goldens; student shows retrieved chunks + answer + citation
- Metric: hit@k on goldens (script, not eyeballing)
- Write-up: when RAG should *not* answer (out of corpus)

---

### Week 3 — Hybrid retrieval & route-then-retrieve

**Topics**

- Keyword / BM25 + dense; score fusion (simple weighted or RRF)
- Query routing: FAQ vs chitchat vs “need tools” vs refuse
- Scoped memory (session / user) vs corpus RAG — separate stores
- Latency budgets: retrieve vs generate

**Practice**

- Hybrid retriever over the same corpus
- Router (rules + embeddings or small classifier) that chooses: `retrieve | direct | tool | refuse`
- Compare keyword-only vs dense-only vs hybrid on the golden set

**Check**

- Table: recall@k / latency for three modes
- Mentor adversarial queries: empty corpus, typos, prompt injection-ish “ignore docs”
- Pass bar: hybrid ≥ keyword and ≥ dense on the student’s goldens *or* clear documented tradeoff

---

### Week 4 — Tool / intent layer (agents without framework lock-in)

**Topics**

- Tool calling vs **intent plans** for UI (`actions[]`: navigate, explain_screen, show_token_info)
- Schema, allowlists, human-in-the-loop for dangerous ops
- Plan → execute → observe loop with step budget and stop conditions
- Why product agents must not auto-execute wallet/transfer

**Practice**

- Define 4–6 tools/intents with JSON schema
- Implement executor that validates args and returns structured errors the model can recover from
- Capstone slice: “user asks in natural language → plan JSON → safe UI actions + text answer”

**Check**

- Contract review: invalid tool args never execute
- Demo: at least 3 intents work end-to-end; 1 dangerous intent is refused / requires confirm
- Trace: student can walk a single request through plan → retrieve → generate → actions

---

### Week 5 — Orchestration: hybrid composer (small planner + cloud generator)

**Topics**

- Split responsibilities: local/cheap planner (intent, RAG hints, actions) vs cloud LLM for language
- Multi-model routing (auto / fixed model / local-only)
- Prompt assembly: what to prepend from RAG; what never to send
- Degrade ladder: RAG-only → local brain → cloud → honest error

**Practice**

- Implement Auto ladder with feature flags
- Optional: thin client to a Gradio/HF Space or local sidecar `POST /v1/plan`
- Cost sketch: tokens/request for Auto vs pinned large model on 10 prompts

**Check**

- Same 10 prompts under Auto vs pinned model: quality notes + cost/latency
- Kill sidecar / kill cloud key: system still answers or fails *explicitly*
- Architecture diagram (1 page) reviewed live

---

### Week 6 — Eval, regression, observability

**Topics**

- Separate **retrieval** metrics from **answer** quality
- Golden runner (CI-friendly CLI): `--verify` exit code
- Lightweight LLM-as-judge optional; faithfulness / citation check mandatory for RAG answers
- Structured logs: route, retrieve ids, model id, latency, cost estimate

**Practice**

- Expand goldens to 40–50
- `eval_runner.py` (or TS) producing a report file
- Fix top 3 failure classes found by eval (chunking, routing, prompt)

**Check**

- Mentor runs the student’s `--verify` on a clean clone
- Pass bar: agreed threshold (e.g. ≥80% retrieval hit@5 and ≥70% citation-ok on RAG subset) *or* documented baseline + improvement delta from week 2
- No flaky sleeps; deterministic seeds where applicable

---

### Week 7 — Serving, packaging, production smokes

**Topics**

- FastAPI (or Next/Vercel route) as AI sidecar/API
- ONNX / small encoder serving *optional* deep-dive (overview + one smoke if student has GPU/time)
- Env contracts, health/status endpoints, CORS, rate limits basics
- Docker or platform deploy; smoke script against public URL

**Practice**

- Deploy the service + one UI surface
- `GET /health` / `GET /ai/status` style checks
- README: local run, env vars, smoke commands (fork → run path)

**Check**

- Mentor hits public URL with 3 smoke prompts
- Student reproduces a prod-like symptom from logs (timeout, empty retrieve, schema fail)
- README alone is enough for a new contributor to run locally (mentor tries without help for 15 min)

---

### Week 8 — Capstone integration & hardening

**Topics**

- End-to-end product vertical: corpus + hybrid RAG + router + tools + Auto ladder + evals + deploy
- Security basics for AI apps: prompt injection, data exfiltration via tools, secret handling
- When *not* to use an agent; when fine-tuning / custom encoder is worth it (overview only)

**Practice — capstone (definition of done)**

1. Public demo URL + private repo (or public with secrets stripped)
2. Eval report from latest commit
3. 1–2 page design note: control plane, data flow, degrade paths
4. Live walkthrough (45–60 min): architecture → happy path → one injected failure → eval numbers

**Check (final)**

- Rubric below ≥ “Ready”
- Optional stretch: Tiny encoder fine-tune *or* ONNX export smoke — not required for pass

---

## Track B / C adjustments

- **Track B (12 weeks):** insert buffer weeks after W3, W5, W7 for remediation; same gates.
- **Track C (4–5 weeks):** W1+W2 merged; W3+W4 merged; W5+W6 merged; W7+W8 merged. Capstone scope reduced (no multi-model ladder; single cloud path + hybrid RAG + tools + eval + deploy).

---

## How verification works (mentor process)

| Cadence | Format | Focus |
|---------|--------|--------|
| **Weekly sync** | 60–90 min live | Demo first, then code/contracts, then unblock next week |
| **Async** | PR-style review or shared branch | Diff + eval report; comments on interfaces |
| **Gate** | Binary pass/fail on week DoD | No “almost” — either smoke/eval green or explicit remediation plan |
| **Symptom drills** | Mentor breaks env (revoke key, empty index, bad schema) | Student diagnoses from logs/traces |

**Anti-patterns we reject**

- Notebook-only demos with no API contract
- LangChain/LlamaIndex as a black box with no own retrieve/router
- “Chat looks fine” without golden regression
- Tools that execute irreversible side effects without confirmation

---

## Final rubric (Ready / Needs work)

| Criterion | Ready |
|-----------|--------|
| **Retrieval** | Hybrid retrieve; goldens with hit@k script |
| **Generation** | Cited RAG answers; clear refuse/out-of-scope |
| **Control plane** | Validated plan/intents; safe action allowlist |
| **Orchestration** | At least one degrade path tested |
| **Evals** | CLI `--verify` (or CI) on clean checkout |
| **Ship** | Deployed smoke + README reproduce path |
| **Ownership** | Student can explain every hop without reading slides |

---

## Mapping to real Hyperlinks / TinyModel practice (mentor context)

Used as examples and optional open-source reading — not as homework dependency:

| Student milestone | Production analogue |
|-------------------|---------------------|
| Hybrid FAQ RAG + goldens | TinyModel corpus + `ub_eval_runner` |
| `POST /v1/plan`-style sidecar | TinyModel / Universal Brain plan + retrieve |
| Auto / local / pinned model | AI Transmitter ladder |
| Safe `actions[]` | HSP UI intents (navigate, explain screen, token info) |
| Status + smoke | Integration verify gates, Railway/HF Space deploys |

Students may study public repos/docs; mentorship still grades **their** fork and evals.

---

## Prerequisites & tooling (day 0 checklist)

- Python 3.11+ (or Node 20+ if primary stack is TS — RAG core still recommended in Python)
- Git, VS Code/Cursor, Hugging Face account (optional Space)
- OpenAI-compatible API key (or Gateway)
- Comfortable with HTTP JSON APIs

**Day 0 task (2–3 h):** clone template or empty repo; hello `POST /ask`; push; share URL/logs. Confirms environment before Week 1 content.

---

## What this roadmap deliberately skips (or parks as post-program)

- Full transformer math / from-scratch training theory
- Large-scale distributed training
- Heavy MLOps (full K8s, feature stores)
- Resume / interview / “legend” / job search (per program scope)

Optional **module X** after hire-ready technical bar: compact encoder fine-tune + ONNX smoke — only for students who cleared Weeks 1–8 early.
)
