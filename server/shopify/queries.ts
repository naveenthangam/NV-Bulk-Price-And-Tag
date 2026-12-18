/**
 * All GraphQL Admin API operations used by the app.
 * Every operation in this file was validated against the live schema
 * (scopes: read_products, write_products).
 */

export const GET_PRODUCTS_WITH_VARIANTS = /* GraphQL */ `
  query GetProductsWithVariants($first: Int!, $query: String, $after: String) {
    products(first: $first, query: $query, after: $after) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        title
        vendor
        productType
        status
        tags
        variants(first: 100) {
          nodes {
            id
            title
            sku
            price
            compareAtPrice
          }
        }
      }
    }
  }
`;

export const GET_COLLECTION_PRODUCTS = /* GraphQL */ `
  query GetCollectionProducts($id: ID!, $first: Int!, $after: String) {
    collection(id: $id) {
      id
      title
      products(first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          title
          vendor
          productType
          status
          tags
          variants(first: 100) {
            nodes {
              id
              title
              sku
              price
              compareAtPrice
            }
          }
        }
      }
    }
  }
`;

export const GET_PRODUCTS_BY_IDS = /* GraphQL */ `
  query GetProductsByIds($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        vendor
        productType
        status
        tags
        variants(first: 100) {
          nodes {
            id
            title
            sku
            price
            compareAtPrice
          }
        }
      }
    }
  }
`;

export const GET_VARIANTS_BY_IDS = /* GraphQL */ `
  query GetVariantsByIds($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        title
        sku
        price
        compareAtPrice
        product {
          id
          title
          featuredImage {
            url
          }
        }
      }
    }
  }
`;

/** Current tags for a bounded set of products (for §5 "tags while active"). */
export const GET_PRODUCTS_TAGS_BY_IDS = /* GraphQL */ `
  query GetProductTags($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        tags
      }
    }
  }
`;

export const FIND_VARIANTS_BY_SKU = /* GraphQL */ `
  query FindVariantsBySku($query: String!, $first: Int!) {
    productVariants(first: $first, query: $query) {
      nodes {
        id
        sku
        price
        compareAtPrice
        title
        product {
          id
          title
        }
      }
    }
  }
`;

export const SEARCH_PRODUCTS_LIGHT = /* GraphQL */ `
  query SearchProductsLight($first: Int!, $query: String) {
    products(first: $first, query: $query) {
      nodes {
        id
        title
        status
        variantsCount {
          count
        }
      }
    }
  }
`;

export const GET_COLLECTIONS = /* GraphQL */ `
  query GetCollections($first: Int!, $query: String) {
    collections(first: $first, query: $query) {
      nodes {
        id
        title
        handle
        productsCount {
          count
        }
      }
    }
  }
`;

export const GET_PRODUCT_FACETS = /* GraphQL */ `
  query GetProductFacets {
    productVendors(first: 100) {
      edges {
        node
      }
    }
    productTypes(first: 100) {
      edges {
        node
      }
    }
  }
`;

export const GET_SHOP_INFO = /* GraphQL */ `
  query GetShopInfo {
    shop {
      name
      ianaTimezone
      currencyCode
    }
  }
`;

/** A few real products to make the wizard's storefront preview concrete. */
export const GET_SAMPLE_PRODUCTS = /* GraphQL */ `
  query GetSampleProducts {
    products(first: 3, query: "status:active", sortKey: UPDATED_AT, reverse: true) {
      nodes {
        title
        featuredImage { url }
        variants(first: 1) {
          nodes { price compareAtPrice }
        }
      }
    }
  }
`;

// ── Mutations ────────────────────────────────────────────────────────────────

/** All variants in one call must belong to the same product. */
export const BULK_UPDATE_VARIANT_PRICES = /* GraphQL */ `
  mutation BulkUpdateVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants {
        id
        price
        compareAtPrice
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const ADD_TAGS = /* GraphQL */ `
  mutation AddTags($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      node {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const REMOVE_TAGS = /* GraphQL */ `
  mutation RemoveTags($id: ID!, $tags: [String!]!) {
    tagsRemove(id: $id, tags: $tags) {
      node {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

// ── Billing ──────────────────────────────────────────────────────────────────

export const CREATE_APP_SUBSCRIPTION = /* GraphQL */ `
  mutation CreateAppSubscription(
    $name: String!
    $lineItems: [AppSubscriptionLineItemInput!]!
    $returnUrl: URL!
    $test: Boolean
    $trialDays: Int
  ) {
    appSubscriptionCreate(
      name: $name
      lineItems: $lineItems
      returnUrl: $returnUrl
      test: $test
      trialDays: $trialDays
    ) {
      appSubscription {
        id
        name
        status
      }
      confirmationUrl
      userErrors {
        field
        message
      }
    }
  }
`;

export const GET_ACTIVE_SUBSCRIPTIONS = /* GraphQL */ `
  query GetActiveSubscriptions {
    currentAppInstallation {
      activeSubscriptions {
        id
        name
        status
        test
        currentPeriodEnd
      }
    }
  }
`;

export const CANCEL_APP_SUBSCRIPTION = /* GraphQL */ `
  mutation CancelAppSubscription($id: ID!) {
    appSubscriptionCancel(id: $id) {
      appSubscription {
        id
        status
      }
      userErrors {
        field
        message
      }
    }
  }
`;

// ── Bulk operations (read/query enumeration of large catalogs) ──────────────

/**
 * Runs a bulk query. `query` is a full GraphQL query document embedded as a
 * String argument — bulk ignores pagination args and returns JSONL where
 * variant nodes follow their parent product line (linked via __parentId).
 */
export const BULK_OPERATION_RUN_QUERY = /* GraphQL */ `
  mutation BulkRunQuery($query: String!) {
    bulkOperationRunQuery(query: $query) {
      bulkOperation { id status }
      userErrors { field message }
    }
  }
`;

/** The shop's current bulk QUERY operation (separate slot from mutations). */
export const CURRENT_BULK_OPERATION = /* GraphQL */ `
  query CurrentBulkOperation {
    currentBulkOperation(type: QUERY) {
      id
      status
      errorCode
      createdAt
      completedAt
      objectCount
      fileSize
      url
    }
  }
`;

export const BULK_OPERATION_CANCEL = /* GraphQL */ `
  mutation BulkCancel($id: ID!) {
    bulkOperationCancel(id: $id) {
      bulkOperation { id status }
      userErrors { field message }
    }
  }
`;

// ── Webhooks ─────────────────────────────────────────────────────────────────

export const REGISTER_WEBHOOK = /* GraphQL */ `
  mutation RegisterWebhook($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
      webhookSubscription {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

// ── Discount-code blocking (Phase F) ────────────────────────────────────────

/** List the app's deployed Shopify Functions (to find our discount fn id). */
export const SHOPIFY_FUNCTIONS = /* GraphQL */ `
  query ShopifyFunctions {
    shopifyFunctions(first: 50) {
      nodes {
        id
        title
        apiType
        app {
          title
        }
      }
    }
  }
`;

/** Create the automatic app discount backing the code-rejection function. */
export const DISCOUNT_AUTOMATIC_APP_CREATE = /* GraphQL */ `
  mutation DiscountBlockerCreate($automaticAppDiscount: DiscountAutomaticAppInput!) {
    discountAutomaticAppCreate(automaticAppDiscount: $automaticAppDiscount) {
      automaticAppDiscount {
        discountId
      }
      userErrors {
        field
        message
      }
    }
  }
`;

/** Delete the blocker discount when no blocking job remains active. */
export const DISCOUNT_AUTOMATIC_DELETE = /* GraphQL */ `
  mutation DiscountBlockerDelete($id: ID!) {
    discountAutomaticDelete(id: $id) {
      deletedAutomaticDiscountId
      userErrors {
        field
        message
      }
    }
  }
`;

/** Read the blocker discount's blocked-products map metafield. */
export const GET_DISCOUNT_BLOCKED_MAP = /* GraphQL */ `
  query DiscountBlockedMap($id: ID!) {
    discountNode(id: $id) {
      id
      metafield(namespace: "$app:bpts", key: "blocked_map") {
        value
      }
    }
  }
`;

/** Set the blocked-products map metafield on the blocker discount. */
export const METAFIELDS_SET = /* GraphQL */ `
  mutation BptsMetafieldsSet($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

// ── Market / B2B / POS pricing (catalogs + price lists) ─────────────────────

/** List the store's catalogs (Market / B2B company-location / POS) + price lists. */
export const GET_CATALOGS = /* GraphQL */ `
  query Catalogs {
    catalogs(first: 50) {
      nodes {
        id
        title
        status
        priceList {
          id
          name
          currency
        }
      }
    }
  }
`;

/** Current prices on a price list for specific variants (fixed or calculated). */
export const GET_PRICE_LIST_PRICES = /* GraphQL */ `
  query PriceListPrices($id: ID!, $first: Int!, $query: String, $after: String) {
    priceList(id: $id) {
      id
      currency
      prices(first: $first, query: $query, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          originType
          variant {
            id
          }
          price {
            amount
            currencyCode
          }
          compareAtPrice {
            amount
            currencyCode
          }
        }
      }
    }
  }
`;

/** Set fixed per-variant prices on a price list (market/B2B/POS pricing). */
export const PRICE_LIST_FIXED_PRICES_ADD = /* GraphQL */ `
  mutation PriceListFixedAdd($priceListId: ID!, $prices: [PriceListPriceInput!]!) {
    priceListFixedPricesAdd(priceListId: $priceListId, prices: $prices) {
      prices {
        variant { id }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

/** Remove fixed prices from a price list (revert market/B2B/POS pricing). */
export const PRICE_LIST_FIXED_PRICES_DELETE = /* GraphQL */ `
  mutation PriceListFixedDelete($priceListId: ID!, $variantIds: [ID!]!) {
    priceListFixedPricesDelete(priceListId: $priceListId, variantIds: $variantIds) {
      deletedFixedPriceVariantIds
      userErrors {
        field
        message
      }
    }
  }
`;

// ── Response shapes used across the app ─────────────────────────────────────

export interface VariantNode {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
}

export interface ProductNode {
  id: string;
  title: string;
  vendor: string;
  productType: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED";
  tags: string[];
  variants: { nodes: VariantNode[] };
}

export interface ProductsPage {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: ProductNode[];
}
