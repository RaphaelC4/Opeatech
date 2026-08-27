# OpeaTech

Decentralized AI arbitration with real stakes on GenLayer. Filing locks a
stake, the respondent matches it or loses by default, validators **fetch the
linked evidence themselves** and reach comparative consensus on a **single
final ruling**, and anyone can settle the escrow immediately — winner sweeps
both stakes, splits/dismissals refund everyone their own.

**Strictly no mocks:** the contract and frontend contain zero mocks. The
frontend reads/writes only the deployed chain; an unconfigured or unreachable
chain is a hard, visible state.

## Economics (v2.5)

```
file_dispute {value: A}          claimant locks the disputed amount A
        │
        ├── respondent joins {value: A} ──► both stakes escrowed
        │        │
        │        └─(request_resolution)──► ONE AI ruling (consensus over
        │                                   LIVE-FETCHED evidence pages)
        │                                            │
        └── no join after evidence window ──► default_judgment
                                                 │
                                                 ▼
                              execute_ruling (permissionless, IMMEDIATE)
```

- **Stakes:** filing locks `A`; the named respondent must lock an identical
  stake to defend the case (exact-value enforced). Never joining loses by
  default judgment — a permanent public record.
- **One verified ruling:** there are no appeals and no re-rolls. Inside the
  consensus block every validator fetches up to 3 evidence URLs per side
  (2,500-char excerpts), so the LLM judges real page content; dead links are
  flagged `(source unreachable)` rather than trusted or fatal.
- **Immediate settlement:** `execute_ruling` is permissionless,
  deterministic, and callable the moment the ruling exists — even while
  paused/killed (it is the only path locked funds can leave through):
  - `CLAIMANT_WINS` → claimant sweeps both stakes
  - `RESPONDENT_WINS` → respondent sweeps both stakes
  - `SPLIT_DECISION` / `DISMISSED` → everyone reclaims their own stake
- Amounts are wei-denominated end to end; the contract never holds balances
  beyond active escrow.

## Layout

```
contracts/opeatech.py            GenLayer Intelligent Contract (Python)
tests/                           Direct Mode suite (real GenVM)
frontend/                        React + Vite app (real wallet + genlayer-js)
frontend/scripts/e2e-live.mjs    ZERO-simulation live acceptance run
```

## Quick start

### 1. Contract tests (real GenVM, external world simulated)

Tests execute in the real GenVM via genlayer-test Direct Mode. The ONLY
simulated parts are the external LLM reply (`mock_llm`) and external web
pages (`mock_web`) — a local VM cannot call real APIs deterministically;
nothing about GenLayer itself is mocked. Marker-based tests prove that
fetched page content genuinely reaches the arbitrator prompt.

```
pip install -r requirements.txt
python -m pytest tests -v      # 21 tests
```

### 2. Live E2E acceptance run (zero simulations)

Deploys nothing; drives your deployed contract with real transactions and
real validator consensus:

```bash
# repo-root .env (gitignored):
GENLAYER_PRIVATE_KEY=0x…              # claimant wallet (funded)
GENLAYER_RESPONDENT_PRIVATE_KEY=0x…   # respondent wallet (funded)
OPEATECH_CONTRACT_ADDRESS=0x…         # deployed v2.5 contract
EVIDENCE_URL=https://…                # public page whose text decides the case

cd frontend && node scripts/e2e-live.mjs
```

Point `EVIDENCE_URL` at a page you control whose content clearly admits
non-payment — the verdict should follow what validators fetch, not what the
dispute text claims.

### 3. Frontend

Deploy `contracts/opeatech.py` from [GenLayer Studio](https://studio.genlayer.com),
then:

```
cd frontend
cp .env.example .env      # set VITE_GENLAYER_CONTRACT_ADDRESS=0x…
npm install
npm run dev               # http://localhost:5173
```

## Contract API

| Method | Type | Notes |
| --- | --- | --- |
| `file_dispute(category, title, description, respondent, amount_wei, ev_desc?, ev_url?)` | write **payable** | locks claimant stake == amount_wei |
| `join_dispute(dispute_id)` | write **payable** | named respondent only; locks matching stake |
| `submit_evidence(dispute_id, description, url?)` | write | parties only, inside the evidence window |
| `request_resolution(dispute_id)` | write | parties only; requires joined respondent; THE one ruling |
| `default_judgment(dispute_id)` | write | permissionless after evidence window, if unjoined |
| `execute_ruling(dispute_id)` | write | permissionless, IMMEDIATE once resolved |
| `get_dispute(id)` / `get_disputes(offset, limit)` | view | full record / paged summaries incl. locked totals |
| `get_total_disputes()` / `view_config()` | view | counts / owner, pause state, windows |
| `pause` / `unpause` / `kill` | write | owner-only; executions survive kill |

## Security notes

- Rulings run inside non-deterministic blocks settled by comparative
  consensus over **fetched content**; unparseable verdicts revert instead of
  storing garbage. One ruling per dispute — no verdict shopping.
- Evidence fetching is bounded per side (3 URLs × 2,500 chars); failures
  degrade to explicit unreachability notes instead of reverting.
- No storage reads inside consensus closures (captured as locals beforehand).
- Exact-value checks on every payable entry point; payout legs recorded
  before transfer emissions (checks-effects-interactions), sent via the
  `_Payee` `emit_transfer` proxy documented against this pragma.
- Execution is permissionless but fully determined by stored state — the
  caller cannot steer it — which is why it safely survives pause/kill.

## Attribution

Built for FLOP and GenLayer — @flop_labs via FLOP airdrop.

Public DID: `did:key:z6MkfFo5cKh5xXkQJF3K68QetHHhzyvqMrGybqDAiwfJYDtE`
