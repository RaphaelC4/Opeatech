"""Integration tests for OpeaTech v2.5 (verified evidence, one immediate
ruling), running on GenLayer's official runner (genlayer-test Direct Mode):
contracts execute in the real GenVM — real decorators, storage, calldata
encoding and consensus plumbing.

TEST-ONLY SIMULATIONS (ship nowhere near production): the external LLM reply
is simulated via mock_llm and external web pages via mock_web, because a
local GenVM cannot call real LLM APIs or arbitrary sites deterministically.
Nothing about GenLayer itself is mocked. The no-simulation acceptance run is
frontend/scripts/e2e-live.mjs against the deployed contract on Studionet.

What's proven here:
- fetched page content genuinely reaches the arbitrator prompt (marker proof)
- dead links degrade gracefully instead of reverting the ruling
- exactly one ruling per dispute; settleable immediately (no appeals)
- winner sweeps both stakes / split+dismissed refund own stakes
- stakes: exact-value filing & joining; default judgment path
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


def _agree_early_close(direct_vm, agent, did, alice, bob):
    """Both parties signal ready to close the evidence window early."""
    with direct_vm.prank(alice):
        agent.signal_ready(did)
    with direct_vm.prank(bob):
        agent.signal_ready(did)


def _warp_evidence_closed(direct_vm, agent, did):
    """Warp past the evidence window so resolution is allowed."""
    rec = agent.get_dispute(did)
    _warp_past(direct_vm, rec, "evidence_deadline")


def _case(agent, direct_vm, direct_alice, direct_bob, ruling=None):
    """Standard joined case: alice files against bob, bob joins."""
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    _join(direct_vm, agent, direct_bob, did)
    if ruling is not None:
        direct_vm.clear_mocks()
        direct_vm.mock_llm(r".*", ruling)
    return did


# -- Verified evidence: fetching inside consensus -------------------------------


def test_fetched_page_content_reaches_arbitrator(agent, direct_vm,
                                                 direct_alice, direct_bob):
    """Marker proof: the ruling follows what the LINKED PAGE says, not the
    submitted text. The LLM rule keyed on the marker can only match if the
    validator actually fetched the page into the prompt."""
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    with direct_vm.prank(direct_alice):
        agent.submit_evidence(
            did,
            "Signed contract document.",
            "https://proof.test/admission-page",
        )
    _join(direct_vm, agent, direct_bob, did)

    direct_vm.clear_mocks()
    direct_vm.mock_web(
        r"https://proof\.test/admission-page",
        {"status": 200,
         "body": "<html><p>AUDITMARKER7: respondent admits the invoice "
                 "remains unpaid and promises settlement.</p></html>"},
    )
    # Specific-first ordering: only a prompt containing the fetched marker
    # can hit the CLAIMANT rule; anything else falls through to RESPONDENT.
    direct_vm.mock_llm(r"AUDITMARKER7", CLAIMANT_RULING)
    direct_vm.mock_llm(r".*", RESPONDENT_RULING)

    _warp_evidence_closed(direct_vm, agent, did)
    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["verdict"] == "CLAIMANT_WINS"


def test_unreachable_source_degrades_without_reverting(agent, direct_vm,
                                                       direct_alice, direct_bob):
    """A dead link becomes an explicit note in the prompt; arbitration still
    completes and is settleable."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    with direct_vm.prank(direct_alice):
        agent.submit_evidence(did, "Off-chain statement.", "https://dead.test/gone")

    direct_vm.clear_mocks()
    # Only a prompt carrying the unreachability note can hit the SPLIT rule.
    direct_vm.mock_llm(r"\(source unreachable\)", SPLIT_RULING)
    direct_vm.mock_llm(r".*", DISMISSED_RULING)

    _warp_evidence_closed(direct_vm, agent, did)
    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["verdict"] == "SPLIT_DECISION"

    # ...and it settles immediately.
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_claimant_wei"]) == A


# -- One ruling, immediate settlement ---------------------------------------------

@pytest.mark.parametrize("ruling,pay_c,pay_r", [
    (CLAIMANT_RULING, 2 * A, 0),
    (RESPONDENT_RULING, 0, 2 * A),
    (SPLIT_RULING, A, A),
    (DISMISSED_RULING, A, A),
])
def test_single_ruling_immediate_execution_matrix(ruling, pay_c, pay_r,
                                                  agent, direct_vm,
                                                  direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob, ruling=ruling)
    _warp_evidence_closed(direct_vm, agent, did)
    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["status"] == "resolved"
    assert int(rec["rounds"]) == 1

    rec = _execute(direct_vm, agent, did, caller=direct_bob)  # permissionless anyway
    assert rec["executed"] is True
    assert int(rec["payout_claimant_wei"]) == pay_c
    assert int(rec["payout_respondent_wei"]) == pay_r

    with pytest.raises(Exception, match="already executed"):
        _execute(direct_vm, agent, did)


def test_execute_requires_resolution(agent, direct_vm, direct_alice,
                                     direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    with pytest.raises(Exception, match="can only execute resolved"):
        _execute(direct_vm, agent, did)


# -- Stakes: filing & joining -----------------------------------------------------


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


# -- Default judgment ---------------------------------------------------------------


def test_default_judgment_settles_immediately(agent, direct_vm, direct_alice,
                                              direct_bob, direct_charlie):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    rec = agent.get_dispute(did)

    with pytest.raises(Exception, match="evidence window still open"):
        agent.default_judgment(did)

    _warp_past(direct_vm, rec, "evidence_deadline")
    with direct_vm.prank(direct_charlie):  # permissionless
        agent.default_judgment(did)

    rec = agent.get_dispute(did)
    assert rec["defaulted"] is True
    assert rec["verdict"] == "CLAIMANT_WINS"
    assert "never joined" in rec["reasoning"]

    # No waiting: executable right away by anyone.
    rec = _execute(direct_vm, agent, did)
    assert int(rec["payout_claimant_wei"]) == A   # own stake back
    assert int(rec["payout_respondent_wei"]) == 0


def test_default_blocked_when_joined(agent, direct_vm, direct_alice, direct_bob):
    did = _file(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    rec = agent.get_dispute(did)
    _join(direct_vm, agent, direct_bob, did)
    _warp_past(direct_vm, rec, "evidence_deadline")
    with pytest.raises(Exception, match="respondent already joined"):
        agent.default_judgment(did)


# -- Evidence window steward: enforcement + bilateral early close --------------


def test_evidence_window_blocks_ruling_until_bilateral_close(agent, direct_vm,
                                                             direct_alice, direct_bob):
    """Steward requirement: one party cannot trigger resolution while the
    other can still submit evidence. The full window is enforced unless
    BOTH parties explicitly signal ready to close early."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)

    # immediate ruling blocked — full window enforced
    with pytest.raises(Exception, match="evidence window still open"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)

    # one party signals ready — still blocked
    with direct_vm.prank(direct_alice):
        agent.signal_ready(did)
    with pytest.raises(Exception, match="evidence window still open"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)

    # the other party can still submit evidence while window open
    with direct_vm.prank(direct_bob):
        agent.submit_evidence(did, "Respondent counter-evidence still allowed.")

    # second party signals ready — window closes early by mutual agreement
    with direct_vm.prank(direct_bob):
        agent.signal_ready(did)

    rec = agent.get_dispute(did)
    assert rec["ready_claimant"] is True
    assert rec["ready_respondent"] is True

    # after mutual close but before ruling, further evidence is rejected
    with pytest.raises(Exception, match="evidence window closed early"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Too late after mutual close.")

    # now ruling succeeds without waiting for deadline
    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["status"] == "resolved"


def test_full_window_allows_ruling_without_signals(agent, direct_vm,
                                                   direct_alice, direct_bob):
    """After the 24h window elapses, either party can trigger resolution
    without any signals."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    _warp_evidence_closed(direct_vm, agent, did)
    rec = _resolve(direct_vm, agent, direct_bob, did)
    assert rec["status"] == "resolved"


def test_evidence_window_gates_submission(agent, direct_vm, direct_alice,
                                          direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    rec = agent.get_dispute(did)

    _warp_past(direct_vm, rec, "evidence_deadline")
    with pytest.raises(Exception, match="evidence window closed"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Late evidence should be rejected.")

    # Resolution still possible after the window (bob joined).
    rec = _resolve(direct_vm, agent, direct_alice, did)
    assert rec["verdict"] == "CLAIMANT_WINS"


# -- Access control & validation -------------------------------------------------------


def test_non_party_cannot_submit_evidence(agent, direct_vm, direct_alice,
                                          direct_charlie):
    did = _file(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="only dispute parties"):
        with direct_vm.prank(direct_charlie):
            agent.submit_evidence(did, "Stranger commentary.")


def test_only_parties_can_request_resolution(agent, direct_vm, direct_alice,
                                             direct_bob, direct_charlie):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    with pytest.raises(Exception, match="only parties can request"):
        with direct_vm.prank(direct_charlie):
            agent.request_resolution(did)


def test_double_resolution_blocked(agent, direct_vm, direct_alice, direct_bob):
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    _warp_evidence_closed(direct_vm, agent, did)
    _resolve(direct_vm, agent, direct_alice, did)
    with pytest.raises(Exception, match="already requested or concluded"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)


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
    _warp_evidence_closed(direct_vm, agent, did)
    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", "I think the claimant is probably right, honestly.")
    with pytest.raises(Exception, match="unreadable ruling"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(did)
    assert agent.get_dispute(did)["status"] == "open"


# -- Enumeration & views -----------------------------------------------------------------


def test_evidence_url_source_authentication(agent, direct_vm, direct_alice, direct_bob):
    """Steward: stronger source authentication — https only, no private hosts."""
    did = _case(agent, direct_vm, direct_alice, direct_bob)
    # http is blocked (https required)
    with pytest.raises(Exception, match="invalid evidence url"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Valid description here.", "http://example.com/page")
    # localhost blocked
    with pytest.raises(Exception, match="invalid evidence url"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Valid description here.", "https://localhost/page")
    # private IP blocked
    with pytest.raises(Exception, match="invalid evidence url"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Valid description here.", "https://192.168.1.1/secret")
    with pytest.raises(Exception, match="invalid evidence url"):
        with direct_vm.prank(direct_alice):
            agent.submit_evidence(did, "Valid description here.", "https://10.0.0.1/secret")
    # valid https passes
    with direct_vm.prank(direct_alice):
        agent.submit_evidence(did, "Valid description here.", "https://example.com/valid")
    assert len(agent.get_dispute(did)["claimant_evidence"]) == 1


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
    assert cfg["paused"] is False and cfg["killed"] is False
    assert int(cfg["evidence_window_seconds"]) == 24 * 60 * 60
