/**
 * Inline per-variant price editor used by the wizard's "Set prices
 * individually" method. Controlled by the parent (rows + handlers live in the
 * wizard so the values can flow into the hidden form field and storefront
 * preview).
 */

import { Badge, BlockStack, Button, Card, EmptyState, InlineStack, Text, TextField, Thumbnail } from "@shopify/polaris";

export interface EditorRow {
  id: string;
  title: string;
  sku: string | null;
  productId: string;
  productTitle: string;
  image: string | null;
  priceOriginal: string;
  compareAtOriginal: string | null;
  price: string; // editable
  compareAt: string; // editable
}

export function isRowEdited(r: EditorRow): boolean {
  return r.price !== r.priceOriginal || r.compareAt !== (r.compareAtOriginal ?? "");
}

export function VariantPriceEditor({
  rows,
  currency,
  loading,
  onPick,
  onUpdate,
}: {
  rows: EditorRow[];
  currency: string;
  loading: boolean;
  onPick: () => void;
  onUpdate: (id: string, field: "price" | "compareAt", value: string) => void;
}) {
  const editedCount = rows.filter(isRowEdited).length;

  return (
    <BlockStack gap="300">
      <InlineStack gap="300" blockAlign="center">
        <Button variant={rows.length ? "secondary" : "primary"} onClick={onPick} loading={loading}>
          {rows.length ? "Add / change products" : "Select products"}
        </Button>
        <Text as="span" tone="subdued" variant="bodySm">
          {rows.length} variant{rows.length === 1 ? "" : "s"} selected
          {rows.length > 0 ? ` · ${editedCount} edited` : ""}
        </Text>
      </InlineStack>

      {rows.length > 0 && (
        <Card padding="0">
          <BlockStack gap="0">
            {rows.map((r, i) => {
              const edited = isRowEdited(r);
              return (
                <div
                  key={r.id}
                  className="bpts-edit-row"
                  style={{ borderTop: i === 0 ? "none" : "1px solid #e3e5e8" }}
                >
                  <InlineStack gap="300" blockAlign="center" wrap={false}>
                    {r.image ? (
                      <Thumbnail source={r.image} alt={r.productTitle} size="small" />
                    ) : (
                      <span className="bpts-thumb-empty" />
                    )}
                    <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                      <Text as="p" variant="bodyMd" fontWeight="medium" truncate>
                        {r.productTitle}
                      </Text>
                      <Text as="p" tone="subdued" variant="bodySm">
                        {r.title}
                        {r.sku ? ` · ${r.sku}` : ""} · was {currency} {r.priceOriginal}
                      </Text>
                    </div>
                    <div style={{ width: 130 }}>
                      <TextField
                        label="Price"
                        labelHidden
                        type="number"
                        value={r.price}
                        onChange={(v) => onUpdate(r.id, "price", v)}
                        autoComplete="off"
                        prefix={currency}
                        min={0}
                        step={0.01}
                      />
                    </div>
                    <div style={{ width: 150 }}>
                      <TextField
                        label="Compare at price"
                        labelHidden
                        type="number"
                        value={r.compareAt}
                        onChange={(v) => onUpdate(r.id, "compareAt", v)}
                        autoComplete="off"
                        prefix={currency}
                        placeholder="Compare-at"
                        min={0}
                        step={0.01}
                      />
                    </div>
                    <div style={{ width: 84, textAlign: "right" }}>
                      <Badge tone={edited ? "success" : undefined}>{edited ? "Edited" : "Unedited"}</Badge>
                    </div>
                  </InlineStack>
                </div>
              );
            })}
          </BlockStack>
        </Card>
      )}

      {rows.length === 0 && !loading && (
        <EmptyState
          heading="Set prices one by one"
          action={{ content: "Select products", onAction: onPick }}
          image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
        >
          <p>Pick products, then type a new price and optional compare-at price for each variant.</p>
        </EmptyState>
      )}
    </BlockStack>
  );
}
