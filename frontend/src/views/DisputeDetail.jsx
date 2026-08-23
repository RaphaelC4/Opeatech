import { useEffect, useState } from "react";
import {
  client,
  fmtGen,
  fmtRemaining,
  timeAgo,
  sameAddress,
  EVIDENCE_DESC_MIN,
  EVIDENCE_DESC_MAX,
} from "../lib/genlayer";
import { shortAddress } from "../lib/wallet";
import { useWallet } from "../hooks/useWallet";
import { notify } from "../lib/toast";
import { CATEGORY_LABEL, STATUS_LABEL } from "../lib/labels";
import { useClock } from "../lib/useClock";

const VERDICT_VIEW = {
  CLAIMANT_WINS: { cls: "verdict-win", label: "\u2713 Claimant Wins" },
  RESPONDENT_WINS: { cls: "verdict-lose", label: "\u2717 Respondent Wins" },
  SPLIT_DECISION: { cls: "verdict-split", label: "\u2696 Split Decision" },
  DISMISSED: { cls: "verdict-dismissed", label: "\u2014 Dismissed" },
};

const N = (v) => Number(v ?? 0);

/** Expected split at execution, straight from the contract's rule. */
function previewPayout(d) {
  const sc = N(d.claimant_stake_wei);
  const sr = N(d.respondent_stake_wei);
  const xc = N(d.extra_claimant_wei);
  const xr = N(d.extra_respondent_wei);
  if (d.verdict === "CLAIMANT_WINS") return `${fmtGen(sc + sr + xc + xr)} \u2192 claimant`;
  if (d.verdict === "RESPONDENT_WINS") return `${fmtGen(sc + sr + xc + xr)} \u2192 respondent`;
  return `each reclaims own (${fmtGen(sc + xc)} / ${fmtGen(sr + xr)})`;
}

/** Full dispute detail: reads get_dispute live, writes via wallet. */
export function DisputeDetail({ id, tick, bump, goto }) {
  const { status, account, provider } = useWallet();
  const [record, setRecord] = useState(null); // null = loading
  const [error, setError] = useState("");
  const [evOpen, setEvOpen] = useState(false);
  const [evDesc, setEvDesc] = useState("");
  const [evUrl, setEvUrl] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const nowTs = useClock();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setError("");
        const rec = await client.getDispute(id);
        if (cancelled) return;
        if (!rec || Object.keys(rec).length === 0) {
          setRecord({});
          setError(`Dispute #${id} does not exist on this contract.`);
        } else {
          setRecord(rec);
        }
      } catch (err) {
        if (!cancelled) {
          setRecord({});
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, tick]);

  if (record === null) {
    return <div className="empty-state"><p>Reading chain{"\u2026"}</p></div>;
  }
  if (error && Object.keys(record).length === 0) {
    return (
      <div>
        <div className="detail-back" onClick={() => goto("disputes")} role="button" tabIndex={0}>
          {"\u2190"} Back to disputes
        </div>
        <div className="empty-state"><h3>Not found</h3><p>{error}</p></div>
      </div>
    );
  }

  const d = record;
  const isClaimant = Boolean(account) && sameAddress(d.claimant, account);
  const isRespondent = Boolean(account) && sameAddress(d.respondent, account);
  const isParty = isClaimant || isRespondent;
  const joined = Boolean(d.joined);
  const executed = Boolean(d.executed);
  const defaulted = Boolean(d.defaulted);
  const amountWei = N(d.amount_wei);
  const evidenceClosedMs = N(d.evidence_deadline) * 1000 - nowTs;
  const evidenceClosed = evidenceClosedMs <= 0;
  const appealOpenMs = N(d.appeal_deadline) * 1000 - nowTs;

  async function run(name, fn, successMsg) {
    if (status !== "connected") {
      notify("Connect your wallet first.", "error");
      return;
    }
    setBusyAction(name);
    try {
      await fn(account, provider);
      notify(successMsg, "success");
      setEvOpen(false);
      setEvDesc("");
      setEvUrl("");
      bump();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusyAction("");
    }
  }

  const submitEvidence = () =>
    run("evidence", async (acct, prov) => {
      const desc = evDesc.trim();
      if (!(EVIDENCE_DESC_MIN <= desc.length && desc.length <= EVIDENCE_DESC_MAX)) {
        throw new Error(`Description must be ${EVIDENCE_DESC_MIN}-${EVIDENCE_DESC_MAX} characters.`);
      }
      const url = evUrl.trim();
      if (url && !/^https?:\/\//.test(url)) {
        throw new Error("URL must start with http:// or https://");
      }
      await client.submitEvidence(id, desc, url, acct, prov);
    }, "Evidence submitted on-chain.");

  const requestResolution = () =>
    run("resolve", (acct, prov) => client.requestResolution(id, acct, prov),
      "Verdict reached by AI consensus!");

  const join = () =>
    run("join", (acct, prov) => client.joinDispute(id, amountWei, acct, prov),
      `Joined — ${fmtGen(amountWei)} locked as your stake.`);

  const recordDefault = () =>
    run("default", (acct, prov) => client.defaultJudgment(id, acct, prov),
      "Default judgment recorded.");

  const executeRuling = () =>
    run("execute", (acct, prov) => client.executeRuling(id, acct, prov),
      "Ruling executed — payouts sent.");

  const appeal = () =>
    run("appeal", (acct, prov) => client.appealVerdict(id, amountWei, acct, prov),
      `Appeal filed — ${fmtGen(amountWei)} deposited.`);

  const allEvidence = [
    ...(d.claimant_evidence || []).map((e) => ({ ...e, side: "Claimant" })),
    ...(d.respondent_evidence || []).map((e) => ({ ...e, side: "Respondent" })),
  ];

  // ── Actions panel ──────────────────────────────────────────────────────
  const btns = [];
  let note = "";

  if (d.status === "open" && !joined) {
    if (isRespondent) {
      btns.push(
        <button key="join" type="button" className="btn btn-primary" style={{ width: "100%" }}
          onClick={join} disabled={Boolean(busyAction)}>
          {"\u2B21"} {busyAction === "join" ? "Locking stake\u2026" : `Join & lock ${fmtGen(amountWei)}`}
        </button>
      );
    } else {
      note = `Waiting for the respondent to join and lock ${fmtGen(amountWei)}.`;
    }
    if (evidenceClosed) {
      btns.push(
        <button key="default" type="button" className="btn btn-warning" style={{ width: "100%" }}
          onClick={recordDefault} disabled={Boolean(busyAction)}>
          {"\u2696"} {busyAction === "default" ? "Recording\u2026" : "Record Default Judgment"}
        </button>
      );
    } else if (!isRespondent) {
      note += evidenceOpenText(evidenceClosedMs);
    }
    if (isParty && !evidenceClosed) {
      btns.push(evidenceButton());
    }
  } else if (d.status === "open" && joined) {
    if (isParty) {
      btns.push(
        <button key="resolve" type="button" className="btn btn-primary" style={{ width: "100%" }}
          onClick={requestResolution} disabled={Boolean(busyAction)}>
          {"\u26A1"} {busyAction === "resolve" ? "Validators deciding\u2026" : "Request AI Resolution"}
        </button>,
        evidenceButton()
      );
    } else {
      note = "Both stakes are locked. The parties can request AI resolution.";
    }
  } else if (d.status === "under_review") {
    note = "GenLayer AI validators are currently reviewing this dispute. Resolution is pending consensus.";
  } else if (d.status === "resolved") {
    if (executed) {
      note = `Settled. ${fmtGen(N(d.payout_claimant_wei))} paid to claimant, ${fmtGen(N(d.payout_respondent_wei))} to respondent.`;
    } else if (appealOpenMs > 0) {
      if (isParty) {
        btns.push(
          <button key="appeal" type="button" className="btn btn-warning" style={{ width: "100%" }}
            onClick={appeal} disabled={Boolean(busyAction)}>
            {"\u21A9"} {busyAction === "appeal" ? "Depositing\u2026" : `Appeal — lock ${fmtGen(amountWei)}`}
          </button>
        );
      }
      note = `Final in ${fmtRemaining(appealOpenMs)}. ${
        isParty ? `Appealing costs another ${fmtGen(amountWei)}; the final winner sweeps it.` : "Then anyone can execute the ruling."
      }`;
    } else {
      btns.push(
        <button key="execute" type="button" className="btn btn-success" style={{ width: "100%" }}
          onClick={executeRuling} disabled={Boolean(busyAction)}>
          {"\u26A1"} {busyAction === "execute" ? "Executing\u2026" : "Execute Ruling"}
        </button>
      );
      note = `Window closed. Pays: ${previewPayout(d)}.`;
    }
  } else if (d.status === "appealed") {
    if (isParty) {
      btns.push(
        <button key="reresolve" type="button" className="btn btn-primary" style={{ width: "100%" }}
          onClick={requestResolution} disabled={Boolean(busyAction)}>
          {"\u26A1"} {busyAction === "resolve" ? "Validators deciding\u2026" : "Re-request Resolution"}
        </button>,
        evidenceButton()
      );
    } else {
      note = "Under appeal; a party will trigger the next AI round.";
    }
  }

  function evidenceButton() {
    return (
      <button key="evidence" type="button" className="btn btn-secondary" style={{ width: "100%", fontSize: 11 }}
        onClick={() => setEvOpen((v) => !v)}>
        + Submit Evidence
      </button>
    );
  }

  function evidenceOpenText(ms) {
    return ` Evidence open for ${fmtRemaining(ms)}.`;
  }

  return (
    <div>
      <div className="detail-back" onClick={() => goto("disputes")} role="button" tabIndex={0}
        onKeyDown={(e) => e.key === "Enter" && goto("disputes")}>
        {"\u2190"} Back to disputes
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <div className="card">
            <div className="card-label">Dispute Overview</div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
              <span className={`category-badge cat-${d.category}`}>
                {CATEGORY_LABEL[d.category] || d.category}
              </span>
              <span className="dispute-id">#{String(d.id).padStart(4, "0")}</span>
              {N(d.rounds) > 0 && <span className="dispute-id">round {N(d.rounds)}</span>}
              {defaulted && <span className="status-pill status-appealed">default win</span>}
              {executed && <span className="status-pill status-resolved">settled</span>}
            </div>
            <div className="detail-title">{d.title}</div>
            <div className="detail-desc">{d.description}</div>
          </div>

          {(d.status === "resolved" || d.verdict) && (
            <div className="card">
              <div className="card-label">AI Arbitration Verdict</div>
              <div className={`verdict-box ${VERDICT_VIEW[d.verdict]?.cls || "verdict-dismissed"}`}>
                <div className="verdict-label">
                  {VERDICT_VIEW[d.verdict]?.label || d.verdict || "—"}
                  {d.status === "appealed" && <span className="dispute-id"> · under appeal</span>}
                </div>
                <div className="verdict-reasoning">{d.reasoning || "No reasoning recorded."}</div>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-label">Parties Involved</div>
            <div className="parties-grid">
              <div className="party-box">
                <div className="party-role">{"\uD83D\uDFE2"} Claimant</div>
                <div className="party-addr">{d.claimant}</div>
              </div>
              <div className="party-box">
                <div className="party-role">{"\uD83D\uDD34"} Respondent{joined ? " · joined" : ""}</div>
                <div className="party-addr">{d.respondent}</div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-label">Evidence Submitted</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8 }}>
              <span style={{ fontSize: 12, color: "var(--text3)" }}>
                Parties can submit evidence while the case is open and the round's window is running.
              </span>
              {isParty && ["open", "appealed"].includes(d.status) && !evidenceClosed && (
                <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: "6px 14px" }} onClick={() => setEvOpen((v) => !v)}>
                  + Add Evidence
                </button>
              )}
            </div>

            {evOpen && (
              <div className="evidence-form open">
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="e-desc">Evidence Description</label>
                    <textarea
                      id="e-desc"
                      placeholder="Describe your evidence…"
                      value={evDesc}
                      onChange={(e) => setEvDesc(e.target.value)}
                      style={{ minHeight: 70 }}
                    />
                    <span className={`char-hint${evDesc.trim().length >= EVIDENCE_DESC_MIN ? "" : " bad"}`}>
                      {evDesc.trim().length}/{EVIDENCE_DESC_MAX} (min {EVIDENCE_DESC_MIN})
                    </span>
                  </div>
                  <div className="form-group">
                    <label htmlFor="e-url">Source URL</label>
                    <input
                      id="e-url"
                      type="text"
                      placeholder="https://…"
                      value={evUrl}
                      onChange={(e) => setEvUrl(e.target.value)}
                    />
                  </div>
                </div>
                <div style={{ marginTop: 10, display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setEvOpen(false)}>Cancel</button>
                  <button type="button" className="btn btn-primary" disabled={busyAction === "evidence"} onClick={submitEvidence}>
                    {busyAction === "evidence" ? "Submitting\u2026" : "Submit Evidence"}
                  </button>
                </div>
              </div>
            )}

            {allEvidence.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text3)", padding: "12px 0" }}>
                No evidence submitted yet.
              </div>
            ) : (
              <div className="evidence-list" style={{ marginTop: 8 }}>
                {allEvidence.map((e, i) => (
                  <div key={`${e.side}-${i}`} className="evidence-item">
                    <div className="evidence-header">
                      <span className="evidence-by">
                        {e.side} · {shortAddress(e.submitter)}
                      </span>
                      <span style={{ fontSize: 10, color: "var(--text3)" }}>{timeAgo(e.submitted_at)}</span>
                    </div>
                    <div className="evidence-desc">{e.description}</div>
                    {e.url && <div className="evidence-url">{"\uD83D\uDD17"} {e.url}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {busyAction === "resolve" && (
            <div className="ai-thinking show">
              <div className="thinking-dots"><span /><span /><span /></div>
              GenLayer AI validators are analyzing evidence and reaching consensus…
            </div>
          )}
        </div>

        <div className="detail-sidebar">
          <div className="card">
            <div className="card-label">Escrow</div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Disputed amount</span>
              <span className="sidebar-stat-value">{fmtGen(amountWei)}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Claimant stake</span>
              <span className="sidebar-stat-value">{fmtGen(N(d.claimant_stake_wei))}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Respondent stake</span>
              <span className="sidebar-stat-value">
                {joined ? fmtGen(N(d.respondent_stake_wei)) : "not joined"}
              </span>
            </div>
            {N(d.extra_claimant_wei) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Claimant appeal deposits</span>
                <span className="sidebar-stat-value">{fmtGen(N(d.extra_claimant_wei))}</span>
              </div>
            )}
            {N(d.extra_respondent_wei) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Respondent appeal deposits</span>
                <span className="sidebar-stat-value">{fmtGen(N(d.extra_respondent_wei))}</span>
              </div>
            )}
            {!executed && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Total locked</span>
                <span className="sidebar-stat-value">{fmtGen(totalLockedLocal())}</span>
              </div>
            )}
            {executed && (
              <>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Paid to claimant</span>
                  <span className="sidebar-stat-value">{fmtGen(N(d.payout_claimant_wei))}</span>
                </div>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Paid to respondent</span>
                  <span className="sidebar-stat-value">{fmtGen(N(d.payout_respondent_wei))}</span>
                </div>
              </>
            )}
          </div>

          <div className="card">
            <div className="card-label">Actions</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {btns.length > 0 ? btns : <div style={{ fontSize: 12, color: "var(--text3)" }}>No actions available.</div>}
            </div>
            {note && (
              <div style={{ fontSize: 11, color: "var(--text3)", lineHeight: 1.7, textAlign: "center", marginTop: 8 }}>
                {note}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-label">Status</div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">State</span>
              <span className={`status-pill status-${d.status}`}>{STATUS_LABEL[d.status] || d.status}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Category</span>
              <span className="sidebar-stat-value">{CATEGORY_LABEL[d.category] || d.category}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Filed</span>
              <span className="sidebar-stat-value">{timeAgo(d.created_at)}</span>
            </div>
            {N(d.resolved_at ?? 0) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Resolved</span>
                <span className="sidebar-stat-value">{timeAgo(d.resolved_at)}</span>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-label">How It Works</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>1. Stakes locked</strong>
                The claimant locks the disputed amount when filing; the respondent matches it by joining or loses by default.
              </div>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>2. AI Arbitration</strong>
                GenLayer validators powered by LLMs analyze all evidence and reach consensus.
              </div>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>3. Execution</strong>
                After the 48h window anyone executes: winner sweeps both stakes plus lost appeals; splits refund everyone.
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  function totalLockedLocal() {
    return N(d.claimant_stake_wei) + N(d.respondent_stake_wei) +
      N(d.extra_claimant_wei) + N(d.extra_respondent_wei);
  }
}
