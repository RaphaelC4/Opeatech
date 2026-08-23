# OpeaTech

Decentralized AI arbitration with real stakes on GenLayer: anyone can file a
dispute against a respondent by locking a stake, both parties attach evidence
on-chain, and an LLM ruling agreed by validator consensus
(`eq_principle.prompt_comparative`) decides how the escrowed funds are paid
out. Rulings become final after a 48-hour window; appeals cost real money.

**Strictly no mocks:** the frontend reads and writes only the deployed
contract — no demo data, no simulated wallet, no fake AI. An unconfigured or
unreachable chain is a hard, visible state.

## Economics (v2)

```
file_dispute {value: A}          claimant locks the disputed amount A
        │
        ├── respondent joins {value: A} ──► both stakes escrowed
        │        │
        │        └─(request_resolution)──► AI ruling (consensus) ──► resolved
        │                                                        │
        └── no join after evidence window ──► default_judgment   │ 48h window
                                                 (permissionless)│ (appeals possible)
                                                                 ▼
                                                   execute_ruling (permissionless)
```

- **Stakes:** filing locks `A`; the named respondent must lock an identical
  stake to defend the case. Never joining loses by default judgment — a
  permanent public record.
- **Rulings:** validators agree on one of `CLAIMANT_WINS`, `RESPONDENT_WINS`,
  `SPLIT_DECISION`, `DISMISSED`. Nothing moves at ruling time.
- **Appeals:** reopening costs exactly `A` per round (accumulated per side).
  One challenger per round; each appeal restarts the evidence window.
- **Execution** is permissionless and deterministic, and runs even while
  paused/killed (it's the only path locked funds can leave through):
  - `CLAIMANT_WINS` → claimant sweeps both stakes **+ all appeal deposits**
  - `RESPONDENT_WINS` → respondent sweeps everything
  - `SPLIT_DECISION` / `DISMISSED` → everyone reclaims their own deposits
- Amounts are wei-denominated end to end; the contract never holds balances
  beyond active escrow (payout legs settle fully at execution).

## Status flow

```
open ──(request_resolution)──> under_review ──> resolved ──(execute_ruling)── settled
  ▲                             (LLM consensus)    │    ▲
  └──────────(appealed <── appeal_verdict {value: A}, ≤48h)┘
       (re-request_resolution reopens the AI round)
```

## Layout

```
contracts/opeatech.py        GenLayer Intelligent Contract (Python)
tests/                       Contract tests on genlayer-test Direct Mode
frontend/                    React + Vite app (real wallet + genlayer-js)
```

## Quick start

### Contract tests (real GenVM)

Tests run on GenLayer's official runner (genlayer-test Direct Mode): contracts
execute in the real GenVM — storage, calldata encoding, consensus plumbing.
Only the external LLM response is simulated via `mock_llm`; nothing about
GenLayer itself is mocked. Outbound value transfers (PostMessage) are not
simulated in Direct Mode either, so payout assertions use the recorded payout
legs — the same precedent as Travity.

```
pip install -r requirements.txt
python -m pytest tests -v      # 22 tests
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
   `VITE_WC_PROJECT_ID` set), then file disputes / join as respondent /
   trigger AI resolution / execute rulings on Studionet (chainId 61999).

## Contract API

| Method | Type | Notes |
| --- | --- | --- |
| `file_dispute(category, title, description, respondent, amount_wei, ev_desc?, ev_url?)` | write **payable** | locks claimant stake == amount_wei |
| `join_dispute(dispute_id)` | write **payable** | named respondent only; locks matching stake |
| `submit_evidence(dispute_id, description, url?)` | write | parties only, inside the round's evidence window |
| `request_resolution(dispute_id)` | write | parties only; requires joined respondent; consensus ruling |
| `appeal_verdict(dispute_id)` | write **payable** | party only, ≤48h, costs amount_wei |
| `default_judgment(dispute_id)` | write | permissionless after evidence window, if unjoined |
| `execute_ruling(dispute_id)` | write | permissionless after appeal window; pays out |
| `get_dispute(id)` / `get_disputes(offset, limit)` | view | full record / paged summaries incl. locked totals |
| `get_total_disputes()` / `view_config()` | view | counts / owner, pause state, windows |
| `pause` / `unpause` / `kill` | write | owner-only; executions survive kill |

## Security notes

- Rulings are produced inside non-deterministic blocks settled by comparative
  consensus; unparseable verdicts revert instead of storing garbage.
- No storage reads inside consensus closures (captured as locals beforehand).
- Exact-value checks on every payable entry point (`gl.message.value`); the
  contract holds nothing beyond active escrow.
- Payout legs are recorded before transfer emissions
  (checks-effects-interactions); transfers go out via the `_Payee`
  `emit_transfer` proxy documented against this pragma.
- Execution is permissionless but fully determined by stored state — the
  caller cannot steer it, which is why it safely survives pause/kill.
- Evidence submission, resolution, and appeals are party-gated on-chain;
  defaults require the evidence window to have actually passed.
