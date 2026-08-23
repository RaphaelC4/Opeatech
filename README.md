# OpeaTech

Decentralized AI arbitration on GenLayer: anyone can file a dispute against a
respondent, both parties attach evidence on-chain, and an LLM ruling agreed by
validator consensus (`eq_principle.prompt_comparative`) is recorded as the
verdict. Resolved disputes can be appealed by a party within a 48-hour window
enforced on-chain; appeals reopen the case for a fresh consensus round.

**Strictly no mocks:** the frontend reads and writes only the deployed
contract — no demo data, no simulated wallet, no fake AI. An unconfigured or
unreachable chain is a hard, visible state.

## Layout

```
contracts/opeatech.py        GenLayer Intelligent Contract (Python)
tests/                       Contract tests on genlayer-test Direct Mode
frontend/                    React + Vite app (real wallet + genlayer-js)
```

## Status flow

```
open ──(request_resolution)──> under_review ──> resolved
  ▲                             (LLM consensus)   │  │
  └──────(appealed <─ appeal_verdict ≤48h)────────┘  │
       (re-request_resolution)───────────────────────┘
```

Verdicts: `CLAIMANT_WINS`, `RESPONDENT_WINS`, `SPLIT_DECISION`, `DISMISSED`.
Amounts are wei-denominated (u256) but **not escrowed yet** — this release
records the disputed amount only; payouts are the next milestone.

## Quick start

### Contract tests (real GenVM)

Tests run on GenLayer's official runner (genlayer-test Direct Mode): contracts
execute in the real GenVM — storage, calldata encoding, consensus plumbing.
Only the external LLM response is simulated via `mock_llm`; nothing about
GenLayer itself is mocked.

```
pip install -r requirements.txt
python -m pytest tests -v
```

### Frontend

1. Deploy `contracts/opeatech.py` from [GenLayer Studio](https://studio.genlayer.com)
   and copy the address.
2. Configure and run:

```
cd frontend
cp .env.example .env      # set VITE_GENLAYER_CONTRACT_ADDRESS=0x…
npm install
npm run dev               # http://localhost:5173
```

3. Connect a wallet (injected Rabby/MetaMask, or WalletConnect QR with
   `VITE_WC_PROJECT_ID` set), then file disputes / submit evidence / trigger
   AI resolution on Studionet (chainId 61999).

## Contract API

| Method | Type | Notes |
| --- | --- | --- |
| `file_dispute(category, title, description, respondent, amount_wei, ev_desc?, ev_url?)` | write | open a case; respondent ≠ claimant |
| `submit_evidence(dispute_id, description, url?)` | write | parties only, while `open`/`appealed` |
| `request_resolution(dispute_id)` | write | parties only; comparative-consensus LLM ruling |
| `appeal_verdict(dispute_id)` | write | parties only, inside 48h of resolution |
| `get_dispute(id)` | view | full record incl. evidence arrays |
| `get_disputes(offset, limit)` | view | paged summaries (limit capped at 50) |
| `get_total_disputes()` / `view_config()` | view | counts / owner + pause state |
| `pause` / `unpause` / `kill` | write | owner-only safety valves |

## Security notes

- Rulings are produced inside non-deterministic blocks settled by comparative
  consensus; unparseable verdicts revert instead of storing garbage.
- No storage reads inside consensus closures (captured as locals beforehand).
- Records are JSON strings in `TreeMap` — nested structured values are not
  supported by GenVM storage on this pragma.
- Evidence submission and dispute actions are party-gated on-chain.
- The disputed amount is informational until escrow lands (round 2).
