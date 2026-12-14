import "dotenv/config";

export const AMQP_URL =
  process.env.AMQP_URL ?? "amqp://admin:secret@localhost:5672";

export const EXCHANGE = "saga.events"; // one topic exchange shared by all services
export const QUEUE = "orders.queue";
export const BINDING_KEYS = ["stock.reserved", "payment.refunded"];

export const RETRY_DELAY_MS = 5_000;
export const RELAY_INTERVAL_MS = 2_000;
