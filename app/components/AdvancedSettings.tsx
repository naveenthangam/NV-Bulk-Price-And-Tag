/**
 * §5 Advanced settings (optional): tags applied while the change is active and
 * (Phase F) blocking discount codes. Collapsible — collapsed by default.
 */

import { useState } from "react";
import { Banner, BlockStack, Button, Checkbox, Collapsible, InlineStack, Text, TextField } from "@shopify/polaris";

export interface AdvancedState {
  addTagsEnabled: boolean;
  addTags: string;
  removeTagsEnabled: boolean;
  removeTags: string;
  blockDiscounts: boolean;
}

export function AdvancedSettings({
  state,
  onChange,
}: {
  state: AdvancedState;
  onChange: (patch: Partial<AdvancedState>) => void;
}) {
  const [open, setOpen] = useState(false);
  const activeCount =
    (state.addTagsEnabled ? 1 : 0) +
    (state.removeTagsEnabled ? 1 : 0) +
    (state.blockDiscounts ? 1 : 0);

  return (
    <BlockStack gap="300">
      <InlineStack align="space-between" blockAlign="center">
        <Text as="span" variant="bodyMd" fontWeight="medium">
          Advanced settings{activeCount > 0 ? ` · ${activeCount} on` : ""}
        </Text>
        <Button
          variant="plain"
          disclosure={open ? "up" : "down"}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Hide" : "Show"}
        </Button>
      </InlineStack>

      <Collapsible id="bpts-advanced" open={open}>
        <BlockStack gap="400">
          <BlockStack gap="200">
            <Checkbox
              label="Add tags while the price change is active"
              checked={state.addTagsEnabled}
              onChange={(v) => onChange({ addTagsEnabled: v })}
              helpText="Tags are added when the change applies and removed automatically on revert."
            />
            {state.addTagsEnabled && (
              <TextField
                label="Tags to add"
                labelHidden
                value={state.addTags}
                onChange={(v) => onChange({ addTags: v })}
                autoComplete="off"
                placeholder="on-sale, summer-2026"
                helpText="Comma-separated"
              />
            )}
          </BlockStack>

          <BlockStack gap="200">
            <Checkbox
              label="Remove tags while the price change is active"
              checked={state.removeTagsEnabled}
              onChange={(v) => onChange({ removeTagsEnabled: v })}
              helpText="Removed tags are restored automatically on revert."
            />
            {state.removeTagsEnabled && (
              <TextField
                label="Tags to remove"
                labelHidden
                value={state.removeTags}
                onChange={(v) => onChange({ removeTags: v })}
                autoComplete="off"
                placeholder="full-price"
                helpText="Comma-separated"
              />
            )}
          </BlockStack>

          <BlockStack gap="200">
            <Checkbox
              label="Block discount codes while the price change is active"
              checked={state.blockDiscounts}
              onChange={(v) => onChange({ blockDiscounts: v })}
              helpText="Customers can't apply a discount code to a cart that contains an affected product. Lifts automatically on revert."
            />
            {state.blockDiscounts && (
              <Banner tone="info">
                <p>
                  Shopify limitation: while active, codes are blocked for the <b>entire cart</b>{" "}
                  (not only the affected items) whenever it contains an affected product.
                </p>
              </Banner>
            )}
          </BlockStack>
        </BlockStack>
      </Collapsible>
    </BlockStack>
  );
}
