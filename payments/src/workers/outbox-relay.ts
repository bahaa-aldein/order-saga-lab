import { type ConfirmChannel } from "amqplib";
import { type Outbox } from "../generated/prisma/client.js";
import { EXCHANGE, RELAY_INTERVAL_MS } from "../lib/config.js";
import { prisma } from "../lib/db.js";
import { publishConfirmed } from "../lib/rabbitmq.js";

// Publishes every unsent outbox row. This is the only place that publishes payment events.
export function startOutboxRelay(channel: ConfirmChannel): void {
  // With mandatory:true the broker sends back messages that no queue received.
  const returned = new Set<string>();
  channel.on("return", (message) => {
    returned.add(message.properties.messageId);
  });

  async function publishRow(row: Outbox): Promise<void> {
    const trace = `${row.id} (${row.type}) correlationId=${row.correlationId}`;

    const event = {
      id: row.id,
      type: row.type,
      occurredAt: row.createdAt.toISOString(),
      data: row.payload,
    };

    await publishConfirmed(
      channel,
      EXCHANGE,
      row.type,
      Buffer.from(JSON.stringify(event)),
      {
        persistent: true,
        mandatory: true,
        messageId: row.id, // the same id on every resend, so the inbox can dedupe
        contentType: "application/json",
        correlationId: row.correlationId,
      }
    );

    if (returned.delete(row.id)) {
      // Leave sentAt empty so a later run tries again.
      console.error(`[relay] no queue received ${trace}`);
      return;
    }

    await prisma.outbox.update({
      where: { id: row.id },
      data: { sentAt: new Date() },
    });
    console.log(`[relay] published ${trace}`);
  }

  async function publishUnsentRows(): Promise<void> {
    const rows = await prisma.outbox.findMany({
      where: { sentAt: null },
      orderBy: { createdAt: "asc" },
    });

    for (const row of rows) {
      try {
        await publishRow(row);
      } catch (error: unknown) {
        console.error(
          `[relay] publish failed ${row.id} correlationId=${row.correlationId}`
        );
        throw error; // stop the cycle so later rows are not sent out of order
      }
    }
  }

  async function runRelayCycle(): Promise<void> {
    try {
      await publishUnsentRows();
    } catch (error: unknown) {
      console.error(
        "[relay] run failed:",
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      // Book the next run only after this one finished.
      setTimeout(runRelayCycle, RELAY_INTERVAL_MS);
    }
  }

  void runRelayCycle();
}
