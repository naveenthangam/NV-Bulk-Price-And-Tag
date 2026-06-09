/**
 * §2 "How should prices change" — four selectable method cards.
 * Inline SVGs (no icon dependency), matching the app's existing zero-dep style.
 */

import type { PriceMethod } from "@server/types";

interface MethodDef {
  value: PriceMethod;
  title: string;
  desc: string;
  icon: React.ReactNode;
}

const TAG = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20.59 13.41 11 23l-9-9V3h11l7.59 7.59a2 2 0 0 1 0 2.82Z" />
    <circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" />
  </svg>
);
const SLIDERS = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="4" y1="6" x2="20" y2="6" /><circle cx="9" cy="6" r="2.2" fill="#fff" />
    <line x1="4" y1="12" x2="20" y2="12" /><circle cx="15" cy="12" r="2.2" fill="#fff" />
    <line x1="4" y1="18" x2="20" y2="18" /><circle cx="8" cy="18" r="2.2" fill="#fff" />
  </svg>
);
const PENCIL = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);
const UPLOAD = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);
const CHECK = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const METHODS: MethodDef[] = [
  { value: "sale", title: "Create a sale", desc: "Discount % or amount off, shown as a sale price", icon: TAG },
  { value: "rules", title: "Bulk price rules", desc: "Increase, decrease, set, round across products", icon: SLIDERS },
  { value: "individual", title: "Set prices individually", desc: "Type a new price for each variant", icon: PENCIL },
  { value: "csv", title: "Upload a CSV", desc: "Import prices from a spreadsheet", icon: UPLOAD },
];

export function MethodPicker({
  value,
  onChange,
}: {
  value: PriceMethod;
  onChange: (m: PriceMethod) => void;
}) {
  return (
    <div className="bpts-method-grid" role="radiogroup" aria-label="How should prices change">
      {METHODS.map((m) => {
        const active = value === m.value;
        return (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={`bpts-method-card${active ? " bpts-method-card--active" : ""}`}
            onClick={() => onChange(m.value)}
          >
            <span className="bpts-method-card__check">{CHECK}</span>
            <span className="bpts-method-card__icon">{m.icon}</span>
            <span className="bpts-method-card__title">{m.title}</span>
            <span className="bpts-method-card__desc">{m.desc}</span>
          </button>
        );
      })}
    </div>
  );
}
