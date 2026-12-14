import { randomUUID } from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/db.js";
import { connect } from "../lib/rabbitmq.js";
import { setupTopology } from "../lib/topology.js";
import { startOutboxRelay } from "./outbox-relay.js";
import { validateOrder } from "./validate-order.js";

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());

app.post("/orders", async (req: Request, res: Response): Promise<void> => {
  const result = validateOrder(req.body);
  if (!result.ok) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  const { productId, quantity, total } = result.order;
  const correlationId = randomUUID();

  try {
    const orderId = await prisma.$transaction(
      async (tx: Prisma.TransactionClient): Promise<string> => {
        const order = await tx.order.create({
          data: { productId, quantity, total },
        });

        await tx.outbox.create({
          data: {
            type: "order.created",
            payload: {
              orderId: order.id,
              productId: order.productId,
              quantity: order.quantity,
              total: order.total,
            },
            correlationId,
          },
        });

        return order.id;
      }
    );

    console.log(
      `[orders] accepted orderId=${orderId} correlationId=${correlationId}`
    );
    res.status(202).json({ id: orderId });
  } catch (error: unknown) {
    console.error(
      `[orders] could not save the order correlationId=${correlationId}:`,
      error instanceof Error ? error.message : String(error)
    );
    res.status(503).json({ errors: ["could not save the order, try again"] });
  }
});

// express.json() rejects a malformed body before the route runs.
app.use((error: Error, _req: Request, res: Response, next: NextFunction) => {
  if ("type" in error && error.type === "entity.parse.failed") {
    res.status(400).json({ errors: ["body must be valid JSON"] });
    return;
  }
  next(error);
});

async function main(): Promise<void> {
  const { channel } = await connect();
  await setupTopology(channel);
  startOutboxRelay(channel);

  app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
  });
}

main().catch((error: unknown) => {
  console.error("[orders] could not start:", error);
  process.exit(1);
});
