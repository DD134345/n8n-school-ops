# Hardening notes

What was changed to make the workflows safer, and which "backend keywords" were left out on purpose.
Run the checks after any workflow edit:

```bash
node scripts/check-workflows.mjs     # rules every workflow export must follow
node --test scripts/test/*.test.mjs  # runs the real Code-node code with fake n8n inputs
```

## What changed

| Idea | Where | What it does |
|---|---|---|
| **Bug fix** | D | `WordPress - Create Post` had no HTTP method, and n8n's default is GET. It read the post list instead of creating a post, then marked rows as published with someone else's link. It now sends POST. A checker rule catches this for every HTTP node. |
| **Retries** (workflow orchestration) | all | Sheet reads, Sheet cell writes, the n8n API health calls, the WordPress lookup and G's page checks retry 3 times, 5 s apart, before workflow H is told. Appends, emails, Zalo messages, LLM calls and "create post" are **not** retried, because a retry after a timeout that actually worked would send or post twice. |
| **Idempotency** (no double posts) | D | Each approved row gets a fixed WordPress slug (`thong-bao-05-12-2026-1a2b3c4d`, from tab + date + text). Before posting, D looks for that slug. If the post is already there (it posted, then the Sheet write failed), D reuses the link and does not post again. If the lookup itself fails, D falls back to emailing the poster, as before. |
| **Secret and PII redaction** | H, E | Error text is cleaned before it goes to the System Health tab or the alert email: bot tokens in URLs, `Bearer` tokens, `?key=`/`token=` values, `user:password@`, Google/GitHub/OpenAI keys, JWTs, `"password": ...`, Vietnamese phone numbers and the name part of email addresses. The email text is HTML-escaped. |
| **Formula injection** | F, H, Z, Master, P | Every append to a Sheet uses `RAW`, so text that starts with `=` (for example a stranger's Zalo display name) is stored as text and never runs as a formula in the staff Sheet. |
| **Feature flag / kill switch** | C, D, E, G, P, Master | Config key `PAUSE_WORKFLOWS`: `D` stops publishing, `C, D` stops drafting and publishing, `ALL` stops C, D, E, G and P. No n8n login needed. Master's 6-hourly health email lists anything paused, so a pause is not forgotten. Leave the value empty to run normally. |
| **Audit log** | Z | Approvals and returns made through Zalo now add a row to the `Audit Log` tab (`Zalo: duyệt` / `Zalo: trả lại`), next to D's publish rows. |
| **Composable checks** | `scripts/` | `check-workflows.mjs` is a list of small rules (valid connections, every workflow reports to H, retries, RAW appends, kill switch present, no committed secrets). Add a rule as one function. |

`workflows/en/` got the retries, the RAW appends, the POST fix and H's redaction. The kill switch,
the slug check and the Z audit rows are only in the canonical Vietnamese set.

## Left out on purpose

| Keyword | Why not here |
|---|---|
| effect-ts | Workflows are n8n nodes, not a TypeScript codebase. n8n's error outputs and workflow H already do "handle every failure on purpose". |
| Cloudflare Workers, Durable Objects | Everything runs on one school machine at near-zero cost. Moving to the edge adds cost and new accounts with no gain at this traffic. |
| Gemini + Neon semantic search | Nothing here needs search. |
| Event sourcing | The Sheet plus the Audit Log already give the history staff need. A full event store would hide data from the people who run it. |
| CNSA 2.0 | Government crypto suites are for classified systems. HTTPS and Google/WordPress auth are what matters here. |
| Chaos engineering | One pilot school. Retries plus H alerts cover the failures that happen (Google 5xx, Ollama down, WordPress timeout). |
| Batching queries | Already done: one `batchGet` read and one `batchUpdate` write per run. |
| Local-first | Already the design: the Sheet is the source of truth and work continues by hand if n8n stops. |
| Context layer, control vs data plane | Already the design: the Config tab is the control plane, the workflows are the data plane. |
| Preemptive pluralization | Already done: many campuses, many content tabs, many staff. |
| Schema versioning | The Sheet header is the schema, and the Code nodes already stop with "Tab ... thiếu cột ..." when a column is missing. |
| Anomaly detection | Volume is a few posts a day. Master's failed-run and missing-workflow checks are enough. |
| Authn vs authz | Already separated in Z and I: being on the `Nhân sự` tab is authentication, the `Vai trò` column (Nhập liệu / Duyệt / Quản trị) is authorization. |
| Explicit state machine | Not changed now. A row's state lives in several columns (draft, Duyệt, Đã đăng, URL). See "Next step" below. |

## Next step (needs a Sheet change, so not done yet)

D does not notice when someone edits `Bản website` after it was approved: it publishes the edited,
unreviewed text. The Newton publisher (P) already solves this with an approval hash written by
`scripts/newton/approval-stamp.gs`. Doing the same for the main school needs a new column and an
updated Apps Script in every campus Sheet.
