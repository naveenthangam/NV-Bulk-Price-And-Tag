/**
 * Premium preview/confirm table (price + tag jobs). Shows each change as
 * old → new inline (struck-through old, bold new, green when a price drops),
 * tag chips, and a "Skipped" badge for invalid rows. Reuses the .bpts-jobs
 * table shell + .bpts-pv* styles in app/styles/app.css.
 */

import { money } from "./helpers";

export type PreviewItem = {
  productTitle: string;
  variantTitle: string | null;
  sku: string | null;
  oldPrice: string | null;
  newPrice: string | null;
  oldCompareAt: string | null;
  newCompareAt: string | null;
  oldTags: string;
  newTags: string;
  note: string;
  skipped: boolean;
};

function isEmpty(v: string | null | undefined): boolean {
  return v === null || v === undefined || v === "";
}

/** old → new, with direction colour on the new value. */
function PriceChange({ oldV, newV }: { oldV: string | null; newV: string | null }) {
  if (isEmpty(newV)) {
    return (
      <span className="bpts-pv-change">
        <span className="bpts-pv-muted">{money(oldV)}</span>
      </span>
    );
  }
  if (isEmpty(oldV)) {
    return (
      <span className="bpts-pv-change">
        <span className="bpts-pv-new">{money(newV)}</span>
      </span>
    );
  }
  const oldNum = parseFloat(oldV as string);
  const newNum = parseFloat(newV as string);
  const dir =
    !Number.isNaN(oldNum) && !Number.isNaN(newNum)
      ? newNum < oldNum
        ? "down"
        : newNum > oldNum
          ? "up"
          : ""
      : "";
  return (
    <span className="bpts-pv-change">
      <span className="bpts-pv-old">{money(oldV)}</span>
      <span className="bpts-pv-arrow" aria-hidden="true">
        →
      </span>
      <span className={`bpts-pv-new${dir ? ` bpts-pv-new--${dir}` : ""}`}>{money(newV)}</span>
    </span>
  );
}

function Tags({ tags }: { tags: string }) {
  const arr = tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (arr.length === 0) return <span className="bpts-pv-muted">—</span>;
  return (
    <span className="bpts-pv-tags">
      {arr.map((t, i) => (
        <span key={i} className="bpts-tag">
          {t}
        </span>
      ))}
    </span>
  );
}

export function PreviewTable({ items, isTagJob }: { items: PreviewItem[]; isTagJob: boolean }) {
  return (
    <div className="bpts-jobs-wrap">
      <table className="bpts-jobs">
        <thead>
          {isTagJob ? (
            <tr>
              <th>Product</th>
              <th>Current tags</th>
              <th>New tags</th>
              <th>Notes</th>
            </tr>
          ) : (
            <tr>
              <th>Product</th>
              <th>Variant</th>
              <th>SKU</th>
              <th>Price</th>
              <th>Compare-at</th>
              <th>Notes</th>
            </tr>
          )}
        </thead>
        <tbody>
          {items.map((i, idx) => (
            <tr key={idx} className={i.skipped ? "bpts-pv-row--skipped" : undefined}>
              <td className="bpts-pv-product">
                <span className="bpts-pv-title">{i.productTitle}</span>
                {i.skipped && <span className="bpts-pv-skip-badge">Skipped</span>}
              </td>
              {isTagJob ? (
                <>
                  <td className="bpts-pv-tagcell">
                    <Tags tags={i.oldTags} />
                  </td>
                  <td className="bpts-pv-tagcell">
                    <Tags tags={i.newTags} />
                  </td>
                </>
              ) : (
                <>
                  <td>{i.variantTitle ?? "—"}</td>
                  <td>{i.sku ?? "—"}</td>
                  <td>
                    <PriceChange oldV={i.oldPrice} newV={i.newPrice} />
                  </td>
                  <td>
                    <PriceChange oldV={i.oldCompareAt} newV={i.newCompareAt} />
                  </td>
                </>
              )}
              <td className={`bpts-pv-note${i.skipped ? " bpts-pv-note--error" : ""}`}>{i.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
