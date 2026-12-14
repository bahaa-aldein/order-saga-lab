import { prisma } from "../lib/db.js";

// Usage: npm run seed -- <productId> <available>
const [productId, value] = process.argv.slice(2);
const available = Number(value);

if (!productId || !value || !Number.isInteger(available) || available < 0) {
  console.error("usage: npm run seed -- <productId> <available>");
  process.exit(1);
}

await prisma.stock.upsert({
  where: { productId },
  create: { productId, available },
  update: { available },
});
console.log(`[seed] ${productId} available=${available}`);
await prisma.$disconnect();
