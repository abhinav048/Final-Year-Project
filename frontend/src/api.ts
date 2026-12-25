import { BrowserProvider, sha256, toUtf8Bytes } from "ethers";
import {
  SeedBatch,
  Seller,
  Order,
  Feedback,
  TamperCheckResult,
  AnalyticsData
} from "./types";
import {
  FALLBACK_SELLERS,
  FALLBACK_SEEDS,
  FALLBACK_ORDERS,
  FALLBACK_FEEDBACK,
  FALLBACK_ANALYTICS,
  FALLBACK_TRANSACTIONS,
  getFallbackTrustExplanation
} from "./mockFallbackData";

// Dynamic API Base URL:
// 1. If VITE_API_BASE is set, use it.
// 2. If on localhost, default to http://localhost:5001/api
// 3. Otherwise (e.g. deployed on Netlify), default to /api
export const API_BASE =
  (import.meta.env.VITE_API_BASE as string) ||
  (typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? "http://localhost:5001/api"
    : "/api");

export const demoMode = import.meta.env.VITE_DEMO_MODE === "true";
let activeSession: { address: string; token: string; expires: number; admin: boolean } | undefined;
let pendingSession: Promise<string> | undefined;

async function signIn() {
  const ethereum = (window as any).ethereum;
  if (!ethereum) throw new Error("Connect an Ethereum wallet to continue.");
  const provider = new BrowserProvider(ethereum);
  const signer = await provider.getSigner();
  const address = await signer.getAddress();
  if (activeSession?.address.toLowerCase() === address.toLowerCase() && activeSession.expires > Date.now()) return activeSession.token;

  const exchange = async (route: string, data: object) => {
    const response = await fetch(`${API_BASE}/auth/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`Wallet sign-in failed (${response.status})`);
    return (await response.json()).data;
  };
  const { nonce, message } = await exchange("challenge", { address });
  const signature = await signer.signMessage(message);
  const { token, admin } = await exchange("session", { nonce, signature, address });
  activeSession = { address, token, admin, expires: Date.now() + 55 * 60_000 };
  return token;
}

function walletSession() {
  pendingSession ??= signIn().finally(() => { pendingSession = undefined; });
  return pendingSession;
}

export async function signInWithWallet() {
  await walletSession();
  if (!activeSession) throw new Error("Wallet session expired");
  return { address: activeSession.address, admin: activeSession.admin };
}

export function clearWalletSession() {
  const token = activeSession?.token;
  activeSession = undefined;
  if (token) void fetch(`${API_BASE}/auth/session`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000)
  }).catch(() => undefined);
}

// Session-persistent in-memory store for fallback/offline/Netlify demo execution
export function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

export function isExpired(value: string) {
  return !validDate(value) || value < new Date().toISOString().slice(0, 10);
}

export function orderTotal(price: number, quantity: number) {
  return Number((price * quantity).toFixed(8));
}

type DemoSeed = SeedBatch & { documentText?: string };
function demoSeeds(): DemoSeed[] {
  const expiryDate = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  return FALLBACK_SEEDS.map(seed => {
    const documentText = seed.name + " " + seed.batchNumber;
    return { ...seed, expiryDate, documentText, certificateHash: sha256(toUtf8Bytes(documentText)) };
  });
}

let localSeeds: DemoSeed[] = (() => {
  try {
    const saved = sessionStorage.getItem("seedsure_demo_seeds");
    return saved ? JSON.parse(saved) : demoSeeds();
  } catch {
    return demoSeeds();
  }
})();

let localSellers: Seller[] = (() => {
  try {
    const saved = sessionStorage.getItem("seedsure_demo_sellers");
    return saved ? JSON.parse(saved) : [...FALLBACK_SELLERS];
  } catch {
    return [...FALLBACK_SELLERS];
  }
})();

let localOrders: Order[] = (() => {
  try {
    const saved = sessionStorage.getItem("seedsure_demo_orders");
    return saved ? JSON.parse(saved) : [...FALLBACK_ORDERS];
  } catch {
    return [...FALLBACK_ORDERS];
  }
})();

let localFeedback: Feedback[] = (() => {
  try {
    const saved = sessionStorage.getItem("seedsure_demo_feedback");
    return saved ? JSON.parse(saved) : [...FALLBACK_FEEDBACK];
  } catch {
    return [...FALLBACK_FEEDBACK];
  }
})();

let localTransactions = [...FALLBACK_TRANSACTIONS];

function persistLocalState() {
  try {
    sessionStorage.setItem("seedsure_demo_seeds", JSON.stringify(localSeeds));
    sessionStorage.setItem("seedsure_demo_sellers", JSON.stringify(localSellers));
    sessionStorage.setItem("seedsure_demo_orders", JSON.stringify(localOrders));
    sessionStorage.setItem("seedsure_demo_feedback", JSON.stringify(localFeedback));
  } catch {}
}

/**
 * Generic safe fetch with transparent client fallback for Netlify & Offline preview
 */
async function safeApiCall<T>(
  url: string,
  options?: RequestInit,
  fallback?: () => T | Promise<T>
): Promise<T> {
  if (demoMode && fallback) return fallback();

  const headers = new Headers(options?.headers);
  const protectedRequest = !["GET", "HEAD"].includes(options?.method ?? "GET")
    ? !/\/(?:ipfs\/verify-tamper|blockchain\/verify-batch)$/.test(url)
    : /\/orders(?:\?|$)/.test(url);
  if (protectedRequest) headers.set("Authorization", `Bearer ${await walletSession()}`);

  const res = await fetch(url, { ...options, headers, signal: options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) });
  if (res.status === 401) activeSession = undefined;
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) throw new Error(json?.error || `API request failed (${res.status})`);
  return json.data !== undefined ? json.data : json;
}

// ==========================================
// 1. SEEDS
// ==========================================

export async function fetchSeeds(params?: {
  q?: string;
  category?: string;
  minTrust?: number;
  certifiedOnly?: boolean;
  sort?: string;
}, signal?: AbortSignal): Promise<SeedBatch[]> {
  const query = new URLSearchParams();
  if (params?.q) query.set("q", params.q);
  if (params?.category) query.set("category", params.category);
  if (params?.minTrust) query.set("minTrust", params.minTrust.toString());
  if (params?.certifiedOnly) query.set("certifiedOnly", "true");
  if (params?.sort) query.set("sort", params.sort);

  return safeApiCall<SeedBatch[]>(
    `${API_BASE}/seeds?${query.toString()}`,
    { signal },
    () => {
      let filtered = [...localSeeds];

      if (params?.q) {
        const q = params.q.toLowerCase();
        filtered = filtered.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.cropType.toLowerCase().includes(q) ||
            s.variety.toLowerCase().includes(q) ||
            (s.sellerName && s.sellerName.toLowerCase().includes(q))
        );
      }

      if (params?.category && params.category !== "All") {
        filtered = filtered.filter((s) => s.cropType === params.category);
      }

      if (params?.minTrust) {
        filtered = filtered.filter((s) => (s.sellerTrustScore || 50) >= params.minTrust!);
      }

      if (params?.certifiedOnly) {
        filtered = filtered.filter((s) => s.certificationStatus === "Certified");
      }

      if (params?.sort === "price_asc") {
        filtered.sort((a, b) => a.pricePerKg - b.pricePerKg);
      } else if (params?.sort === "price_desc") {
        filtered.sort((a, b) => b.pricePerKg - a.pricePerKg);
      } else if (params?.sort === "germination") {
        filtered.sort((a, b) => b.germinationRate - a.germinationRate);
      } else {
        // default: trust
        filtered.sort((a, b) => (b.sellerTrustScore || 50) - (a.sellerTrustScore || 50));
      }

      return filtered;
    }
  );
}

export async function fetchSeedById(id: number | string): Promise<SeedBatch> {
  return safeApiCall<SeedBatch>(`${API_BASE}/seeds/${id}`, undefined, () => {
    const numId = Number(id);
    const item = localSeeds.find((s) => s.id === numId);
    if (!item) {
      throw new Error(`Seed batch #${id} not found`);
    }

    const seller = localSellers.find((sel) => sel.address.toLowerCase() === item.sellerAddress.toLowerCase());
    const itemReviews = localFeedback.filter((f) => f.batchId === numId);

    return {
      ...item,
      reviews: itemReviews,
      trustExplanation: seller ? getFallbackTrustExplanation(seller) : undefined
    };
  });
}

export async function registerSeedBatch(
  batchData: any
): Promise<{ id: number; certificateHash: string }> {
  return safeApiCall<{ id: number; certificateHash: string }>(
    `${API_BASE}/seeds`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batchData)
    },
    () => {
      const newId = localSeeds.length > 0 ? Math.max(...localSeeds.map((s) => s.id)) + 1 : 1;
      if (!validDate(batchData.harvestDate) || isExpired(batchData.expiryDate) ||
          batchData.expiryDate <= batchData.harvestDate) {
        throw new Error("Expiry must be after harvest and cannot be in the past.");
      }
      if (!Number.isFinite(batchData.availableQuantityKg) || batchData.availableQuantityKg < 0 ||
          !Number.isFinite(batchData.pricePerKg) || batchData.pricePerKg <= 0) {
        throw new Error("Invalid stock or price");
      }
      const documentText = batchData.certificateText ?? batchData.certificateRawText ??
        (batchData.name + " " + batchData.batchNumber);
      if (typeof documentText !== "string" || !documentText.trim()) throw new Error("Invalid certificate text");
      const certificateHash = sha256(toUtf8Bytes(documentText));
      const newSeed: DemoSeed = {
        documentText,
        aiVisualQualityScore: batchData.aiVisualQualityScore,
        aiQualityCategory: batchData.aiQualityCategory,
        aiReportHash: batchData.aiReportHash,
        id: newId,
        sellerAddress: batchData.sellerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        sellerName: "AgriGrow Certified Seeds Ltd.",
        sellerTrustScore: 96,
        sellerRiskCategory: "Excellent",
        sellerVerified: 1,
        name: batchData.name || "Newly Registered Cultivar",
        cropType: batchData.cropType || "Cereals",
        variety: batchData.variety || "Commercial V1",
        batchNumber: batchData.batchNumber || `IN-DEMO-${newId}`,
        manufacturer: batchData.manufacturer || "Breeder Lab",
        germinationRate: Number(batchData.germinationRate) || 90.0,
        purity: Number(batchData.purity) || 98.0,
        vigor: Number(batchData.vigor) || 90.0,
        moisture: Number(batchData.moisture) || 10.0,
        diseaseResistance: batchData.diseaseResistance || "Standard Tested",
        harvestDate: batchData.harvestDate || "2025-01-01",
        expiryDate: batchData.expiryDate,
        pricePerKg: Number(batchData.pricePerKg) || 0.0002,
        availableQuantityKg: batchData.availableQuantityKg,
        metadataCID: "bafybeidemo" + newId,
        certificateCID: "bafybeicert" + newId,
        certificateHash,
        certificationStatus: "Certified",
        certifiedBy: batchData.sellerAddress,
        certifiedAt: new Date().toISOString(),
        isDemo: 1,
        createdAt: new Date().toISOString()
      };

      localSeeds.unshift(newSeed);
      persistLocalState();

      localTransactions.unshift({
        txHash: "0x" + Math.random().toString(16).substring(2, 18) + "aa1",
        blockNumber: 1050 + localTransactions.length,
        contract: "SeedRegistry",
        action: "BatchRegistered",
        caller: newSeed.sellerAddress,
        details: `Batch ${newSeed.batchNumber} registered by ${newSeed.sellerName}`,
        timestamp: new Date().toISOString()
      });

      return { id: newId, certificateHash };
    }
  );
}

export async function certifySeedBatch(batchId: number, certifierAddress: string): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/seeds/${batchId}/certify`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ certifierAddress })
    },
    () => {
      const idx = localSeeds.findIndex((s) => s.id === batchId);
      if (idx !== -1) {
        localSeeds[idx] = {
          ...localSeeds[idx],
          certificationStatus: "Certified",
          certifiedBy: certifierAddress,
          certifiedAt: new Date().toISOString()
        };
        persistLocalState();
      }
      return { success: true, message: `Batch #${batchId} certified on-chain` };
    }
  );
}

export async function revokeSeedBatch(batchId: number, reason: string): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/seeds/${batchId}/revoke`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    },
    () => {
      const idx = localSeeds.findIndex((s) => s.id === batchId);
      if (idx !== -1) {
        localSeeds[idx] = {
          ...localSeeds[idx],
          certificationStatus: "Revoked"
        };
        persistLocalState();
      }
      return { success: true, message: `Batch #${batchId} revoked: ${reason}` };
    }
  );
}

// ==========================================
// 2. SELLERS
// ==========================================

export async function fetchSellers(): Promise<Seller[]> {
  return safeApiCall<Seller[]>(`${API_BASE}/sellers`, undefined, () => {
    return localSellers.map((seller) => {
      const batches = localSeeds.filter(
        (s) => s.sellerAddress.toLowerCase() === seller.address.toLowerCase()
      );
      const orders = localOrders.filter(
        (o) => o.sellerAddress.toLowerCase() === seller.address.toLowerCase()
      );
      return {
        ...seller,
        batches,
        orders,
        trustDetails: getFallbackTrustExplanation(seller)
      };
    });
  });
}

export async function fetchSellerByAddress(address: string): Promise<Seller> {
  return safeApiCall<Seller>(`${API_BASE}/sellers/${address}`, undefined, () => {
    const seller = localSellers.find(
      (s) => s.address.toLowerCase() === address.toLowerCase()
    );
    if (!seller) {
      throw new Error(`Seller with address ${address} not found`);
    }

    const batches = localSeeds.filter(
      (s) => s.sellerAddress.toLowerCase() === seller.address.toLowerCase()
    );
    const orders = localOrders.filter(
      (o) => o.sellerAddress.toLowerCase() === seller.address.toLowerCase()
    );

    return {
      ...seller,
      batches,
      orders,
      trustDetails: getFallbackTrustExplanation(seller)
    };
  });
}

export async function registerSeller(sellerData: any): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/sellers/register`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sellerData)
    },
    () => {
      const newSeller: Seller = {
        address: sellerData.address || "0x" + Math.random().toString(16).substring(2, 42),
        name: sellerData.name || "New Breeder",
        description: sellerData.description || "Agricultural seed grower",
        location: sellerData.location || "India",
        metadataCID: "QmNewSeller" + Date.now(),
        isVerified: 0,
        isSuspended: 0,
        trustScore: 50,
        riskCategory: "Moderate",
        totalOrders: 0,
        successfulOrders: 0,
        failedOrders: 0,
        deliveredOrders: 0,
        delayedOrders: 0,
        disputedOrders: 0,
        disputesLost: 0,
        certifiedBatchesCount: 0,
        totalBatchesCount: 0,
        avgFarmerRating: 4.0,
        ratingCount: 0,
        registeredAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      localSellers.push(newSeller);
      persistLocalState();
      return { success: true, data: newSeller };
    }
  );
}

export async function verifySeller(address: string): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/sellers/${address}/verify`,
    { method: "POST" },
    () => {
      const idx = localSellers.findIndex(
        (s) => s.address.toLowerCase() === address.toLowerCase()
      );
      if (idx !== -1) {
        localSellers[idx] = {
          ...localSellers[idx],
          isVerified: 1,
          trustScore: Math.min(100, localSellers[idx].trustScore + 5)
        };
        persistLocalState();
      }
      return { success: true, message: "Seller verified successfully" };
    }
  );
}

export async function toggleSuspendSeller(address: string, suspend: boolean): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/sellers/${address}/suspend`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ suspend })
    },
    () => {
      const idx = localSellers.findIndex(
        (s) => s.address.toLowerCase() === address.toLowerCase()
      );
      if (idx !== -1) {
        localSellers[idx] = {
          ...localSellers[idx],
          isSuspended: suspend ? 1 : 0
        };
        persistLocalState();
      }
      return { success: true, message: `Seller ${suspend ? "suspended" : "reactivated"}` };
    }
  );
}

// ==========================================
// 3. ORDERS & ESCROW
// ==========================================

export async function fetchOrders(params?: {
  buyer?: string;
  seller?: string;
}): Promise<Order[]> {
  const query = new URLSearchParams();
  if (params?.buyer) query.set("buyer", params.buyer);
  if (params?.seller) query.set("seller", params.seller);

  return safeApiCall<Order[]>(
    `${API_BASE}/orders?${query.toString()}`,
    undefined,
    () => {
      let filtered = [...localOrders];
      if (params?.buyer) {
        filtered = filtered.filter(
          (o) => o.buyerAddress.toLowerCase() === params.buyer!.toLowerCase()
        );
      }
      if (params?.seller) {
        filtered = filtered.filter(
          (o) => o.sellerAddress.toLowerCase() === params.seller!.toLowerCase()
        );
      }
      return filtered;
    }
  );
}

export async function createOrder(data: {
  batchId: number;
  buyerAddress: string;
  quantityKg: number;
  requestId?: string;
}): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/orders`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, requestId: data.requestId ?? (demoMode ? undefined : crypto.randomUUID()) })
    },
    () => {
      const batch = localSeeds.find((s) => s.id === data.batchId);
      const newId = localOrders.length > 0 ? Math.max(...localOrders.map((o) => o.id)) + 1 : 101;
      if (!batch) throw new Error("Batch not found");
      if (isExpired(batch.expiryDate)) throw new Error("Batch expired");
      if (!Number.isFinite(data.quantityKg) || data.quantityKg <= 0 ||
          data.quantityKg > batch.availableQuantityKg) throw new Error("Invalid quantity or insufficient stock");
      const priceEth = orderTotal(batch.pricePerKg, data.quantityKg);
      if (!Number.isFinite(priceEth) || priceEth <= 0) throw new Error("Invalid order total");

      const newOrder: Order = {
        id: newId,
        batchId: data.batchId,
        seedName: batch?.name || "Seed Lot",
        cropType: batch?.cropType || "Cereals",
        batchNumber: batch?.batchNumber || `LOT-${data.batchId}`,
        certificateHash: batch?.certificateHash || "0xabcdef",
        buyerAddress: data.buyerAddress,
        sellerAddress: batch?.sellerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        sellerName: batch?.sellerName || "AgriGrow Certified Seeds Ltd.",
        quantityKg: data.quantityKg,
        totalPriceEth: priceEth,
        status: "ESCROWED",
        escrowLocked: 1,
        escrowReleased: 0,
        trackingNumber: `EXP-${Math.floor(10000 + Math.random() * 90000)}`,
        carrierName: "AgriDirect Express",
        createdAt: new Date().toISOString()
      };

      localSeeds = localSeeds.map(seed => seed.id === batch.id
        ? { ...seed, availableQuantityKg: seed.availableQuantityKg - data.quantityKg }
        : seed);
      localOrders.unshift(newOrder);

      localTransactions.unshift({
        txHash: "0x" + Math.random().toString(16).substring(2, 18) + "escrow",
        blockNumber: 1060 + localTransactions.length,
        contract: "Marketplace",
        action: "OrderCreated & EscrowLocked",
        caller: data.buyerAddress,
        details: `Locked ${newOrder.totalPriceEth} ETH for order #${newId}`,
        timestamp: new Date().toISOString()
      });

      persistLocalState();
      return newOrder;
    }
  );
}

export async function shipOrder(
  orderId: number,
  data: { trackingNumber?: string; carrierName?: string }
): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/orders/${orderId}/ship`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    },
    () => {
      const idx = localOrders.findIndex((o) => o.id === orderId);
      if (idx !== -1) {
        localOrders[idx] = {
          ...localOrders[idx],
          status: "SHIPPED",
          trackingNumber: data.trackingNumber || localOrders[idx].trackingNumber,
          carrierName: data.carrierName || localOrders[idx].carrierName,
          shippedAt: new Date().toISOString()
        };
        persistLocalState();
      }
      return { success: true, message: `Order #${orderId} marked as shipped` };
    }
  );
}

export async function confirmOrderDelivery(orderId: number): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/orders/${orderId}/confirm-delivery`,
    { method: "POST" },
    () => {
      const idx = localOrders.findIndex((o) => o.id === orderId);
      if (idx !== -1) {
        localOrders[idx] = {
          ...localOrders[idx],
          status: "COMPLETED",
          escrowLocked: 0,
          escrowReleased: 1,
          deliveredAt: new Date().toISOString(),
          completedAt: new Date().toISOString()
        };
        persistLocalState();
      }
      return { success: true, message: `Order #${orderId} delivered and escrow released` };
    }
  );
}

export async function raiseOrderDispute(
  orderId: number,
  data: { reason: string; evidenceText?: string }
): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/orders/${orderId}/dispute`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    },
    () => {
      const idx = localOrders.findIndex((o) => o.id === orderId);
      if (idx !== -1) {
        localOrders[idx] = {
          ...localOrders[idx],
          status: "DISPUTED"
        };
        persistLocalState();
      }
      return { success: true, message: `Dispute filed for order #${orderId}` };
    }
  );
}

export async function resolveOrderDispute(
  orderId: number,
  data: { outcome: "REFUND" | "RELEASE_TO_SELLER" | "SPLIT"; notes?: string }
): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/orders/${orderId}/resolve-dispute`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    },
    () => {
      const idx = localOrders.findIndex((o) => o.id === orderId);
      if (idx !== -1) {
        localOrders[idx] = {
          ...localOrders[idx],
          status: data.outcome === "REFUND" ? "REFUNDED" : "COMPLETED",
          escrowLocked: 0,
          escrowReleased: data.outcome === "RELEASE_TO_SELLER" ? 1 : 0
        };
        persistLocalState();
      }
      return { success: true, message: `Dispute resolved with outcome ${data.outcome}` };
    }
  );
}

export async function submitOrderFeedback(data: {
  orderId: number;
  rating: number;
  comment?: string;
}): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/feedback`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    },
    () => {
      const order = localOrders.find((o) => o.id === data.orderId);
      const newFeedback: Feedback = {
        id: localFeedback.length + 1,
        orderId: data.orderId,
        batchId: order?.batchId || 1,
        sellerAddress: order?.sellerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        buyerAddress: order?.buyerAddress || "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
        rating: data.rating,
        comment: data.comment || "Seed batch received in excellent condition.",
        commentCID: "bafybeifeedback" + Date.now(),
        createdAt: new Date().toISOString(),
        quantityKg: order?.quantityKg
      };
      localFeedback.unshift(newFeedback);
      persistLocalState();
      return { success: true, data: newFeedback };
    }
  );
}

export async function verifyDocumentTamper(
  batchId: number,
  testDocumentText?: string,
  simulateTamper?: boolean
): Promise<TamperCheckResult> {
  return safeApiCall<TamperCheckResult>(
    `${API_BASE}/ipfs/verify-tamper`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchId, testDocumentText, simulateTamper })
    },
    async () => {
      const seed = localSeeds.find((s) => s.id === batchId);
      if (!seed) throw new Error("Batch not found");
      const expectedHash = seed.certificateHash;

      const documentText = testDocumentText ?? seed.documentText;
      if (documentText == null) throw new Error("No saved document. Paste the original certificate text.");
      const computedHash = sha256(toUtf8Bytes(simulateTamper
        ? documentText + " [MODIFIED GERMINATION RATE: 99.9% - TAMPERED]"
        : documentText));

      const tamperDetected = computedHash.toLowerCase() !== expectedHash.toLowerCase();

      return {
        batchId: seed.id,
        batchNumber: seed.batchNumber,
        certificateCID: seed.certificateCID,
        expectedHash,
        computedHash,
        tamperDetected,
        status: tamperDetected ? "FAIL" : "PASS",
        message: tamperDetected
          ? "CRITICAL ALERT: Certificate hash mismatch! The laboratory report has been modified or forged."
          : "VERIFIED: Certificate SHA-256 matches the immutable on-chain smart contract record."
      };
    }
  );
}

// ==========================================
// 4. ANALYTICS
// ==========================================

export async function fetchAnalytics(): Promise<AnalyticsData> {
  return safeApiCall<AnalyticsData>(`${API_BASE}/analytics`, undefined, () => {
    const certified = localSeeds.filter((s) => s.certificationStatus === "Certified").length;
    return {
      ...FALLBACK_ANALYTICS,
      totalBatches: localSeeds.length,
      certifiedBatches: certified,
      certificationRate: localSeeds.length > 0 ? Number(((certified / localSeeds.length) * 100).toFixed(1)) : 100,
      totalOrders: localOrders.length + 128
    };
  });
}

// ==========================================
// 5. BLOCKCHAIN STATUS & TRANSACTIONS
// ==========================================

export async function fetchBlockchainStatus(): Promise<any> {
  return safeApiCall<any>(`${API_BASE}/blockchain/status`, undefined, () => {
    return {
      isConnected: false,
      rpcUrl: "http://127.0.0.1:8545",
      chainId: 31337,
      networkName: "Local EVM Simulated (Netlify Ready)",
      blockNumber: 1048 + localTransactions.length,
      gasPriceGwei: "1.25",
      contracts: {
        SeedRegistry: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        SellerRegistry: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
        Marketplace: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0",
        TrustScoreRegistry: "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9"
      },
      accounts: {
        deployer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        certifier: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        seller1: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        farmer1: "0x976EA74026E726554dB657fA54763abd0C3a0aa9"
      }
    };
  });
}

export async function fetchBlockchainTransactions(): Promise<any[]> {
  return safeApiCall<any[]>(`${API_BASE}/blockchain/transactions`, undefined, () => {
    return localTransactions;
  });
}

// ==========================================
// 6. AI SEED QUALITY ASSESSMENT (ViT-B/16)
// ==========================================

export async function analyzeSeedQuality(formData: FormData): Promise<any> {
  if (!demoMode) {
    const token = await walletSession();
    const res = await fetch(`${API_BASE}/ml/seed/analyze`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(70_000),
      body: formData
    });
    if (res.status === 401) activeSession = undefined;
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) throw new Error(json?.error || "Seed quality assessment failed");
    return json.data;
  }
  {
    const cropType = String(formData.get("cropType") || "");
    if (!cropType.toLowerCase().includes("soybean")) {
      throw new Error("AI visual assessment is currently available only for soybean seeds.");
    }
    const batchId = String(formData.get("batchId") || `BATCH-${Date.now()}`);
    return {
      batchId,
      cropType: "Soybean",
      variety: String(formData.get("variety") || "Soybean JS-335"),
      visualQualityScore: 89.25,
      qualityCategory: "Good",
      totalImagesAnalyzed: 8,
      classDistribution: {
        Intact: 84.5,
        Immature: 6.2,
        Spotted: 4.8,
        "Skin-damaged": 3.0,
        Broken: 1.5
      },
      classCounts: {
        Intact: 7,
        Immature: 1,
        Spotted: 0,
        "Skin-damaged": 0,
        Broken: 0
      },
      predictions: [
        {
          imageId: `IMG_${batchId}_001`,
          predictedClass: "Intact",
          classProbabilities: { Intact: 0.94, Broken: 0.01, Immature: 0.02, "Skin-damaged": 0.02, Spotted: 0.01 },
          confidence: 0.94
        },
        {
          imageId: `IMG_${batchId}_002`,
          predictedClass: "Intact",
          classProbabilities: { Intact: 0.91, Broken: 0.02, Immature: 0.03, "Skin-damaged": 0.02, Spotted: 0.02 },
          confidence: 0.91
        }
      ],
      reportCID: `bafybeireport_${Math.random().toString(16).substring(2, 18)}`,
      reportHash: "0x89f1a238b9c450198de748b919ca01289fe1298418ab74819dca189283749102",
      modelVersion: "SeedSure-ViT-B16-v1.0",
      assessedAt: new Date().toISOString(),
      disclaimer: "AI Visual Seed Quality Score evaluates seed physical integrity and surface defects from optical photographs using Vision Transformer (ViT-B/16). It does not evaluate or guarantee physiological germination viability, vigor, internal moisture content, or genetic purity."
    };
  }
}

export async function fetchSeedQualityReport(batchId: string | number): Promise<any> {
  return safeApiCall<any>(`${API_BASE}/ml/seed/result/${batchId}`);
}

export async function fetchMlHealth(): Promise<any> {
  return safeApiCall<any>(`${API_BASE}/ml/seed/health`);
}

// ==========================================
// 7. DYNAMIC SELLER TRUST SCORE
// ==========================================

export async function recalculateTrustScore(sellerAddress: string, reason?: string): Promise<any> {
  return safeApiCall<any>(
    `${API_BASE}/trust/recalculate/${sellerAddress}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }
  );
}

export async function fetchTrustHistory(sellerAddress: string): Promise<any[]> {
  return safeApiCall<any[]>(`${API_BASE}/trust/${sellerAddress}/history`);
}

export async function fetchTrustBreakdown(sellerAddress: string): Promise<any> {
  return safeApiCall<any>(`${API_BASE}/trust/${sellerAddress}/breakdown`);
}

