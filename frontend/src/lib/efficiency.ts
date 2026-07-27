// "Protein efficiency" metrics for the dashboard table — how much a food's
// protein costs, and how protein-dense it is, independent of price. Display
// only, like the rest of this file's siblings (units.ts, nutrition.ts) — no
// backend twin.
//
// Two genuinely different questions, both worth a column:
//   - costPer100gProtein: how CHEAP the protein is (needs price + nutrition)
//   - proteinPer100Kcal:  how protein-RICH the food is (needs nutrition only)
// costPer1000Kcal is the same shape as the first, for calories instead of protein.

import { NutritionFacts, nutrientsPer100 } from './nutrition';

// The shape canonicalUnitPrice() (units.ts) returns. Its `label` is always
// 'kg' (mass, or volume converted via density) or 'each' (count) — see that
// file's CANONICAL table.
export interface CanonicalPrice {
  value: number;
  label: string;
}

// Grams of a nutrient per KILOGRAM OF PRODUCT — i.e. the nutrient rescaled onto
// the same mass basis canonicalUnitPrice() already put the price on, so the two
// can be divided directly. `per100Label` comes from nutrientsPer100()'s basis:
// '100 g' scales by ×10; '100 ml' additionally divides by density (kg per
// litre) to land on the same per-kg-of-product basis a volume price used.
function nutrientPerKgProduct(
  per100Value: number | null,
  per100Label: string,
  density: number | string | null | undefined
): number | null {
  if (per100Value == null) return null;
  const per1000 = per100Value * 10; // per 100 g/ml -> per 1000 g/ml (1 kg or 1 L)
  if (per100Label === '100 ml') {
    const d = density == null ? 1 : Number(density);
    if (!(d > 0)) return null;
    return per1000 / d; // g nutrient per L, divided by kg-per-L -> g nutrient per kg
  }
  return per1000;
}

export interface EfficiencyMetrics {
  /** $ per 100 g of protein delivered. Lower is more protein-efficient. */
  costPer100gProtein: number | null;
  /** $ per 1000 kcal delivered. Lower is cheaper energy. */
  costPer1000Kcal: number | null;
  /** g protein per 100 kcal — price-independent protein density. Higher is more protein-rich. */
  proteinPer100Kcal: number | null;
}

const EMPTY: EfficiencyMetrics = { costPer100gProtein: null, costPer1000Kcal: null, proteinPer100Kcal: null };

/**
 * Compute protein/calorie efficiency for one food.
 *
 * `best` must be the same canonicalUnitPrice() result the table already shows
 * as "Best price" — reusing it (rather than recomputing) guarantees the cost
 * columns can never disagree with the price column they're derived from.
 *
 * Cost metrics require `best.label === 'kg'`: a $/each price has no mass basis
 * to relate grams-of-nutrient-per-kg against (the per-item weight isn't
 * modelled anywhere in this app — same gap documented for usable_pct/density).
 * proteinPer100Kcal has no such requirement, since it never touches price.
 */
export function computeEfficiency(
  facts: NutritionFacts | null | undefined,
  foodUnit: string | null | undefined,
  density: number | string | null | undefined,
  best: CanonicalPrice | null
): EfficiencyMetrics {
  if (!facts) return EMPTY;
  const per100 = nutrientsPer100(facts, foodUnit);
  if (!per100) return EMPTY;

  const proteinPer100Kcal = per100.calories > 0 && per100.protein_g != null
    ? (per100.protein_g / per100.calories) * 100
    : null;

  if (!best || best.label !== 'kg') return { ...EMPTY, proteinPer100Kcal };

  const proteinPerKg = nutrientPerKgProduct(per100.protein_g, per100.label, density);
  const costPer100gProtein = proteinPerKg != null && proteinPerKg > 0
    ? (best.value / proteinPerKg) * 100
    : null;

  const kcalPerKg = nutrientPerKgProduct(per100.calories, per100.label, density);
  const costPer1000Kcal = kcalPerKg != null && kcalPerKg > 0
    ? (best.value / kcalPerKg) * 1000
    : null;

  return { costPer100gProtein, costPer1000Kcal, proteinPer100Kcal };
}
