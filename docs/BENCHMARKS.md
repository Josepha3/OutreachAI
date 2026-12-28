# Benchmarks

None of these figures is from production use. They fall into three kinds:

| Kind | Meaning | Figures |
|---|---|---|
| Reproducible, synthetic | A script in this repository generates the data and measures it. Your numbers will differ with hardware | Dashboard analytics, sync, ranking |
| Developer-reported | Measured by the developer on their own laptop. The raw output was not saved in this repository | Drafting batch time, draft validation success |
| Not measured | No figure is claimed | Writing quality, ranking with a real model, real Gmail speed |

## Dashboard analytics (Phase 9)

`npm run analytics:bench` (add `-- --explain` for the query plan). It generates one user in the test database with N conversations: one first email each, 40% with a follow-up, 25% with a reply or bounce. Each cell is 30 timed calls after 2 warm-ups. "Query" is the SQL through `getAnalytics`; "API" is a full HTTP request on localhost, including session lookup and JSON.

Hardware: cloud sandbox, 2 vCPU Intel Xeon 2.60 GHz, 8 GB RAM, Linux, PostgreSQL 16.16, Node 26.15.1, default PostgreSQL settings. Not the developer's laptop.

### Before: default settings

| Conversations | Emails | Range | Query median ms | Query p95 ms | API median ms | API p95 ms |
|---|---|---|---|---|---|---|
| 1,000 | 1,400 | Last 90 days | 10.5 | 11.6 | 16.0 | 18.2 |
| 1,000 | 1,400 | All time | 13.2 | 13.8 | 17.7 | 19.4 |
| 10,000 | 14,000 | Last 90 days | 223.5 | 230.6 | 224.0 | 237.9 |
| 10,000 | 14,000 | All time | 259.1 | 264.8 | 248.9 | 268.1 |
| 100,000 | 140,000 | Last 90 days | 2995.3 | 3227.8 | 3031.0 | 3176.0 |
| 100,000 | 140,000 | All time | 3463.9 | 3527.4 | 3296.4 | 3384.6 |

### Bottleneck

`EXPLAIN (ANALYZE, BUFFERS)` at 100,000 reported 3.58 s, of which **2.15 s was JIT compilation**: the planner overestimates the cost of the CTE query and so compiles it. The fix is `SET LOCAL jit = off` for this one statement.

No index was added. The query reads all of one user's rows by design, the plan showed no repeated per-row scan, and an index would not reduce that work.

### After: JIT off for this query

| Conversations | Emails | Range | Query median ms | Query p95 ms | API median ms | API p95 ms |
|---|---|---|---|---|---|---|
| 1,000 | 1,400 | Last 90 days | 10.1 | 10.6 | 14.1 | 17.3 |
| 1,000 | 1,400 | All time | 12.6 | 13.5 | 15.7 | 16.9 |
| 10,000 | 14,000 | Last 90 days | 70.7 | 72.5 | 74.9 | 76.4 |
| 10,000 | 14,000 | All time | 98.7 | 100.1 | 102.7 | 104.3 |
| 100,000 | 140,000 | Last 90 days | 941.7 | 956.0 | 955.0 | 1167.8 |
| 100,000 | 140,000 | All time | 1304.1 | 1328.9 | 1324.2 | 1345.2 |

Median query time fell by about 62–69% at 10,000 and 100,000.

### Limitations

- One user, one machine, warm cache, no concurrent load.
- Time grows roughly linearly with a user's history. A single user with 100,000 conversations is far beyond what personal Gmail sending limits allow; if it mattered, the next step would be precomputed daily summaries.
- Sorting spills to disk at 100,000 with the default `work_mem`.

## Reply sync (synthetic, Phase 8)

About 2 s (2,074 ms) for the first sync of 1,000 conversations. `npm run sync:bench` against an in-memory fake Gmail, one run per size, Node 26.15.1, Linux, 2 vCPU Xeon 2.60 GHz, 8 GB, PostgreSQL 16, no added network latency. Full table: [PHASE8.md](PHASE8.md), section 7.

**Limitations:** measures only this app's database and parsing work. Real Gmail will be far slower.

## Local drafting (developer-reported)

| What | Before | After |
|---|---|---|
| Time for a batch of six emails | 80.9 s | 27.4 s (about 66% less) |
| Drafts passing the app's validation | 50% | 100% |

**Methodology:** run by the developer on their laptop (32 GB RAM, Intel Arc 140V; GPU use during these runs was not recorded) with a local model through Ollama, on a small controlled set. `npm run draft:bench` is the tool for this kind of measurement: it drafts for fictional recipients and prints the batch time and how many drafts passed.

**Limitations:**
- The raw output, the number of repeat runs, warm-up conditions and the exact "before" version were not recorded here, so these results cannot be checked or reproduced exactly.
- Six emails is a very small sample. Timings depend heavily on the model, hardware and whether the model was already loaded.
- "Passing validation" means the pattern checks accepted the draft. It does not measure writing quality or factual accuracy, and 100% on a small set is not a general success rate.

External model cost is $0 because the models run locally.
