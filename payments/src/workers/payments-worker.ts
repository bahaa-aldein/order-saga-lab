import { type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { Prisma } from "../generated/prisma/client.js";
import { QUEUE, RETRY_DELAY_MS } from "../lib/config.js";
import { prisma } from "../lib/db.js";
import {
  type IncomingEvent,
  type OrderCreatedData,
  type PaymentRefundedData,
  type PaymentSucceededData,
  type StockFailedData,
} from "../lib/events.js";
import { startHealthServer } from "../lib/health.js";
import { connect, sleep } from "../lib/rabbitmq.js";
import { setupTopology } from "../lib/topology.js";
import { startOutboxRelay } from "./outbox-relay.js";

// P2002 is a unique constraint violation.
function isUniqueViolation(
  error: unknown
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

async function chargeOrder(
  data: OrderCreatedData,
  messageId: string,
  correlationId: string
): Promise<void> {
  const payload: PaymentSucceededData = {
    orderId: data.orderId,
    productId: data.productId,
    quantity: data.quantity,
  };

  await prisma.$transaction(
    async (tx: Prisma.TransactionClient): Promise<void> => {
      // Inbox first: a redelivery stops here, before any other write.
      await tx.inbox.create({
        data: { messageId },
      });
      await tx.charge.create({
        data: { orderId: data.orderId, amount: data.total },
      });
      await tx.outbox.create({
        data: { type: "payment.succeeded", payload, correlationId },
      });
    }
  );
}

// The compensation. Refunds the amount that was actually charged.
// Returns false if there is no charge for this order.
async function refundOrder(
  data: StockFailedData,
  messageId: string,
  correlationId: string
): Promise<boolean> {
  const { orderId } = data;
  const payload: PaymentRefundedData = { orderId };

  return prisma.$transaction(
    async (tx: Prisma.TransactionClient): Promise<boolean> => {
      await tx.inbox.create({ data: { messageId } });

      const charge = await tx.charge.findUnique({
        where: { orderId },
        select: { amount: true },
      });
      if (!charge) return false;

      await tx.refund.create({
        data: { orderId, amount: charge.amount },
      });

      await tx.outbox.create({
        data: {
          type: "payment.refunded",
          payload,
          correlationId,
        },
      });

      return true;
    }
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

async function handleMessage(
  channel: ConfirmChannel,
  message: ConsumeMessage
): Promise<void> {
  const { messageId, correlationId } = message.properties;
  const content = parseEvent(message);
  if (content === null) {
    console.error(
      `[payments] invalid JSON, discarding ${messageId} correlationId=${correlationId}`
    );
    channel.nack(message, false, false); // requeue=false
    return;
  }
  const trace = `${messageId} (${content.type}) correlationId=${correlationId}`;

  try {
    if (content.type === "order.created") {
      await chargeOrder(content.data, messageId, correlationId);
      console.log(
        `[payments] charged orderId=${content.data.orderId} ${trace}`
      );
    } else if (content.type === "stock.failed") {
      const refunded = await refundOrder(
        content.data,
        messageId,
        correlationId
      );
      if (!refunded) {
        console.error(
          `[payments] no charge for orderId=${content.data.orderId}, discarding ${trace}`
        );
        channel.nack(message, false, false); // requeue=false
        return;
      }
      console.log(
        `[payments] refunded orderId=${content.data.orderId} ${trace}`
      );
    } else {
      console.warn(`[payments] no handler, message dropped ${trace}`);
    }
    channel.ack(message);
  } catch (error: unknown) {
    if (isUniqueViolation(error)) {
      // modelName says which constraint fired: Inbox or Charge.
      console.log(
        `[payments] duplicate (${String(error.meta?.modelName)}), skipping ${trace}`
      );
      channel.ack(message);
      return;
    }

    console.error(
      `[payments] failed, will retry ${trace}:`,
      error instanceof Error ? error.message : String(error)
    );
    await sleep(RETRY_DELAY_MS); // do not spin while the cause lasts
    channel.nack(message, false, true);
  }
}

async function main(): Promise<void> {
  const { channel } = await connect();
  await setupTopology(channel);
  startHealthServer(Number(process.env.HEALTH_PORT || 3001));
  startOutboxRelay(channel);
  await channel.prefetch(1);

  await channel.consume(QUEUE, async (message) => {
    if (message === null) return; // the broker cancelled our consumer
    await handleMessage(channel, message);
  });

  console.log(`[payments] waiting for messages on ${QUEUE}`);
}

main().catch((error: unknown) => {
  console.error("[payments] could not start:", error);
  process.exit(1);
});
