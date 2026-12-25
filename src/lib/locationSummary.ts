export interface LocationUnits {
  company: number;
  personal: number;
  /** Units of items owned by both accounts and spread over places: the owner per box is unknown. */
  mixed: number;
}

interface StockedVariant {
  storageLocation: string | null;
  balances: { quantity: number; inventoryAccount: { type: string } }[];
  placements: { quantity: number; location: { name: string } }[];
}

/** Units per location, split Company / Personal. "__none" = no location. */
export function summarizeByLocation(variants: StockedVariant[]) {
  const byLocation = new Map<string, LocationUnits>();
  const totals: LocationUnits = { company: 0, personal: 0, mixed: 0 };
  const add = (key: string, field: keyof LocationUnits, units: number) => {
    if (units <= 0) return;
    const cur = byLocation.get(key) ?? { company: 0, personal: 0, mixed: 0 };
    cur[field] += units;
    byLocation.set(key, cur);
  };

  for (const v of variants) {
    const sum = (personal: boolean) =>
      v.balances.reduce((n, b) => n + (b.quantity > 0 && (b.inventoryAccount.type === "PERSONAL") === personal ? b.quantity : 0), 0);
    const company = sum(false);
    const personal = sum(true);
    totals.company += company;
    totals.personal += personal;

    const placed = v.placements.reduce((n, p) => n + p.quantity, 0);
    const unplaced = company + personal - placed;
    if (v.placements.length === 0 || (v.placements.length === 1 && unplaced <= 0)) {
      const key = v.placements[0]?.location.name ?? v.storageLocation ?? "__none";
      add(key, "company", company);
      add(key, "personal", personal);
      continue;
    }
    const field = personal === 0 ? "company" : company === 0 ? "personal" : "mixed";
    for (const p of v.placements) add(p.location.name, field, p.quantity);
    add("__none", field, unplaced);
  }
  return { byLocation, totals };
}
