"""Integration tests for the OpeaTech arbitration contract v2 (real stakes),
running on GenLayer's official runner (genlayer-test Direct Mode): contracts
execute in the real GenVM — real decorators, storage, calldata encoding and
consensus plumbing. Only the external LLM response is simulated via mock_llm;
nothing about GenLayer itself is mocked.

Money model under test:
- file_dispute locks a claimant stake (exact-value enforced)
- join_dispute locks an identical respondent stake
- no payout until permissionless execute_ruling after the 48h window
- winner sweeps both stakes + opponent appeal deposits;
  SPLIT/DISMISSED return everyone their own
- default judgment for respondents who never join

Direct Mode does not simulate outbound PostMessage transfers, so payouts are
asserted via the recorded payout legs (the same precedent as Travity).
"""

import contextlib
import datetime as _dt

import pytest

CONTRACT = "contracts/opeatech.py"
A = 10**18  # standard disputed amount in wei

CLAIMANT_RULING = (
    "VERDICT: CLAIMANT_WINS\n"
    "REASONING: The claimant provided sufficient documentation and the "
    "respondent offered no counter-evidence.\n"
    "RECOMMENDATION: Settle in the claimant's favor."
)
RESPONDENT_RULING = (
    "VERDICT: RESPONDENT_WINS\n"
    "REASONING: Contractual obligations were demonstrably fulfilled as agreed.\n"
    "RECOMMENDATION: Dismiss the dispute."
)
SPLIT_RULING = (
    "VERDICT: SPLIT_DECISION\n"
    "REASONING: Both parties bear some responsibility for the outcome.\n"
    "RECOMMENDATION: Split the disputed amount."
)
DISMISSED_RULING = (
    "VERDICT: DISMISSED\n"
    "REASONING: The complaint lacks any supporting documentation.\n"
    "RECOMMENDATION: Dismiss without settlement."
)

BOB = "0x1111111111111111111111111111111111111111"  # well-formed non-party address

GOOD_DESC = (
    "I completed the contracted audit and delivered all reports on time, "
    "but payment has been refused without specific feedback."
)


def _file(direct_vm, agent, sender, respondent=BOB, amount=A,
          category="freelance", title="Unpaid invoice for audit work",
          description=None):
    with direct_vm.prank(sender):
        direct_vm.value = amount
        did = agent.file_dispute(category, title, description or GOOD_DESC,
                                 respondent, amount)
    direct_vm.value = 0
    return did


def _join(direct_vm, agent, sender, did, amount=A):
    with direct_vm.prank(sender):
        direct_vm.value = amount
        agent.join_dispute(did)
    direct_vm.value = 0


def _resolve(direct_vm, agent, sender, did):
    with direct_vm.prank(sender):
        agent.request_resolution(did)
    return agent.get_dispute(did)


def _appeal(direct_vm, agent, sender, did, amount=A):
    with direct_vm.prank(sender):
        direct_vm.value = amount
        agent.appeal_verdict(did)
    direct_vm.value = 0


def _execute(direct_vm, agent, did, caller=None):
    ctx = direct_vm.prank(caller) if caller is not None else contextlib.nullcontext()
    with ctx:
        agent.execute_ruling(did)
    return agent.get_dispute(did)


def _warp_to(direct_vm, ts_seconds):
    dt = _dt.datetime.fromtimestamp(int(ts_seconds), _dt.timezone.utc)
    direct_vm.warp(dt.strftime("%Y-%m-%dT%H:%M:%SZ"))


def _warp_past(direct_vm, record, field, hours=1):
    _warp_to(direct_vm, int(record[field]) + hours * 3600)


@pytest.fixture
def agent(direct_vm, direct_deploy):
    """Deployed OpeaTech contract with a default CLAIMANT_WINS LLM mock."""
    direct_vm.mock_llm(r".*", CLAIMANT_RULING)
    return direct_deploy(CONTRACT)


def _case(agent, direct_vm, direct_alice, direct_bob, ruling=CLAIMANT_RULING):
    """Standard joined case: alice files against bob, bob joins."""
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    _join(direct_vm, agent, direct_bob, did)
    if ruling != CLAIMANT_RULING:
        direct_vm.clear_mocks()
        direct_vm.mock_llm(r".*", ruling)
    return did


# -- Lifecycle & payouts ---------------------------------------------------------


def test_full_lifecycle_claimant_sweeps_both_stakes(agent, direct_vm,
                                                    direct_alice, direct_bob):
    """Joined case, claimant wins: execution pays claimant both stakes."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)

    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["status"] == "resolved"
    assert rec["verdict"] == "CLAIMANT_WINS"
    assert int(rec["claimant_stake_wei"]) == A
    assert int(rec["respondent_stake_wei"]) == A

    # Nothing moves until the window expires, and not before it expires.
    with pytest.raises(Exception, match="appeal window still open"):
        _execute(direct_vm, agent, did)

    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did, caller=direct_alice)  # permissionless anyway
    assert rec["executed"] is True
    assert int(rec["payout_claimant_wei"]) == 2 * A
    assert int(rec["payout_respondent_wei"]) == 0

    with pytest.raises(Exception, match="already executed"):
        _execute(direct_vm, agent, did)


def test_respondent_win_sweeps_both_stakes(agent, direct_vm,
                                           direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob, ruling=RESPONDENT_RULING)
    rec = _resolve(direct_vm, agent, direct_bob, did)
    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_respondent_wei"]) == 2 * A
    assert int(rec["payout_claimant_wei"]) == 0


@pytest.mark.parametrize("ruling", [SPLIT_RULING, DISMISSED_RULING])
def test_split_and_dismissed_return_own_deposits(ruling, agent, direct_vm,
                                                 direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob, ruling=ruling)
    rec = _resolve(direct_vm, agent, direct_alice, did)
    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_claimant_wei"]) == A
    assert int(rec["payout_respondent_wei"]) == A


# -- Appeals & deposits --------------------------------------------------------


def test_appeal_deposit_flips_pot_to_appeler_on_upset(agent, direct_vm,
                                                      direct_alice, direct_bob):
    """Bob appeals a claimant win and upsets it: he sweeps both stakes plus
    his own appeal deposit back — 3A total."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)  # round 1: CLAIMANT_WINS
    _resolve(direct_vm, agent, direct_alice, did)

    _appeal(direct_vm, agent, direct_bob, did)  # deposits A
    rec = agent.get_dispute(did)
    assert rec["status"] == "appealed"
    assert int(rec["extra_respondent_wei"]) == A

    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", RESPONDENT_RULING)
    rec = _resolve(direct_vm, agent, direct_bob, did)
    assert rec["verdict"] == "RESPONDENT_WINS"
    assert int(rec["rounds"]) == 2

    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_respondent_wei"]) == 3 * A
    assert int(rec["payout_claimant_wei"]) == 0


def test_mutual_appeals_with_split_return_everything(agent, direct_vm,
                                                     direct_alice, direct_bob):
    """Appeals alternate per round (one challenger stakes each round). Both
    sides eventually deposit, final split: everyone reclaims stake + own
    extra."""
    did = _case(agent, direct_vm, direct_alice, direct_bob, ruling=SPLIT_RULING)
    _resolve(direct_vm, agent, direct_alice, did)

    _appeal(direct_vm, agent, direct_alice, did)   # round 2 challenger: extra_claimant += A
    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", SPLIT_RULING)
    rec = _resolve(direct_vm, agent, direct_bob, did)

    _appeal(direct_vm, agent, direct_bob, did)     # round 3 challenger: extra_respondent += A
    rec = _resolve(direct_vm, agent, direct_alice, did)

    assert int(rec["rounds"]) == 3
    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_claimant_wei"]) == 2 * A   # stake + own extra
    assert int(rec["payout_respondent_wei"]) == 2 * A


def test_appeal_requires_exact_deposit_and_window(agent, direct_vm,
                                                  direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    rec = _resolve(direct_vm, agent, direct_alice, did)

    with pytest.raises(Exception, match="appeal requires attaching exactly"):
        _appeal(direct_vm, agent, direct_bob, did, amount=A // 2)

    _warp_past(direct_vm, rec, "appeal_deadline")
    with pytest.raises(Exception, match="appeal window closed"):
        _appeal(direct_vm, agent, direct_alice, did)


def test_evidence_window_gates_and_appeal_extends_it(agent, direct_vm,
                                                     direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    rec = agent.get_dispute(did)

    _warp_past(direct_vm, rec, "evidence_deadline")
    with pytest.raises(Exception, match="evidence window closed"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Late evidence should be rejected.")

    # Resolution still possible after the evidence window (bob joined).
    rec = _resolve(direct_vm, agent, direct_alice, did)
    _appeal(direct_vm, agent, direct_bob, did)
    rec = agent.get_dispute(did)
    # Appeal restarted the evidence window -> evidence flows again.
    with direct_vm.prank(direct_bob):
        agent.submit_evidence(did, "Fresh evidence after the appeal restart.")
    assert len(agent.get_dispute(did)["respondent_evidence"]) == 1


# -- Stakes: filing & joining ---------------------------------------------------


def test_filing_value_must_match_exactly(agent, direct_vm, direct_alice):
    with direct_vm.prank(direct_alice):
        direct_vm.value = A - 1
        with pytest.raises(Exception, match="attach exactly"):
            agent.file_dispute("freelance", "Valid dispute title here",
                               GOOD_DESC, BOB, A)
        direct_vm.value = A + 5
        with pytest.raises(Exception, match="attach exactly"):
            agent.file_dispute("freelance", "Valid dispute title here",
                               GOOD_DESC, BOB, A)
    direct_vm.value = 0
    assert int(agent.get_total_disputes()) == 0


def test_join_rules(agent, direct_vm, direct_alice, direct_bob, direct_charlie):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))

    with pytest.raises(Exception, match="only the named respondent"):
        _join(direct_vm, agent, direct_charlie, did)

    with direct_vm.prank(direct_bob):
        direct_vm.value = A // 2
        with pytest.raises(Exception, match="attach exactly"):
            agent.join_dispute(did)
    direct_vm.value = 0

    _join(direct_vm, agent, direct_bob, did)
    with pytest.raises(Exception, match="already joined"):
        _join(direct_vm, agent, direct_bob, did)

    rec = agent.get_dispute(did)
    assert rec["joined"] is True
    assert int(rec["respondent_stake_wei"]) == A


def test_resolution_requires_joined_respondent(agent, direct_vm,
                                               direct_alice, direct_bob):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    with pytest.raises(Exception, match="respondent has not joined"):
        _resolve(direct_vm, agent, direct_alice, did)


# -- Default judgment -----------------------------------------------------------


def test_default_judgment_path(agent, direct_vm, direct_alice, direct_bob,
                               direct_charlie):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    rec = agent.get_dispute(did)

    with pytest.raises(Exception, match="evidence window still open"):
        agent.default_judgment(did)  # anyone may call, but not yet

    _warp_past(direct_vm, rec, "evidence_deadline")
    with direct_vm.prank(direct_charlie):  # permissionless
        agent.default_judgment(did)

    rec = agent.get_dispute(did)
    assert rec["defaulted"] is True
    assert rec["verdict"] == "CLAIMANT_WINS"
    assert "never joined" in rec["reasoning"]

    # Joining after judgment is closed out.
    with pytest.raises(Exception, match="dispute is not open"):
        _join(direct_vm, agent, direct_bob, did)

    _warp_past(direct_vm, rec, "appeal_deadline")
    rec = _execute(direct_vm, agent, did)
    # No respondent stake was ever locked: the claimant reclaims their own.
    assert int(rec["payout_claimant_wei"]) == A
    assert int(rec["payout_respondent_wei"]) == 0


def test_default_blocked_when_joined(agent, direct_vm, direct_alice, direct_bob):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    rec = agent.get_dispute(did)
    _join(direct_vm, agent, direct_bob, did)
    _warp_past(direct_vm, rec, "evidence_deadline")
    with pytest.raises(Exception, match="respondent already joined"):
        agent.default_judgment(did)


# -- Access control & validation (carried over) ----------------------------------


def test_non_party_cannot_submit_evidence(agent, direct_vm, direct_alice,
                                          direct_charlie):
    did = _file(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="only dispute parties"):
        with direct_vm.prank(direct_charlie):
            agent.submit_evidence(did, "Stranger commentary.")


def test_only_parties_can_request_or_appeal(agent, direct_vm, direct_alice,
                                            direct_bob, direct_charlie):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    with pytest.raises(Exception, match="only parties can request"):
        with direct_vm.prank(direct_charlie):
            agent.request_resolution(did)

    _resolve(direct_vm, agent, direct_alice, did)
    with pytest.raises(Exception, match="only parties can appeal"):
        with direct_vm.prank(direct_charlie):
            direct_vm.value = A
            agent.appeal_verdict(did)
    direct_vm.value = 0


def test_double_resolution_blocked(agent, direct_vm, direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    _resolve(direct_vm, agent, direct_alice, did)
    with pytest.raises(Exception, match="already requested or concluded"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)


def test_appeal_requires_resolved_state(agent, direct_vm, direct_alice):
    did = _file(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="can only appeal resolved"):
        _appeal(direct_vm, agent, direct_alice, did)


def test_filing_validation_reverts(agent, direct_vm, direct_alice):
    cases = [
        (("nonsense_category", "Valid dispute title here", GOOD_DESC, BOB, A),
         "invalid category"),
        (("freelance", "short", GOOD_DESC, BOB, A), "invalid title"),
        (("freelance", "Valid dispute title here", "too short", BOB, A),
         "invalid description"),
        (("freelance", "Valid dispute title here", GOOD_DESC, "0x1234", A),
         "invalid respondent"),
        (("freelance", "Valid dispute title here", GOOD_DESC, str(direct_alice), A),
         "respondent must differ"),
        (("freelance", "Valid dispute title here", GOOD_DESC, BOB, 0),
         "amount out of range"),
    ]
    for args, match in cases:
        with pytest.raises(Exception, match=match):
            with direct_vm.prank(direct_alice):
                direct_vm.value = args[4]
                agent.file_dispute(*args)
        direct_vm.value = 0


def test_unknown_dispute_views(agent):
    assert agent.get_dispute(999) == {}
    with pytest.raises(Exception, match="unknown dispute"):
        agent.execute_ruling(999)


def test_unreadable_ruling_leaves_state_open(agent, direct_vm, direct_alice,
                                             direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", "I think the claimant is probably right, honestly.")
    with pytest.raises(Exception, match="unreadable ruling"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)
    assert agent.get_dispute(did)["status"] == "open"


# -- Enumeration & views ----------------------------------------------------------


def test_pagination_count_and_locked_totals(agent, direct_vm, direct_alice,
                                            direct_bob):
    d0 = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    _join(direct_vm, agent, direct_bob, d0)
    d1 = _file(direct_vm, agent, direct_alice)          # unjoined: only A locked
    _file(direct_vm, agent, direct_alice)

    assert int(agent.get_total_disputes()) == 3

    page = agent.get_disputes(0, 50)
    assert [d["id"] for d in page] == [0, 1, 2]

    joined_row = next(d for d in page if d["id"] == int(d0))
    unjoined_row = next(d for d in page if d["id"] == int(d1))
    assert joined_row["joined"] is True and int(joined_row["locked_wei"]) == 2 * A
    assert unjoined_row["joined"] is False and int(unjoined_row["locked_wei"]) == A
    for row in page:
        assert row["executed"] is False and row["defaulted"] is False


def test_view_config_windows(agent):
    cfg = agent.view_config()
    assert int(cfg["appeal_window_seconds"]) == 48 * 60 * 60
    assert int(cfg["evidence_window_seconds"]) == 24 * 60 * 60
