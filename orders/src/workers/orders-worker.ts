import { type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { type OrderStatus, Prisma } from "../generated/prisma/client.js";
import { QUEUE, RETRY_DELAY_MS } from "../lib/config.js";
import { prisma } from "../lib/db.js";
import { type IncomingEvent } from "../lib/events.js";
import { startHealthServer } from "../lib/health.js";
import { connect, sleep } from "../lib/rabbitmq.js";
import { setupTopology } from "../lib/topology.js";

// The status each event moves an order to.
const NEXT_STATUS: Record<IncomingEvent["type"], OrderStatus> = {
  "stock.reserved": "CONFIRMED",
  "payment.refunded": "CANCELLED",
};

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

// Return true if the order moved to `status`, false if it was not allowed to.
async function updateOrderStatus(
  orderId: string,
  status: OrderStatus,
  messageId: string
): Promise<boolean> {
  return prisma.$transaction(
    async (tx: Prisma.TransactionClient): Promise<boolean> => {
      await tx.inbox.create({ data: { messageId } });

      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: "PENDING" },
        data: { status },
      });
      if (count === 0) return false;

      return true;
    }
  );
}

async function handleMessage(
  channel: ConfirmChannel,
  message: ConsumeMessage
): Promise<void> {
  const { messageId, correlationId } = message.properties;
  const content = parseEvent(message);
  if (content === null) {
    console.error(
      `[orders] invalid JSON, discarding ${messageId} correlationId=${correlationId}`
    );
    channel.nack(message, false, false); // requeue=false
    return;
  }

  const trace = `${messageId} (${content.type}) correlationId=${correlationId}`;
  const status = NEXT_STATUS[content.type];
  if (!status) {
    console.error(`[orders] no handler, discarding ${trace}`);
    channel.nack(message, false, false);
    return;
  }

  try {
    const { orderId } = content.data;
    const updated = await updateOrderStatus(orderId, status, messageId);
    if (!updated) {
      console.error(
        `[orders] orderId=${orderId} cannot move to ${status}, discarding ${trace}`
      );
      channel.nack(message, false, false);
      return;
    }

    console.log(`[orders] orderId=${orderId} is now ${status} ${trace}`);
    channel.ack(message);
  } catch (error: unknown) {
    if (isUniqueViolation(error)) {
      console.log(
        `[orders] duplicate (${String(error.meta?.modelName)}), skipping ${trace}`
      );
      return channel.ack(message);
    }

    console.error(
      `[orders] failed, will retry ${trace}:`,
      error instanceof Error ? error.message : String(error)
    );
    await sleep(RETRY_DELAY_MS); // do not spin while the cause lasts
    channel.nack(message, false, true);
  }
}

async function main(): Promise<void> {
  const { channel } = await connect();
  await setupTopology(channel);
  startHealthServer(Number(process.env.HEALTH_PORT || 3010));
  await channel.prefetch(1);

  await channel.consume(QUEUE, async (message) => {
    if (message === null) return; // the broker cancelled our consumer
    await handleMessage(channel, message);
  });

  console.log(`[orders] waiting for messages on ${QUEUE}`);
}

main().catch((error: unknown) => {
  console.error("[orders] could not start:", error);
  process.exit(1);
});
