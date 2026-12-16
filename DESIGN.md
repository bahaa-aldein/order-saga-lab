# Design

How `order-saga-lab` is built. For how to run it and how it behaves when things fail, see the [README](README.md).

## Overview

Three services coordinate an order with a choreographed saga. Each service owns its database, and the services communicate only through events on RabbitMQ.

| Service | Processes | Responsibility |
| --- | --- | --- |
| Orders | API (with outbox relay), worker | Accepts orders and owns the order status |
| Payments | Worker (with outbox relay) | Charges an order, and refunds it if stock cannot be reserved |
| Inventory | Worker | Reserves stock, or reports that it cannot |

Each service has its own Postgres container, user and password. There is no shared package between services.

## Data

| Service | Business tables | Outbox |
| --- | --- | --- |
| Orders | `Order`: id, productId, quantity, total, status, createdAt | Yes |
| Payments | `Charge`: id, orderId (unique), amount, createdAt<br>`Refund`: id, orderId (unique), amount, createdAt | Yes |
| Inventory | `Stock`: productId, available<br>`Reservation`: id, orderId (unique), productId, quantity, createdAt | No |

Every service also has:

- `Inbox`: messageId (primary key), processedAt

Services with an outbox have:

- `Outbox`: id, type, payload, correlationId, createdAt, sentAt

## Events

| Event | Publisher | Consumer | Consumer's work | Payload |
| --- | --- | --- | --- | --- |
| `order.created` | Orders, through the outbox | Payments | Save a charge | `orderId`, `productId`, `quantity`, `total` |
| `payment.succeeded` | Payments, through the outbox | Inventory | Reserve stock | `orderId`, `productId`, `quantity` |
| `stock.reserved` | Inventory, directly | Orders | Set the order to `CONFIRMED` | `orderId` |
| `stock.failed` | Inventory, directly | Payments | Refund the charged amount | `orderId` |
| `payment.refunded` | Payments, through the outbox | Orders | Set the order to `CANCELLED` | `orderId` |

Every message body has the same envelope: `id`, `type`, `occurredAt`, `data`. The payload above is the content of `data`.

`total` travels as a decimal string (`"49.99"`), so the value stays exact between services.

## Routing

One durable topic exchange, `saga.events`, and one durable queue per service. Each service declares only its own queue.

| Queue | Bound routing keys |
| --- | --- |
| `orders.queue` | `stock.reserved`, `payment.refunded` |
| `payments.queue` | `order.created`, `stock.failed` |
| `inventory.queue` | `payment.succeeded` |

## Order status

```mermaid
stateDiagram-v2
    [*] --> PENDING: POST /orders
    PENDING --> CONFIRMED: stock.reserved
    PENDING --> CANCELLED: payment.refunded
    CONFIRMED --> [*]
    CANCELLED --> [*]
```

`CONFIRMED` and `CANCELLED` are final. The status update is conditional on the order still being `PENDING`.

## Identifiers

- **`messageId`** identifies one event. For Orders and Payments it is the ID of the outbox row, so a resend carries the same ID. Inventory generates it when it publishes.
- **`correlationId`** identifies the whole journey of one order. It is created when `POST /orders` arrives, saved on the outbox row, carried in the message properties, and copied by each consumer to the event it produces.
- **`orderId`** identifies the order, and travels in the payload.

## Consistency rules

1. A consumer does all of its database work in one transaction: the inbox row, the business write, and the outbox row if it has one.
2. The inbox row is inserted first, without checking beforehand. A unique violation means the message was already handled.
3. Orders and Payments never publish from a request or a message handler. They write to the outbox, and the relay publishes.
4. An outbox row is marked as sent only after the broker confirms the message and did not return it as unroutable.
5. Stock is taken with a single conditional update (`available >= quantity`), so concurrent orders cannot oversell.
6. A refund uses the amount stored on the charge, not an amount taken from a message.

## Failure handling in consumers

| Case | Action |
| --- | --- |
| Success | Ack after the work is committed (and, in Inventory, after the event is published) |
| Duplicate message | Ack and skip |
| Body is not valid JSON | Discard without requeueing |
| `stock.failed` for an order with no charge | Discard without requeueing |
| Status event for an order that is not `PENDING` | Discard without requeueing |
| Out of stock, or unknown product | Not a failure: publish `stock.failed` |
| Any other error, such as the database being unreachable | Wait, then nack with requeue |
