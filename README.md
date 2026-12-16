# order-saga-lab

An order workflow split across three Node.js and TypeScript services (Orders, Payments, Inventory) that communicate through RabbitMQ and each own a PostgreSQL database. It uses a choreographed saga with a refund as the compensating action, a transactional outbox and idempotent consumers.

> A learning lab that shows how an order saga, outbox and idempotent consumers work. It is not a production microservices system.

**Stack:** Node.js 24, TypeScript, Express 5, Prisma 7, PostgreSQL 17, RabbitMQ 4, Docker Compose

## Skills

| Skill | Where to see it |
| --- | --- |
| Choreographed saga with a compensating action | [Refund on `stock.failed`](payments/src/workers/payments-worker.ts) |
| Transactional outbox | [Order and event saved in one transaction](orders/src/api/orders-api.ts), [relay](orders/src/api/outbox-relay.ts) |
| Idempotent consumers (inbox pattern) | [Payments worker](payments/src/workers/payments-worker.ts) |
| Concurrency control | [Conditional stock update](inventory/src/workers/inventory-worker.ts) |
| State transitions that are safe against late events | [Order status worker](orders/src/workers/orders-worker.ts) |
| RabbitMQ: topic routing, publisher confirms, mandatory publishing, ack and nack | [Relay](orders/src/api/outbox-relay.ts), [topology](orders/src/lib/topology.ts) |
| Database per service, with Prisma migrations | [`compose.yaml`](compose.yaml), [DESIGN.md](DESIGN.md) |
| Containerization and health checks | [`compose.yaml`](compose.yaml), [Dockerfile](orders/Dockerfile) |
| Failure testing: crash recovery and duplicate delivery | [Failure behavior](#failure-behavior) |

## Contents

- [Architecture](#architecture)
- [How to run](#how-to-run)
- [Failure behavior](#failure-behavior)
- [Design decisions](#design-decisions)
- [Known limitations](#known-limitations)
- [What I would change for production](#what-i-would-change-for-production)

## Architecture

```mermaid
flowchart LR
    client["Client"] -->|"POST /orders"| orders["Orders<br/>API + worker"]
    orders --- odb[("orders-db<br/>orders, outbox, inbox")]
    payments["Payments<br/>worker"] --- pdb[("payments-db<br/>charges, refunds, outbox, inbox")]
    inventory["Inventory<br/>worker"] --- idb[("inventory-db<br/>stock, reservations, inbox")]

    orders -->|"order.created"| mq{{"RabbitMQ"}}
    mq -->|"order.created"| payments
    payments -->|"payment.succeeded"| mq
    mq -->|"payment.succeeded"| inventory
    inventory -->|"stock.reserved / stock.failed"| mq
    mq -->|"stock.failed"| payments
    payments -->|"payment.refunded"| mq
    mq -->|"stock.reserved / payment.refunded"| orders
```

When there is stock:

```text
order.created  ->  payment.succeeded  ->  stock.reserved  ->  order is CONFIRMED
```

When there is not:

```text
order.created  ->  payment.succeeded  ->  stock.failed  ->  payment.refunded  ->  order is CANCELLED
```

### Events

| Event | Published by | Consumed by | What happens |
| --- | --- | --- | --- |
| `order.created` | Orders (outbox) | Payments | Payments saves a charge |
| `payment.succeeded` | Payments (outbox) | Inventory | Inventory tries to reserve the stock |
| `stock.reserved` | Inventory | Orders | The order becomes `CONFIRMED` |
| `stock.failed` | Inventory | Payments | Payments saves a refund |
| `payment.refunded` | Payments (outbox) | Orders | The order becomes `CANCELLED` |

Tables, payloads and consistency rules are in [DESIGN.md](DESIGN.md).

## How to run

You need Docker with Compose. These ports must be free: 3000, 3001, 3002, 3010, 5433, 5434, 5435, 5672, 15672. Payments are simulated, and the credentials in `compose.yaml` are for local use only.

**1. Clone the repository and start everything.** This builds the services, runs the database migrations and waits until every service is healthy.

```sh
git clone https://github.com/bahaa-aldein/order-saga-lab.git
cd order-saga-lab
docker compose up --build -d --wait
```

**2. Add stock** for a product.

```sh
docker compose exec inventory-worker npm run seed -- p1 10
```

**3. Place an order.**

bash:

```sh
curl -X POST http://localhost:3000/orders -H "Content-Type: application/json" -d '{"productId":"p1","quantity":1,"total":49.99}'
```

PowerShell:

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:3000/orders -ContentType application/json -Body '{"productId":"p1","quantity":1,"total":49.99}'
```

The API answers `202` with the order ID. The order is `PENDING` at this point.

**4. Check the order** a few seconds later, with the ID you got back. It should be `CONFIRMED`.

```sh
curl http://localhost:3000/orders/<id>
```

**5. Try the compensation.** Set the stock to 0, place another order, and check it again. It should end up `CANCELLED`, with a charge and a refund.

```sh
docker compose exec inventory-worker npm run seed -- p1 0
```

**Useful while it runs**

```sh
docker compose logs -f orders-api orders-worker payments-worker inventory-worker
```

- RabbitMQ management: http://localhost:15672 (user `admin`, password `secret`)
- Health checks: `GET /health` on ports 3000 (Orders API), 3010 (Orders worker), 3001 (Payments), 3002 (Inventory)

**Stop**

```sh
docker compose down
```

Add `-v` to also delete the databases and queues.

## Failure behavior

### F1: stock runs out

**How:** set the stock of `p1` to 0, then send one order for 1 unit at 49.99.

**Expected** (written before the run):

- The order ends `CANCELLED`.
- One row in `Charge` and one row in `Refund`, for the same order.
- Four events: `order.created` (Orders, outbox), `payment.succeeded` (Payments, outbox), `stock.failed` (Inventory, published directly), `payment.refunded` (Payments, outbox).
- Four different `messageId`s and one `correlationId`.

**Happened:** all of the above. Log lines from the run, put in causal order:

```text
orders-api       | [orders] accepted orderId=02665681-5680-40d7-b004-1fd8c813f170 correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
orders-api       | [relay] published 7d01ad0f-4d53-48dc-a27a-491a8e94bb50 (order.created) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
payments-worker  | [payments] charged orderId=02665681-5680-40d7-b004-1fd8c813f170 7d01ad0f-4d53-48dc-a27a-491a8e94bb50 (order.created) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
payments-worker  | [relay] published c151ba74-b089-4383-8eb5-d4ee94d74194 (payment.succeeded) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
inventory-worker | [inventory] published stock.failed orderId=02665681-5680-40d7-b004-1fd8c813f170 c151ba74-b089-4383-8eb5-d4ee94d74194 (payment.succeeded) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
payments-worker  | [payments] refunded orderId=02665681-5680-40d7-b004-1fd8c813f170 e232793d-c57d-4c8e-b820-eee647025f89 (stock.failed) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
payments-worker  | [relay] published c67ec292-e1c6-4d2a-a321-ec04fe3ef062 (payment.refunded) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
orders-worker    | [orders] orderId=02665681-5680-40d7-b004-1fd8c813f170 is now CANCELLED c67ec292-e1c6-4d2a-a321-ec04fe3ef062 (payment.refunded) correlationId=dab72a7b-f750-42d7-a64d-c233741fcc5d
```

The charge was saved at 13:28:11.238 and the refund at 13:28:11.904. Both rows are for 49.99.

In this run Inventory's log line showed only the ID of the message it received (`c151ba74`). The ID of the `stock.failed` it published is `e232793d`, visible in the Payments line that consumed it. The log line now prints both.

### F2: crash after commit

**How:** set the stock of `p1` to 10, start Orders with `CRASH_AFTER_COMMIT=1` (the process exits right after the order transaction commits), send one order, look at the system, then start Orders again without the switch and send nothing new.

**Expected** (written before the run):

- The client gets no response.
- While Orders is down: the order row exists as `PENDING`, its outbox row exists with `sentAt` still null, and Payments has charged nothing.
- After Orders starts again: the relay finds the unsent row and publishes it, and the saga runs to `CONFIRMED` with no new request.

**Happened:** all of the above.

The client:

```text
Invoke-RestMethod: The response ended prematurely. (ResponseEnded)
```

Orders, at the moment it died:

```text
orders-api | [orders] CRASH_AFTER_COMMIT orderId=fd9f0121-b7d1-4f43-b7ae-9d1c3d492e51 correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
```

The Orders database while the service was down (Payments had logged nothing):

```text
                  id                  | status
--------------------------------------+---------
 fd9f0121-b7d1-4f43-b7ae-9d1c3d492e51 | PENDING

     type      | sentAt |            correlationId
---------------+--------+--------------------------------------
 order.created |        | 4b6bbb5d-d551-4766-857c-a94cabc0d848
```

After starting Orders again, log lines in causal order:

```text
orders-api       | [relay] published 47dc7540-0224-4569-bfc2-5cf24e396ad8 (order.created) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
payments-worker  | [payments] charged orderId=fd9f0121-b7d1-4f43-b7ae-9d1c3d492e51 47dc7540-0224-4569-bfc2-5cf24e396ad8 (order.created) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
payments-worker  | [relay] published e2834939-f658-473a-a947-372597f8c1dd (payment.succeeded) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
inventory-worker | [inventory] published 14dca820-e348-4b34-b484-cac11c9745a3 (stock.reserved) orderId=fd9f0121-b7d1-4f43-b7ae-9d1c3d492e51, in reply to e2834939-f658-473a-a947-372597f8c1dd (payment.succeeded) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
orders-worker    | [orders] orderId=fd9f0121-b7d1-4f43-b7ae-9d1c3d492e51 is now CONFIRMED 14dca820-e348-4b34-b484-cac11c9745a3 (stock.reserved) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
```

The `correlationId` is the same before and after the restart, because it was saved on the outbox row in the same transaction as the order.

### F3: duplicate delivery

**How:** after the order from F2 was `CONFIRMED`, set `sentAt` back to null on its `order.created` outbox row. This is the state a crash leaves behind if the relay publishes and dies before it saves `sentAt`, so the relay sends the same message again, with the same `messageId`.

**Expected** (written before the run):

- Payments receives the message, the insert of its `messageId` into the inbox hits the primary key, and Payments acks it and logs a duplicate.
- Inventory and the Orders worker do nothing, because no new event is published.
- The number of charges, the stock and the order statuses stay the same.

**Happened:** all of the above.

```text
orders-api      | [relay] published 47dc7540-0224-4569-bfc2-5cf24e396ad8 (order.created) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
payments-worker | [payments] duplicate (Inbox), skipping 47dc7540-0224-4569-bfc2-5cf24e396ad8 (order.created) correlationId=4b6bbb5d-d551-4766-857c-a94cabc0d848
```

|                  | Before    | After     |
| ---------------- | --------- | --------- |
| Rows in `Charge` | 2         | 2         |
| Stock of `p1`    | 9         | 9         |
| Order from F2    | CONFIRMED | CONFIRMED |

Delivery is at-least-once, so the message arrived twice. The inbox is what makes it take effect once.

## Design decisions

**Why choreography and not orchestration.** The flow is short: three steps and one compensation. Each service only needs to know which event it reacts to, so a coordinator would add a fourth component without removing much. The price is that no single place in the code shows the whole flow. With more steps or more branches, I would move to an orchestrator.

**Why an outbox in Orders and Payments.** Saving to Postgres and publishing to RabbitMQ are two writes to two systems, and no transaction covers both. A crash between them would leave an order or a charge that no other service ever hears about. With the outbox, the event is saved in the same transaction as the business row and a relay publishes it afterwards. F2 shows this.

**Why an inbox in every consumer.** Delivery is at-least-once. The relay can publish a message and crash before marking it as sent, and the broker redelivers anything that was not acked. The `messageId` is the primary key of the inbox and is inserted in the same transaction as the work, so a second delivery has no effect. F3 shows this.

**Why `orderId` is also unique on charges, refunds and reservations.** The inbox stops the same message twice. It cannot stop two different messages about the same order. The unique constraint enforces the business rule itself: one charge, one refund and one reservation per order.

**Why stock is taken with a conditional update.** Reading the stock, checking it and then subtracting lets two concurrent orders both pass the check. `UPDATE ... WHERE available >= quantity` does the check and the write in one statement, and the number of updated rows says whether it worked.

**Why no shared package.** A shared package is an easy way to make services deploy together. The small RabbitMQ helper is copied into each service instead. The cost is some duplicated code.

## Known limitations

- **Inventory has no outbox.** It commits the reservation and then publishes. If it crashes between the two, or the publish fails, `stock.reserved` or `stock.failed` is never sent: the redelivered message hits the inbox and is skipped as a duplicate. The order stays `PENDING`, with the customer charged. This gap is left in on purpose.
- **`POST /orders` is not idempotent.** If the response is lost (as in F2) and the client retries, that is a second order and a second charge.
- **The client sends the total.** There is no price lookup, so the amount is not trustworthy.
- **No `payment.failed` path.** Payments are simulated and always succeed.
- **No dead-letter queue.** Discarded messages are logged and gone. A message that is valid JSON but has the wrong shape can be retried forever.
- **One relay per service is assumed.** The relay does not lock the rows it reads, so several instances would publish the same rows. Consumers would deduplicate them, but it is wasted work.
- **No authentication or authorization**, on the API or between services. Anyone who can publish to the broker can send events.
- **Correlation IDs only.** There is no distributed tracing, metrics or alerting, and nothing detects an order that stays `PENDING`.

## What I would change for production

1. Give Inventory an outbox, written in the same transaction as the stock update and the reservation (and for `stock.failed` as well).
2. Accept an `Idempotency-Key` header on `POST /orders`, created by the client once per purchase and stored under a unique constraint. A retry with the same key returns the original order.
3. Compute the total on the server, from a price the server owns.
4. Add retry limits and dead-letter queues, validate event payloads at runtime, and alert on dead-lettered messages.
5. Detect sagas that are stuck: alert on orders that have been `PENDING` longer than expected.
6. Let relays run in parallel safely with `SELECT ... FOR UPDATE SKIP LOCKED`.
7. Move credentials into a secret store, and give each service its own broker user with permission to publish only its own events.
8. Add distributed tracing with OpenTelemetry, and automated tests for F1 to F3.
