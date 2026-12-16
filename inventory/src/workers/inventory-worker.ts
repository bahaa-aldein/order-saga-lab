import { type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { randomUUID } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";
import { EXCHANGE, QUEUE, RETRY_DELAY_MS } from "../lib/config.js";
import { prisma } from "../lib/db.js";
import {
  type IncomingEvent,
  type OutgoingEvent,
  type PaymentSucceededData,
} from "../lib/events.js";
import { startHealthServer } from "../lib/health.js";
import { connect, publishConfirmed, sleep } from "../lib/rabbitmq.js";
import { setupTopology } from "../lib/topology.js";

// P2002 is a unique constraint violation.
function isUniqueViolation(
  error: unknown
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

// Returns null for a body that is not JSON: retrying it can never succeed.
function parseEvent(message: ConsumeMessage): IncomingEvent | null {
  try {
    return JSON.parse(message.content.toString()) as IncomingEvent;
  } catch {
    return null;
  }
}

// Returns true if the stock was reserved, false if there is not enough.
async function reserveStock(
  data: PaymentSucceededData,
  messageId: string
): Promise<boolean> {
  const { orderId, productId, quantity } = data;

  return prisma.$transaction(
    async (tx: Prisma.TransactionClient): Promise<boolean> => {
      await tx.inbox.create({ data: { messageId } });

      const { count } = await tx.stock.updateMany({
        where: {
          productId,
          available: { gte: quantity },
        },
        data: {
          available: { decrement: quantity },
        },
      });
      if (count === 0) return false;

      await tx.reservation.create({
        data: { orderId, productId, quantity },
      });

      return true;
    }
  );
}

// With mandatory:true the broker sends back messages that no queue received.
const returned = new Set<string>();

async function publishStockEvent(
  channel: ConfirmChannel,
  orderId: string,
  correlationId: string,
  type: OutgoingEvent["type"]
): Promise<string> {
  const messageId = randomUUID();
  const event: OutgoingEvent = {
    id: messageId,
    type,
    occurredAt: new Date().toISOString(),
    data: { orderId },
  };

  await publishConfirmed(
    channel,
    EXCHANGE,
    type,
    Buffer.from(JSON.stringify(event)),
    {
      persistent: true,
      mandatory: true,
      messageId,
      correlationId,
      contentType: "application/json",
    }
  );

  if (returned.delete(messageId)) {
    throw new Error(`no queue received ${messageId} (${type})`);
  }

  return messageId;
}

async function handleMessage(
  channel: ConfirmChannel,
  message: ConsumeMessage
): Promise<void> {
  const { messageId, correlationId } = message.properties;
  const content = parseEvent(message);
  if (content === null) {
    console.error(
      `[inventory] invalid JSON, discarding ${messageId} correlationId=${correlationId}`
    );
    channel.nack(message, false, false); // requeue=false
    return;
  }

  const trace = `${messageId} (${content.type}) correlationId=${correlationId}`;

  try {
    const reserved = await reserveStock(content.data, messageId);
    const type = reserved ? "stock.reserved" : "stock.failed";
    const publishedId = await publishStockEvent(
      channel,
      content.data.orderId,
      correlationId,
      type
    );
    console.log(
      `[inventory] published ${publishedId} (${type}) orderId=${content.data.orderId}, in reply to ${trace}`
    );
    channel.ack(message);
  } catch (error: unknown) {
    if (isUniqueViolation(error)) {
      console.log(
        `[inventory] duplicate (${String(error.meta?.modelName)}), skipping ${trace}`
      );
      return channel.ack(message);
    }

    console.error(
      `[inventory] failed, will retry ${trace}:`,
      error instanceof Error ? error.message : String(error)
    );
    await sleep(RETRY_DELAY_MS); // do not spin while the cause lasts
    channel.nack(message, false, true);
  }
}

async function main(): Promise<void> {
  const { channel } = await connect();
  await setupTopology(channel);
  startHealthServer(Number(process.env.HEALTH_PORT || 3002));
  channel.on("return", (message) => {
    returned.add(message.properties.messageId);
  });
  await channel.prefetch(1);

  await channel.consume(QUEUE, async (message) => {
    if (message === null) return; // the broker cancelled our consumer
    await handleMessage(channel, message);
  });

  console.log(`[inventory] waiting for messages on ${QUEUE}`);
}

main().catch((error: unknown) => {
  console.error("[inventory] could not start:", error);
  process.exit(1);
});
