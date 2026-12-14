import "dotenv/config";

export const AMQP_URL =
  process.env.AMQP_URL ?? "amqp://admin:secret@localhost:5672";

export const EXCHANGE = "saga.events"; // one topic exchange shared by all services
export const QUEUE = "inventory.queue";
export const BINDING_KEYS = ["payment.succeeded"];

export const RETRY_DELAY_MS = 5_000;
