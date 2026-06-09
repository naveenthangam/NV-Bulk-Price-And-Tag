/**
 * In-app visual mock of how an affected product looks on the storefront after
 * the change: new price, struck-through compare-at, and a discount badge.
 * Pure presentational — the wizard computes the sample prices client-side so
 * it updates instantly as the rule changes.
 */

import { BlockStack, Card, Text } from "@shopify/polaris";

export interface PreviewSample {
  title: string;
  image: string | null;
  /** The "before" price shown struck-through (compare-at). null = not on sale. */
  oldPrice: number | null;
  newPrice: number;
}

function money(currency: string, n: number): string {
  return `${currency ? currency + " " : ""}${n.toFixed(2)}`;
}

export function StorefrontPreview({
  currency,
  samples,
}: {
  currency: string;
  samples: PreviewSample[];
}) {
  return (
    <div className="bpts-sf">
      <Card>
        <BlockStack gap="300">
          <Text as="h3" variant="headingSm">
            Storefront preview
          </Text>
          {samples.length === 0 ? (
            <Text as="p" tone="subdued" variant="bodySm">
              Configure the price change to preview how it appears to shoppers.
            </Text>
          ) : (
            <div>
              {samples.map((s, i) => {
                const onSale = s.oldPrice !== null && s.oldPrice > s.newPrice + 0.0001;
                const pct = onSale
                  ? Math.round(((s.oldPrice! - s.newPrice) / s.oldPrice!) * 100)
                  : 0;
                return (
                  <div className="bpts-sf-card" key={i}>
                    {s.image ? (
                      <img className="bpts-sf-card__img" src={s.image} alt="" />
                    ) : (
                      <span className="bpts-sf-card__img" />
                    )}
                    <div className="bpts-sf-card__body">
                      <div className="bpts-sf-card__title">{s.title}</div>
                      <div className="bpts-sf-prices">
                        <span className={onSale ? "bpts-sf-price--new" : "bpts-sf-price--plain"}>
                          {money(currency, s.newPrice)}
                        </span>
                        {onSale && (
                          <span className="bpts-sf-price--old">{money(currency, s.oldPrice!)}</span>
                        )}
                      </div>
                      {onSale ? (
                        <span className="bpts-sf-badge">SAVE {pct}%</span>
                      ) : (
                        <div className="bpts-sf-note">New price</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <Text as="p" tone="subdued" variant="bodySm">
            Illustration only — actual storefront styling depends on your theme.
          </Text>
        </BlockStack>
      </Card>
    </div>
  );
}
