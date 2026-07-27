// Parse a Nutrition Facts panel out of free text.
//
// WHY THIS EXISTS: the OCR contract (ocr-service/app/models.py <-> types/scan.ts)
// extracts prices, not nutrition — there is no `calories` field anywhere in it.
// But when a photo has a nutrition panel in frame, the model's `raw_text` (its
// unparsed reply, saved on scan_jobs.result / scan_runs.raw_text) routinely
// contains the panel verbatim. This turns that text into a MacroEditor draft.
//
// Display/entry-only, like lib/units.ts's canonical helpers — there is NO
// backend twin, and nothing here is ever auto-saved. It only ever prefills the
// form, which the user then reviews and saves by hand (the same human-in-the-loop
// rule as the rest of OCR ingestion).

import { MACRO_META, MICRO_META } from './nutrition';

// Field -> the label spellings seen on real panels (incl. common OCR mangling).
// Order matters within a field: the most specific spelling must come first, so
// "Added sugars" can't be swallowed by the "sugars" pattern.
const FIELD_PATTERNS: { field: string; aliases: string[] }[] = [
  { field: 'calories', aliases: ['calories', 'energy', 'kcal'] },
  { field: 'added_sugar_g', aliases: ['added sugars', 'added sugar', 'includes added sugars'] },
  { field: 'saturated_fat_g', aliases: ['saturated fat', 'saturates', 'sat fat', 'saturated'] },
  { field: 'trans_fat_g', aliases: ['trans fat', 'trans'] },
  { field: 'cholesterol_mg', aliases: ['cholesterol'] },
  { field: 'sodium_mg', aliases: ['sodium', 'salt'] },
  { field: 'fiber_g', aliases: ['dietary fibre', 'dietary fiber', 'fibre', 'fiber'] },
  { field: 'sugar_g', aliases: ['total sugars', 'total sugar', 'sugars', 'sugar'] },
  { field: 'potassium_mg', aliases: ['potassium'] },
  { field: 'calcium_mg', aliases: ['calcium'] },
  { field: 'iron_mg', aliases: ['iron'] },
  { field: 'vitamin_a_mcg', aliases: ['vitamin a'] },
  { field: 'vitamin_c_mg', aliases: ['vitamin c'] },
  { field: 'vitamin_d_mcg', aliases: ['vitamin d'] },
  { field: 'protein_g', aliases: ['protein'] },
  { field: 'carbs_g', aliases: ['total carbohydrate', 'total carbohydrates', 'carbohydrate', 'carbohydrates', 'total carb', 'carbs'] },
  { field: 'fat_g', aliases: ['total fat', 'total lipid', 'fat'] },
];

// Unit each field is stored in, so "1.2 g" of sodium becomes 1200 mg.
const FIELD_UNIT: Record<string, 'g' | 'mg' | 'mcg' | 'kcal'> = { calories: 'kcal' };
for (const m of MACRO_META) FIELD_UNIT[m.field] = m.unit as any;
for (const m of MICRO_META) FIELD_UNIT[m.field] = m.unit as any;

const TO_MG: Record<string, number> = { g: 1000, mg: 1, mcg: 0.001, ug: 0.001, µg: 0.001 };

// Rescale a parsed value into the field's storage unit. A panel may print
// sodium in g or a vitamin in mg; without this the number would be ~1000x off.
function toFieldUnit(value: number, foundUnit: string | null, field: string): number {
  const target = FIELD_UNIT[field];
  if (!target || target === 'kcal' || !foundUnit) return value;
  const from = TO_MG[foundUnit.toLowerCase()];
  const to = TO_MG[target];
  if (!from || !to) return value;
  return value * (from / to);
}

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface ParsedLabel {
  /** Nutrient field -> value, already in the field's storage unit. */
  values: Record<string, number>;
  servingSize: number | null;
  servingUnit: string | null;
  /** How many distinct nutrients were found — the UI's confidence signal. */
  count: number;
}

// "Serving size 55g", "Per 3/4 cup (55 g)", "Serving Size: 2 tbsp (30g)".
// Prefers a parenthesised metric weight, which is the unambiguous one.
function parseServing(text: string): { size: number | null; unit: string | null } {
  const metric = text.match(/serving\s*size[^\n]*?\(\s*([\d.]+)\s*(g|ml|kg|l|oz)\s*\)/i)
    || text.match(/per\s+[^\n(]*\(\s*([\d.]+)\s*(g|ml|kg|l|oz)\s*\)/i);
  if (metric) return { size: parseFloat(metric[1]), unit: metric[2].toLowerCase() };

  const plain = text.match(/serving\s*size\s*:?\s*([\d.]+)\s*(g|ml|kg|l|oz)\b/i)
    || text.match(/per\s+([\d.]+)\s*(g|ml)\b/i);
  if (plain) return { size: parseFloat(plain[1]), unit: plain[2].toLowerCase() };

  return { size: null, unit: null };
}

/**
 * Pull whatever nutrition facts are present in `text`.
 * Returns null when nothing recognisable was found.
 */
export function parseNutritionLabel(text: string | null | undefined): ParsedLabel | null {
  if (!text || !text.trim()) return null;

  // Normalise the shapes OCR text arrives in: JSON escapes, unicode minus/
  // decimal comma, and "1 0 g" style digit splitting are all common.
  const norm = text
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/[−–—]/g, '-')
    .replace(/ /g, ' ');

  const values: Record<string, number> = {};
  const claimed = new Set<string>();

  for (const { field, aliases } of FIELD_PATTERNS) {
    for (const alias of aliases) {
      // label ... number ... optional unit. `[^\n\d]{0,24}` lets the DV column,
      // colons and dot leaders sit between the label and its number without
      // letting the match run into the NEXT line's number.
      const re = new RegExp(
        `(^|[\\n\\s"',{])${esc(alias)}\\s*[:=]?[^\\n\\d]{0,24}?(\\d+(?:[.,]\\d+)?)\\s*(kcal|cal|mcg|µg|ug|mg|g|ml)?`,
        'i'
      );
      const m = norm.match(re);
      if (!m) continue;

      // Don't let a generic alias overwrite a specific one already matched
      // ("sugars" must not clobber "added sugars").
      const key = `${m.index}:${m[2]}`;
      if (claimed.has(key)) continue;

      const raw = parseFloat(m[2].replace(',', '.'));
      if (!Number.isFinite(raw)) continue;

      claimed.add(key);
      values[field] = Math.round(toFieldUnit(raw, m[3] ?? null, field) * 1000) / 1000;
      break;
    }
  }

  const { size, unit } = parseServing(norm);
  const count = Object.keys(values).length;
  if (!count && size == null) return null;

  return { values, servingSize: size, servingUnit: unit, count };
}
