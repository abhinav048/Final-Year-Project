import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { LanguageProvider } from "./context/LanguageContext";
import { Navbar } from "./components/Navbar";
import { LoadingScreen } from "./components/LoadingScreen";
import { DemoDataRibbon } from "./components/DemoDataRibbon";
import { OnboardingModal } from "./components/OnboardingModal";
import { HelpDrawer } from "./components/HelpDrawer";
import { demoMode } from "./api";
import { connectMetaMask } from "./web3";

import { ProtectedRoute } from "./components/ProtectedRoute";

const LandingPage = lazy(() => import("./pages/LandingPage").then(module => ({ default: module.LandingPage })));
const MarketplacePage = lazy(() => import("./pages/MarketplacePage").then(module => ({ default: module.MarketplacePage })));
const SeedDetailPage = lazy(() => import("./pages/SeedDetailPage").then(module => ({ default: module.SeedDetailPage })));
const FarmerDashboard = lazy(() => import("./pages/FarmerDashboard").then(module => ({ default: module.FarmerDashboard })));
const SellerDashboard = lazy(() => import("./pages/SellerDashboard").then(module => ({ default: module.SellerDashboard })));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard").then(module => ({ default: module.AdminDashboard })));
const PublicVerifyPage = lazy(() => import("./pages/PublicVerifyPage").then(module => ({ default: module.PublicVerifyPage })));
const LoginPage = lazy(() => import("./pages/LoginPage").then(module => ({ default: module.LoginPage })));
const BlockchainPage = lazy(() => import("./pages/BlockchainPage").then(module => ({ default: module.BlockchainPage })));
const DesignSystemPage = lazy(() => import("./pages/DesignSystemPage").then(module => ({ default: module.DesignSystemPage })));

function AppContent() {
  const { user } = useAuth();
  const [isWalletConnected, setIsWalletConnected] = useState(false);
  const { pathname, hash } = useLocation();
  useEffect(() => { if (!hash) window.scrollTo(0, 0); }, [pathname, hash]);
  const [showOnboarding, setShowOnboarding] = useState(false);

  const activeAddress = user?.address ?? (demoMode ? "0x976EA74026E726554dB657fA54763abd0C3a0aa9" : "");

  const handleConnectWallet = async () => {
    try {
      const res = await connectMetaMask();
      setIsWalletConnected(true);
      alert(`MetaMask Connected: ${res.address} (Chain ID: ${res.chainId})`);
    } catch (err: any) {
      alert(err.message || "Could not connect to MetaMask. Using active profile address.");
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-deep-backdrop text-[#121714] relative selection:bg-[#6AB547] selection:text-white">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <DemoDataRibbon />

      <Navbar
        onConnectWallet={handleConnectWallet}
        isWalletConnected={isWalletConnected}
        onOpenOnboarding={() => setShowOnboarding(true)}
      />

      {/* 4. Main Content Area */}
      <main id="main-content" tabIndex={-1} className="flex-1 mt-4">
        <Suspense fallback={<LoadingScreen />}>
        <div key={pathname} className="page-enter">
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/marketplace" element={<MarketplacePage currentAddress={activeAddress} />} />
          <Route path="/seed/:id" element={<SeedDetailPage currentAddress={activeAddress} />} />
          
          {/* Strictly Protected Role Portals */}
          <Route
            path="/farmer"
            element={
              <ProtectedRoute allowedRoles={["farmer"]}>
                <FarmerDashboard currentAddress={activeAddress} />
              </ProtectedRoute>
            }
          />
          <Route
            path="/seller"
            element={
              <ProtectedRoute allowedRoles={["seller"]}>
                <SellerDashboard currentAddress={activeAddress} />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={["admin"]}>
                <AdminDashboard currentAddress={activeAddress} />
              </ProtectedRoute>
            }
          />

          <Route path="/blockchain" element={<BlockchainPage />} />
          <Route path="/verify/seed/:id" element={<PublicVerifyPage />} />
          <Route path="/design-system" element={<DesignSystemPage />} />
        </Routes>
        </div>
        </Suspense>
      </main>

      {/* 5. Guided First-Run 3-Step Onboarding Modal (§11.4 Rule 2) */}
      <OnboardingModal
        isOpen={showOnboarding}
        onClose={() => setShowOnboarding(false)}
        onConnectWallet={handleConnectWallet}
        isWalletConnected={isWalletConnected}
      />

      {/* 6. Persistent "Need Help?" Drawer (§11.4 Rule 2) */}
      <HelpDrawer onOpenOnboarding={() => setShowOnboarding(true)} />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <LanguageProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </LanguageProvider>
    </BrowserRouter>
  );
}

export default App;
