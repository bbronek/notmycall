import type { Order } from '../orders.js';

export function canRefund(order: Order): boolean {
  return order.status !== 'baking';
}
