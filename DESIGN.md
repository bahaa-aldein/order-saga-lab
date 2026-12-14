# order-saga-lab: design (draft 1)

Three services, choreography, one database per service.
**[review]** marks what differs from the first draft. **OPEN** is not decided yet.

## Tables

Every service also has an inbox: `messageId` (primary key), `processedAt`.

| Service | Business tables | Outbox |
| --- | --- | --- |
| Orders | `orders`: id, productId, quantity, total, status, createdAt | yes |
| Payments | `charges`: id, orderId (unique), amount, createdAt<br>`refunds`: id, orderId (unique), amount, createdAt **[review]** | yes |
| Inventory | `stock`: productId, available **[review]**<br>`reservations`: id, orderId (unique), productId, quantity | no **[review]** |

Outbox columns: `id`, `type`, `payload`, `correlationId`, `createdAt`, `sentAt`.

## Events

| Event | Publisher | Consumer | Consumer's work | Payload **[review]** |
| --- | --- | --- | --- | --- |
| `order.created` | Orders (outbox) | Payments | save charge | orderId, productId, quantity, total |
| `payment.succeeded` | Payments (outbox) | Inventory | reserve stock | orderId, productId, quantity |
| `stock.reserved` | Inventory (direct, confirmed) | Orders | status `CONFIRMED` | orderId |
| `stock.failed` | Inventory (direct, confirmed) | Payments | save refund | orderId |
| `payment.refunded` | Payments (outbox) | Orders | status `CANCELLED` | orderId |

No `payment.failed`: out of scope for this lab. **[review]**

`total` travels as a decimal string (`"10.5"`), so the value stays exact between services.

## Queues

One topic exchange. One queue per service.

| Queue | Bound routing keys |
| --- | --- |
| `orders.queue` | `stock.reserved`, `payment.refunded` |
| `payments.queue` | `order.created`, `stock.failed` |
| `inventory.queue` | `payment.succeeded` |

No retry queue or dead-letter queue yet: F1 to F3 do not need them. **[review]**

## Order status

`PENDING` -> `CONFIRMED` on `stock.reserved`
`PENDING` -> `CANCELLED` on `payment.refunded`

## Required by the guide **[review]**

- `correlationId`: one per order, created when `POST /orders` arrives and saved on the outbox row in the same transaction. Carried in message properties and copied by each consumer to its next event. On every log line.
- `GET /orders/:id`, and `GET /health` in each service.
- One Postgres container per service, each with its own user and password. No shared package.

## Message IDs

- Each event gets its own ID, generated once, when its outbox row is written. It is the row's `id`.
- A relay resend reads the same row, so it carries the same ID.
- `orderId` travels in the payload, not as the `messageId`.
- Inventory has no outbox: it generates the ID when it publishes.

## Transaction rule

In every consumer, one transaction holds:

1. Insert the incoming `messageId` into the inbox. Insert without checking first: a unique violation means duplicate, so ack and skip.
2. The business write (charge, refund, reservation or status change).
3. The outbox row for the next event, if this service has an outbox.

Ack only after the commit.

## Known limitations (for the README)

- Inventory publishes without an outbox, so an event can be lost between the commit and the publish.
- No `payment.failed` path, no authentication, correlation ids only.
- No retry or dead-letter queue (remove this line if added). A message that is not valid JSON is logged and discarded; other failures are requeued after a delay.
