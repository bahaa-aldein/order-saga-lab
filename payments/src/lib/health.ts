import { createServer } from "node:http";
import { prisma } from "./db.js";

// GET /health for a worker, which has no other HTTP server.
// A lost broker connection already exits the process, so only the database is checked.
export function startHealthServer(port: number): void {
  createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }

    try {
      await prisma.$queryRaw`SELECT 1`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
    } catch {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "unavailable" }));
    }
  }).listen(port);
}
