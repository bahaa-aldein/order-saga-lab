export interface NewOrder {
  productId: string;
  quantity: number;
  total: number;
}

export type ValidationResult =
  | { ok: true; order: NewOrder }
  | { ok: false; errors: string[] };

const MAX_QUANTITY = 2_147_483_647; // Postgres INTEGER
const MAX_TOTAL = 99_999_999.99; // Decimal(10, 2)

export function validateOrder(body: unknown): ValidationResult {
  const { productId, quantity, total } = (body ?? {}) as Record<string, unknown>;
  const errors: string[] = [];

  if (typeof productId !== "string" || productId.trim() === "") {
    errors.push("productId must be a non-empty string");
  }

  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_QUANTITY
  ) {
    errors.push(`quantity must be a whole number from 1 to ${MAX_QUANTITY}`);
  }

  if (
    typeof total !== "number" ||
    total <= 0 ||
    total > MAX_TOTAL ||
    Number(total.toFixed(2)) !== total
  ) {
    errors.push(
      `total must be a number above 0, up to ${MAX_TOTAL}, with at most 2 decimals`
    );
  }

  if (errors.length > 0) return { ok: false, errors };

  return { ok: true, order: { productId, quantity, total } as NewOrder };
}
