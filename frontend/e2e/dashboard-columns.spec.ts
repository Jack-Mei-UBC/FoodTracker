import { test, expect, Page } from '@playwright/test';
import { foodByKey } from './fixtures/seed-data.mjs';

// Dashboard optional columns (OPTIONAL_COLUMNS in page.tsx) — the "Columns"
// picker and the protein-efficiency metrics it exposes. Style-agnostic like
// the rest of Layer 2; must survive a restyle unchanged.

const OATS = foodByKey('oats')!;       // 5g protein / 40g serving, $4.99/kg -> has a real number
const OIL = foodByKey('oliveoil')!;    // protein_g: 0 -> must show "—", never $0.00 or divide-by-zero garbage
const EGGS = foodByKey('eggs')!;       // no nutrition at all -> must show "—"
const DRUMSTICKS = foodByKey('drumsticks')!; // 18g/100g serving, $7.99/kg (active sale) -> real number

const search = (page: Page) => page.getByPlaceholder(/search name, barcode, alias/i);
const rows = (page: Page) => page.locator('tbody tr');
const columnsButton = (page: Page) => page.getByRole('button', { name: /^Columns/ });
const proteinCostCheckbox = (page: Page) => page.getByRole('menuitemcheckbox', { name: /\$\/100g protein/ });

// Both $/100g protein AND Protein /100 ship visible by default, so neither is
// reliably the LAST column — locate a column by its header's `title` (which
// SortHeader lowercases; see the note below) instead of assuming position.
async function columnCellLocator(page: Page, headerTitle: string) {
  const headers = page.locator('thead th');
  const count = await headers.count();
  for (let i = 0; i < count; i++) {
    const btn = headers.nth(i).locator('button');
    if ((await btn.count()) > 0 && (await btn.getAttribute('title')) === headerTitle) {
      return rows(page).locator(`td:nth-child(${i + 1})`);
    }
  }
  throw new Error(`no column header with title "${headerTitle}"`);
}

// The picker's visibility set is persisted to localStorage, but Playwright
// gives every test its own isolated browser context by default — no explicit
// reset needed, and NOT one via addInitScript, which would re-fire on every
// navigation including page.reload() and stomp over the very state the
// persistence test below is trying to verify survives a reload.

test('$/100g protein is shown by default and computes the right number', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('th button[title="Sort by $/100g protein"]')).toBeVisible();

  // Oats: 5g protein per 40g serving -> 12.5g/100g. $4.99 for 1kg -> $4.99/kg
  // canonical. costPer100gProtein = (4.99 / 125) * 100 = $3.99. Computed from
  // the fixture (not hardcoded) so changing the data can't silently invalidate this.
  await search(page).fill(OATS.name);
  const n = OATS.nutrition!;
  const proteinPer100 = (Number(n.protein_g) / Number(n.serving_size)) * 100;
  const expected = ((4.99 / (proteinPer100 * 10)) * 100).toFixed(2);
  await expect(rows(page).first()).toContainText(`$${expected}`);
});

test('a food with protein_g: 0 shows "—", not $0.00 or NaN', async ({ page }) => {
  await page.goto('/');
  await search(page).fill(OIL.name);
  // Cost is uncomputable without any protein (divide-by-zero guarded against).
  const costCell = (await columnCellLocator(page, 'Sort by $/100g protein')).first();
  await expect(costCell).toHaveText('—');
  // But raw protein-per-100 is a real, known value (0), not absent — 0 must
  // render as "0.0g", never fall through to "—" via a loose falsy check.
  const per100Cell = (await columnCellLocator(page, 'Sort by protein /100')).first();
  await expect(per100Cell).toHaveText('0.0g');
});

test('a food with no nutrition at all shows "—"', async ({ page }) => {
  await page.goto('/');
  await search(page).fill(EGGS.name);
  const costCell = (await columnCellLocator(page, 'Sort by $/100g protein')).first();
  const per100Cell = (await columnCellLocator(page, 'Sort by protein /100')).first();
  await expect(costCell).toHaveText('—');
  await expect(per100Cell).toHaveText('—');
});

test('sorting by $/100g protein starts ascending (cheapest protein first), nulls sort last', async ({ page }) => {
  await page.goto('/');
  await search(page).fill('Fixture');

  await page.locator('th button[title="Sort by $/100g protein"]').click();
  const costColumn = await columnCellLocator(page, 'Sort by $/100g protein');
  const values = await costColumn.allInnerTexts();

  const parsed = values.map(v => (v === '—' ? null : Number(v.replace('$', ''))));
  const nonNull = parsed.filter((v): v is number => v !== null);
  // Every real value must appear before every null, and be non-decreasing.
  const firstNullIndex = parsed.indexOf(null);
  if (firstNullIndex !== -1) {
    expect(parsed.slice(firstNullIndex).every(v => v === null)).toBe(true);
  }
  expect(nonNull).toEqual([...nonNull].sort((a, b) => a - b));
  expect(nonNull.length).toBeGreaterThanOrEqual(2); // oats + drumsticks, at minimum

  // Second click flips to descending.
  await page.locator('th button[title="Sort by $/100g protein"]').click();
  const desc = (await costColumn.allInnerTexts())
    .map(v => (v === '—' ? null : Number(v.replace('$', ''))))
    .filter((v): v is number => v !== null);
  expect(desc).toEqual([...nonNull].reverse());
});

test('the Columns picker opens, is grouped, shows coverage counts, and toggles a column', async ({ page }) => {
  await page.goto('/');

  await columnsButton(page).click();
  await expect(page.getByRole('menuitemcheckbox')).not.toHaveCount(0);

  // Grouped under Efficiency / Nutrition / Details.
  await expect(page.getByText('Efficiency', { exact: true })).toBeVisible();
  await expect(page.getByText('Nutrition', { exact: true })).toBeVisible();
  await expect(page.getByText('Details', { exact: true })).toBeVisible();

  // "$/100g protein" starts checked (the default) and shows an N/total coverage hint.
  const item = proteinCostCheckbox(page);
  await expect(item).toHaveAttribute('data-checked', '');
  await expect(item).toContainText('/');

  // Turning on "Protein /100kcal" adds its header immediately. SortHeader
  // lowercases the whole title ("Sort by protein /100kcal"), unlike the label
  // text itself — the picker item keeps its real casing.
  await page.getByRole('menuitemcheckbox', { name: /Protein \/100kcal/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('th button[title="Sort by protein /100kcal"]')).toBeVisible();
});

test('hiding the actively-sorted column falls back to sorting by Name', async ({ page }) => {
  await page.goto('/');
  await page.locator('th button[title="Sort by $/100g protein"]').click();
  await expect(page.locator('th button[title="Sort by $/100g protein"]')).toHaveText(/▲|▼/);

  await columnsButton(page).click();
  await proteinCostCheckbox(page).click(); // uncheck the column currently sorted on
  await page.keyboard.press('Escape');

  await expect(page.locator('th button[title="Sort by $/100g protein"]')).toHaveCount(0);
  await expect(page.locator('th button[title="Sort by product"]')).toHaveText(/▲/);
});

test('visible columns persist across a reload', async ({ page }) => {
  await page.goto('/');
  await columnsButton(page).click();
  await page.getByRole('menuitemcheckbox', { name: /Barcode/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('th button[title="Sort by barcode"]')).toBeVisible();

  await page.reload();
  await expect(page.locator('th button[title="Sort by barcode"]')).toBeVisible();
  await expect(page.locator('th button[title="Sort by $/100g protein"]')).toBeVisible();
});
