import { fmtGen, timeAgo } from "../lib/genlayer";
import { shortAddress } from "../lib/wallet";
import { CATEGORY_LABEL, STATUS_LABEL } from "../lib/labels";

/** One dispute row in a ledger — summary record from get_disputes. */
export function DisputeCard({ dispute, onOpen }) {
  const d = dispute;
  const evidenceCount =
    Number(d.claimant_evidence_count ?? 0) + Number(d.respondent_evidence_count ?? 0);
  return (
    <article
      className="dispute-card"
      onClick={() => onOpen(Number(d.id))}
      role="button"
      tabIndex={0}
      aria-label={`Dispute #${String(d.id).padStart(4, "0")}: ${d.title}`}
      onKeyDown={(e) => e.key === "Enter" && onOpen(Number(d.id))}
    >
      <div>
        <div className="dispute-card-top">
          <span className="dispute-id">#{String(d.id).padStart(4, "0")}</span>
          <span className={`category-badge cat-${d.category}`}>
            {CATEGORY_LABEL[d.category] || d.category}
          </span>
          <span className="dispute-id">{timeAgo(d.created_at)}</span>
        </div>
        <h3 className="dispute-title">{d.title}</h3>
        <div className="dispute-meta">
          <span className="meta-item"><span className="meta-k">Locked</span> {fmtGen(Number(d.locked_wei ?? 0))}</span>
          <span className="meta-item"><span className="meta-k">Evidence</span> {evidenceCount}</span>
          <span className="meta-item">
            {shortAddress(d.claimant)} vs {shortAddress(d.respondent)}
          </span>
        </div>
      </div>
      <div className="dispute-card-right">
        <span className={`status-pill status-${d.status}`}>
          {STATUS_LABEL[d.status] || d.status}
        </span>
        {Boolean(d.executed) && <span className="chip chip-green">settled</span>}
        {!d.executed && Boolean(d.defaulted) && <span className="chip chip-yellow">default win</span>}
        {d.status === "open" && !d.joined && <span className="chip">awaiting respondent</span>}
        <span className="amount-tag">{fmtGen(d.amount_wei)}</span>
      </div>
    </article>
  );
}
