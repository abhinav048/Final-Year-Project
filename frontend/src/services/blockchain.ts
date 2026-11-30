import { ethers } from "ethers";
import deployedConfig from "../contracts/deployedContracts.json";
import { CONTRACT_ABIS } from "../contracts/contractAbis";

export interface BlockchainStatus {
  isNodeConnected: boolean;
  networkName: string;
  chainId: number | null;
  blockNumber: number;
  gasPriceGwei: string;
  contracts: Record<string, string>;
  accounts: Record<string, string>;
}

export interface OnChainBatch {
  batchId: number;
  seller: string;
  name: string;
  cropType: string;
  variety: string;
  batchNumber: string;
  germinationRate: number;
  purity: number;
  vigor: number;
  moisture: number;
  pricePerKgEth: string;
  availableQuantity: number;
  status: "Pending" | "Certified" | "Revoked";
  certificateHash: string;
  certificateCID: string;
}

export interface OnChainEventLog {
  id: string;
  contract: string;
  eventName: string;
  blockNumber: number;
  transactionHash: string;
  args: Record<string, any>;
  timestamp: string;
}

const RPC_URL = import.meta.env.VITE_RPC_URL || "http://127.0.0.1:8545";
const chainId = BigInt(deployedConfig.chainId);
const connection = new ethers.FetchRequest(RPC_URL);
connection.timeout = 5000;
const rpcProvider = new ethers.JsonRpcProvider(connection);

async function verifyNetwork(provider: ethers.Provider) {
  if ((await provider.getNetwork()).chainId !== chainId) throw new Error("Switch to the configured Ethereum network.");
}

export function getRpcProvider(): ethers.JsonRpcProvider {
  return rpcProvider;
}

export async function getWeb3Provider(): Promise<ethers.BrowserProvider | ethers.JsonRpcProvider> {
  if (typeof window !== "undefined" && (window as any).ethereum) {
    return new ethers.BrowserProvider((window as any).ethereum);
  }
  return getRpcProvider();
}

export async function getSigner(): Promise<ethers.Signer> {
  if (typeof window === "undefined" || !(window as any).ethereum) {
    throw new Error("Connect an Ethereum wallet to submit a transaction.");
  }
  const provider = new ethers.BrowserProvider((window as any).ethereum);
  await verifyNetwork(provider);
  return provider.getSigner();
}

// Contract factory helper
export function getContractInstance(
  name: keyof typeof CONTRACT_ABIS,
  signerOrProvider: ethers.ContractRunner
): ethers.Contract {
  const address = (deployedConfig.contracts as any)[name];
  if (!address) throw new Error(`Contract address for ${name} not found in configuration`);
  return new ethers.Contract(address, (CONTRACT_ABIS as any)[name], signerOrProvider);
}

export async function checkBlockchainStatus(): Promise<BlockchainStatus> {
  try {
    const provider = getRpcProvider();
    await verifyNetwork(provider);
    const network = await provider.getNetwork();
    const blockNumber = await provider.getBlockNumber();
    const feeData = await provider.getFeeData();
    const gasPriceGwei = feeData.gasPrice ? (Number(feeData.gasPrice) / 1e9).toFixed(2) : "0.0";

    return {
      isNodeConnected: true,
      networkName: `Local Hardhat / Anvil (${network.name || "localhost"})`,
      chainId: Number(network.chainId),
      blockNumber,
      gasPriceGwei,
      contracts: deployedConfig.contracts,
      accounts: deployedConfig.accounts
    };
  } catch (e) {
    // Graceful offline fallback
    return {
      isNodeConnected: false,
      networkName: "Local EVM Simulated (Node Offline)",
      chainId: 31337,
      blockNumber: 0,
      gasPriceGwei: "Unavailable",
      contracts: deployedConfig.contracts,
      accounts: deployedConfig.accounts
    };
  }
}

/**
 * On-chain cryptographic tamper check: Calls SeedRegistry.verifyBatch directly
 */
export async function verifyBatchOnChain(
  batchId: number,
  testHash: string
): Promise<{ isValid: boolean; isCertified: boolean; onChainHash: string; status: string }> {
  try {
    const provider = getRpcProvider();
    await verifyNetwork(provider);
    const contract = getContractInstance("SeedRegistry", provider);
    const [isValid, isCertified] = await contract.verifyBatch(batchId, testHash);
    const batch = await contract.getBatch(batchId);

    return {
      isValid,
      isCertified,
      onChainHash: batch.certificateHash,
      status: isValid ? "PASS (CRYPTOGRAPHIC MATCH)" : "FAIL (TAMPER DETECTED)"
    };
  } catch (err: any) {
    throw new Error("Blockchain verification unavailable");
  }
}

/**
 * Execute on-chain purchase through Marketplace Escrow
 */
export async function buyOnChainEscrow(
  batchId: number,
  quantityKg: number,
  _pricePerKgEth: number
): Promise<{ txHash: string; orderId: number }> {
  const signer = await getSigner();
  const marketplace = getContractInstance("Marketplace", signer);
  if (!Number.isSafeInteger(quantityKg) || quantityKg <= 0) throw new Error("Enter a positive whole quantity.");
  const seedRegistry = getContractInstance("SeedRegistry", signer);
  const batch = await seedRegistry.getBatch(batchId);
  const totalWei = BigInt(batch.pricePerKg) * BigInt(quantityKg);
  const tx = await marketplace.createOrder(batchId, quantityKg, { value: totalWei });
  const receipt = await tx.wait();

  const marketplaceAddress = await marketplace.getAddress();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== marketplaceAddress.toLowerCase()) continue;
    const parsed = marketplace.interface.parseLog(log);
    if (parsed?.name === "OrderCreated") {
      const orderId = Number(parsed.args.orderId);
      if (!Number.isSafeInteger(orderId)) throw new Error("Order ID exceeds the supported range.");
      return { txHash: receipt.hash, orderId };
    }
  }
  throw new Error("Confirmed transaction did not contain an order event.");
}

/**
 * Confirm delivery on-chain: releases smart contract escrow to seller
 */
export async function confirmDeliveryOnChain(orderId: number): Promise<string> {
  const signer = await getSigner();
  const marketplace = getContractInstance("Marketplace", signer);
  const tx = await marketplace.confirmDelivery(orderId);
  const receipt = await tx.wait();
  return receipt.hash;
}

/**
 * CA certifier certifies seed lot on-chain
 */
export async function certifyBatchOnChain(batchId: number): Promise<string> {
  const signer = await getSigner();
  const seedRegistry = getContractInstance("SeedRegistry", signer);
  const tx = await seedRegistry.certifyBatch(batchId);
  const receipt = await tx.wait();
  return receipt.hash;
}
