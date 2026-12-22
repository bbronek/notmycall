export type OrderStatus = 'planned' | 'baking' | 'on the van' | 'delivered';

export interface Order {
  id: string;
  customerId: string;
  loaves: number;
  priceInCents: number;
  status: OrderStatus;
}
