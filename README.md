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
