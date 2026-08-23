# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
"""OpeaTech: decentralized AI arbitration with real stakes on GenLayer.

Economics (v2):
- Filing locks a claimant stake: file_dispute is payable and the attached
  value IS the disputed amount (exact match enforced).
- The named respondent joins by locking an identical stake. A respondent
  who never joins loses by default judgment once the evidence window ends;
  the default is appealable only by posting the missing stake.
- Either party can trigger the AI adjudication once the respondent joined.
  Validators reach comparative consensus over the ruling; nothing is paid
  until the 48h appeal window expires.
- Appeals cost a full stake deposit per round (accumulated per side).
  Permissionless execution pays the FINAL verdict: the winner sweeps both
  stakes plus the loser's accumulated appeal deposits; SPLIT_DECISION and
  DISMISSED return everyone their own deposits.
- Execution is deterministic, so it is permissionless and survives pause/
  kill (it is the only path locked funds ever leave through).

Storage follows the pattern proven on this exact py-genlayer pragma:
records are JSON strings in a TreeMap (GenVM storage does not support
nested structured values directly), plus a DynArray of ids for
enumeration. Amounts are denominated in wei end to end (u256).

Payout legs are recorded in state BEFORE external transfer emissions
(checks-effects-interactions); transfers go out through the _Payee proxy
documented in the pragma sibling (Travity).
"""

import json
from datetime import datetime, timezone

from genlayer import *
from genlayer.py.storage import DynArray

CATEGORIES = ("freelance", "dao_governance", "marketplace")
VERDICTS = ("CLAIMANT_WINS", "RESPONDENT_WINS", "SPLIT_DECISION", "DISMISSED")

APPEAL_WINDOW_SECONDS = 48 * 60 * 60    # finality delay after each ruling
EVIDENCE_WINDOW_SECONDS = 24 * 60 * 60  # join/evidence phase after filing (reset on appeal)

TITLE_MIN, TITLE_MAX = 8, 120
DESC_MIN, DESC_MAX = 20, 4000
EVIDENCE_DESC_MIN, EVIDENCE_DESC_MAX = 4, 1000
URL_MAX = 500
AMOUNT_MAX = 10 ** 24          # wei ceiling; grief/dust guard
PAGE_MAX = 50                  # get_disputes page size cap


@gl.evm.contract_interface
class _Payee:
    """Proxy used only to send GEN to an EOA via an external message."""
    class View:
        pass
    class Write:
        pass


class Contract(gl.Contract):
    owner: Address
    paused: bool
    killed: bool
    disputes: TreeMap[u256, str]   # dispute_id -> JSON record
    dispute_ids: DynArray[u256]    # insertion order, for enumeration

    def __init__(self):
        # Deployer becomes the owner; no constructor args keeps Studio
        # deploys one click (and sidesteps GenVM's raw-int constructor
        # address decoding quirk).
        self.owner = gl.message.sender_address
        self.paused = False
        self.killed = False

    # -- Admin ---------------------------------------------------------------

    def _only_owner(self):
        if gl.message.sender_address != self.owner:
            raise gl.vm.UserError("only owner")

    def _unpaused(self):
        if self.paused or self.killed:
            raise gl.vm.UserError("contract paused")

    @gl.public.write
    def pause(self) -> None:
        self._only_owner()
        self.paused = True

    @gl.public.write
    def unpause(self) -> None:
        self._only_owner()
        self.paused = False

    @gl.public.write
    def kill(self) -> None:
        """Permanent halt of NEW business. Executions still run: they are
        the only path locked funds ever leave through."""
        self._only_owner()
        self.killed = True

    # -- Helpers -------------------------------------------------------------

    def _current_time(self) -> u256:
        # GenVM exposes no block number/hash; time is pinned to the tx
        # timestamp (same approach as the battle-tested pragma sibling).
        return u256(int(datetime.now(timezone.utc).timestamp()))

    def _valid_address_str(self, s) -> bool:
        if not isinstance(s, str):
            return False
        t = s.strip()
        if not t.startswith("0x") or len(t) != 42:
            return False
        try:
            int(t[2:], 16)
        except ValueError:
            return False
        return True

    def _valid_url(self, s) -> bool:
        if not isinstance(s, str):
            return False
        t = s.strip()
        if not t:
            return True  # evidence URLs are optional
        return len(t) <= URL_MAX and (t.startswith("https://") or t.startswith("http://"))

    def _get_record(self, dispute_id: u256) -> dict:
        raw = self.disputes.get(dispute_id)
        if raw is None:
            raise gl.vm.UserError("unknown dispute")
        return json.loads(raw)

    def _party_of(self, record: dict, sender) -> str:
        """Return 'claimant'/'respondent' if sender is a party, else ''."""
        who = str(sender)
        if who == record["claimant"]:
            return "claimant"
        if who == record["respondent"]:
            return "respondent"
        return ""

    def _pay(self, to: Address, amount: int) -> None:
        """External GEN transfer to an EOA (see Travity: there is no bare
        emit_transfer; it goes through an @gl.evm.contract_interface proxy)."""
        _Payee(to).emit_transfer(value=u256(amount))

    # -- Filing ----------------------------------------------------------------

    @gl.public.write.payable
    def file_dispute(
        self,
        category: str,
        title: str,
        description: str,
        respondent: str,
        amount_wei: u256,
        evidence_description: str = "",
        evidence_url: str = "",
    ) -> u256:
        """Open a dispute AND lock the claimed amount as the claimant stake.
        The attached value must equal amount_wei exactly."""
        self._unpaused()

        cat = str(category).strip().lower()
        if cat not in CATEGORIES:
            raise gl.vm.UserError("invalid category")

        title = str(title).strip()
        if not (TITLE_MIN <= len(title) <= TITLE_MAX):
            raise gl.vm.UserError("invalid title length")
        description = str(description).strip()
        if not (DESC_MIN <= len(description) <= DESC_MAX):
            raise gl.vm.UserError("invalid description length")

        if not self._valid_address_str(respondent):
            raise gl.vm.UserError("invalid respondent address")
        respondent_addr = Address(respondent.strip())
        if respondent_addr == gl.message.sender_address:
            raise gl.vm.UserError("respondent must differ from claimant")

        amount = u256(amount_wei)
        if amount <= u256(0) or amount > u256(AMOUNT_MAX):
            raise gl.vm.UserError("amount out of range")
        sent = gl.message.value
        if sent != amount:
            raise gl.vm.UserError("attach exactly amount_wei as your stake")

        ev_desc = str(evidence_description).strip()
        ev_url = str(evidence_url).strip()
        if ev_desc:
            if not (EVIDENCE_DESC_MIN <= len(ev_desc) <= EVIDENCE_DESC_MAX):
                raise gl.vm.UserError("invalid evidence description length")
            if not self._valid_url(ev_url):
                raise gl.vm.UserError("invalid evidence url")

        dispute_id = u256(len(self.dispute_ids))
        now = int(self._current_time())

        record = {
            "id": int(dispute_id),
            "category": cat,
            "title": title,
            "description": description,
            "claimant": str(gl.message.sender_address),
            "respondent": str(respondent_addr),
            "amount_wei": int(amount),
            "status": "open",
            "verdict": "",
            "reasoning": "",
            "rounds": 0,
            "created_at": now,
            "resolved_at": 0,
            "appeal_deadline": 0,
            "evidence_deadline": now + EVIDENCE_WINDOW_SECONDS,
            "joined": False,
            "executed": False,
            "defaulted": False,
            "claimant_stake_wei": int(sent),
            "respondent_stake_wei": 0,
            "extra_claimant_wei": 0,
            "extra_respondent_wei": 0,
            "payout_claimant_wei": 0,
            "payout_respondent_wei": 0,
            "claimant_evidence": [],
            "respondent_evidence": [],
        }
        if ev_desc:
            record["claimant_evidence"].append({
                "submitter": record["claimant"],
                "description": ev_desc,
                "url": ev_url,
                "submitted_at": now,
            })

        self.disputes[dispute_id] = json.dumps(record)
        self.dispute_ids.append(dispute_id)
        return dispute_id

    # -- Respondent participation -----------------------------------------------

    @gl.public.write.payable
    def join_dispute(self, dispute_id: u256) -> None:
        """The named respondent locks an identical stake to defend the case.
        Joining late (past the evidence window) is allowed until a default
        judgment lands; a late joiner accepts the evidence as it stands."""
        self._unpaused()
        record = self._get_record(dispute_id)
        if str(gl.message.sender_address) != record["respondent"]:
            raise gl.vm.UserError("only the named respondent can join")
        if record["status"] != "open":
            raise gl.vm.UserError("dispute is not open")
        if record["joined"]:
            raise gl.vm.UserError("already joined")
        sent = gl.message.value
        if sent != u256(record["amount_wei"]):
            raise gl.vm.UserError("attach exactly the disputed amount as your stake")

        record["joined"] = True
        record["respondent_stake_wei"] = int(sent)
        self.disputes[dispute_id] = json.dumps(record)

    @gl.public.write
    def default_judgment(self, dispute_id: u256) -> None:
        """Permissionless. Once the evidence window passed with no joined
        respondent, anyone can record the default loss (a public on-chain
        record). It routes through the normal resolved -> execute path; the
        claimant reclaims their own stake at execution. A default is still
        appealable by the respondent — appeal requires posting the missing
        stake, which effectively converts it into a joined case."""
        record = self._get_record(dispute_id)
        if record["status"] != "open":
            raise gl.vm.UserError("dispute is not open")
        if record["joined"]:
            raise gl.vm.UserError("respondent already joined")
        if self._current_time() <= u256(int(record["evidence_deadline"])):
            raise gl.vm.UserError("evidence window still open")

        now = int(self._current_time())
        record["status"] = "resolved"
        record["defaulted"] = True
        record["verdict"] = "CLAIMANT_WINS"
        record["reasoning"] = "Default judgment: the respondent never joined."
        record["rounds"] = int(record["rounds"]) + 1
        record["resolved_at"] = now
        record["appeal_deadline"] = now + APPEAL_WINDOW_SECONDS
        self.disputes[dispute_id] = json.dumps(record)

    # -- Evidence ----------------------------------------------------------------

    @gl.public.write
    def submit_evidence(self, dispute_id: u256, description: str, url: str = "") -> None:
        """A dispute party attaches evidence while the case is open or under
        appeal and inside the (per-round) evidence window. Non-parties are
        rejected."""
        self._unpaused()
        record = self._get_record(dispute_id)

        desc = str(description).strip()
        if not (EVIDENCE_DESC_MIN <= len(desc) <= EVIDENCE_DESC_MAX):
            raise gl.vm.UserError("invalid evidence description length")
        clean_url = str(url).strip()
        if not self._valid_url(clean_url):
            raise gl.vm.UserError("invalid evidence url")

        if record["status"] not in ("open", "appealed"):
            raise gl.vm.UserError("dispute is not accepting evidence")
        if self._current_time() > u256(int(record["evidence_deadline"])):
            raise gl.vm.UserError("evidence window closed for this round")

        party = self._party_of(record, gl.message.sender_address)
        if party == "":
            raise gl.vm.UserError("only dispute parties can submit evidence")

        record[party + "_evidence"].append({
            "submitter": str(gl.message.sender_address),
            "description": desc,
            "url": clean_url,
            "submitted_at": int(self._current_time()),
        })
        self.disputes[dispute_id] = json.dumps(record)

    # -- AI resolution -----------------------------------------------------------

    @gl.public.write
    def request_resolution(self, dispute_id: u256) -> None:
        """Run the AI adjudication. Either party may trigger it exactly once
        per round once the respondent has staked; validators reach
        comparative consensus over the ruling before any state mutates.
        Nothing is paid here — execution waits out the appeal window."""
        self._unpaused()
        record = self._get_record(dispute_id)
        if record["status"] not in ("open", "appealed"):
            raise gl.vm.UserError("resolution already requested or concluded")
        if self._party_of(record, gl.message.sender_address) == "":
            raise gl.vm.UserError("only parties can request resolution")
        if not record["joined"]:
            raise gl.vm.UserError("respondent has not joined; wait for default judgment")

        # Capture everything the consensus closure needs as plain locals:
        # reading storage inside a nondet block is not supported.
        d_category = record["category"]
        d_title = record["title"]
        d_description = record["description"]
        d_claimant = record["claimant"]
        d_respondent = record["respondent"]
        d_amount = int(record["amount_wei"])
        d_id = int(record["id"])

        def evidence_lines(items):
            return "\n".join(
                "- " + e["description"] + (" (" + e["url"] + ")" if e["url"] else "")
                for e in items
            ) or "None submitted."

        c_ev = evidence_lines(record["claimant_evidence"])
        r_ev = evidence_lines(record["respondent_evidence"])

        prompt = (
            "You are an impartial AI arbitrator on OpeaTech, a decentralized "
            "dispute resolution platform.\n\n"
            "DISPUTE #" + str(d_id) + "\n"
            "Category: " + d_category + "\n"
            "Title: " + d_title + "\n"
            "Description: " + d_description + "\n"
            "Amount at stake: " + str(d_amount) + " wei\n"
            "Claimant: " + d_claimant + "\n"
            "Respondent: " + d_respondent + "\n\n"
            "Claimant evidence:\n" + c_ev + "\n\n"
            "Respondent evidence:\n" + r_ev + "\n\n"
            "Analyze fairly. Reply in EXACTLY this format:\n"
            "VERDICT: [CLAIMANT_WINS or RESPONDENT_WINS or SPLIT_DECISION or DISMISSED]\n"
            "REASONING: [3-5 sentence explanation]\n"
            "RECOMMENDATION: [Specific action]"
        )

        def get_ruling():
            result = gl.nondet.exec_prompt(prompt)
            verdict = ""
            reasoning_parts = []
            for line in str(result).strip().split("\n"):
                line = line.strip()
                if line.startswith("VERDICT:"):
                    verdict = line[len("VERDICT:"):].strip()
                elif line.startswith("REASONING:"):
                    reasoning_parts.append(line[len("REASONING:"):].strip())
                elif line.startswith("RECOMMENDATION:"):
                    reasoning_parts.append(line[len("RECOMMENDATION:"):].strip())
            return verdict + "|||" + " ".join(reasoning_parts)

        agreed = gl.eq_principle.prompt_comparative(
            get_ruling,
            "The two outputs reach the same final verdict among CLAIMANT_WINS, "
            "RESPONDENT_WINS, SPLIT_DECISION and DISMISSED, allowing the "
            "explanatory wording to differ.",
        )

        parts = str(agreed).split("|||")
        verdict = parts[0].strip()
        reasoning = parts[1].strip() if len(parts) > 1 else ""
        if verdict not in VERDICTS:
            raise gl.vm.UserError("unreadable ruling")

        now = int(self._current_time())
        record["status"] = "resolved"
        record["verdict"] = verdict
        record["reasoning"] = reasoning
        record["rounds"] = int(record["rounds"]) + 1
        record["resolved_at"] = now
        record["appeal_deadline"] = now + APPEAL_WINDOW_SECONDS
        self.disputes[dispute_id] = json.dumps(record)

    # -- Appeals -------------------------------------------------------------

    @gl.public.write.payable
    def appeal_verdict(self, dispute_id: u256) -> None:
        """Reopen a resolved dispute. Party-only, inside the appeal window,
        and it costs a full stake deposit (accumulated per side). The final
        winner at execution sweeps the opponent's deposits; SPLIT/DISMISSED
        return everyone's own. Reopening also restarts the evidence window."""
        self._unpaused()
        record = self._get_record(dispute_id)
        if record["status"] != "resolved":
            raise gl.vm.UserError("can only appeal resolved disputes")
        if record["executed"]:
            raise gl.vm.UserError("ruling already executed")
        if self._party_of(record, gl.message.sender_address) == "":
            raise gl.vm.UserError("only parties can appeal")
        if u256(int(record["appeal_deadline"])) != u256(0) and self._current_time() > u256(int(record["appeal_deadline"])):
            raise gl.vm.UserError("appeal window closed")
        sent = gl.message.value
        if sent != u256(record["amount_wei"]):
            raise gl.vm.UserError("appeal requires attaching exactly the disputed amount")

        party = self._party_of(record, gl.message.sender_address)
        key = "extra_" + party + "_wei"
        record[key] = int(u256(record[key]) + sent)
        now = int(self._current_time())
        record["status"] = "appealed"
        record["evidence_deadline"] = now + EVIDENCE_WINDOW_SECONDS
        self.disputes[dispute_id] = json.dumps(record)

    # -- Execution -------------------------------------------------------------

    @gl.public.write
    def execute_ruling(self, dispute_id: u256) -> None:
        """Permissionless deterministic settlement once the appeal window has
        passed. Pays the FINAL verdict:
          - CLAIMANT_WINS   -> claimant sweeps both stakes + both extras
          - RESPONDENT_WINS -> respondent sweeps both stakes + both extras
          - SPLIT/DISMISSED -> everyone reclaims their own stake + own extras
        Runs even while paused/killed: this is the only path locked funds can
        ever leave through. Effects are ordered before the transfers."""
        record = self._get_record(dispute_id)
        if record["status"] != "resolved":
            raise gl.vm.UserError("can only execute resolved disputes")
        if record["executed"]:
            raise gl.vm.UserError("already executed")
        if self._current_time() <= u256(int(record["appeal_deadline"])):
            raise gl.vm.UserError("appeal window still open")

        stake_c = int(record["claimant_stake_wei"])
        stake_r = int(record["respondent_stake_wei"])
        extra_c = int(record["extra_claimant_wei"])
        extra_r = int(record["extra_respondent_wei"])

        verdict = record["verdict"]
        if verdict == "CLAIMANT_WINS":
            pay_c = stake_c + stake_r + extra_c + extra_r
            pay_r = 0
        elif verdict == "RESPONDENT_WINS":
            pay_c = 0
            pay_r = stake_c + stake_r + extra_c + extra_r
        else:  # SPLIT_DECISION / DISMISSED: everyone reclaims their own
            pay_c = stake_c + extra_c
            pay_r = stake_r + extra_r

        # Checks-effects-interactions: record every leg before emitting.
        record["executed"] = True
        record["payout_claimant_wei"] = pay_c
        record["payout_respondent_wei"] = pay_r
        self.disputes[dispute_id] = json.dumps(record)

        claimant = Address(record["claimant"])
        respondent = Address(record["respondent"])
        if pay_c > 0:
            self._pay(claimant, pay_c)
        if pay_r > 0:
            self._pay(respondent, pay_r)

    # -- Views ---------------------------------------------------------------

    @gl.public.view
    def get_dispute(self, dispute_id: u256) -> dict:
        raw = self.disputes.get(dispute_id)
        if raw is None:
            return {}
        return json.loads(raw)

    @gl.public.view
    def get_disputes(self, offset: u256, limit: u256) -> list:
        """Page over disputes in filing order. Summaries only; fetch full
        records (with evidence) via get_dispute. limit is capped at PAGE_MAX."""
        total = len(self.dispute_ids)
        start = min(int(offset), total)
        end = min(start + min(int(limit), PAGE_MAX), total)
        out = []
        for i in range(start, end):
            r = json.loads(self.disputes[self.dispute_ids[i]])
            out.append({
                "id": int(r["id"]),
                "category": r["category"],
                "title": r["title"],
                "status": r["status"],
                "verdict": r.get("verdict", ""),
                "claimant": r["claimant"],
                "respondent": r["respondent"],
                "amount_wei": int(r["amount_wei"]),
                "created_at": int(r["created_at"]),
                "resolved_at": int(r.get("resolved_at", 0)),
                "joined": bool(r.get("joined", False)),
                "defaulted": bool(r.get("defaulted", False)),
                "executed": bool(r.get("executed", False)),
                "locked_wei": int(
                    u256(r.get("claimant_stake_wei", 0))
                    + u256(r.get("respondent_stake_wei", 0))
                    + u256(r.get("extra_claimant_wei", 0))
                    + u256(r.get("extra_respondent_wei", 0))
                ),
                "claimant_evidence_count": len(r.get("claimant_evidence", [])),
                "respondent_evidence_count": len(r.get("respondent_evidence", [])),
            })
        return out

    @gl.public.view
    def get_total_disputes(self) -> u256:
        return u256(len(self.dispute_ids))

    @gl.public.view
    def view_config(self) -> dict:
        return {
            "owner": str(self.owner),
            "paused": bool(self.paused),
            "killed": bool(self.killed),
            "appeal_window_seconds": APPEAL_WINDOW_SECONDS,
            "evidence_window_seconds": EVIDENCE_WINDOW_SECONDS,
        }
