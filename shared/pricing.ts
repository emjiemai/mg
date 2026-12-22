// Receipt pricing. Pure functions, used by the server (authoritative) and by the till when it is offline.

export type PromoKind =
  | 'PERCENT' | 'FIXED_PRICE' | 'N_PLUS_M' | 'CAROUSEL' | 'RECEIPT_SUM' | 'ITEM_COUNT_PRODUCT' | 'ITEM_COUNT_CART';
export type Tier = { from: number; percent: number };
export type Promo = {
  id: string; name: string; kind: PromoKind; code: string | null;
  starts_at: string | null; ends_at: string | null; active: number;
  shop_ids: string[];
  /** Empty means every product. */
  product_ids: string[]; category_ids: string[];
  config: { percent?: number; price?: number; buy?: number; free?: number; tiers?: Tier[] };
};
export type Manual = { type: 'percent' | 'amount'; value: number };
export type LineIn = { product_id: string; parent_id?: string | null; category_id?: string | null; qty: number; price: number; manual?: Manual | null };
export type LineOut = { base: number; promo: number; loyalty: number; manual: number; total: number; promo_id: string | null };
export type Quote = { lines: LineOut[]; subtotal: number; discount: number; total: number };

export const tierPercent = (tiers: Tier[] | undefined, value: number) =>
  (tiers ?? []).reduce((best, t) => (value >= t.from && t.from >= best.from ? t : best), { from: -1, percent: 0 }).percent;

const clampPct = (p: number) => Math.min(100, Math.max(0, p));
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function promoLive(p: Promo, shopId: string, now: string, code?: string | null) {
  if (!p.active) return false;
  if (p.code && p.code.toLowerCase() !== (code ?? '').trim().toLowerCase()) return false;
  if (p.starts_at && now < p.starts_at) return false;
  if (p.ends_at && now > p.ends_at) return false;
  return !p.shop_ids.length || p.shop_ids.includes(shopId);
}

/**
 * This shop gives no discount by itself: a promotion counts only when the seller types its code.
 * Used by the server and the till, which also leave out the loyalty discount.
 */
export const typedOnly = (promos: Promo[]) => promos.filter((p) => !!p.code);

const covers = (p: Promo, l: LineIn) =>
  (!p.product_ids.length && !p.category_ids.length)
  || p.product_ids.includes(l.product_id)
  || (!!l.parent_id && p.product_ids.includes(l.parent_id))
  || (!!l.category_id && p.category_ids.includes(l.category_id));

/** Discount in money each line gets from one promotion. */
function promoDiscounts(p: Promo, lines: LineIn[]): number[] {
  const out = lines.map(() => 0);
  const hit = lines.map((l) => covers(p, l));
  const base = lines.map((l) => l.price * l.qty);
  const spread = (pct: number) => lines.forEach((_, i) => { if (hit[i]) out[i] = Math.round((base[i] * clampPct(pct)) / 100); });
  const count = round3(lines.reduce((s, l, i) => s + (hit[i] ? l.qty : 0), 0));
  switch (p.kind) {
    case 'PERCENT': spread(p.config.percent ?? 0); break;
    case 'FIXED_PRICE':
      lines.forEach((l, i) => { if (hit[i]) out[i] = Math.max(0, Math.round((l.price - (p.config.price ?? l.price)) * l.qty)); });
      break;
    case 'N_PLUS_M': {
      const buy = Math.max(1, p.config.buy ?? 1), free = Math.max(1, p.config.free ?? 1), pct = clampPct(p.config.percent ?? 100);
      const units: { i: number; price: number }[] = [];
      lines.forEach((l, i) => { if (hit[i]) for (let k = 0; k < Math.floor(l.qty); k++) units.push({ i, price: l.price }); });
      units.sort((a, b) => b.price - a.price);
      // The cheapest units of every complete group are the discounted ones.
      for (let g = 0; g + buy + free <= units.length; g += buy + free)
        for (const u of units.slice(g + buy, g + buy + free)) out[u.i] += Math.round((u.price * pct) / 100);
      break;
    }
    case 'CAROUSEL': spread(tierPercent(p.config.tiers, count)); break;
    case 'ITEM_COUNT_PRODUCT':
      lines.forEach((l, i) => { if (hit[i]) out[i] = Math.round((base[i] * clampPct(tierPercent(p.config.tiers, l.qty))) / 100); });
      break;
    case 'ITEM_COUNT_CART': spread(tierPercent(p.config.tiers, round3(lines.reduce((s, l) => s + l.qty, 0)))); break;
    case 'RECEIPT_SUM': spread(tierPercent(p.config.tiers, base.reduce((a, b) => a + b, 0))); break;
  }
  return out;
}

/**
 * Per line the customer gets the better of (best promotion, loyalty discount); they never stack.
 * Manual line discounts come next, and a manual receipt discount is spread over what is left.
 */
export function priceCart(
  lines: LineIn[],
  opt: { promos: Promo[]; shopId: string; now: string; code?: string | null; loyaltyPercent?: number; cartManual?: Manual | null },
): Quote {
  const live = opt.promos.filter((p) => promoLive(p, opt.shopId, opt.now, opt.code));
  const all = live.map((p) => ({ id: p.id, d: promoDiscounts(p, lines) }));
  const out: LineOut[] = lines.map((l, i) => {
    const base = Math.round(l.price * l.qty);
    let promo = 0, promo_id: string | null = null;
    for (const a of all) if (a.d[i] > promo) { promo = Math.min(base, a.d[i]); promo_id = a.id; }
    let loyalty = Math.round((base * clampPct(opt.loyaltyPercent ?? 0)) / 100);
    if (loyalty > promo) { promo = 0; promo_id = null; } else loyalty = 0;
    const left = base - promo - loyalty;
    const m = l.manual;
    const manual = !m ? 0 : Math.min(left, Math.max(0, Math.round(m.type === 'percent' ? (left * clampPct(m.value)) / 100 : m.value)));
    return { base, promo, loyalty, manual, total: left - manual, promo_id };
  });
  const before = out.reduce((s, l) => s + l.total, 0);
  const cm = opt.cartManual;
  if (cm && before > 0) {
    const want = Math.min(before, Math.max(0, Math.round(cm.type === 'percent' ? (before * clampPct(cm.value)) / 100 : cm.value)));
    // Cumulative rounding, so that the parts always add up to exactly `want`.
    let run = 0, given = 0;
    for (const l of out) {
      run += l.total;
      const upTo = Math.round((want * run) / before);
      const part = upTo - given;
      given = upTo;
      l.manual += part; l.total -= part;
    }
  }
  const subtotal = out.reduce((s, l) => s + l.base, 0);
  const total = out.reduce((s, l) => s + l.total, 0);
  return { lines: out, subtotal, discount: subtotal - total, total };
}
