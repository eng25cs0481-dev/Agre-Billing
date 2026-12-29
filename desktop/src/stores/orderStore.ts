import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface PendingOrder {
  id: string;
  customerName: string;
  items: any[];
  priceLevel: string;
  createdAt: string;
}

interface OrderStore {
  orders: PendingOrder[];
  addOrder: (order: Omit<PendingOrder, 'id' | 'createdAt'>) => void;
  removeOrder: (id: string) => void;
}

export const useOrderStore = create<OrderStore>()(
  persist(
    (set) => ({
      orders: [],
      addOrder: (order) =>
        set((state) => ({
          orders: [
            ...state.orders,
            {
              ...order,
              id:
                typeof crypto !== 'undefined' && crypto.randomUUID
                  ? crypto.randomUUID()
                  : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
              createdAt: new Date().toISOString(),
            },
          ],
        })),
      removeOrder: (id) =>
        set((state) => ({
          orders: state.orders.filter((o) => o.id !== id),
        })),
    }),
    {
      name: 'agre-billing-pending-orders',
    }
  )
);
