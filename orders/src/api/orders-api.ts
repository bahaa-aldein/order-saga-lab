import express, { NextFunction, Request, Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/db.js";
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
          },
        });

        return order.id;
      }
    );

    res.status(202).json({ id: orderId });
  } catch (error: unknown) {
    console.error(
      "[orders] could not save the order:",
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

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
