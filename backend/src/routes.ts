import { randomUUID } from "node:crypto";
import { auth, isAdmin, requireAdmin, requireWallet, sameWallet } from "./auth.js";
import { Router, Request, Response, RequestHandler } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { execFile } from "child_process";
import { promisify } from "util";
import { db } from "./db.js";
import { computeSha256, CONTRACT_ADDRESSES, CONTRACT_ABIS, DEFAULT_ACCOUNTS } from "./contracts.js";
import { calculateTrustScore, SellerFeatures } from "./mlScorer.js";
import {
  getBlockchainStatus,
  getSessionTransactions,
  recordSessionTransaction,
  verifyCertificateHashOnChain
} from "./blockchain.js";

const execFileAsync = promisify(execFile);

export const router = Router();
router.use("/auth", auth);

// Ensure upload directory exists
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_PATH || "uploads");
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, _file, cb) => cb(null, randomUUID())
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024, files: 25, fields: 12, fieldSize: 1024 } });
function clearUpload(file: string) {
  try { fs.unlinkSync(file); } catch (error: any) {
    if (error.code !== "ENOENT") console.warn("Unable to remove temporary upload", error.code);
  }
}

const mlServiceUrl = () => process.env.ML_SERVICE_URL || "http://127.0.0.1:8000";
let activeAssessments = 0;
const limitAssessments: RequestHandler = (_req, res, next) => {
  if (activeAssessments >= 2) {
    res.set("Retry-After", "5").sendStatus(429);
    return;
  }
  activeAssessments++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeAssessments--;
  };
  res.once("finish", release);
  res.once("close", release);
  next();
};

const requireSimulatedEscrow: RequestHandler = (_req, res, next) => {
  if (process.env.SIMULATED_ESCROW === "true" ||
      (process.env.NODE_ENV !== "production" && process.env.SIMULATED_ESCROW !== "false")) {
    next();
    return;
  }
  res.status(503).json({ success: false, error: "API escrow is in simulation mode and disabled on this server" });
};

// Helper to recompute seller features and score with auditable reason
function getSellerFeatures(seller: any): SellerFeatures {
  const sellerAddress = seller.address;

  // 1. Fetch historical average AI Visual Seed Quality Score from verified batches
  const qualityQuery = db.prepare(`
    SELECT AVG(aiVisualQualityScore) as avgQuality, COUNT(*) as assessedCount
    FROM seeds
    WHERE sellerAddress = ? AND aiVisualQualityScore IS NOT NULL AND EXISTS (
      SELECT 1 FROM seed_quality_reports
      WHERE seed_quality_reports.batchId = seeds.id AND seed_quality_reports.reportHash = seeds.aiReportHash
    )
  `).get(sellerAddress) as { avgQuality: number | null; assessedCount: number };

  const avgAiQuality = qualityQuery?.avgQuality != null
    ? parseFloat(qualityQuery.avgQuality.toFixed(2))
    : undefined;
  const aiAssessedCount = qualityQuery?.assessedCount || 0;

  const { settledOrders } = db.prepare(`SELECT COUNT(*) AS settledOrders FROM orders
    WHERE sellerAddress = ? AND status IN ('COMPLETED', 'REFUNDED', 'DELIVERED')`)
    .get(sellerAddress) as { settledOrders: number };

  return {
    sellerAddress: seller.address,
    totalOrders: seller.totalOrders,
    settledOrders: Math.max(settledOrders, seller.successfulOrders + seller.failedOrders, seller.deliveredOrders),
    successfulOrders: seller.successfulOrders,
    failedOrders: seller.failedOrders,
    deliveredOrders: seller.deliveredOrders,
    delayedOrders: seller.delayedOrders,
    disputedOrders: seller.disputedOrders,
    disputesLost: seller.disputesLost,
    certifiedBatchesCount: seller.certifiedBatchesCount,
    totalBatchesCount: seller.totalBatchesCount,
    avgFarmerRating: seller.avgFarmerRating,
    ratingCount: seller.ratingCount,
    accountAgeDays: Math.max(1, Math.round((Date.now() - new Date(seller.registeredAt).getTime()) / (1000 * 3600 * 24))),
    daysSinceLastActivity: 1,
    avgAiQualityScore: avgAiQuality,
    aiAssessedBatchesCount: aiAssessedCount,
    isCaVerified: seller.isVerified
  };

}

export function syncSellerScore(sellerAddress: string, triggerEvent: string, reason?: string) {
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(sellerAddress) as any;
  if (!seller) return null;
  sellerAddress = seller.address;
  const features = getSellerFeatures(seller);
  const scoreResult = calculateTrustScore(features);
  const previousScore = seller.trustScore ?? 50;
  const auditReason = reason || `Dynamic trust score recalculated (${triggerEvent || "METRIC_UPDATE"})`;

  db.transaction(() => {
    // Update seller record with comprehensive metrics
    db.prepare(`
      UPDATE sellers
      SET trustScore = ?,
          riskCategory = ?,
          trustCategory = ?,
          confidenceLevel = ?,
          dataCoveragePercent = ?,
          isNewSeller = ?,
          avgAiQualityScore = ?,
          updatedAt = ?
      WHERE address = ?
    `).run(
      scoreResult.trustScore,
      scoreResult.riskCategory,
      scoreResult.trustCategory,
      scoreResult.confidenceLevel,
      scoreResult.dataCoveragePercent,
      scoreResult.isNewSeller ? 1 : 0,
      features.avgAiQualityScore ?? null,
      new Date().toISOString(),
      sellerAddress
    );

    // Record immutable history log with previous score and explicit human-auditable reason
    db.prepare(`
      INSERT INTO trust_score_history (
        sellerAddress, previousScore, score, riskCategory, modelVersion, featuresHash, featuresJson, triggerEvent, reason, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sellerAddress,
      previousScore,
      scoreResult.trustScore,
      scoreResult.riskCategory,
      scoreResult.modelVersion,
      scoreResult.featuresHash,
      JSON.stringify(scoreResult.rawFeatures),
      triggerEvent || "SCORE_UPDATE",
      auditReason,
      new Date().toISOString()
    );
  })();

  recordSessionTransaction(
    "TrustScoreRegistry",
    "TrustScoreUpdatedWithReason",
    DEFAULT_ACCOUNTS.oracle,
    `Dynamic Oracle updated trust score: ${previousScore} → ${scoreResult.trustScore}/100 (${scoreResult.trustCategory}) for ${sellerAddress}. Reason: ${auditReason} [featuresHash: ${scoreResult.featuresHash.slice(0, 10)}...]`
  );

  return scoreResult;
}

// ==========================================
// 1. SEEDS / BATCHES ENDPOINTS
// ==========================================

// GET /api/seeds
router.get("/seeds", (req: Request, res: Response) => {
  const { q, category, minTrust, certifiedOnly, sort } = req.query;

  let query = `
    SELECT s.*, sel.name as sellerName, sel.trustScore as sellerTrustScore,
           sel.riskCategory as sellerRiskCategory, sel.isVerified as sellerVerified
    FROM seeds s
    JOIN sellers sel ON s.sellerAddress = sel.address
    WHERE 1=1
  `;
  const params: any[] = [];

  if (q) {
    query += ` AND (s.name LIKE ? OR s.cropType LIKE ? OR s.variety LIKE ? OR sel.name LIKE ?)`;
    const searchPattern = `%${q}%`;
    params.push(searchPattern, searchPattern, searchPattern, searchPattern);
  }

  if (category && category !== "All") {
    query += ` AND s.cropType = ?`;
    params.push(category);
  }

  if (minTrust) {
    query += ` AND sel.trustScore >= ?`;
    params.push(Number(minTrust));
  }

  if (certifiedOnly === "true") {
    query += ` AND s.certificationStatus = 'Certified'`;
  }

  // Sorting
  switch (sort) {
    case "price_asc":
      query += ` ORDER BY s.pricePerKg ASC`;
      break;
    case "price_desc":
      query += ` ORDER BY s.pricePerKg DESC`;
      break;
    case "germination":
      query += ` ORDER BY s.germinationRate DESC`;
      break;
    case "newest":
      query += ` ORDER BY s.id DESC`;
      break;
    case "trust":
    default:
      query += ` ORDER BY sel.trustScore DESC, s.germinationRate DESC`;
      break;
  }

  const rows = db.prepare(query).all(...params);
  res.json({ success: true, count: rows.length, data: rows });
});

// GET /api/seeds/:id
router.get("/seeds/:id", (req: Request, res: Response) => {
  const seed = db.prepare(`
    SELECT s.*, sel.name as sellerName, sel.description as sellerDescription,
           sel.trustScore as sellerTrustScore, sel.riskCategory as sellerRiskCategory,
           sel.isVerified as sellerVerified, sel.avgFarmerRating as sellerRating,
           sel.totalOrders as sellerTotalOrders, sel.deliveredOrders as sellerDeliveredOrders
    FROM seeds s
    JOIN sellers sel ON s.sellerAddress = sel.address
    WHERE s.id = ?
  `).get(req.params.id) as any;

  if (!seed) {
    return res.status(404).json({ success: false, error: "Seed batch not found" });
  }

  const reviews = db.prepare(`
    SELECT f.id, f.batchId, f.sellerAddress, f.rating, f.comment, f.createdAt, o.quantityKg
    FROM feedback f
    JOIN orders o ON f.orderId = o.id
    WHERE f.batchId = ?
    ORDER BY f.id DESC
  `).all(req.params.id);

  // Compute seller explainability breakdown
  const seller = db.prepare("SELECT * FROM sellers WHERE address = ?").get(seed.sellerAddress) as any;
  const features = getSellerFeatures(seller);
  const trustData = calculateTrustScore(features);

  res.json({
    success: true,
    data: {
      ...seed,
      reviews,
      trustExplanation: trustData
    }
  });
});

// POST /api/seeds (Register New Seed Batch)
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function unexpired(value: unknown) {
  return validDate(value) && value >= new Date().toISOString().slice(0, 10);
}

router.post("/seeds", requireWallet, (req: Request, res: Response) => {
  let {
    sellerAddress, name, cropType, variety, batchNumber, manufacturer,
    germinationRate, purity, vigor, moisture, diseaseResistance,
    harvestDate, expiryDate, pricePerKg, availableQuantityKg,
    metadataCID, certificateCID, certificateText,
    aiReportHash: submittedReportHash, imagesJson, seedOrigin
  } = req.body;

  if (typeof name !== "string" || !name.trim() || typeof batchNumber !== "string" || !batchNumber.trim() || !Number.isFinite(pricePerKg) || pricePerKg <= 0 ||
      !Number.isFinite(availableQuantityKg) || availableQuantityKg < 0) {
    return res.status(400).json({ success: false, error: "Missing required seed batch fields" });
  }

  if (!sameWallet(sellerAddress, res.locals.wallet)) return res.sendStatus(403);
  if (!validDate(harvestDate) || !unexpired(expiryDate) || expiryDate <= harvestDate) {
    return res.status(400).json({ success: false, error: "Expiry must be after harvest and cannot be in the past." });
  }
  const documentText = certificateText ?? req.body.certificateRawText ?? (name + " " + batchNumber);
  if (typeof documentText !== "string" || !documentText.trim()) {
    return res.status(400).json({ success: false, error: "Invalid certificate text" });
  }
  // Check seller trust score gating
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(sellerAddress) as any;
  if (!seller) {
    return res.status(404).json({ success: false, error: "Seller not found" });
  }
  sellerAddress = seller.address;
  if (seller.isSuspended) {
    return res.status(403).json({ success: false, error: "Suspended sellers cannot register new batches" });
  }

  const report = typeof submittedReportHash === "string"
    ? db.prepare(`SELECT * FROM seed_quality_reports
        WHERE reportHash = ? AND lower(sellerAddress) = lower(?) AND batchNumber = ? AND batchId IS NULL`)
      .get(submittedReportHash, seller.address, batchNumber) as any
    : undefined;
  if (submittedReportHash != null && (!report ||
      report.cropType.toLowerCase() !== String(cropType).trim().toLowerCase() ||
      report.variety !== (variety || "Soybean"))) {
    return res.status(409).json({ success: false, error: "Assessment does not match this batch. Analyze again." });
  }
  const aiVisualQualityScore = report?.visualQualityScore;
  const aiQualityCategory = report?.qualityCategory;
  const aiReportCID = report?.reportCID;
  const aiReportHash = report?.reportHash;
  const aiModelVersion = report?.modelVersion;
  const aiAnalyzedAt = report?.createdAt;
  const aiClassDistributionJson = report?.distributionJson;

  const certHash = computeSha256(documentText);

  try {
    const info = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO seeds (
          sellerAddress, name, cropType, variety, batchNumber, manufacturer,
          germinationRate, purity, vigor, moisture, diseaseResistance, harvestDate,
          expiryDate, pricePerKg, availableQuantityKg, metadataCID, certificateCID,
          certificateHash, certificationStatus, isDemo, createdAt,
          aiVisualQualityScore, aiQualityCategory, aiReportCID, aiReportHash,
          aiModelVersion, aiAnalyzedAt, aiClassDistributionJson, imagesJson, seedOrigin
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sellerAddress, name, cropType, variety, batchNumber, manufacturer,
        germinationRate, purity, vigor, moisture, diseaseResistance, harvestDate,
        expiryDate, pricePerKg, availableQuantityKg, metadataCID || "bafybeimeta" + Date.now(),
        certificateCID || "bafybeicert" + Date.now(), certHash, new Date().toISOString(),
        aiVisualQualityScore != null ? Number(aiVisualQualityScore) : null,
        aiQualityCategory || null,
        aiReportCID || null,
        aiReportHash || null,
        aiModelVersion || null,
        aiAnalyzedAt || null,
        aiClassDistributionJson ? (typeof aiClassDistributionJson === "string" ? aiClassDistributionJson : JSON.stringify(aiClassDistributionJson)) : null,
        imagesJson ? (typeof imagesJson === "string" ? imagesJson : JSON.stringify(imagesJson)) : "[]",
        seedOrigin || null
      );

      db.prepare("INSERT INTO seed_certificates (batchId, documentText) VALUES (?, ?)")
        .run(info.lastInsertRowid, documentText);
      if (report) db.prepare("UPDATE seed_quality_reports SET batchId = ? WHERE id = ?").run(info.lastInsertRowid, report.id);

      // Increment seller totalBatchesCount
      db.prepare("UPDATE sellers SET totalBatchesCount = totalBatchesCount + 1 WHERE address = ?").run(sellerAddress);

      const reason = aiVisualQualityScore != null
        ? `New seed batch registered with AI visual quality assessment (Batch #${batchNumber}, Score: ${aiVisualQualityScore}/100)`
        : `New seed batch registered (Batch #${batchNumber})`;
      syncSellerScore(sellerAddress, "BATCH_REGISTERED", reason);
    return info;
    })();

    const onChainTx = recordSessionTransaction(
      "SeedRegistry",
      "BatchRegistered",
      sellerAddress,
      `Registered seed lot #${info.lastInsertRowid}: ${name} (${batchNumber}) [certHash: ${certHash.slice(0, 10)}...]`
    );

    if (aiVisualQualityScore != null && aiReportCID) {
      recordSessionTransaction(
        "SeedRegistry",
        "BatchQualityAssessed",
        DEFAULT_ACCOUNTS.oracle,
        `Oracle stamped AI Visual Seed Quality Score: ${aiVisualQualityScore}/100 for Lot #${info.lastInsertRowid} (${batchNumber}) [reportCID: ${aiReportCID}]`
      );
    }

    res.json({
      success: true,
      data: {
        id: info.lastInsertRowid,
        certificateHash: certHash,
        status: "Pending",
        aiVisualQualityScore: aiVisualQualityScore != null ? Number(aiVisualQualityScore) : null,
        transactionHash: onChainTx.txHash
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: "Operation failed" });
  }
});

// POST /api/seeds/:id/certify (CA Action)
router.post("/seeds/:id/certify", requireWallet, requireAdmin, (req: Request, res: Response) => {
  const certifierAddress = res.locals.wallet;
  const seed = db.prepare("SELECT * FROM seeds WHERE id = ?").get(req.params.id) as any;
  if (!seed) return res.status(404).json({ success: false, error: "Seed not found" });

  if (seed.certificationStatus !== "Pending") return res.sendStatus(409);

  const updatedScore = db.transaction(() => {
    db.prepare(`
      UPDATE seeds
      SET certificationStatus = 'Certified', certifiedBy = ?, certifiedAt = ?
      WHERE id = ?
    `).run(certifierAddress, new Date().toISOString(), req.params.id);

    // Update seller certifiedBatchesCount
    db.prepare("UPDATE sellers SET certifiedBatchesCount = certifiedBatchesCount + 1 WHERE address = ?").run(seed.sellerAddress);
    return syncSellerScore(seed.sellerAddress, "BATCH_CERTIFIED");
  })();

  const certTx = recordSessionTransaction(
    "SeedRegistry",
    "BatchCertified",
    certifierAddress,
    `Certification Authority certified lot #${req.params.id} (${seed.name}) in SQLite`
  );

  res.json({ success: true, message: "Batch certified by Authority", trustScore: updatedScore, transactionHash: certTx.txHash });
});

// POST /api/seeds/:id/revoke (CA Action)
router.post("/seeds/:id/revoke", requireWallet, requireAdmin, (req: Request, res: Response) => {
  const { reason } = req.body;
  const certifierAddress = res.locals.wallet;
  const seed = db.prepare("SELECT * FROM seeds WHERE id = ?").get(req.params.id) as any;
  if (!seed) return res.status(404).json({ success: false, error: "Seed not found" });

  if (seed.certificationStatus === "Revoked") return res.sendStatus(409);

  const updatedScore = db.transaction(() => {
    db.prepare(`
      UPDATE seeds
      SET certificationStatus = 'Revoked', certifiedBy = ?, certifiedAt = ?
      WHERE id = ?
    `).run(certifierAddress, new Date().toISOString(), req.params.id);

    if (seed.certificationStatus === "Certified") {
      db.prepare("UPDATE sellers SET certifiedBatchesCount = MAX(0, certifiedBatchesCount - 1) WHERE address = ?").run(seed.sellerAddress);
    }
    return syncSellerScore(seed.sellerAddress, "BATCH_REVOKED");
  })();

  const revokeTx = recordSessionTransaction(
    "SeedRegistry",
    "BatchRevoked",
    certifierAddress,
    `Certification revoked for lot #${req.params.id}: ${reason || "Audit Failure"}`
  );

  res.json({ success: true, message: `Batch revoked: ${reason || "Failed quality audit"}`, trustScore: updatedScore, transactionHash: revokeTx.txHash });
});

// ==========================================
// 2. SELLERS ENDPOINTS
// ==========================================

// GET /api/sellers
router.get("/sellers", (_req: Request, res: Response) => {
  const sellers = db.prepare("SELECT * FROM sellers ORDER BY trustScore DESC").all();
  res.json({ success: true, data: sellers });
});

// GET /api/sellers/:address
router.get("/sellers/:address", (req: Request, res: Response) => {
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(req.params.address) as any;
  if (!seller) return res.status(404).json({ success: false, error: "Seller not found" });

  const batches = db.prepare("SELECT * FROM seeds WHERE sellerAddress = ? ORDER BY id DESC").all(seller.address);
  const scoreHistory = db.prepare("SELECT * FROM trust_score_history WHERE sellerAddress = ? ORDER BY id DESC LIMIT 15").all(seller.address);

  const features = getSellerFeatures(seller);
  const trustData = calculateTrustScore(features);

  res.json({
    success: true,
    data: {
      ...seller,
      batches,
      scoreHistory,
      trustDetails: trustData
    }
  });
});

// POST /api/sellers/register
router.post("/sellers/register", requireWallet, (req: Request, res: Response) => {
  const { address, name, description, location, metadataCID } = req.body ?? {};
  if (!sameWallet(address, res.locals.wallet)) return res.sendStatus(403);
  if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ success: false, error: "Address and name required" });

  const existing = db.prepare("SELECT address FROM sellers WHERE lower(address) = lower(?)").get(address);
  if (existing) return res.status(400).json({ success: false, error: "Seller already registered" });

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO sellers (
        address, name, description, location, metadataCID, isVerified, isSuspended,
        trustScore, riskCategory, totalOrders, successfulOrders, failedOrders, deliveredOrders,
        delayedOrders, disputedOrders, disputesLost, certifiedBatchesCount, totalBatchesCount,
        avgFarmerRating, ratingCount, registeredAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, 0, 0, 50, 'Moderate', 0, 0, 0, 0, 0, 0, 0, 0, 0, 4.0, 0, ?, ?)
    `).run(address, name, description || "", location || "", metadataCID || "QmMeta" + Date.now(), now, now);

    syncSellerScore(address, "SELLER_REGISTERED");
  })();
  res.json({ success: true, message: "Seller registered successfully" });
});

// POST /api/sellers/:address/verify (CA / Admin Action)
router.post("/sellers/:address/verify", requireWallet, requireAdmin, (req: Request, res: Response) => {
  const address = String(req.params.address);
  const updatedScore = db.transaction(() => {
    const result = db.prepare("UPDATE sellers SET isVerified = 1 WHERE lower(address) = lower(?)").run(address);
    return result.changes ? syncSellerScore(address, "SELLER_VERIFIED") : null;
  })();
  if (!updatedScore) return res.sendStatus(404);
  res.json({ success: true, message: "Seller verified", trustScore: updatedScore });
});

// POST /api/sellers/:address/suspend
router.post("/sellers/:address/suspend", requireWallet, requireAdmin, (req: Request, res: Response) => {
  const address = String(req.params.address);
  const { suspend } = req.body ?? {};
  if (typeof suspend !== "boolean") return res.sendStatus(400);
  const isSuspended = suspend ? 1 : 0;
  const result = db.prepare("UPDATE sellers SET isSuspended = ?, updatedAt = ? WHERE lower(address) = lower(?)").run(isSuspended, new Date().toISOString(), address);
  if (!result.changes) return res.sendStatus(404);
  res.json({ success: true, message: `Seller suspension state updated to ${isSuspended}` });
});

// ==========================================
// 3. ORDERS & ESCROW ENDPOINTS
// ==========================================

// GET /api/orders
router.get("/orders", requireWallet, (req: Request, res: Response) => {
  const { buyer, seller } = req.query;
  let query = `
    SELECT o.*, s.name as seedName, s.cropType, s.batchNumber, s.certificateHash,
           s.aiVisualQualityScore, s.aiQualityCategory, s.aiReportCID,
           sel.name as sellerName, sel.trustScore as sellerTrustScore, sel.riskCategory as sellerRiskCategory
    FROM orders o
    JOIN seeds s ON o.batchId = s.id
    JOIN sellers sel ON o.sellerAddress = sel.address
    WHERE 1=1
  `;
  const params: any[] = [];
  if (!isAdmin(res.locals.wallet)) {
    query += " AND (lower(o.buyerAddress) = ? OR lower(o.sellerAddress) = ?)";
    params.push(res.locals.wallet, res.locals.wallet);
  }
  if (buyer) {
    query += ` AND lower(o.buyerAddress) = lower(?)`;
    params.push(buyer);
  }
  if (seller) {
    query += ` AND lower(o.sellerAddress) = lower(?)`;
    params.push(seller);
  }
  query += ` ORDER BY o.id DESC`;

  const rows = db.prepare(query).all(...params);
  res.json({ success: true, data: rows });
});

// POST /api/orders (Create Escrow Order)
router.post("/orders", requireWallet, requireSimulatedEscrow, (req: Request, res: Response) => {
  const { batchId, buyerAddress, quantityKg, requestId } = req.body ?? {};
  if (!sameWallet(buyerAddress, res.locals.wallet)) return res.sendStatus(403);
  if (!Number.isSafeInteger(batchId) || batchId <= 0 || !Number.isFinite(quantityKg) || quantityKg <= 0) {
    return res.status(400).json({ success: false, error: "Missing required order parameters" });
  }

  if (requestId != null && (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId))) {
    return res.sendStatus(400);
  }

  const findOrder = db.prepare(`SELECT id, batchId, quantityKg, totalPriceEth, status, escrowLocked
    FROM orders WHERE lower(buyerAddress) = ? AND requestId = ? AND requestId IS NOT NULL`);
  const respondWithOrder = (order: any) => {
    if (order.batchId !== batchId || order.quantityKg !== quantityKg) return res.sendStatus(409);
    return res.json({
      success: true,
      data: {
        executionMode: "simulated", orderId: order.id, totalPriceEth: order.totalPriceEth,
        status: order.status, escrowLocked: Boolean(order.escrowLocked)
      }
    });
  };
  const existing = requestId && findOrder.get(res.locals.wallet, requestId);
  if (existing) return respondWithOrder(existing);

  const seed = db.prepare("SELECT * FROM seeds WHERE id = ?").get(batchId) as any;
  if (!seed) return res.status(404).json({ success: false, error: "Seed batch not found" });

  if (!unexpired(seed.expiryDate)) {
    return res.status(409).json({ success: false, error: "This batch has expired or has an invalid expiry date." });
  }

  const seller = db.prepare("SELECT * FROM sellers WHERE address = ?").get(seed.sellerAddress) as any;
  if (!seller) return res.status(404).json({ success: false, error: "Seller not found" });

  // Enforce trust threshold gate (Configurable threshold: e.g. 40 or 50)
  const MIN_ALLOWED_TRUST_SCORE = 40;
  if (seller.isSuspended || seed.certificationStatus === "Revoked" || sameWallet(seed.sellerAddress, buyerAddress)) {
    return res.status(403).json({ success: false, error: "This batch is unavailable to this buyer" });
  }
  const { trustScore } = calculateTrustScore(getSellerFeatures(seller));
  if (trustScore < MIN_ALLOWED_TRUST_SCORE) {
    return res.status(403).json({
      success: false,
      error: `Order rejected: Seller trust score (${trustScore}/100) is below safety threshold (${MIN_ALLOWED_TRUST_SCORE}/100). Farmer escrow protection active.`
    });
  }

  if (seed.availableQuantityKg < quantityKg) {
    return res.status(400).json({ success: false, error: "Insufficient available batch inventory" });
  }

  const totalPriceEth = Number((seed.pricePerKg * quantityKg).toFixed(8));
  if (!Number.isFinite(totalPriceEth) || totalPriceEth <= 0) return res.sendStatus(400);

  const order = db.transaction(() => {
    const existing = requestId && findOrder.get(res.locals.wallet, requestId);
    if (existing) return existing;
    // Lock Escrow & Decrement Inventory
    const reservation = db.prepare(`UPDATE seeds SET availableQuantityKg = availableQuantityKg - ?
      WHERE id = ? AND availableQuantityKg >= ? AND certificationStatus <> 'Revoked'`)
      .run(quantityKg, batchId, quantityKg);
    if (reservation.changes !== 1) return null;
    db.prepare("UPDATE sellers SET totalOrders = totalOrders + 1 WHERE address = ?").run(seed.sellerAddress);

    const info = db.prepare(`
      INSERT INTO orders (
        batchId, buyerAddress, sellerAddress, quantityKg, totalPriceEth,
        status, escrowLocked, escrowReleased, createdAt, requestId
      ) VALUES (?, ?, ?, ?, ?, 'ESCROWED', 1, 0, ?, ?)
    `).run(batchId, res.locals.wallet, seed.sellerAddress, quantityKg, totalPriceEth, new Date().toISOString(), requestId ?? null);
    syncSellerScore(seed.sellerAddress, "ORDER_CREATED");
    return { id: info.lastInsertRowid, batchId, quantityKg, totalPriceEth, status: "ESCROWED", escrowLocked: true };
  }).immediate();

  if (!order) return res.sendStatus(409);
  return respondWithOrder(order);
});

// POST /api/orders/:id/ship (Seller Ships)
router.post("/orders/:id/ship", requireWallet, requireSimulatedEscrow, (req: Request, res: Response) => {
  const { trackingNumber, carrierName } = req.body;
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.id) as any;
  if (!order) return res.status(404).json({ success: false, error: "Order not found" });
  if (!sameWallet(order.sellerAddress, res.locals.wallet)) return res.sendStatus(403);

  if (order.status !== "ESCROWED") {
    return res.status(400).json({ success: false, error: `Cannot ship order in status ${order.status}` });
  }

  db.prepare(`
    UPDATE orders
    SET status = 'SHIPPED', trackingNumber = ?, carrierName = ?, shippedAt = ?
    WHERE id = ?
  `).run(trackingNumber || "TRK-" + Math.floor(100000 + Math.random() * 900000), carrierName || "National AgriExpress", new Date().toISOString(), req.params.id);

  res.json({ success: true, message: "Order marked as SHIPPED. Delivery confirmation awaited." });
});

// POST /api/orders/:id/confirm-delivery (Farmer Confirms Delivery -> Releases Escrow)
router.post("/orders/:id/confirm-delivery", requireWallet, requireSimulatedEscrow, (req: Request, res: Response) => {
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.id) as any;
  if (!order) return res.status(404).json({ success: false, error: "Order not found" });
  if (!sameWallet(order.buyerAddress, res.locals.wallet)) return res.sendStatus(403);

  if (order.status !== "SHIPPED") {
    return res.status(400).json({ success: false, error: "Order must be in SHIPPED status to confirm delivery" });
  }

  const now = new Date().toISOString();
  const updatedScore = db.transaction(() => {
    db.prepare(`
      UPDATE orders
      SET status = 'COMPLETED', escrowLocked = 0, escrowReleased = 1, deliveredAt = ?, completedAt = ?
      WHERE id = ?
    `).run(now, now, req.params.id);

    // Update seller performance counters
    db.prepare(`
      UPDATE sellers
      SET deliveredOrders = deliveredOrders + 1, successfulOrders = successfulOrders + 1
      WHERE address = ?
    `).run(order.sellerAddress);

    // Trigger Oracle score update
    const updatedScore = syncSellerScore(order.sellerAddress, "DELIVERY_CONFIRMED");
    return updatedScore;
  })();

  const releaseTx = recordSessionTransaction(
    "Marketplace",
    "PaymentReleased",
    order.buyerAddress,
    `Farmer confirmed delivery for Order #${order.id}. Released ${order.totalPriceEth} ETH escrow to breeder ${order.sellerAddress.slice(0, 8)}...`
  );

  res.json({
    success: true,
    message: "Delivery confirmed in simulated escrow.",
    executionMode: "simulated",
    escrowReleased: true,
    sellerUpdatedTrustScore: updatedScore,
    transactionHash: releaseTx.txHash
  });
});

// POST /api/orders/:id/dispute (Farmer Raises Dispute)
router.post("/orders/:id/dispute", requireWallet, requireSimulatedEscrow, (req: Request, res: Response) => {
  const { reason, evidenceText } = req.body;
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.id) as any;
  if (!order) return res.status(404).json({ success: false, error: "Order not found" });
  if (!sameWallet(order.buyerAddress, res.locals.wallet)) return res.sendStatus(403);

  if (order.status !== "SHIPPED" && order.status !== "ESCROWED") {
    return res.status(400).json({ success: false, error: "Disputes can only be raised on active orders" });
  }

  if (typeof reason !== "string" || !reason.trim()) return res.sendStatus(400);
  const evidenceHash = computeSha256(evidenceText || reason || "Dispute evidence");

  const updatedScore = db.transaction(() => {
    db.prepare("UPDATE orders SET status = 'DISPUTED' WHERE id = ?").run(req.params.id);
    db.prepare("UPDATE sellers SET disputedOrders = disputedOrders + 1 WHERE address = ?").run(order.sellerAddress);

    db.prepare(`
      INSERT INTO disputes (orderId, buyerAddress, sellerAddress, reason, evidenceHash, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(req.params.id, order.buyerAddress, order.sellerAddress, reason, evidenceHash, new Date().toISOString());

    const updatedScore = syncSellerScore(order.sellerAddress, "ORDER_DISPUTED");
    return updatedScore;
  })();

  res.json({
    success: true,
    message: "Dispute opened. Escrow funds locked pending resolution.",
    disputeHash: evidenceHash,
    sellerUpdatedTrustScore: updatedScore
  });
});

// POST /api/orders/:id/resolve-dispute (Admin / Dispute Resolver Action)
router.post("/orders/:id/resolve-dispute", requireWallet, requireSimulatedEscrow, requireAdmin, (req: Request, res: Response) => {
  const { outcome, notes } = req.body; // 'REFUND' | 'RELEASE_TO_SELLER' | 'SPLIT'
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.id) as any;
  if (!order) return res.status(404).json({ success: false, error: "Order not found" });

  if (order.status !== "DISPUTED" || !["REFUND", "RELEASE_TO_SELLER", "SPLIT"].includes(outcome)) {
    return res.status(400).json({ success: false, error: "An open dispute and a valid outcome are required" });
  }
  const updatedScore = db.transaction(() => {
    let newStatus = "COMPLETED";
    if (outcome === "REFUND") {
      newStatus = "REFUNDED";
      db.prepare("UPDATE sellers SET disputesLost = disputesLost + 1 WHERE address = ?").run(order.sellerAddress);
    } else {
      db.prepare("UPDATE sellers SET successfulOrders = successfulOrders + 1 WHERE address = ?").run(order.sellerAddress);
    }

    db.prepare(`
      UPDATE orders
      SET status = ?, escrowLocked = 0, escrowReleased = ?
      WHERE id = ?
    `).run(newStatus, outcome === "RELEASE_TO_SELLER" ? 1 : 0, req.params.id);

    db.prepare(`
      UPDATE disputes
      SET status = ?, resolutionNotes = ?, resolvedAt = ?
      WHERE orderId = ?
    `).run(outcome, notes || "Resolved by platform arbiter", new Date().toISOString(), req.params.id);

    const updatedScore = syncSellerScore(order.sellerAddress, "DISPUTE_RESOLVED");
    return updatedScore;
  })();

  res.json({
    success: true,
    message: `Dispute resolved with outcome: ${outcome}`,
    sellerUpdatedTrustScore: updatedScore
  });
});

// ==========================================
// 4. FEEDBACK & REPUTATION ENDPOINTS
// ==========================================

// POST /api/feedback
router.post("/feedback", requireWallet, (req: Request, res: Response) => {
  const { orderId, rating, comment } = req.body ?? {};
  if (!Number.isSafeInteger(orderId) || orderId <= 0 || !Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ success: false, error: "Order ID and rating required" });

  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as any;
  if (!order) return res.status(404).json({ success: false, error: "Order not found" });
  if (!sameWallet(order.buyerAddress, res.locals.wallet)) return res.sendStatus(403);

  if (order.status !== "COMPLETED") {
    return res.status(400).json({ success: false, error: "Feedback can only be submitted for COMPLETED orders" });
  }

  const existing = db.prepare("SELECT id FROM feedback WHERE orderId = ?").get(orderId);
  if (existing) {
    return res.status(400).json({ success: false, error: "Feedback already submitted for this order (one review per order enforced)" });
  }

  const updatedScore = db.transaction(() => {
    db.prepare(`
      INSERT INTO feedback (orderId, batchId, sellerAddress, buyerAddress, rating, comment, commentCID, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(orderId, order.batchId, order.sellerAddress, order.buyerAddress, rating, comment || "", "QmComment" + Date.now(), new Date().toISOString());

    // Update seller average rating
    const avgData = db.prepare(`
      SELECT AVG(rating) as avgRating, COUNT(id) as count FROM feedback WHERE sellerAddress = ?
    `).get(order.sellerAddress) as any;

    db.prepare(`
      UPDATE sellers
      SET avgFarmerRating = ?, ratingCount = ?
      WHERE address = ?
    `).run(parseFloat(avgData.avgRating.toFixed(2)), avgData.count, order.sellerAddress);

    const updatedScore = syncSellerScore(order.sellerAddress, "FEEDBACK_SUBMITTED");
    return updatedScore;
  })();

  res.json({
    success: true,
    message: "Feedback submitted and recorded. Trust score recalculated.",
    updatedTrustScore: updatedScore
  });
});

// ==========================================
// 5. IPFS & CRYPTOGRAPHIC TAMPER CHECK ENDPOINTS
// ==========================================

// POST /api/ipfs/upload (Single File or Text)
router.post("/ipfs/upload", requireWallet, upload.single("file"), (req: Request, res: Response) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "No file provided" });
  }

  const fileBuffer = fs.readFileSync(req.file.path);
  const sha256Hash = computeSha256(fileBuffer);
  // Deterministic mock CID based on hash for IPFS compatibility
  const cid = "bafybei" + sha256Hash.substring(2, 42);

  res.json({
    success: true,
    data: {
      cid,
      sha256Hash,
      fileName: req.file.originalname,
      sizeBytes: req.file.size,
      gatewayUrl: `/uploads/${req.file.filename}`
    }
  });
});

// POST /api/ipfs/verify-tamper (Critical Tamper Check Demo)
router.post("/ipfs/verify-tamper", (req: Request, res: Response) => {
  const { batchId, testDocumentText, simulateTamper } = req.body ?? {};
  if (!Number.isSafeInteger(batchId) || batchId <= 0 || (testDocumentText != null && typeof testDocumentText !== "string")) return res.sendStatus(400);

  const seed = db.prepare("SELECT * FROM seeds WHERE id = ?").get(batchId) as any;
  if (!seed) return res.status(404).json({ success: false, error: "Seed batch not found" });

  const stored = db.prepare("SELECT documentText FROM seed_certificates WHERE batchId = ?")
    .get(batchId) as { documentText: string } | undefined;
  let textToHash = testDocumentText ?? stored?.documentText;
  if (textToHash == null) {
    return res.status(422).json({ success: false, error: "No saved document. Paste the original certificate text." });
  }
  if (simulateTamper) {
    // Inject subtle tampering string to demonstrate detection
    textToHash += " [MODIFIED GERMINATION RATE: 99.9% - TAMPERED]";
  }

  const computedHash = computeSha256(textToHash);
  const expectedHash = seed.certificateHash;
  const isPass = computedHash.toLowerCase() === expectedHash.toLowerCase();

  res.json({
    success: true,
    data: {
      batchId: seed.id,
      batchNumber: seed.batchNumber,
      certificateCID: seed.certificateCID,
      expectedHash,
      computedHash,
      tamperDetected: !isPass,
      status: isPass ? "PASS" : "FAIL",
      message: isPass
        ? "Cryptographic Integrity Verified: Certificate SHA-256 matches the stored certificate digest."
        : "TAMPER DETECTED: Document hash does not match stored certificate digest."
    }
  });
});

// ==========================================
// 6. ML TRUST ORACLE & AUDITABILITY ENDPOINTS
// ==========================================

// GET /api/ml/score/:seller


// Helper to execute ViT model inference via FastAPI or Python CLI
async function runViTInference(
  batchId: string,
  cropType: string,
  variety: string,
  sellerAddress: string,
  filePaths: string[]
): Promise<any> {
  const healthRes = await fetch(`${mlServiceUrl()}/api/ml/seed/health`, {
    signal: AbortSignal.timeout(1200)
  }).catch(() => null);
  if (healthRes?.ok && (await healthRes.json()).checkpoint_available) {
    // Create FormData payload
    const form = new (globalThis as any).FormData();
    form.append("batchId", batchId);
    form.append("cropType", cropType);
    form.append("variety", variety || "Soybean");
    form.append("sellerAddress", sellerAddress || "0x0");
    for (const fp of filePaths) {
      const fileBuffer = fs.readFileSync(fp);
      const blob = new Blob([fileBuffer], { type: "image/jpeg" });
      form.append("images", blob, path.basename(fp));
    }
    const analyzeRes = await fetch(`${mlServiceUrl()}/api/ml/seed/analyze`, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      body: form
    });
    return await analyzeRes.json();
  }

  // 2. Direct Python CLI execution fallback
  const possiblePaths = [
    path.resolve(process.cwd(), "ml_service", "inference_cli.py"),
    path.resolve(process.cwd(), "..", "ml_service", "inference_cli.py")
  ];
  const scriptPath = possiblePaths.find(p => fs.existsSync(p)) || possiblePaths[0];

  const args = [
    scriptPath,
    "--batch-id", String(batchId),
    "--crop-type", cropType,
    "--variety", variety || "Soybean",
    "--seller-address", sellerAddress || "0x0",
    "--images", ...filePaths
  ];

  try {
    const { stdout } = await execFileAsync("python", args, { timeout: 60_000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    const trimmed = stdout.trim();
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error("Invalid output from ML inference engine.");
    }
    return JSON.parse(jsonMatch[0]);
  } catch (err: any) {
    if (err.stdout) {
      const match = err.stdout.trim().match(/\{[\s\S]*\}/);
      if (match) {
        return JSON.parse(match[0]);
      }
    }
    throw err;
  }
}

// ==========================================
// 6. AI SEED QUALITY ASSESSMENT (ViT-B/16) ENDPOINTS
// ==========================================

// POST /api/ml/seed/analyze
router.post("/ml/seed/analyze", requireWallet, limitAssessments, upload.array("images", 25), async (req: Request, res: Response) => {
  const { batchId, cropType, variety, sellerAddress } = req.body ?? {};
  const files = req.files as Express.Multer.File[];

  // 1. Crop type validation (§4: ViT assessment only enabled for soybean seeds)
  const normalizedCrop = String(cropType || "").trim().toLowerCase();
  if (!["soybean", "soybeans", "oilseeds - soybean"].includes(normalizedCrop)) {
    // Clean up temporary uploads
    if (files) {
      files.forEach(f => clearUpload(f.path));
    }
    return res.status(400).json({
      success: false,
      code: "UNSUPPORTED_CROP",
      error: "AI visual assessment is currently available only for soybean seeds."
    });
  }

  // 2. File volume validation
  if (!files || files.length === 0) {
    return res.status(400).json({
      success: false,
      code: "NO_IMAGES",
      error: "At least one seed photograph is required for AI visual quality assessment."
    });
  }

  const filePaths = files.map(file => file.path);
  if (typeof batchId !== "string" || !batchId.trim() || batchId.length > 128 ||
      (variety != null && (typeof variety !== "string" || variety.length > 128))) {
    filePaths.forEach(clearUpload);
    return res.sendStatus(400);
  }
  if (!sameWallet(sellerAddress, res.locals.wallet)) {
    filePaths.forEach(clearUpload);
    return res.sendStatus(403);
  }
  const assessmentSeller = db.prepare("SELECT address, isSuspended FROM sellers WHERE lower(address) = ?")
    .get(res.locals.wallet) as { address: string; isSuspended: number } | undefined;
  if (!assessmentSeller || assessmentSeller.isSuspended) {
    filePaths.forEach(clearUpload);
    return res.sendStatus(403);
  }
  const owner = assessmentSeller.address;
  const existingSeed = db.prepare(`SELECT * FROM seeds
    WHERE sellerAddress = ? AND (id = ? OR batchNumber = ?)
    ORDER BY id = ? DESC LIMIT 1`).get(owner, batchId, batchId, batchId) as any;
  let keepImages = false;

  try {
    const mlResult = await runViTInference(
      batchId || `BATCH-${Date.now()}`,
      cropType,
      variety || "Soybean",
      sellerAddress || DEFAULT_ACCOUNTS.seller1,
      filePaths
    );

    // If checkpoint is missing, return graceful status without faking predictions
    if (!mlResult.success && mlResult.code === "CHECKPOINT_REQUIRED") {
      return res.status(503).json({ success: false, code: "CHECKPOINT_REQUIRED", error: "Trained checkpoint unavailable" });
    }

    if (!mlResult.success) {
      return res.status(422).json({ success: false, error: "The submitted images could not be assessed" });
    }

    const report = mlResult.data;
    if (!report || !Number.isFinite(report.visualQualityScore) || report.visualQualityScore < 0 ||
        report.visualQualityScore > 100 || !/^0x[0-9a-f]{64}$/i.test(report.reportHash)) {
      return res.status(502).json({ success: false, error: "Invalid inference response" });
    }

    // 3. Store quality report in seed_quality_reports table
    const insertReport = db.prepare(`
      INSERT INTO seed_quality_reports (
        batchId, batchNumber, sellerAddress, cropType, variety,
        visualQualityScore, qualityCategory, totalImages, distributionJson,
        predictionsJson, reportCID, reportHash, modelVersion, disclaimer, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const reportRow = db.transaction(() => {
      const inserted = insertReport.run(
        existingSeed?.id ?? null,
        String(batchId ?? report.batchId),
        owner,
        report.cropType,
        report.variety,
        report.visualQualityScore,
        report.qualityCategory,
        report.totalImagesAnalyzed,
        JSON.stringify(report.classDistribution),
        JSON.stringify(report.predictions),
        report.reportCID,
        report.reportHash,
        report.modelVersion,
        report.disclaimer,
        report.assessedAt
      );

      // 4. If batch already exists in seeds table, update it

      if (existingSeed) {
        const storedImageRefs = files.map(f => `/uploads/${path.basename(f.path)}`);
        db.prepare(`
          UPDATE seeds
          SET aiVisualQualityScore = ?,
              aiQualityCategory = ?,
              aiReportCID = ?,
              aiReportHash = ?,
              aiModelVersion = ?,
              aiAnalyzedAt = ?,
              aiClassDistributionJson = ?,
              imagesJson = ?
          WHERE id = ?
        `).run(
          report.visualQualityScore,
          report.qualityCategory,
          report.reportCID,
          report.reportHash,
          report.modelVersion,
          report.assessedAt,
          JSON.stringify(report.classDistribution),
          JSON.stringify(storedImageRefs),
          existingSeed.id
        );

        const auditReason = `New batch quality assessment (Batch #${existingSeed.batchNumber}, Score: ${report.visualQualityScore}/100)`;
        syncSellerScore(existingSeed.sellerAddress, "AI_QUALITY_ASSESSMENT", auditReason);
      }
      return inserted;
    })();
    keepImages = Boolean(existingSeed);

    res.json({
      success: true,
      data: {
        ...report,
        reportId: reportRow.lastInsertRowid
      }
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      code: "INFERENCE_FAILURE",
      error: "Error processing seed photographs"
    });
  } finally {
    if (!keepImages) for (const file of filePaths) clearUpload(file);
  }
});

// GET /api/ml/seed/result/:batchId
router.get("/ml/seed/result/:batchId", (req: Request, res: Response) => {
  const param = req.params.batchId;
  const report = db.prepare(`
    SELECT * FROM seed_quality_reports
    WHERE batchId IS NOT NULL AND (batchNumber = ? OR batchId = ?)
    ORDER BY id DESC LIMIT 1
  `).get(param, isNaN(Number(param)) ? -1 : Number(param)) as any;

  if (!report) {
    return res.status(404).json({
      success: false,
      error: `No AI quality report found for batch '${param}'.`
    });
  }

  res.json({
    success: true,
    data: {
      ...report,
      classDistribution: JSON.parse(report.distributionJson || "{}"),
      predictions: JSON.parse(report.predictionsJson || "[]")
    }
  });
});

// GET /api/ml/seed/health
router.get("/ml/seed/health", async (_req: Request, res: Response) => {
  try {
    // Check if FastAPI service is up
    const healthRes = await fetch(`${mlServiceUrl()}/api/ml/seed/health`, { signal: AbortSignal.timeout(1000) });
    if (healthRes.ok) {
      const { checkpoint_available, model_version } = await healthRes.json();
      return res.json({ success: true, mode: "fastapi_daemon", checkpoint_available, model_version });
    }
  } catch {}

  return res.status(503).json({ success: false, checkpoint_available: false, error: "ML service unavailable" });
});

// ==========================================
// 7. DYNAMIC SELLER TRUST SCORE ENGINE ENDPOINTS (§6 & §12)
// ==========================================

// POST /api/trust/recalculate/:sellerId
router.post("/trust/recalculate/:sellerId", requireWallet, (req: Request, res: Response) => {
  const seller = String(req.params.sellerId);
  if (!sameWallet(seller, res.locals.wallet) && !isAdmin(res.locals.wallet)) return res.sendStatus(403);
  const reason = isAdmin(res.locals.wallet) && typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : undefined;
  const result = syncSellerScore(seller, "MANUAL_RECALCULATION", reason);
  if (!result) return res.status(404).json({ success: false, error: "Seller not found" });
  res.json({ success: true, data: result });
});

// GET /api/trust/:sellerId
router.get("/trust/:sellerId", (req: Request, res: Response) => {
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(req.params.sellerId) as any;
  if (!seller) return res.status(404).json({ success: false, error: "Seller not found" });

  const features = getSellerFeatures(seller);
  const scoreResult = calculateTrustScore(features);
  res.json({ success: true, data: scoreResult });
});

// GET /api/trust/:sellerId/history
router.get("/trust/:sellerId/history", (req: Request, res: Response) => {
  const history = db.prepare(`
    SELECT id, sellerAddress, previousScore, score, riskCategory, modelVersion,
           featuresHash, triggerEvent, reason, createdAt
    FROM trust_score_history
    WHERE sellerAddress = ?
    ORDER BY id DESC LIMIT 200
  `).all(req.params.sellerId);

  res.json({ success: true, count: history.length, data: history });
});

// GET /api/trust/:sellerId/breakdown
router.get("/trust/:sellerId/breakdown", (req: Request, res: Response) => {
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(req.params.sellerId) as any;
  if (!seller) return res.status(404).json({ success: false, error: "Seller not found" });

  const features = getSellerFeatures(seller);
  const scoreResult = calculateTrustScore(features);

  res.json({
    success: true,
    data: {
      trustScore: scoreResult.trustScore,
      trustCategory: scoreResult.trustCategory,
      confidenceLevel: scoreResult.confidenceLevel,
      dataCoveragePercent: scoreResult.dataCoveragePercent,
      isNewSeller: scoreResult.isNewSeller,
      recommendations: scoreResult.recommendations,
      breakdown: scoreResult.breakdown,
      rawFeatures: scoreResult.rawFeatures,
      modelVersion: scoreResult.modelVersion,
      featuresHash: scoreResult.featuresHash,
      computedAt: scoreResult.computedAt
    }
  });
});

// GET /api/ml/score/:seller (Backwards compatibility)
router.get("/ml/score/:seller", (req: Request, res: Response) => {
  const seller = db.prepare("SELECT * FROM sellers WHERE lower(address) = lower(?)").get(req.params.seller) as any;
  if (!seller) return res.status(404).json({ success: false, error: "Seller not found" });

  const features = getSellerFeatures(seller);
  const scoreResult = calculateTrustScore(features);
  res.json({ success: true, data: scoreResult });
});

// ==========================================
// 7. PLATFORM ANALYTICS ENDPOINT (Optimized & In-Memory Cached)
// ==========================================

let analyticsCache: { data: any; expiresAt: number } | null = null;

export function invalidateAnalyticsCache() {
  analyticsCache = null;
}

router.get("/analytics", (_req: Request, res: Response) => {
  const now = Date.now();
  if (analyticsCache && analyticsCache.expiresAt > now) {
    return res.json({
      success: true,
      data: analyticsCache.data,
      cached: true
    });
  }

  // Single-pass subquery aggregation for ultra-fast response
  const counts = db.prepare(`
    SELECT
      (SELECT count(*) FROM seeds) as totalBatches,
      (SELECT count(*) FROM seeds WHERE certificationStatus = 'Certified') as certifiedBatches,
      (SELECT count(*) FROM sellers) as totalSellers,
      (SELECT count(*) FROM orders) as totalOrders,
      (SELECT coalesce(sum(totalPriceEth), 0) FROM orders WHERE escrowLocked = 1) as activeEscrowEth,
      (SELECT avg(trustScore) FROM sellers) as avgTrustScore
  `).get() as any;

  const cropDistribution = db.prepare("SELECT cropType, count(*) as count FROM seeds GROUP BY cropType").all();
  const riskDistribution = db.prepare("SELECT riskCategory, count(*) as count FROM sellers GROUP BY riskCategory").all();

  const data = {
    totalBatches: counts.totalBatches,
    certifiedBatches: counts.certifiedBatches,
    certificationRate: counts.totalBatches > 0 ? Math.round((counts.certifiedBatches / counts.totalBatches) * 100) : 0,
    totalSellers: counts.totalSellers,
    totalOrders: counts.totalOrders,
    activeEscrowEth: parseFloat(Number(counts.activeEscrowEth).toFixed(4)),
    avgTrustScore: Math.round(counts.avgTrustScore || 0),
    cropDistribution,
    riskDistribution,
    contractAddresses: CONTRACT_ADDRESSES
  };

  analyticsCache = {
    data,
    expiresAt: now + 5000 // 5 seconds TTL cache
  };

  res.json({
    success: true,
    data
  });
});

// ==========================================
// 8. BLOCKCHAIN & SMART CONTRACTS ENDPOINTS
// ==========================================

// GET /api/blockchain/status
router.get("/blockchain/status", async (_req: Request, res: Response) => {
  try {
    const status = await getBlockchainStatus();
    res.json({ success: true, data: status });
  } catch (err: any) {
    res.status(500).json({ success: false, error: "Operation failed" });
  }
});

// GET /api/blockchain/transactions
router.get("/blockchain/transactions", (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: getSessionTransactions()
  });
});

// GET /api/blockchain/contracts
router.get("/blockchain/contracts", (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      addresses: CONTRACT_ADDRESSES,
      abis: CONTRACT_ABIS,
      network: "Local Hardhat / Anvil (Chain ID 31337)"
    }
  });
});

// POST /api/blockchain/verify-batch
router.post("/blockchain/verify-batch", async (req: Request, res: Response) => {
  const { batchId, testHash } = req.body ?? {};
  if (!Number.isSafeInteger(batchId) || batchId <= 0 || typeof testHash !== "string" || !/^0x[0-9a-f]{64}$/i.test(testHash)) {
    return res.status(400).json({ success: false, error: "batchId and testHash required" });
  }
  const result = await verifyCertificateHashOnChain(batchId, testHash);
  if (!result.isLiveNode) return res.status(503).json({ success: false, error: "Blockchain verification unavailable" });
  res.json({ success: true, data: result });
});

