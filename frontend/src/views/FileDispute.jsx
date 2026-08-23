import { useState } from "react";
import {
  client,
  fmtGen,
  parseGenToWei,
  TITLE_MIN, TITLE_MAX, DESC_MIN, DESC_MAX,
  EVIDENCE_DESC_MIN, EVIDENCE_DESC_MAX,
} from "../lib/genlayer";
import { useWallet } from "../hooks/useWallet";
import { notify } from "../lib/toast";

const CATEGORIES = [
  { value: "freelance", label: "Freelance / Contract Work" },
  { value: "dao_governance", label: "DAO Governance" },
  { value: "marketplace", label: "Marketplace Transaction" },
];

const BLANK = {
  category: "freelance",
  title: "",
  description: "",
  respondent: "",
  amount: "",
  evidenceDescription: "",
  evidenceUrl: "",
};

/** File a dispute — a real file_dispute write signed by the wallet. */
export function FileDispute({ bump, goto }) {
  const { status, account, provider } = useWallet();
  const [form, setForm] = useState(BLANK);
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const titleOk = form.title.trim().length >= TITLE_MIN && form.title.trim().length <= TITLE_MAX;
  const descOk =
    form.description.trim().length >= DESC_MIN && form.description.trim().length <= DESC_MAX;
  const respondentOk = /^0x[0-9a-fA-F]{40}$/.test(form.respondent.trim());
  const amountWei = parseGenToWei(form.amount);
  const evDesc = form.evidenceDescription.trim();
  const evidenceOk =
    !evDesc ||
    (evDesc.length >= EVIDENCE_DESC_MIN &&
      evDesc.length <= EVIDENCE_DESC_MAX &&
      (!form.evidenceUrl.trim() || /^https?:\/\//.test(form.evidenceUrl.trim())));
  const valid = titleOk && descOk && respondentOk && amountWei != null && evidenceOk;

  async function submit() {
    if (!valid || busy) return;
    if (status !== "connected") {
      notify("Connect your wallet first.", "error");
      return;
    }
    setBusy(true);
    try {
      // The contract rejects a claimant naming themselves; mirror that here
      // so the user learns before paying gas.
      if (form.respondent.trim().toLowerCase() === String(account).toLowerCase()) {
        throw new Error("Respondent must be a different address than yours.");
      }
      const id = await client.fileDispute(
        {
          category: form.category,
          title: form.title.trim(),
          description: form.description.trim(),
          respondent: form.respondent.trim(),
          amountWei: amountWei,
          evidenceDescription: evDesc,
          evidenceUrl: form.evidenceUrl.trim(),
        },
        account,
        provider
      );
      notify(`Dispute #${String(id).padStart(4, "0")} filed on-chain.`, "success");
      setForm(BLANK);
      bump();
      goto("disputes");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="form-card">
      <div className="form-title">File a New Dispute</div>
      <div className="form-subtitle">
        Submit your dispute for AI-powered arbitration. Provide as much detail as
        possible for accurate resolution. Filing is an on-chain transaction signed
        by your wallet.
      </div>

      <div className="form-grid">
        <div className="form-group">
          <label htmlFor="f-category">Dispute Category</label>
          <select id="f-category" value={form.category} onChange={set("category")}>
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label htmlFor="f-amount">Amount at Stake (GEN)</label>
          <input
            id="f-amount"
            type="text"
            inputMode="decimal"
            placeholder="e.g. 1500"
            value={form.amount}
            onChange={set("amount")}
          />
          {form.amount && amountWei == null && (
            <span className="char-hint bad">Enter a GEN amount (up to 6 decimals)</span>
          )}
          {amountWei != null && (
            <span className="char-hint">Locks {fmtGen(amountWei)} as your stake</span>
          )}
        </div>

        <div className="form-group full">
          <label htmlFor="f-title">Dispute Title</label>
          <input
            id="f-title"
            type="text"
            placeholder="Brief, clear title describing the dispute"
            value={form.title}
            onChange={set("title")}
          />
          <span className={`char-hint${titleOk ? "" : " bad"}`}>
            {form.title.trim().length}/{TITLE_MAX}
          </span>
        </div>

        <div className="form-group full">
          <label htmlFor="f-respondent">Respondent Address</label>
          <input
            id="f-respondent"
            type="text"
            placeholder="0x… wallet address of the other party"
            value={form.respondent}
            onChange={set("respondent")}
          />
          {!respondentOk && form.respondent.length > 0 && (
            <span className="char-hint bad">Must be a valid 0x… address (not your own)</span>
          )}
        </div>

        <div className="form-group full">
          <label htmlFor="f-description">Full Description</label>
          <textarea
            id="f-description"
            placeholder={"Describe the dispute in detail: what happened, what was agreed, what went wrong, what outcome you expect\u2026"}
            value={form.description}
            onChange={set("description")}
          />
          <span className={`char-hint${descOk ? "" : " bad"}`}>
            {form.description.trim().length}/{DESC_MAX} (min {DESC_MIN})
          </span>
        </div>

        <div className="form-group full">
          <label htmlFor="f-evidence-desc">Initial Evidence — Description (optional)</label>
          <input
            id="f-evidence-desc"
            type="text"
            placeholder="What does this evidence show?"
            value={form.evidenceDescription}
            onChange={set("evidenceDescription")}
          />
          {evDesc && (
            <span className={`char-hint${evidenceOk ? "" : " bad"}`}>
              {evDesc.length}/{EVIDENCE_DESC_MAX}
            </span>
          )}
        </div>

        <div className="form-group full">
          <label htmlFor="f-evidence-url">Initial Evidence — Source URL (optional)</label>
          <input
            id="f-evidence-url"
            type="text"
            placeholder="https:// link to contracts, screenshots, messages…"
            value={form.evidenceUrl}
            onChange={set("evidenceUrl")}
          />
        </div>
      </div>

      <div className="form-actions">
        <button type="button" className="btn btn-secondary" onClick={() => goto("disputes")}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={submit}>
          {"\u2B21"}{" "}
          {busy
            ? "Waiting for confirmation\u2026"
            : status === "connected"
              ? "Submit to Chain"
              : "Connect Wallet to File"}
        </button>
      </div>
    </div>
  );
}
