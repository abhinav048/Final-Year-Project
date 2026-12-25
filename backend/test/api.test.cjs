const { spawn } = require("node:child_process");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Wallet } = require("ethers");

test("wallet sessions enforce seller ownership and administrator access", { timeout: 20_000 }, async t => {
  const admin = Wallet.createRandom();
  const seller = Wallet.createRandom();
  const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: {
      ...process.env, DB_PATH: ":memory:", UPLOADS_PATH: __dirname, HOST: "127.0.0.1",
      PORT: "0", SIMULATED_ESCROW: "true", ADMIN_WALLETS: admin.address, SEED_DEMO_DATA: "false", CHAIN_ID: "31337"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => { server.kill(); });

  let output = "";
  const url = await new Promise((resolve, reject) => {
    server.stdout.on("data", chunk => {
      output += chunk;
      const result = output.match(/http:\/\/localhost:(\d+)/);
      if (result) resolve(`http://127.0.0.1:${result[1]}/api`);
    });
    server.stderr.on("data", chunk => { output += chunk; });
    once(server, "exit").then(([code]) => reject(new Error(`Server exited (${code})\n${output}`)), reject);
  });

  function request(route, { body, token, method = body ? "POST" : "GET" } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(url + route, {
      method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(3000)
    });
  }

  async function login(wallet) {
    const { data } = await (await request("/auth/challenge", { body: { address: wallet.address } })).json();
    const signature = await wallet.signMessage(data.message);
    const response = await request("/auth/session", { body: { nonce: data.nonce, signature, address: wallet.address } });
    assert.equal(response.status, 200);
    return (await response.json()).data.token;
  }

  assert.equal((await request("/orders")).status, 401);
  const sellerToken = await login(seller);
  const adminToken = await login(admin);
  const sellerData = { address: seller.address, name: "Test Seller" };

  assert.equal((await request("/sellers/register", { body: sellerData, token: sellerToken })).status, 200);
  const breakdown = await (await request(`/trust/${seller.address}/breakdown`)).json();
  assert.equal(breakdown.data.dataCoveragePercent, 0);
  const verification = `/sellers/${seller.address}/verify`;
  assert.equal((await request(verification, { body: {}, token: sellerToken })).status, 403);
  assert.equal((await request(verification, { body: {}, token: adminToken })).status, 200);
  const listing = {
      sellerAddress: seller.address, name: "Soybean", cropType: "Soybean", variety: "Test",
      batchNumber: "TEST-1", manufacturer: "Test Seller", germinationRate: 90, purity: 90,
      vigor: 90, moisture: 10, diseaseResistance: "Unknown", harvestDate: "2025-01-01",
      expiryDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      pricePerKg: 0.00012345, availableQuantityKg: 10, aiVisualQualityScore: 100,
      certificateText: "Original certificate 123"
  };
  const publish = overrides => request("/seeds", { token: sellerToken, body: { ...listing, ...overrides } });
  for (const expiryDate of ["2025-02-01", "2099-02-30", ""]) {
    assert.equal((await publish({ expiryDate })).status, 400);
  }
  assert.equal((await publish({ aiReportHash: "stale" })).status, 409);
  const batch = await publish({});
  assert.equal(batch.status, 200);
  const { data: seed } = await batch.json();
  assert.equal(seed.aiVisualQualityScore, null);
  const verify = async overrides => {
    const response = await request("/ipfs/verify-tamper", { body: { batchId: seed.id, ...overrides } });
    assert.equal(response.status, 200);
    return (await response.json()).data.status;
  };
  assert.equal(await verify({}), "PASS");
  assert.equal(await verify({ testDocumentText: listing.certificateText }), "PASS");
  assert.equal(await verify({ testDocumentText: "changed" }), "FAIL");
  assert.equal(await verify({ simulateTamper: true }), "FAIL");
  const orderBody = {
    batchId: seed.id, quantityKg: 2, buyerAddress: admin.address,
    requestId: require("node:crypto").randomUUID()
  };
  const order = await request("/orders", { token: adminToken, body: orderBody });
  assert.equal(order.status, 200);
  const { data: first } = await order.json();
  assert.equal(first.totalPriceEth, 0.0002469);
  const { data: repeated } = await (await request("/orders", { token: adminToken, body: orderBody })).json();
  assert.equal(repeated.orderId, first.orderId);
  assert.equal(first.executionMode, "simulated");
  const shipping = `/orders/${first.orderId}/ship`;
  assert.equal((await request(shipping, { token: sellerToken, body: { trackingNumber: "TEST" } })).status, 200);
  assert.equal((await request(`/orders/${first.orderId}/confirm-delivery`, { token: adminToken, body: {} })).status, 200);
  const feedback = { orderId: first.orderId, rating: 5, comment: "Received" };
  assert.equal((await request("/feedback", { token: adminToken, body: feedback })).status, 200);

  assert.equal((await request("/auth/session", { method: "DELETE", token: sellerToken })).status, 204);
  assert.equal((await request("/orders", { token: sellerToken })).status, 401);
});
