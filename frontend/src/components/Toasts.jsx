import { useEffect, useState } from "react";
import { TOAST_ICONS, subscribeToasts } from "../lib/toast";

/** Renders toast notifications pushed via lib/toast.notify(). */
export function ToastHost() {
  const [list, setList] = useState([]);

  useEffect(() => subscribeToasts((next) => setList([...next])), []);

  return (
    <div className="toast-container">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.type}`}>
          <span aria-hidden="true">{TOAST_ICONS[t.type] || TOAST_ICONS.info}</span> {t.message}
        </div>
      ))}
    </div>
  );
}
