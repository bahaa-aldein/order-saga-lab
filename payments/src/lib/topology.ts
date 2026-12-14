import { type Channel } from "amqplib";
import { BINDING_KEYS, EXCHANGE, QUEUE } from "./config.js";

// Each service declares the shared exchange and only its own queue.
// Declaring is safe to repeat as long as the settings stay the same.
export async function setupTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(EXCHANGE, "topic", { durable: true });
  await channel.assertQueue(QUEUE, { durable: true });

  for (const key of BINDING_KEYS) {
    await channel.bindQueue(QUEUE, EXCHANGE, key);
  }
}
