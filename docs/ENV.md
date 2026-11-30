# SeedSure environment

## Frontend

Set `VITE_API_BASE` to the backend API URL, including `/api`. The development default is `http://localhost:5001/api`. Set `VITE_DEMO_MODE=true` for the browser-only demonstration with sample accounts. Connected mode uses wallet signatures and surfaces API errors.

Set `VITE_RPC_URL` to the read-only RPC endpoint for the chain in the frontend deployment manifest. Vite exposes this URL to users. Keep private RPC credentials on the server.

## Backend

| Variable | Purpose |
| --- | --- |
| `HOST`, `PORT` | Bind address and port. Defaults are `127.0.0.1` and `5001`. |
| `AUTH_AUDIENCE` | Public backend origin included in wallet sign-in messages. |
| `ADMIN_WALLETS` | Comma-separated API administrator addresses. An empty list grants no administrator rights. |
| `CORS_ORIGINS` | Comma-separated browser origins permitted to call the API. |
| `DB_PATH`, `UPLOADS_PATH` | SQLite file and upload directory. Use dedicated persistent storage with appropriate permissions. |
| `SEED_DEMO_DATA` | Set to `true` to populate an empty database with demo records. |
| `SIMULATED_ESCROW` | Enables the SQLite order simulation. Defaults to disabled when `NODE_ENV=production`. |
| `RPC_URL`, `CHAIN_ID`, `SEED_REGISTRY_ADDRESS` | Server-side verification RPC, expected chain ID, and deployed registry. Set all three for a nonlocal chain. |
| `ML_SERVICE_URL` | Internal FastAPI URL. Defaults to `http://127.0.0.1:8000`. |

Run the public API behind HTTPS. Wallet sessions and rate limits are per API process. Use shared session and rate-limit stores before operating multiple instances. Keep the inference service on a private network and persist reports through the API.

## ML service

Set `MODEL_WEIGHTS_PATH` to the trained ViT checkpoint and `ML_CHECKPOINT_SHA256` to its trusted SHA-256 digest. Set `NODE_ENV=production` for both the backend and the inference process to require a digest for checkpoint loading. The checksum pins an artifact. Verify training provenance before deciding which digest to trust.

## Blockchain deployment

For Sepolia, configure `SEPOLIA_RPC_URL`, `PRIVATE_KEY` for the funded deployer, and distinct `DEPLOY_ADMIN_ADDRESS`, `DEPLOY_CERTIFIER_ADDRESS`, `DEPLOY_ORACLE_ADDRESS`, and `DEPLOY_RESOLVER_ADDRESS`. Use independently controlled operational addresses. The deployment script grants registry roles, transfers registry administration, and removes the deployer's temporary privileges. Demo records are created on local deployments only.

The updated Marketplace credits refunds and seller payouts to `withdrawable(address)`. Credit holders call `withdraw(recipient)` to transfer funds. Existing deployed contracts retain their deployed bytecode. Deploy and verify the updated contract on a test network before changing application addresses, and reconcile pending orders and balances separately.
