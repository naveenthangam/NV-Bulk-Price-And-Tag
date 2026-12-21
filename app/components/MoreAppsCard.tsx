/**
 * "More apps by NV Trends" cross-promotion card, shown only at the bottom of
 * the embedded App Home (dashboard). Dismissible; the dismissal is stored in
 * localStorage per shop so it never comes back. Renders nothing until the
 * stored value has been read on the client (no flash, no hydration mismatch).
 */

import { useEffect, useState } from "react";
import { BlockStack, Button, Card, Icon, InlineGrid, InlineStack } from "~/components/ui";

const UTM = "utm_source=nv-bulk-price-editor&utm_medium=in-app&utm_campaign=more-apps";

const APPS = [
  {
    name: "NV Order Editor",
    text: "Edit orders after they are placed, and let customers fix their own.",
    url: "https://apps.shopify.com/nv-order-editor",
    icon: "/app-icons/nv-order-editor-96.png",
  },
  {
    name: "NV Duplicate Order Guard",
    text: "Stop duplicate and risky orders before they ship.",
    url: "https://apps.shopify.com/order-validator",
    icon: "/app-icons/order-validator-96.png",
  },
  {
    name: "NV WhatsApp Chat",
    text: "Let shoppers chat with you on WhatsApp from any page.",
    url: "https://apps.shopify.com/nv-whats-app-chat",
    icon: "/app-icons/nv-whats-app-chat-96.png",
  },
];

export function MoreAppsCard({ shopDomain }: { shopDomain: string }) {
  const storageKey = `nvt-more-apps-dismissed:${shopDomain}`;
  // null = not read yet (server render and first client render).
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(storageKey) === "1");
    } catch {
      // Storage blocked: show the card; dismissal then lasts for this view only.
      setDismissed(false);
    }
  }, [storageKey]);

  if (dismissed !== false) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(storageKey, "1");
    } catch {
      // Ignore: storage unavailable.
    }
  };

  return (
    <Card>
      <div className="bpts-card-stack">
        <InlineStack align="space-between" blockAlign="start" wrap={false}>
          <BlockStack gap="100">
            <h2 className="nv-text--headingMd">More apps by NV Trends</h2>
            <p className="nv-field__help">Built by the same team, billed through Shopify.</p>
          </BlockStack>
          <Button variant="tertiary" size="slim" onClick={dismiss} accessibilityLabel="Dismiss">
            <Icon name="x" size={16} />
          </Button>
        </InlineStack>
        <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
          {APPS.map((app) => (
            <BlockStack key={app.name} gap="100" inlineAlign="start">
              <InlineStack gap="300" blockAlign="center" wrap={false}>
                <img
                  src={app.icon}
                  alt=""
                  width={40}
                  height={40}
                  style={{ borderRadius: 10, flexShrink: 0 }}
                />
                <span className="bpts-how__title">{app.name}</span>
              </InlineStack>
              <span className="nv-field__help">{app.text}</span>
              <a
                href={`${app.url}?${UTM}`}
                target="_blank"
                rel="noopener"
                className="bpts-inline-link"
              >
                View on App Store
              </a>
            </BlockStack>
          ))}
        </InlineGrid>
      </div>
    </Card>
  );
}
