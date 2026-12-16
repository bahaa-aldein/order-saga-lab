// The shape of the messages Orders reads. See DESIGN.md.

export type StockReservedData = {
  orderId: string;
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

export type IncomingEvent =
  | Envelope<"stock.reserved", StockReservedData>
  | Envelope<"payment.refunded", PaymentRefundedData>;
