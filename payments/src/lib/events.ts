// `type` aliases, not interfaces, so the data can be saved in a Prisma Json column.

export type OrderCreatedData = {
  orderId: string;
  productId: string;
  quantity: number;
  total: string; // decimal string, never a number
};

export type StockFailedData = {
  orderId: string;
};

export type PaymentSucceededData = {
  orderId: string;
  productId: string;
  quantity: number;
};

export type PaymentRefundedData = {
  orderId: string;
};

type Envelope<Type extends string, Data> = {
  id: string; // same value as the messageId property
  type: Type;
  occurredAt: string;
  data: Data;
};

// Checking `event.type` narrows `event.data` to the matching shape.
export type IncomingEvent =
  | Envelope<"order.created", OrderCreatedData>
  | Envelope<"stock.failed", StockFailedData>;
