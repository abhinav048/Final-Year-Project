import { ExternalLink } from "lucide-react";
import { demoMode } from "../api";

export function DemoDataRibbon() {
  return (
    <div className="environment-ribbon">
      <span>{demoMode ? "Demo mode · Sample data" : "Research prototype"} · Simulated marketplace payments</span>
      <a href="https://sepolia.etherscan.io" target="_blank" rel="noreferrer">
        Sepolia explorer <ExternalLink size={12} aria-hidden="true" />
      </a>
    </div>
  );
}
