# order-saga-lab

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
