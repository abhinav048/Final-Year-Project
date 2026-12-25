import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("demo registration, verification and checkout", async t => {
  const server = await createServer({
    configFile: false,
    define: { "import.meta.env.VITE_DEMO_MODE": JSON.stringify("true") },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  });
  t.after(() => server.close());
  const api = await server.ssrLoadModule("/src/api.ts");
  assert.equal(api.demoMode, true);
  const listing = {
    name: "Test", batchNumber: "TEST", certificateText: "Original",
    harvestDate: "2024-01-01", expiryDate: "2099-01-01",
    pricePerKg: 0.00012345, availableQuantityKg: 3
  };
  await assert.rejects(api.registerSeedBatch({ ...listing, expiryDate: "2024-02-01" }), /Expiry/);
  const { id } = await api.registerSeedBatch(listing);
  assert.equal((await api.verifyDocumentTamper(id)).status, "PASS");
  assert.equal((await api.verifyDocumentTamper(id, "Original")).status, "PASS");
  assert.equal((await api.verifyDocumentTamper(id, "Changed")).status, "FAIL");
  const buy = quantityKg => api.createOrder({ batchId: id, buyerAddress: "buyer", quantityKg });
  assert.equal((await buy(2)).totalPriceEth, 0.0002469);
  await assert.rejects(buy(2), /stock/);
  await assert.rejects(buy(-1), /quantity/);
  assert.equal((await api.fetchSeedById(id)).availableQuantityKg, 1);
  assert.equal((await buy(1)).totalPriceEth, 0.00012345);
  assert.equal((await api.fetchSeedById(id)).availableQuantityKg, 0);
  await assert.rejects(buy(1), /stock/);

  const next = await api.registerSeedBatch({ ...listing, batchNumber: "NEXT" });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2099-01-02") });
  await assert.rejects(api.createOrder({
    batchId: next.id, buyerAddress: "buyer", quantityKg: 1
  }), /expired/);
  assert.equal((await api.fetchSeedById(next.id)).availableQuantityKg, 3);
});
