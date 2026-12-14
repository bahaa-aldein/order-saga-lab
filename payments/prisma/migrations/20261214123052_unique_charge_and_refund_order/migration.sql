-- CreateIndex
CREATE UNIQUE INDEX "Charge_orderId_key" ON "Charge"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_orderId_key" ON "Refund"("orderId");
