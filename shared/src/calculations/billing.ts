import type { VoucherItemInput } from '../types';

// ============================================================
// Billing Calculations
// ============================================================

/**
 * Calculate line item amount: (quantity × rate) - discount
 */
export function calculateLineAmount(
  quantity: number,
  rate: number,
  discountPercent: number = 0,
  discountAmount: number = 0
): { amount: number; discount: number } {
  const safeQty = Math.max(0, Number(quantity) || 0);
  const safeRate = Math.max(0, Number(rate) || 0);
  const gross = round2(safeQty * safeRate);

  let discount = Math.max(0, round2(Number(discountAmount) || 0));
  if (discountPercent > 0 && discount === 0) {
    discount = round2((gross * Math.min(100, discountPercent)) / 100);
  }
  discount = Math.min(gross, discount);

  const amount = round2(gross - discount);

  return { amount: Math.max(0, amount), discount };
}

/**
 * Calculate bill totals from line items using per-line rounded arithmetic.
 */
export function calculateBillTotals(
  items: VoucherItemInput[],
  billDiscountAmount: number = 0
): {
  subtotal: number;
  itemDiscountTotal: number;
  billDiscount: number;
  grandTotal: number;
  itemResults: Array<{
    quantity: number;
    rate: number;
    discount_percent: number;
    discount_amount: number;
    amount: number;
  }>;
} {
  let subtotalPaise = 0;
  let itemDiscountPaise = 0;

  const itemResults = items.map((item) => {
    const { amount, discount } = calculateLineAmount(
      item.quantity,
      item.rate,
      item.discount_percent ?? 0,
      item.discount_amount ?? 0
    );

    subtotalPaise += Math.round(amount * 100);
    itemDiscountPaise += Math.round(discount * 100);

    return {
      quantity: item.quantity,
      rate: item.rate,
      discount_percent: item.discount_percent ?? 0,
      discount_amount: discount,
      amount,
    };
  });

  const subtotal = subtotalPaise / 100;
  const rawBillDiscount = Math.max(0, round2(Number(billDiscountAmount) || 0));
  const billDiscountPaise = Math.min(subtotalPaise, Math.round(rawBillDiscount * 100));
  const billDiscount = billDiscountPaise / 100;
  const grandTotal = Math.max(0, subtotalPaise - billDiscountPaise) / 100;

  return {
    subtotal,
    itemDiscountTotal: itemDiscountPaise / 100,
    billDiscount,
    grandTotal,
    itemResults,
  };
}

/**
 * Calculate gross profit from a sale
 */
export function calculateGrossProfit(
  sellingAmount: number,
  costAmount: number
): { profit: number; margin: number } {
  const profit = round2(sellingAmount - costAmount);
  const margin = sellingAmount > 0 ? round2((profit / sellingAmount) * 100) : 0;
  return { profit, margin };
}

// ============================================================
// Rounding Utilities (symmetric half-away-from-zero)
// ============================================================

/**
 * Round to 2 decimal places (currency) symmetrically for positive and negative values.
 */
export function round2(value: number): number {
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(value) * 100 + 1e-9)) / 100;
}

/**
 * Round to N decimal places symmetrically.
 */
export function roundN(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(value) * factor + 1e-9)) / factor;
}
