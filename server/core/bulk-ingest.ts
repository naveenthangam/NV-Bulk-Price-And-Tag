/**
 * Streams a bulk-operation JSONL result out of R2 in resumable chunks and
 * groups variant lines under their parent product.
 *
 * Bulk JSONL emits a product line, then each of its variant lines (linked via
 * __parentId), then the next product, etc. Lines are classified by GID type so
 * the grouping is robust regardless of query nesting (collection vs products).
 *
 * Each `ingestChunk` call reads ~INGEST_BYTE_WINDOW bytes but then keeps going
 * until the *next product line*, so a message always consumes whole products
 * and returns a cursor sitting exactly on a product boundary. That makes the
 * grouper stateless per message and the ingest idempotently resumable.
 */

import type { IngestCursor } from "../types";
import { INGEST_BYTE_WINDOW } from "../types";
import type { TargetProduct } from "./product-selection";

const READ_BLOCK = 1 << 20; // 1 MiB per R2 range read

export interface IngestChunkResult {
  products: TargetProduct[];
  cursor: IngestCursor;
  eof: boolean;
}

interface RawLine {
  id?: string;
  __parentId?: string;
  title?: string;
  status?: string;
  tags?: string[];
  sku?: string | null;
  price?: string;
  compareAtPrice?: string | null;
}

function lineKind(o: RawLine): "product" | "variant" | "other" {
  if (typeof o.id !== "string") return "other";
  if (o.id.startsWith("gid://shopify/Product/")) return "product";
  if (o.id.startsWith("gid://shopify/ProductVariant/")) return "variant";
  return "other";
}

function toProduct(o: RawLine): TargetProduct {
  return {
    id: o.id as string,
    title: o.title ?? "",
    status: o.status ?? "ACTIVE",
    tags: o.tags ?? [],
    variants: [],
  };
}

function toVariant(o: RawLine) {
  return {
    id: o.id as string,
    title: o.title ?? "",
    sku: o.sku ?? null,
    price: o.price ?? "0",
    compareAtPrice: o.compareAtPrice ?? null,
  };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export async function ingestChunk(
  env: Env,
  r2Key: string,
  startCursor: IngestCursor,
): Promise<IngestChunkResult> {
  const head = await env.FILES.head(r2Key);
  const size = head?.size ?? 0;

  const decoder = new TextDecoder();
  const products: TargetProduct[] = [];
  const byId = new Map<string, TargetProduct>();
  let current: TargetProduct | null = null;
  let productsSeen = startCursor.productsSeen;
  let variantsSeen = startCursor.variantsSeen;

  let pos = startCursor.byteOffset; // absolute read position in the object
  let lineStartAbs = pos; // absolute byte offset where `leftover` begins
  let leftover: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let stopAtNextProduct = false;

  const handleLine = (text: string): { boundaryAt: number | null } => {
    const trimmed = text.trim();
    if (!trimmed) return { boundaryAt: null };
    let o: RawLine;
    try {
      o = JSON.parse(trimmed) as RawLine;
    } catch {
      return { boundaryAt: null };
    }
    const kind = lineKind(o);
    if (kind === "product") {
      if (current) products.push(current);
      current = toProduct(o);
      byId.set(current.id, current);
      productsSeen++;
    } else if (kind === "variant") {
      const target = o.__parentId ? byId.get(o.__parentId) : current;
      if (target) {
        target.variants.push(toVariant(o));
        variantsSeen++;
      }
    }
    return { boundaryAt: null };
  };

  while (pos < size) {
    const len = Math.min(READ_BLOCK, size - pos);
    const obj = await env.FILES.get(r2Key, { range: { offset: pos, length: len } });
    if (!obj) break;
    const block = new Uint8Array(await obj.arrayBuffer());
    pos += block.length;

    const data = concat(leftover, block);
    let lineStartInData = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== 0x0a) continue; // newline
      const lineBytes = data.subarray(lineStartInData, i);
      const lineAbsStart = lineStartAbs + lineStartInData;
      const afterNewlineAbs = lineStartAbs + i + 1;
      const text = decoder.decode(lineBytes);

      // If we're past the byte budget and hit the *next* product, stop here so
      // the cursor lands on that product line (it belongs to the next message).
      if (stopAtNextProduct) {
        const trimmed = text.trim();
        if (trimmed) {
          try {
            if (lineKind(JSON.parse(trimmed) as RawLine) === "product") {
              if (current) products.push(current);
              return {
                products,
                cursor: { byteOffset: lineAbsStart, productsSeen, variantsSeen },
                eof: false,
              };
            }
          } catch {
            /* ignore malformed line */
          }
        }
      }

      handleLine(text);
      lineStartInData = i + 1;

      if (!stopAtNextProduct && afterNewlineAbs - startCursor.byteOffset >= INGEST_BYTE_WINDOW) {
        stopAtNextProduct = true; // finish the current product, then break at the next one
      }
    }
    leftover = data.subarray(lineStartInData);
    lineStartAbs += lineStartInData;
  }

  // EOF — flush any final line that had no trailing newline.
  if (leftover.length) {
    handleLine(decoder.decode(leftover));
  }
  if (current) products.push(current);

  return {
    products,
    cursor: { byteOffset: size, productsSeen, variantsSeen },
    eof: true,
  };
}
