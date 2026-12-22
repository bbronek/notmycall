export interface Slot {
  from: string;
  to: string;
}

export const SLOTS: Slot[] = [
  { from: '06:00', to: '08:00' },
  { from: '08:00', to: '10:00' },
  { from: '16:00', to: '18:00' },
];
