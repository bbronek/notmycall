export interface Plan {
  loavesPerWeek: number;
  priceInCents: number;
}

export function withDiscount(plan: Plan, percent: number): number {
  const exact = plan.priceInCents * (1 - percent / 100);
  return Math.floor(exact / 10) * 10;
}
