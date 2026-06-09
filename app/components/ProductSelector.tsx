/**
 * Product selection control shared by the price update, tag update and
 * campaign forms. Produces a ProductFilter object; the parent form serializes
 * it into a hidden input.
 */

import { useCallback, useState } from "react";
import {
  BlockStack,
  Button,
  ChoiceList,
  InlineStack,
  Select,
  Tag,
  Text,
  TextField,
} from "@shopify/polaris";
import type { ProductFilter, ProductStatusFilter } from "@server/types";

export interface CollectionOption {
  id: string;
  title: string;
}

interface Props {
  filter: ProductFilter;
  onChange: (filter: ProductFilter) => void;
  collections: CollectionOption[];
  vendors: string[];
  productTypes: string[];
}

export const DEFAULT_FILTER: ProductFilter = { mode: "all", statuses: ["active"] };

export function ProductSelector({ filter, onChange, collections, vendors, productTypes }: Props) {
  // id → title, for the products chosen in the native resource picker.
  const [selected, setSelected] = useState<Map<string, string>>(new Map());

  const set = useCallback(
    (patch: Partial<ProductFilter>) => onChange({ ...filter, ...patch }),
    [filter, onChange],
  );

  const openPicker = useCallback(async () => {
    if (!window.shopify?.resourcePicker) {
      window.shopify?.toast.show("Product picker is unavailable", { isError: true });
      return;
    }
    const picked = await window.shopify.resourcePicker({
      type: "product",
      multiple: true,
      action: "select",
      selectionIds: [...selected.keys()].map((id) => ({ id })),
    });
    if (!picked) return; // merchant cancelled — keep the current selection
    const next = new Map<string, string>();
    for (const p of picked) next.set(p.id, p.title);
    setSelected(next);
    set({ productIds: [...next.keys()] });
  }, [selected, set]);

  const removeProduct = useCallback(
    (id: string) => {
      const next = new Map(selected);
      next.delete(id);
      setSelected(next);
      set({ productIds: [...next.keys()] });
    },
    [selected, set],
  );

  return (
    <BlockStack gap="400">
      <Select
        label="Select products by"
        options={[
          { label: "All products", value: "all" },
          { label: "Manual search", value: "manual" },
          { label: "Collection", value: "collection" },
          { label: "Vendor", value: "vendor" },
          { label: "Product type", value: "product_type" },
          { label: "Product tag", value: "tag" },
        ]}
        value={filter.mode}
        onChange={(mode) =>
          onChange({
            mode: mode as ProductFilter["mode"],
            statuses: filter.statuses,
          })
        }
      />

      {filter.mode === "manual" && (
        <BlockStack gap="300">
          <InlineStack gap="200" blockAlign="center">
            <Button onClick={openPicker} variant={selected.size > 0 ? "secondary" : "primary"}>
              {selected.size > 0 ? "Edit selection" : "Select products"}
            </Button>
            <Text as="span" tone="subdued" variant="bodySm">
              {selected.size} product{selected.size === 1 ? "" : "s"} selected
            </Text>
          </InlineStack>

          {selected.size > 0 && (
            <InlineStack gap="100" wrap>
              {[...selected.entries()].map(([id, title]) => (
                <Tag key={id} onRemove={() => removeProduct(id)}>
                  {title}
                </Tag>
              ))}
            </InlineStack>
          )}
        </BlockStack>
      )}

      {filter.mode === "collection" && (
        <Select
          label="Collection"
          options={[
            { label: "Choose a collection…", value: "" },
            ...collections.map((c) => ({ label: c.title, value: c.id })),
          ]}
          value={filter.collectionId ?? ""}
          onChange={(collectionId) => set({ collectionId })}
        />
      )}

      {filter.mode === "vendor" &&
        (vendors.length > 0 ? (
          <Select
            label="Vendor"
            options={[
              { label: "Choose a vendor…", value: "" },
              ...vendors.map((v) => ({ label: v, value: v })),
            ]}
            value={filter.vendor ?? ""}
            onChange={(vendor) => set({ vendor })}
          />
        ) : (
          <TextField
            label="Vendor"
            value={filter.vendor ?? ""}
            onChange={(vendor) => set({ vendor })}
            autoComplete="off"
          />
        ))}

      {filter.mode === "product_type" &&
        (productTypes.length > 0 ? (
          <Select
            label="Product type"
            options={[
              { label: "Choose a type…", value: "" },
              ...productTypes.map((t) => ({ label: t, value: t })),
            ]}
            value={filter.productType ?? ""}
            onChange={(productType) => set({ productType })}
          />
        ) : (
          <TextField
            label="Product type"
            value={filter.productType ?? ""}
            onChange={(productType) => set({ productType })}
            autoComplete="off"
          />
        ))}

      {filter.mode === "tag" && (
        <TextField
          label="Product tag"
          value={filter.tag ?? ""}
          onChange={(tag) => set({ tag })}
          autoComplete="off"
          helpText="Products carrying this tag will be selected"
        />
      )}

      {filter.mode !== "manual" && (
        <TextField
          label="Title contains (optional)"
          value={filter.search ?? ""}
          onChange={(search) => set({ search })}
          autoComplete="off"
        />
      )}

      <ChoiceList
        title="Product status"
        allowMultiple
        choices={[
          { label: "Active", value: "active" },
          { label: "Draft", value: "draft" },
          { label: "Archived", value: "archived" },
        ]}
        selected={filter.statuses}
        onChange={(statuses) => set({ statuses: statuses as ProductStatusFilter[] })}
      />
    </BlockStack>
  );
}
