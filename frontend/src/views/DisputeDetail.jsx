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
  if (d.verdict === "CLAIMANT_WINS") return `${fmtGen(sc + sr)} \u2192 claimant`;
  if (d.verdict === "RESPONDENT_WINS") return `${fmtGen(sc + sr)} \u2192 respondent`;
  return `each reclaims own (${fmtGen(sc)} / ${fmtGen(sr)})`;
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
    return (
      <div aria-busy="true">
        <div className="skl-row"><div className="skeleton skl-line w-40" /><div className="skeleton skl-line w-60" /></div>
        <div className="skl-row"><div className="skeleton skl-line w-75" /><div className="skeleton skl-line w-40" /></div>
      </div>
    );
  }
  if (error && Object.keys(record).length === 0) {
    return (
      <div>
        <button type="button" className="detail-back" onClick={() => goto("disputes")}>
          {"\u2190"} Back to disputes
        </button>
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
  const readyClaimant = Boolean(d.ready_claimant);
  const readyRespondent = Boolean(d.ready_respondent);
  const bothReady = readyClaimant && readyRespondent;
  const windowClosedForRuling = evidenceClosed || bothReady;
  const hasSignaled = (isClaimant && readyClaimant) || (isRespondent && readyRespondent);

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
      if (url) {
        if (!url.startsWith("https://")) {
          throw new Error("Evidence URL must be https:// (private hosts blocked)");
        }
        if (url.includes(" ")) throw new Error("Evidence URL must not contain spaces");
      }
      await client.submitEvidence(id, desc, url, acct, prov);
    }, "Evidence submitted.");

  const requestResolution = () =>
    run("resolve", (acct, prov) => client.requestResolution(id, acct, prov),
      "Verdict reached.");

  const join = () =>
    run("join", (acct, prov) => client.joinDispute(id, amountWei, acct, prov),
      `Joined — ${fmtGen(amountWei)} locked as your stake.`);

  const recordDefault = () =>
    run("default", (acct, prov) => client.defaultJudgment(id, acct, prov),
      "Default judgment recorded.");

  const signalReady = () =>
    run("ready", (acct, prov) => client.signalReady(id, acct, prov),
      "Ready signaled — waiting for counterparty.");

  const executeRuling = () =>
    run("execute", (acct, prov) => client.executeRuling(id, acct, prov),
      "Ruling executed — payouts sent.");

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
        <button key="join" type="button" className="btn btn-primary btn-block"
          onClick={join} disabled={Boolean(busyAction)}>
          {busyAction === "join" ? "Locking stake\u2026" : `Join & lock ${fmtGen(amountWei)}`}
        </button>
      );
    } else {
      note = `Waiting for the respondent to join and lock ${fmtGen(amountWei)}.`;
    }
    if (evidenceClosed) {
      btns.push(
        <button key="default" type="button" className="btn btn-warning btn-block"
          onClick={recordDefault} disabled={Boolean(busyAction)}>
          {busyAction === "default" ? "Recording\u2026" : "Record Default Judgment"}
        </button>
      );
    }
    if (isParty && !evidenceClosed) {
      btns.push(evidenceButton());
    }
  } else if (d.status === "open" && joined) {
    if (isParty) {
      if (windowClosedForRuling) {
        btns.push(
          <button key="resolve" type="button" className="btn btn-primary btn-block"
            onClick={requestResolution} disabled={Boolean(busyAction)}>
            {busyAction === "resolve" ? "Validators deciding\u2026" : "Request AI Resolution"}
          </button>
        );
        if (!bothReady && !evidenceClosed) {
          btns.push(evidenceButton());
        }
      } else {
        // window still open and not both ready — enforce full window
        if (!hasSignaled) {
          btns.push(
            <button key="ready" type="button" className="btn btn-secondary btn-block"
              onClick={signalReady} disabled={Boolean(busyAction)}>
              {busyAction === "ready" ? "Signaling\u2026" : "Signal Ready to Close Evidence Early"}
            </button>
          );
        } else {
          note = "You have signaled ready. Waiting for counterparty to agree to close early — or until the evidence window elapses.";
        }
        if (!evidenceClosed && !bothReady) {
          btns.push(evidenceButton());
        }
        if (!note) {
          note = `Evidence window open for ${fmtRemaining(evidenceClosedMs)}. Both parties must signal ready to request a ruling early.`;
        }
      }
    } else {
      note = windowClosedForRuling
        ? "Both stakes are locked. The parties can request AI resolution."
        : `Evidence window open for ${fmtRemaining(evidenceClosedMs)}. Ruling requires full window or mutual early close.`;
    }
  } else if (d.status === "under_review") {
    note = "GenLayer AI validators are reviewing this dispute; resolution is pending consensus.";
  } else if (d.status === "resolved") {
    if (executed) {
      note = `Settled. ${fmtGen(N(d.payout_claimant_wei))} paid to claimant, ${fmtGen(N(d.payout_respondent_wei))} to respondent.`;
    } else {
      btns.push(
        <button key="execute" type="button" className="btn btn-success btn-block"
          onClick={executeRuling} disabled={Boolean(busyAction)}>
          {busyAction === "execute" ? "Executing\u2026" : "Execute Ruling"}
        </button>
      );
      note = `Single final ruling — settleable now by anyone. Pays: ${previewPayout(d)}.`;
    }
  }

  function evidenceButton() {
    return (
      <button key="evidence" type="button" className="btn btn-secondary btn-block btn-sm"
        onClick={() => setEvOpen((v) => !v)}>
        + Submit Evidence
      </button>
    );
  }

  return (
    <article>
      <button type="button" className="detail-back" onClick={() => goto("disputes")}>
        {"\u2190"} Back to disputes
      </button>

      <div className="detail-grid">
        <div className="detail-main">
          <section className="card">
            <div className="card-label">Dispute Overview</div>
            <div className="badges-row">
              <span className={`category-badge cat-${d.category}`}>
                {CATEGORY_LABEL[d.category] || d.category}
              </span>
              <span className="dispute-id">#{String(d.id).padStart(4, "0")}</span>
              {N(d.rounds) > 0 && <span className="dispute-id">round {N(d.rounds)}</span>}
              {defaulted && <span className="chip chip-yellow">default win</span>}
              {executed && <span className="chip chip-green">settled</span>}
            </div>
            <h1 className="detail-title">{d.title}</h1>
            <p className="detail-desc">{d.description}</p>
          </section>

          {(d.status === "resolved" || d.verdict) && (
            <section className="card">
              <div className="card-label">AI Arbitration Verdict</div>
              <div className={`verdict-box ${VERDICT_VIEW[d.verdict]?.cls || "verdict-dismissed"}`}>
                <div className="verdict-label">
                  {VERDICT_VIEW[d.verdict]?.label || d.verdict || "\u2014"}
                  {d.status === "resolved" && !executed && (
                    <span className="dispute-id"> · final, settleable now</span>
                  )}
                </div>
                <div className="verdict-reasoning">{d.reasoning || "No reasoning recorded."}</div>
              </div>
            </section>
          )}

          <section className="card">
            <div className="card-label">Parties Involved</div>
            <div className="parties-grid">
              <div className="party-box">
                <div className="party-role"><span className="party-dot dot-ok" />Claimant</div>
                <div className="party-addr">{d.claimant}</div>
              </div>
              <div className="party-box">
                <div className="party-role"><span className="party-dot dot-danger" />Respondent{joined ? " · joined" : ""}</div>
                <div className="party-addr">{d.respondent}</div>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="card-label">Evidence Submitted</div>
            <div className="evidence-head-row">
              <span className="note-quiet">
                Validators fetch linked sources themselves at ruling time — judge-worthy evidence points at a real page.
              </span>
              {isParty && d.status === "open" && !evidenceClosed && !bothReady && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEvOpen((v) => !v)}>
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
                <div className="mini-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setEvOpen(false)}>Cancel</button>
                  <button type="button" className="btn btn-primary" disabled={busyAction === "evidence"} onClick={submitEvidence}>
                    {busyAction === "evidence" ? "Submitting\u2026" : "Submit Evidence"}
                  </button>
                </div>
              </div>
            )}

            {allEvidence.length === 0 ? (
              <p className="note-quiet">No evidence submitted yet.</p>
            ) : (
              <div className="evidence-list u-mt-sm">
                {allEvidence.map((e, i) => (
                  <div key={`${e.side}-${i}`} className="evidence-item">
                    <div className="evidence-header">
                      <span className="evidence-by">
                        {e.side} · {shortAddress(e.submitter)}
                      </span>
                      <span className="evidence-ts">{timeAgo(e.submitted_at)}</span>
                    </div>
                    <div className="evidence-desc">{e.description}</div>
                    {e.url && <div className="evidence-url">{"\u2197"} {e.url}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>

          {busyAction === "resolve" && (
            <div className="ai-thinking" role="status">
              <div className="thinking-dots"><span /><span /><span /></div>
              GenLayer AI validators are fetching the linked evidence and reaching consensus…
            </div>
          )}
        </div>

        <aside className="detail-sidebar">
          <section className="card">
            <div className="card-label">Escrow</div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Disputed amount</span>
              <span className="sidebar-stat-value data">{fmtGen(amountWei)}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Claimant stake</span>
              <span className="sidebar-stat-value data">{fmtGen(N(d.claimant_stake_wei))}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Respondent stake</span>
              <span className="sidebar-stat-value data">
                {joined ? fmtGen(N(d.respondent_stake_wei)) : "not joined"}
              </span>
            </div>
            {!executed && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Total locked</span>
                <span className="sidebar-stat-value data">{fmtGen(totalLockedLocal())}</span>
              </div>
            )}
            {executed && (
              <>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Paid to claimant</span>
                  <span className="sidebar-stat-value data">{fmtGen(N(d.payout_claimant_wei))}</span>
                </div>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Paid to respondent</span>
                  <span className="sidebar-stat-value data">{fmtGen(N(d.payout_respondent_wei))}</span>
                </div>
              </>
            )}
          </section>

          <section className="card">
            <div className="card-label">Actions</div>
            <div className="action-stack">
              {btns.length > 0 ? btns : <p className="note-quiet">No actions available.</p>}
            </div>
            {note && <p className="panel-note">{note}</p>}
          </section>

          <section className="card">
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
            {d.status === "open" && N(d.evidence_deadline) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Evidence window</span>
                <span className="sidebar-stat-value">
                  {bothReady ? "closed early (both ready)" : evidenceClosed ? "closed" : fmtRemaining(evidenceClosedMs)}
                </span>
              </div>
            )}
            {d.status === "open" && joined && (
              <>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Claimant ready</span>
                  <span className="sidebar-stat-value">{readyClaimant ? "yes" : "no"}</span>
                </div>
                <div className="sidebar-stat">
                  <span className="sidebar-stat-label">Respondent ready</span>
                  <span className="sidebar-stat-value">{readyRespondent ? "yes" : "no"}</span>
                </div>
              </>
            )}
          </section>

          <section className="card">
            <div className="card-label">How It Works</div>
            <div className="how-list">
              <p className="how-step">
                <strong>1. Stakes locked</strong>
                The claimant locks the disputed amount when filing; the respondent matches it by joining or loses by default.
              </p>
              <p className="how-step">
                <strong>2. Verified AI Arbitration</strong>
                Validators fetch the linked evidence themselves and reach consensus on a single final ruling.
              </p>
              <p className="how-step">
                <strong>3. Instant Settlement</strong>
                Anyone can execute immediately: the winner sweeps both stakes; splits and dismissals refund everyone their own.
              </p>
            </div>
          </section>
        </aside>
      </div>
    </article>
  );

  function totalLockedLocal() {
    return N(d.claimant_stake_wei) + N(d.respondent_stake_wei);
  }
}
