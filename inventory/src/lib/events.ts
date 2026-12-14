// The shape of the messages Inventory reads and writes. See DESIGN.md.

export type PaymentSucceededData = {
  orderId: string;
  productId: string;
  quantity: number;
};

export type StockReservedData = {
  orderId: string;
};

export type StockFailedData = {
  orderId: string;
};

type Envelope<Type extends string, Data> = {
  id: string; // same value as the messageId property
  type: Type;
  occurredAt: string;
  data: Data;
};

export type IncomingEvent = Envelope<"payment.succeeded", PaymentSucceededData>;

export type OutgoingEvent =
  | Envelope<"stock.reserved", StockReservedData>
  | Envelope<"stock.failed", StockFailedData>;
