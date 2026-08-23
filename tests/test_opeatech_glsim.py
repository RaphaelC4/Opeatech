"""Integration tests for the OpeaTech arbitration contract, running on
GenLayer's official runner (genlayer-test Direct Mode): the contract executes
in the real GenVM — real decorators, storage, calldata encoding and consensus
plumbing. Only the external LLM response is simulated via mock_llm; nothing
about GenLayer itself is mocked.

Coverage: filing validation, evidence access control, consensus-backed
resolution + verdict parsing, appeal-window enforcement (via vm.warp),
pagination, and revert paths.
"""

import pytest

CONTRACT = "contracts/opeatech.py"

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

BOB = "0x1111111111111111111111111111111111111111"  # well-formed non-party


@pytest.fixture
def agent(direct_vm, direct_deploy, direct_owner):
    """Deployed OpeaTech contract with a default CLAIMANT_WINS LLM mock."""
    direct_vm.mock_llm(r".*", CLAIMANT_RULING)
    return direct_deploy(CONTRACT)


def _file_dispute(direct_vm, agent, sender, respondent=BOB, category="freelance",
                  title="Unpaid invoice for audit work", description=None,
                  amount_wei=10**18):
    with direct_vm.prank(sender):
        return agent.file_dispute(
            category,
            title,
            description or
            "I completed the contracted audit and delivered all reports on time, "
            "but payment has been refused without specific feedback.",
            respondent,
            amount_wei,
        )


def _resolve(direct_vm, agent, sender, dispute_id):
    with direct_vm.prank(sender):
        agent.request_resolution(dispute_id)
    return agent.get_dispute(dispute_id)


# -- Lifecycle -----------------------------------------------------------------


def test_full_lifecycle_resolution(agent, direct_vm, direct_alice, direct_bob):
    """File -> evidence from both sides -> party triggers resolution ->
    verdict/reasoning parsed on-chain, window opened."""
    dispute_id = _file_dispute(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    assert int(dispute_id) == 0

    with direct_vm.prank(direct_alice):
        agent.submit_evidence(dispute_id, "Signed contract document.", "https://e.test/contract.pdf")
    with direct_vm.prank(direct_bob):
        agent.submit_evidence(dispute_id, "Work was delivered as agreed.")

    record = _resolve(direct_vm, agent, direct_alice, dispute_id)
    assert record["status"] == "resolved"
    assert record["verdict"] == "CLAIMANT_WINS"
    assert "sufficient documentation" in record["reasoning"]
    assert int(record["rounds"]) == 1
    assert int(record["appeal_deadline"]) > int(record["resolved_at"])
    assert len(record["claimant_evidence"]) == 1
    assert len(record["respondent_evidence"]) == 1


def test_re_resolution_after_appeal_updates_verdict(agent, direct_vm,
                                                    direct_alice, direct_bob):
    """Appeal reopens the case; a fresh consensus round overwrites the verdict."""
    dispute_id = _file_dispute(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    _resolve(direct_vm, agent, direct_alice, dispute_id)

    with direct_vm.prank(direct_bob):
        agent.appeal_verdict(dispute_id)
    assert agent.get_dispute(dispute_id)["status"] == "appealed"

    # Mocks are matched first-registered-first-hit; clear before swapping
    # the canned ruling for round 2.
    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", RESPONDENT_RULING)
    record = _resolve(direct_vm, agent, direct_bob, dispute_id)
    assert record["verdict"] == "RESPONDENT_WINS"
    assert int(record["rounds"]) == 2


def test_appeal_window_enforced(agent, direct_vm, direct_alice, direct_bob):
    """Past the deadline the appeal path is closed on-chain."""
    dispute_id = _file_dispute(direct_vm, agent, direct_alice, respondent=str(direct_bob))
    record = _resolve(direct_vm, agent, direct_alice, dispute_id)

    # Warp just past the recorded deadline.
    import datetime as _dt
    deadline = _dt.datetime.fromtimestamp(int(record["appeal_deadline"]), _dt.timezone.utc)
    late = deadline + _dt.timedelta(hours=1)
    direct_vm.warp(late.strftime("%Y-%m-%dT%H:%M:%SZ"))

    with pytest.raises(Exception, match="appeal window closed"):
        with direct_vm.prank(direct_alice):
            agent.appeal_verdict(dispute_id)


# -- Access control ------------------------------------------------------------


def test_non_party_cannot_submit_evidence(agent, direct_vm, direct_alice,
                                          direct_charlie):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="only dispute parties"):
        with direct_vm.prank(direct_charlie):
            agent.submit_evidence(dispute_id, "Stranger commentary.")


def test_only_parties_can_request_resolution(agent, direct_vm, direct_alice,
                                             direct_bob, direct_charlie):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="only parties can request"):
        with direct_vm.prank(direct_charlie):
            agent.request_resolution(dispute_id)


def test_only_parties_can_appeal(agent, direct_vm, direct_alice, direct_charlie):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    _resolve(direct_vm, agent, direct_alice, dispute_id)
    with pytest.raises(Exception, match="only parties can appeal"):
        with direct_vm.prank(direct_charlie):
            agent.appeal_verdict(dispute_id)


def test_double_resolution_blocked(agent, direct_vm, direct_alice):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    _resolve(direct_vm, agent, direct_alice, dispute_id)
    with pytest.raises(Exception, match="already requested or concluded"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(dispute_id)


def test_appeal_requires_resolved_state(agent, direct_vm, direct_alice):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    with pytest.raises(Exception, match="can only appeal resolved"):
        with direct_vm.prank(direct_alice):
            agent.appeal_verdict(dispute_id)


# -- Filing validation -----------------------------------------------------------


def test_filing_validation_reverts(agent, direct_vm, direct_alice, direct_owner):
    good_desc = ("I completed the contracted audit and delivered all reports "
                 "on time, but payment has been refused.")
    cases = [
        (("nonsense_category", "Valid dispute title here", good_desc, BOB, 10**18),
         "invalid category"),
        (("freelance", "short", good_desc, BOB, 10**18), "invalid title"),
        (("freelance", "Valid dispute title here", "too short", BOB, 10**18),
         "invalid description"),
        (("freelance", "Valid dispute title here", good_desc, "0x1234", 10**18),
         "invalid respondent"),
        (("freelance", "Valid dispute title here", good_desc, str(direct_alice), 10**18),
         "respondent must differ"),
        (("freelance", "Valid dispute title here", good_desc, BOB, 0),
         "amount out of range"),
    ]
    for args, match in cases:
        with pytest.raises(Exception, match=match):
            with direct_vm.prank(direct_alice):
                agent.file_dispute(*args)


def test_unknown_dispute_views(agent):
    assert agent.get_dispute(999) == {}
    with pytest.raises(Exception, match="unknown dispute"):
        agent.appeal_verdict(999)


# -- Ruling robustness ---------------------------------------------------------


def test_unreadable_ruling_leaves_state_open(agent, direct_vm, direct_alice):
    dispute_id = _file_dispute(direct_vm, agent, direct_alice)
    direct_vm.clear_mocks()
    direct_vm.mock_llm(r".*", "I think the claimant is probably right, honestly.")
    with pytest.raises(Exception, match="unreadable ruling"):
        with direct_vm.prank(direct_alice):
            agent.request_resolution(dispute_id)
    assert agent.get_dispute(dispute_id)["status"] == "open"


# -- Enumeration ------------------------------------------------------------------


def test_pagination_and_count(agent, direct_vm, direct_alice):
    for _ in range(3):
        _file_dispute(direct_vm, agent, direct_alice)

    assert int(agent.get_total_disputes()) == 3

    page1 = agent.get_disputes(0, 2)
    assert [d["id"] for d in page1] == [0, 1]
    page2 = agent.get_disputes(2, 50)
    assert [d["id"] for d in page2] == [2]

    summary = page1[0]
    assert summary["category"] == "freelance"
    assert summary["status"] == "open"
    assert int(summary["amount_wei"]) == 10**18
    assert int(summary["created_at"]) > 0


def test_view_config(agent, direct_owner):
    cfg = agent.view_config()
    assert cfg["paused"] is False
    assert cfg["killed"] is False
    assert int(cfg["appeal_window_seconds"]) == 48 * 60 * 60
