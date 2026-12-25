# SeedSure System Architecture and Working Specification

SeedSure is a research prototype for seed traceability, soybean image assessment, and seller reputation. The React application uses an Express API and SQLite. Ethereum contracts provide independent registration, certification, trust publication, and escrow workflows. The web marketplace currently records simulated orders in SQLite. Changes to contract source take effect on a blockchain after deployment.

## 1. Architecture and deployment boundaries

| Component | Implementation and responsibilities |
| --- | --- |
| Browser | React, TypeScript, Vite, and Tailwind. Public listings and verification, farmer and seller dashboards, and administrator workflows. Connected mode uses wallet sign-in. Browser-only demo mode is opt-in. |
| API | Express and TypeScript. Wallet sessions, authorization, marketplace mutations, certificate digest checks, trust calculations, and inference orchestration. |
| Application storage | SQLite with WAL and foreign-key enforcement. Local uploads and persisted assessment reports. |
| Inference | Private FastAPI service with a bounded Python CLI fallback from Express. PyTorch and torchvision run ViT-B/16. |
| Ethereum | Solidity contracts with role-based access. Ethers reads the configured network and submits wallet-signed contract transactions where a contract client is used. |

```text
Browser + wallet -> Express API -> SQLite + local uploads
                          |
                          +-> Private FastAPI / Python CLI -> ViT-B/16
                          |
                          +-> Ethereum RPC -> certificate registry reads

Wallet-signed contract calls -> Ethereum registries and escrow
```

SQLite is authoritative for application records. Ethereum is authoritative for contract state and ETH balances. The API's session ledger contains synthetic events. A JSON report digest is available locally, and its CID-like reference does not establish IPFS availability. Automatic contract publication and reconciliation with confirmed chain events are future integration work.

## 2. Identity, storage, and API

The browser requests a short-lived, single-use challenge and signs it with its wallet. Express verifies the signature and issues a one-hour bearer session. The API checks order ownership, seller ownership, and the configured administrator allowlist independently of frontend route guards. Session state and rate limits are per API process.

| Storage | Contents and invariants |
| --- | --- |
| `sellers`, `seeds` | Seller identity and status, batch metadata and inventory, certification status, and linked quality report references. |
| `seed_certificates` | Original text for each newly registered batch, keyed by batch ID. The corresponding SHA-256 digest is stored with the seed. |
| `orders`, `feedback`, `disputes` | Simulated order state and participants. Feedback and dispute records are unique per order. Order creation can be retried with the same request ID. |
| `seed_quality_reports` | Image predictions, class distribution, weighted score, model version, timestamp, and report hash. The API accepts linked report values from storage. |
| `trust_score_history` | Previous and current score, features, version, evidence hash, trigger, and reason. |
| Upload directory | Locally staged or retained files. Uploads have size and count limits. |

| Endpoint group | Purpose |
| --- | --- |
| `POST /api/auth/challenge`, `POST /api/auth/session`, `DELETE /api/auth/session` | Challenge, authenticated session creation, and logout. |
| `/api/sellers`, `/api/seeds` | Public catalogue reads and wallet-authorized listing and certification mutations. |
| `/api/orders`, `/api/feedback` | Protected order access, inventory reservation, shipping, delivery, disputes, and buyer feedback. |
| `/api/ml/seed/analyze`, `/api/ml/seed/result/:batchId`, `/api/ml/seed/health` | Assessment submission, attached reports, and inference readiness. |
| `/api/trust/:sellerId`, `/api/trust/:sellerId/breakdown`, `/api/trust/:sellerId/history` | Current trust view, explanation, and audit history. |
| `POST /api/ipfs/verify-tamper`, `POST /api/blockchain/verify-batch` | Local digest comparison and on-chain registry verification, respectively. |

Simulated checkout reserves stock and creates an order in a database transaction. A seller can ship an eligible order, the buyer can confirm delivery or open a dispute, and an administrator can settle a disputed order. Delivery and feedback can trigger score updates. The API defaults to disabling simulated escrow in production.

## 3. Soybean visual quality assessment

The seller submits eligible soybean photos. The inference service converts each image to RGB, resizes it to 224 x 224, and normalizes it using ImageNet statistics. ViT-B/16 uses a custom 768-to-256-to-5 classification head. The predicted class determines the image's contribution to the batch score.

| Class | Weight |
| --- | --- |
| Intact | 100 |
| Immature | 55 |
| Spotted | 40 |
| Skin-damaged | 35 |
| Broken | 10 |

The visual score is the weighted mean of class proportions. Score bands start at 90 for Excellent, 75 for Good, 60 for Moderate, and 40 for Poor. Scores below 40 are Very Poor. The model measures visible condition in the sample. Germination, internal moisture, vigor, genetic purity, and physical batch identity require separate evidence.

Production checkpoint loading requires a configured SHA-256 digest. The sample-weight utility writes a separate development artifact. The notebook reports 95.52% ViT accuracy on its saved validation split, which was also used for model selection. Independent image and physical-lot validation remains necessary for field claims.

## 4. Seller trust score

`SeedSure-Trust-v2.1` calculates a weighted reputation score on a 0-100 scale. It is a deterministic scoring rule. The visual model supplies only the historical batch-quality input.

| Factor | Weight | Evidence and calculation |
| --- | --- | --- |
| Historical visual quality | 25% | Mean of batch quality scores with linked reports. Missing reports are represented as missing evidence. |
| Certification | 20% | Certified-batch ratio and seller verification status. |
| Delivery | 20% | Delivered orders, with a delay penalty, relative to settled orders. |
| Transaction performance | 15% | Successful orders relative to settled orders. |
| Farmer feedback | 10% | Ratings normalized after smoothing toward a 3.5-star prior. |
| Dispute health | 10% | Dispute rate with greater weight for disputes lost. |

The calculation reports evidence coverage and heuristic confidence. A seller with zero orders and at most one batch is labelled New Seller - Insufficient Data and capped at 65. Other bands begin at 90, 75, 60, and 40. Simulated checkout blocks scores below 40. The API hashes the versioned input snapshot with the resulting score and persists time, trigger, and explanatory data for audit.

## 5. Ethereum and verification

| Contract | Responsibility |
| --- | --- |
| `SellerRegistry` | Identity, verification, suspension, and marketplace activity counters. |
| `SeedRegistry` | Batch registration, certification and revocation, certificate digests, and oracle-published assessment references. |
| `TrustScoreRegistry` | Oracle-published trust scores, input hashes, and history. |
| `Marketplace` | Inventory checks, trust gating, payable escrow, shipping, delivery, disputes, and withdrawal balances. |
| `FeedbackRegistry` | Buyer feedback associated with eligible completed contract orders. |

For a contract order, the buyer submits ETH and the marketplace reserves inventory. Delivery or dispute settlement credits the relevant account. The account withdraws by calling `withdraw(recipient)`. Settlement does not depend on a successful external payment call to the recipient. An administrator can pause new purchases while existing orders continue through settlement. The nonlocal deployer requires distinct operational role addresses.

The public batch page displays SQLite certification status. The separate registry check verifies a supplied certificate digest against the expected Ethereum network and reports digest match and certification status independently. RPC errors produce an unavailable result. A matching digest establishes document integrity against the registered value. Physical seed authenticity requires an evidence chain outside the contract.

## 6. Batch publication and checkout

A seller enters the production and expiry dates and pastes the certificate text. The API requires valid calendar dates and an expiry date after production. A batch remains eligible through its expiry date in UTC. Checkout checks the date again so a listing that expires after registration cannot be ordered.

The seller dashboard clears the current assessment when photographs, batch identity, seller, origin or production date change. It discards late responses for an earlier selection. When a report hash is supplied, the API checks that the saved report is unused and matches the seller, batch number, crop and variety. A mismatch returns HTTP 409. The seller must analyze the current batch again.

The local verification endpoint hashes the pasted text or the saved copy when the field is blank. Spaces and line breaks affect the result. If neither copy is available, the API returns HTTP 422. For older records, the operator needs the original text. A digest cannot restore missing text. A legacy digest generated from placeholder information may still fail comparison.

Checkout and both simulated order implementations round the product of price per kilogram and quantity to eight decimal places in ETH. For example, 2 kg at 0.00012345 ETH/kg costs 0.00024690 ETH. A successful purchase reserves stock. In browser demo mode, the remaining quantity is local to the session. In connected mode, SQLite updates inventory and creates the order in a single transaction.

## 7. Verification and production readiness

| Command from the repository root | Scope |
| --- | --- |
| `npm --prefix frontend test` | Demo certificate comparison, expiry at publication and purchase, eight-decimal totals, repeat purchases and insufficient stock. |
| `npm --prefix backend test` | In-memory API checks for wallet access, invalid dates, unmatched reports, certificate changes, order totals, retries, delivery and feedback. |
| `npm --prefix blockchain test` | Thirteen local contract tests covering registries, escrow, disputes, withdrawals and purchase pausing. |
| `npm run build` | TypeScript compilation and frontend production bundle. |

These checks exclude end-to-end browser interactions, live model accuracy, public-network deployment and real-funds settlement.

Before accepting real funds, deploy and verify updated contracts on a test network, review contract security independently, reconcile any existing funds and orders, and establish confirmation-aware synchronization between Ethereum and the API. Configure HTTPS, operational wallet custody, persistent backups, and shared session and rate-limit storage before a multi-instance rollout. See [Environment configuration](ENV.md).
