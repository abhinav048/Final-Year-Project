import { randomBytes } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { isAddress, verifyMessage } from "ethers";

const challenges = new Map<string, { message: string; expires: number }>();
const sessions = new Map<string, { address: string; expires: number }>();
const LIMIT = 2000;

export const auth = Router();
export const sameWallet = (address: unknown, wallet: unknown) =>
  typeof address === "string" && typeof wallet === "string" &&
  address.toLowerCase() === wallet.toLowerCase();

export function isAdmin(wallet: string) {
  return (process.env.ADMIN_WALLETS || "").split(",").some(address => sameWallet(address.trim(), wallet));
}

function prune<T extends { expires: number }>(entries: Map<string, T>) {
  for (const [key, value] of entries) if (value.expires <= Date.now()) entries.delete(key);
}

auth.post("/challenge", (req, res) => {
  const { address } = req.body ?? {};
  if (typeof address !== "string" || !isAddress(address)) {
    return res.status(400).json({ success: false, error: "Valid wallet address required" });
  }
  prune(challenges);
  if (challenges.size >= LIMIT) return res.sendStatus(429);
  const nonce = randomBytes(32).toString("hex");
  const expires = Date.now() + 120_000;
  const message = `SeedSure sign-in at ${process.env.AUTH_AUDIENCE || "http://localhost:5001"}\nWallet: ${address.toLowerCase()}\nNonce: ${nonce}\nExpires: ${new Date(expires).toISOString()}`;
  challenges.set(nonce, { message, expires });
  res.set("Cache-Control", "no-store").json({ success: true, data: { nonce, message } });
});

auth.post("/session", (req, res) => {
  const { nonce, address, signature } = req.body ?? {};
  const challenge = challenges.get(nonce);
  if (!challenge || challenge.expires <= Date.now() ||
      typeof address !== "string" || !isAddress(address) ||
      typeof signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(signature)) {
    return res.sendStatus(401);
  }
  try {
    if (!challenge.message.includes(`\nWallet: ${address.toLowerCase()}\n`) ||
        !sameWallet(verifyMessage(challenge.message, signature), address)) return res.sendStatus(401);
  } catch {
    return res.sendStatus(401);
  }
  prune(sessions);
  if (sessions.size >= LIMIT) return res.sendStatus(429);
  challenges.delete(nonce);
  const token = randomBytes(32).toString("hex");
  sessions.set(token, { address: address.toLowerCase(), expires: Date.now() + 3600_000 });
  res.set("Cache-Control", "no-store").json({ success: true, data: { token, address: address.toLowerCase(), admin: isAdmin(address) } });
});

export const requireWallet: RequestHandler = (req, res, next) => {
  const token = req.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  const session = token && sessions.get(token);
  if (!session || session.expires <= Date.now()) {
    res.status(401).json({ success: false, error: "Wallet sign-in required" });
    return;
  }
  res.locals.wallet = session.address;
  res.set("Cache-Control", "no-store");
  next();
};

export const requireAdmin: RequestHandler = (_req, res, next) => {
  if (!isAdmin(res.locals.wallet)) {
    res.status(403).json({ success: false, error: "Administrator role required" });
    return;
  }
  next();
};


auth.delete("/session", requireWallet, (req, res) => {
  sessions.delete(req.get("authorization")!.slice(7));
  res.sendStatus(204);
});
