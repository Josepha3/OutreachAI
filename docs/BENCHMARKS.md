# Benchmarks

All figures come from **synthetic data or small controlled tests**. They describe this code on the stated hardware, not production usage.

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

## Earlier phases

| What | Result | Kind of test |
|---|---|---|
| Six-email draft batch | 80.9 s → 27.4 s (about 66% less) | Small run on the developer's laptop, local model |
| Draft validation success | 50% → 100% | Small controlled set; not a general accuracy figure |
| Sync of 1,000 conversations | about 2 s | Synthetic data with an in-memory Gmail; excludes Google's latency |

External model cost is $0 because the models run locally.
