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

/** Full dispute detail: reads get_dispute live, writes via wallet. */
export function DisputeDetail({ id, tick, bump, goto }) {
  const { status, account, provider } = useWallet();
  const [record, setRecord] = useState(null); // null = loading
  const [error, setError] = useState("");
  const [evOpen, setEvOpen] = useState(false);
  const [evDesc, setEvDesc] = useState("");
  const [evUrl, setEvUrl] = useState("");
  const [busyAction, setBusyAction] = useState(""); // "" | "resolve" | "appeal" | "evidence"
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
  const isParty =
    Boolean(account) && (sameAddress(d.claimant, account) || sameAddress(d.respondent, account));
  const canEvidence = isParty && ["open", "appealed"].includes(d.status);
  const appealRemainingMs = Number(d.appeal_deadline ?? 0) * 1000 - nowTs;
  const appealClosed = d.status === "resolved" && appealRemainingMs <= 0;

  async function run(name, fn) {
    if (status !== "connected") {
      notify("Connect your wallet first.", "error");
      return;
    }
    setBusyAction(name);
    try {
      await fn(account, provider);
      notify(
        name === "resolve"
          ? "Verdict reached by AI consensus!"
          : name === "appeal"
            ? "Appeal filed on-chain."
            : "Evidence submitted on-chain.",
        name === "resolve" ? "success" : "success"
      );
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
    });

  const requestResolution = () =>
    run("resolve", (acct, prov) => client.requestResolution(id, acct, prov));

  const appeal = () =>
    run("appeal", (acct, prov) => client.appealVerdict(id, acct, prov));

  const allEvidence = [
    ...(d.claimant_evidence || []).map((e) => ({ ...e, side: "Claimant" })),
    ...(d.respondent_evidence || []).map((e) => ({ ...e, side: "Respondent" })),
  ];

  let actions;
  if (!isParty && ["open", "under_review"].includes(d.status)) {
    actions = (
      <div style={{ fontSize: 12, color: "var(--text3)", lineHeight: 1.7 }}>
        You are not a party to this dispute; the claimant and respondent drive its actions.
      </div>
    );
  } else if (d.status === "open") {
    actions = (
      <>
        <button type="button" className="btn btn-primary" style={{ width: "100%" }} onClick={requestResolution} disabled={Boolean(busyAction)}>
          {"\u26A1"} {busyAction === "resolve" ? "Validators deciding\u2026" : "Request AI Resolution"}
        </button>
        <button type="button" className="btn btn-secondary" style={{ width: "100%", fontSize: 11 }} onClick={() => setEvOpen((v) => !v)}>
          + Submit Evidence
        </button>
      </>
    );
  } else if (d.status === "under_review") {
    actions = (
      <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7, textAlign: "center", padding: "10px 0" }}>
        GenLayer AI validators are currently reviewing this dispute. Resolution is pending consensus.
      </div>
    );
  } else if (d.status === "resolved") {
    actions = (
      <>
        <button
          type="button"
          className="btn btn-warning"
          style={{ width: "100%" }}
          onClick={appeal}
          disabled={Boolean(busyAction) || appealClosed}
        >
          {"\u21A9"} {busyAction === "appeal" ? "Filing appeal\u2026" : appealClosed ? "Appeal closed" : "Appeal Verdict"}
        </button>
        <div style={{ fontSize: 11, color: "var(--text3)", textAlign: "center" }}>
          {appealClosed
            ? "The 48h appeal window has passed; this verdict is final."
            : `Appeals open for ${fmtRemaining(appealRemainingMs)}.`}
        </div>
      </>
    );
  } else if (d.status === "appealed") {
    actions = (
      <>
        <button type="button" className="btn btn-primary" style={{ width: "100%" }} onClick={requestResolution} disabled={Boolean(busyAction)}>
          {"\u26A1"} {busyAction === "resolve" ? "Validators deciding\u2026" : "Re-request Resolution"}
        </button>
        <button type="button" className="btn btn-secondary" style={{ width: "100%", fontSize: 11 }} onClick={() => setEvOpen((v) => !v)}>
          + Submit Evidence
        </button>
      </>
    );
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
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <span className={`category-badge cat-${d.category}`}>
                {CATEGORY_LABEL[d.category] || d.category}
              </span>
              <span className="dispute-id">#{String(d.id).padStart(4, "0")}</span>
              {Number(d.rounds ?? 0) > 0 && (
                <span className="dispute-id">round {Number(d.rounds)}</span>
              )}
            </div>
            <div className="detail-title">{d.title}</div>
            <div className="detail-desc">{d.description}</div>
          </div>

          <div className="card">
            <div className="card-label">Parties Involved</div>
            <div className="parties-grid">
              <div className="party-box">
                <div className="party-role">{"\uD83D\uDFE2"} Claimant</div>
                <div className="party-addr">{d.claimant}</div>
              </div>
              <div className="party-box">
                <div className="party-role">{"\uD83D\uDD34"} Respondent</div>
                <div className="party-addr">{d.respondent}</div>
              </div>
            </div>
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
            <div className="card-label">Evidence Submitted</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <span style={{ fontSize: 12, color: "var(--text3)" }}>
                Both parties can submit evidence while the dispute is open.
              </span>
              {canEvidence && (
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
            <div className="card-label">Dispute Info</div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Status</span>
              <span className={`status-pill status-${d.status}`}>{STATUS_LABEL[d.status] || d.status}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Category</span>
              <span className="sidebar-stat-value">{CATEGORY_LABEL[d.category] || d.category}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Amount at Stake</span>
              <span className="sidebar-stat-value">{fmtGen(d.amount_wei)}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Dispute ID</span>
              <span className="sidebar-stat-value">#{String(d.id).padStart(4, "0")}</span>
            </div>
            <div className="sidebar-stat">
              <span className="sidebar-stat-label">Filed</span>
              <span className="sidebar-stat-value">{timeAgo(d.created_at)}</span>
            </div>
            {Number(d.resolved_at ?? 0) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Resolved</span>
                <span className="sidebar-stat-value">{timeAgo(d.resolved_at)}</span>
              </div>
            )}
            {d.status === "resolved" && Number(d.appeal_deadline ?? 0) > 0 && (
              <div className="sidebar-stat">
                <span className="sidebar-stat-label">Appeal Window</span>
                <span className="sidebar-stat-value">
                  {appealClosed ? "closed" : fmtRemaining(appealRemainingMs)}
                </span>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-label">Actions</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{actions}</div>
          </div>

          <div className="card">
            <div className="card-label">How It Works</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>1. Evidence Submission</strong>
                Both parties submit supporting evidence while the dispute is open.
              </div>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>2. AI Arbitration</strong>
                GenLayer validators powered by LLMs analyze all evidence and reach consensus.
              </div>
              <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)", display: "block", marginBottom: 4 }}>3. Binding Verdict</strong>
                The verdict is recorded on-chain. Either party can appeal within 48 hours of resolution.
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
