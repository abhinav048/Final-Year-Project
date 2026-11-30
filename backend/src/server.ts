import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { initDatabase } from "./db.js";
import { router } from "./routes.js";

const app = express();
const PORT = Number(process.env.PORT || 5001);

// Initialize Database & Seeds
initDatabase();

app.disable("x-powered-by");
app.use(cors({
  origin: (process.env.CORS_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173").split(",").map(value => value.trim())
}));
app.use((_req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "no-referrer");
  next();
});

const attempts = new Map<string, number>();
let windowStarted = Date.now();
app.use("/api", (req, res, next) => {
  if (Date.now() - windowStarted >= 60_000) {
    attempts.clear();
    windowStarted = Date.now();
  }
  const key = req.ip ?? "unknown";
  const count = attempts.get(key) ?? 0;
  if (count >= 180 || (!attempts.has(key) && attempts.size >= 10_000)) {
    res.set("Retry-After", "60").sendStatus(429);
    return;
  }
  attempts.set(key, count + 1);
  next();
});
app.use(express.json({ limit: "128kb" }));

const uploadsDir = path.resolve(process.env.UPLOADS_PATH || "uploads");
app.use("/uploads", express.static(uploadsDir, {
  index: false,
  setHeaders: res => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Type", "application/octet-stream");
  }
}));

// Health check
app.get("/health", (_req, res) => {
  res.json({
    status: "healthy",
    service: "SeedSure Backend API & Cache",
    timestamp: new Date().toISOString()
  });
});

// Mount API routes
app.use("/api", router);

// Global Error Handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("SeedSure Server Error:", err);
  const status = err.code?.startsWith("LIMIT_") ? 413 : err.status === 400 || err.status === 413 ? err.status : 500;
  res.status(status).json({
    success: false,
    error: status === 413 ? "Request exceeds size limits" : status === 400 ? "Invalid request" : "Internal server error"
  });
});

const server = app.listen(PORT, process.env.HOST || "127.0.0.1", () => {
  console.log(`\n🌾 SeedSure Backend running at: http://localhost:${(server.address() as { port: number }).port}`);
  console.log(`📡 API Endpoints available at: http://localhost:${(server.address() as { port: number }).port}/api`);
  console.log(`🌱 Static IPFS/Upload Gateway: http://localhost:${(server.address() as { port: number }).port}/uploads\n`);
});

server.requestTimeout = 90_000;
server.headersTimeout = 15_000;
