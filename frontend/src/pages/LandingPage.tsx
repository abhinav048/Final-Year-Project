import { demoMode } from "../api";
import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { fetchAnalytics } from "../api";
import { AnalyticsData } from "../types";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { PillButton } from "../components/PillButton";
import { TagPill } from "../components/TagPill";
import { LeafDecor } from "../components/LeafDecor";
import { TrustScoreCard } from "../components/TrustScoreCard";
import { StatusStepper } from "../components/StatusStepper";
import { VerifiedBadge } from "../components/VerifiedBadge";
import { ExecutionStepsModal } from "../components/ExecutionStepsModal";
import {
  Sprout,
  ShieldCheck,
  Lock,
  ArrowRight,
  AlertTriangle,
  QrCode,
  FileCheck2,
  Sparkles,
  Building2,
  Check,
  PackageCheck,
  Truck,
  ChevronDown,
  Cpu,
  Search,
  Coins,
  Award,
} from "lucide-react";

export const LandingPage: React.FC = () => {
  const [stats, setStats] = useState<AnalyticsData | null>(null);
  const [activeGuideTab, setActiveGuideTab] = useState<"farmer" | "seller">("farmer");
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [executionModalOpen, setExecutionModalOpen] = useState(false);
  const { login, user } = useAuth();
  const { t } = useLanguage();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [batchId, setBatchId] = useState("");
  const [batchError, setBatchError] = useState(false);

  useEffect(() => {
    let current = true;
    fetchAnalytics().then(data => { if (current) setStats(data); }).catch(() => {});
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  useEffect(() => {
    if (!("IntersectionObserver" in window) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Scroll-triggered animations for elements as user scrolls down
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-revealed");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );

    const elements = document.querySelectorAll(".scroll-reveal, .scroll-reveal-scale");
    elements.forEach(el => { if (!el.classList.contains("is-revealed")) observer.observe(el); });

    return () => observer.disconnect();
  }, [activeGuideTab]);

  const handlePortalQuickAccess = (role: "farmer" | "seller" | "admin", targetUrl: string) => {
    if (!demoMode) {
      navigate("/login", { state: { role } });
      return;
    }
    login(role);
    navigate(targetUrl);
  };

  const toggleFaq = (index: number) => {
    setOpenFaq(openFaq === index ? null : index);
  };

  const faqs = [
    {
      q: t("faq1Q", "How does the Ethereum smart contract escrow protect farmers?"),
      a: t("faq1A", "When you purchase certified seeds on SeedSure, your payment is securely locked in an immutable Ethereum smart contract (Marketplace.sol). The seller cannot access the funds until you physically receive the seeds, verify the cryptographic QR tag on the bag, and confirm delivery. If the seed lot is defective, you can raise a dispute to freeze the escrow funds for an administrative refund.")
    },
    {
      q: t("faq2Q", "How does the QR tag on physical seed bags prove authenticity?"),
      a: t("faq2A", "Every seed bag has an immutable cryptographic QR tag. When you scan it with any smartphone camera, it fetches the original seed lot certification issued by the accredited testing laboratory. SeedSure computes the SHA-256 digital fingerprint of the document in real time and checks it against the tamper-proof blockchain registry. If even a single word or parameter was altered, the check immediately flags 'DOCUMENT CHANGED — DO NOT TRUST'.")
    },
    {
      q: t("faq3Q", "How does the AI Multi-Factor Trust Engine evaluate breeders?"),
      a: t("faq3A", "The SeedSure AI Trust Model scores breeders across 5 objective metrics: Lab Certification Ratio (25%), On-Time Logistics (25%), Transaction Success Rate (20%), Farmer Community Ratings (15%), and Escrow Dispute History (15%). Dynamic scores are periodically published to the Ethereum TrustScoreRegistry with canonical feature vector hashes for complete mathematical auditability.")
    },
    {
      q: t("faq4Q", "Can high-risk or unvetted sellers list fake seeds?"),
      a: t("faq4A", "No! SeedSure enforces an automatic Smart Contract Trust Gate: sellers whose AI trust score drops below the safety threshold (<40/100) are automatically blocked by the smart contract from listing new seed batches or accepting escrow payments. Suspended breeders cannot bypass the system by creating new accounts, as each breeder identity requires verified credentials.")
    },
    {
      q: t("faq5Q", "Can farmers use SeedSure without complex crypto knowledge?"),
      a: t("faq5A", "Yes! SeedSure is built with intuitive, farmer-first workflows. You can log in via demo farmer personas or phone credentials, review quality parameters in plain terms, and interact with the platform seamlessly. For Web3 users and evaluators, direct MetaMask connection to local Ethereum and Sepolia testnets is also fully supported.")
    }
  ];

  return (
    <div className="space-y-0 pb-16">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-5 sm:py-9">
        <section className="landing-hero" aria-labelledby="landing-title">
          <div className="landing-hero__copy">
            <h1 id="landing-title">{t("farmerHeroTitle")} <em>{t("farmerHeroAccent")}</em></h1>
            <p className="landing-hero__intro">{t("farmerHeroIntro")}</p>
            <div className="landing-actions">
              <Link to="/marketplace" className="landing-primary">
                <Sprout size={20} aria-hidden="true" /> {t("farmerBrowseSeeds")}
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <Link to={user?.role === "farmer" ? "/farmer" : "/login"} state={{ role: "farmer" }}
                className="landing-secondary">
                <PackageCheck size={20} aria-hidden="true" /> {t("farmerMyOrders")}
              </Link>
            </div>
          </div>
          <div className="landing-hero__visual">
            <div className="landing-botanical" aria-hidden="true">
              <LeafDecor variant="fern" className="botanical-frond botanical-frond--back" />
              <LeafDecor variant="branch" className="botanical-frond botanical-frond--front" />
              <LeafDecor variant="sprout" className="botanical-frond botanical-frond--sprout" />
            </div>
            <form id="verify-batch" className="batch-finder" noValidate onSubmit={event => {
              event.preventDefault();
              const normalizedId = batchId.trim().replace(/[\u0966-\u096f\u0a66-\u0a6f]/g,
                digit => String((digit.charCodeAt(0) & 0xff) - 0x66));
              const id = Number(normalizedId);
              if (!/^\d+$/.test(normalizedId) || !Number.isSafeInteger(id) || id <= 0) {
                setBatchError(true);
                event.currentTarget.querySelector("input")?.focus();
                return;
              }
              navigate(`/verify/seed/${id}`);
            }}>
              <label htmlFor="landing-batch"><QrCode size={22} aria-hidden="true" /> {t("farmerCheckBatch")}</label>
              <p id="batch-hint" className="batch-finder__hint">{t("farmerBatchHint")}</p>
              <div className="batch-finder__controls">
                <input id="landing-batch" inputMode="numeric"
                  value={batchId} onChange={event => { setBatchId(event.target.value); setBatchError(false); }}
                  placeholder={t("farmerBatchId")} aria-label={t("farmerBatchId")} aria-required="true"
                  aria-invalid={batchError} aria-describedby={batchError ? "batch-hint batch-error" : "batch-hint"}
                  maxLength={16} />
                <button type="submit">{t("farmerCheckAction")} <ArrowRight size={16} aria-hidden="true" /></button>
              </div>
              {batchError && <p role="alert" id="batch-error" className="batch-finder__error">{t("farmerBatchError")}</p>}
            </form>
          </div>
        </section>
        <div className="sheet-surface landing-sections overflow-hidden relative mt-6">

          {stats && Number.isFinite(stats.totalBatches) && (
            <dl className="grid grid-cols-2 gap-4 border-b border-[#DFE8D8] bg-[#EDF3E7] px-5 py-6 sm:px-10 lg:grid-cols-4">
              {[
                { label: "Registered batches", value: stats.totalBatches, Icon: Sprout },
                { label: "Certified batches", value: stats.certifiedBatches, Icon: ShieldCheck },
                { label: "Registered sellers", value: stats.totalSellers, Icon: Building2 },
                { label: "Simulated orders", value: stats.totalOrders, Icon: PackageCheck }
              ].map(({ label, value, Icon }) => (
                <div key={label} className="rounded-xl bg-white/60 px-3 py-2">
                  <dt className="flex items-center gap-2 text-xs font-semibold text-[#356548]">
                    <Icon size={15} aria-hidden="true" /> {label}
                  </dt>
                  <dd className="text-2xl font-extrabold">{value}</dd>
                </div>
              ))}
            </dl>
          )}

          {/* ==================================================== */}
          {/* THE PROBLEM: 3 CARDS (§11.5)                         */}
          {/* ==================================================== */}
          <div className="px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            {/* Subtle botanical sprout accent on left margin */}
            <div className="hidden xl:block absolute left-2 top-8 w-20 h-36 opacity-35 -rotate-12 pointer-events-auto animate-float-left leaf-interactive">
              <LeafDecor variant="sprout" />
            </div>

            <div className="text-center max-w-2xl mx-auto mb-12 scroll-reveal">
              <span className="text-xs font-bold uppercase tracking-wider text-[#D8503F]">
                {t("crisisBadge", "The Agricultural Crisis")}
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-[#121714] mt-1">
                {t("crisisHeading", "Why Millions of Farmers Suffer Crop Loss Every Season")}
              </h2>
              <p className="text-xs sm:text-sm text-[#5B665F] mt-2">
                {t("crisisSub", "Traditional seed supply chains leave farmers completely unprotected against counterfeits and delayed deliveries.")}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="p-7 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs hover-subtle-lift space-y-3 scroll-reveal-scale stagger-1">
                <div className="w-12 h-12 rounded-2xl bg-[#FDF1F0] border border-[#F7B8B2] flex items-center justify-center text-[#D8503F]">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-extrabold text-[#121714]">
                  {t("crisis1Title", "30%+ Spurious & Fake Seeds")}
                </h3>
                <p className="text-xs text-[#5B665F] leading-relaxed">
                  {t("crisis1Desc", "Unscrupulous traders pack grain leftovers into branded bags. By the time crops fail to germinate, the seller has disappeared with the money.")}
                </p>
              </div>

              <div className="p-7 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs hover-subtle-lift space-y-3 scroll-reveal-scale stagger-2">
                <div className="w-12 h-12 rounded-2xl bg-[#FEF9EE] border border-[#FADFA8] flex items-center justify-center text-[#E9A93B]">
                  <Coins className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-extrabold text-[#121714]">
                  {t("crisis2Title", "100% Advance Payment Scams")}
                </h3>
                <p className="text-xs text-[#5B665F] leading-relaxed">
                  {t("crisis2Desc", "Farmers are forced to pay before seeing the seed bags. When batches arrive damaged or with low germination, sellers refuse refunds.")}
                </p>
              </div>

              <div className="p-7 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs hover-subtle-lift space-y-3 scroll-reveal-scale stagger-3">
                <div className="w-12 h-12 rounded-2xl bg-[#EEF3E6] border border-[#D2ECC3] flex items-center justify-center text-[#6AB547]">
                  <FileCheck2 className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-extrabold text-[#121714]">
                  {t("crisis3Title", "Photocopied Lab Certificates")}
                </h3>
                <p className="text-xs text-[#5B665F] leading-relaxed">
                  {t("crisis3Desc", "Paper tags and test certificates are easily forged using basic printers. Farmers have no quick way to verify test numbers in real time.")}
                </p>
              </div>
            </div>
          </div>

          {/* ==================================================== */}
          {/* HOW IT WORKS: 4-STEP ILLUSTRATED FLOW (§11.5)         */}
          {/* ==================================================== */}
          <div id="how-it-works" className="tint-sand border-y border-[#E1E6DA] px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            {/* Subtle botanical spray accent on right margin */}
            <div className="hidden xl:block absolute right-3 top-8 w-24 h-40 opacity-40 rotate-12 pointer-events-auto animate-float-right leaf-interactive">
              <LeafDecor variant="spray" />
            </div>

            <div className="text-center max-w-2xl mx-auto mb-12 scroll-reveal">
              <span className="text-xs font-bold uppercase tracking-wider text-[#6AB547]">
                {t("processBadge", "Simplified 4-Step Process")}
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-[#121714] mt-1">
                {t("processHeading", "How SeedSure Guarantees Quality & Fair Payouts")}
              </h2>
              <p className="text-xs sm:text-sm text-[#5B665F] mt-2">
                {t("processSub", "Automated smart contracts replace blind trust with cryptographic certainty.")}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {[
                {
                  step: "01",
                  title: t("step1Title", "Certified Breeder Lists Lot"),
                  desc: t("step1Desc", "Government-accredited laboratories inspect germination %, purity, and vigor. The cryptographic document hash is locked on Ethereum."),
                  icon: FileCheck2
                },
                {
                  step: "02",
                  title: t("step2Title", "Payment Held Safely"),
                  desc: t("step2Desc", "Farmer orders seed quantity. Funds are locked non-custodially in the smart escrow contract. The breeder cannot withdraw prematurely."),
                  icon: Lock
                },
                {
                  step: "03",
                  title: t("step3Title", "Scan QR Bag Tag"),
                  desc: t("step3Desc", "When the seed bag arrives, the farmer scans the physical QR tag. SeedSure re-hashes the lab file with SHA-256 to prove authenticity."),
                  icon: QrCode
                },
                {
                  step: "04",
                  title: t("step4Title", "Confirm & Release"),
                  desc: t("step4Desc", "Farmer verifies healthy seedling sprouting and clicks 'Confirm Delivery'. The escrow transfers payment and boosts the breeder's score."),
                  icon: Sprout
                }
              ].map((item, index) => {
                const ItemIcon = item.icon;
                const staggerClasses = ["stagger-1", "stagger-2", "stagger-3", "stagger-4"][index];
                return (
                  <div
                    key={item.step}
                    className={`p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs relative hover-subtle-lift scroll-reveal-scale ${staggerClasses}`}
                  >
                    <span className="text-2xl font-black text-[#E1E6DA] font-mono">
                      {item.step}
                    </span>
                    <div className="w-10 h-10 rounded-xl bg-[#EEF3E6] text-[#6AB547] flex items-center justify-center my-3 shadow-2xs">
                      <ItemIcon className="w-5 h-5" />
                    </div>
                    <h4 className="text-base font-extrabold text-[#121714]">
                      {item.title}
                    </h4>
                    <p className="text-xs text-[#5B665F] mt-2 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* ==================================================== */}
          {/* TRUST SCORE EXPLAINER WITH LIVE CARD (§11.5)         */}
          {/* ==================================================== */}
          <div id="trust-score" className="px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-6 space-y-4 scroll-reveal">
                <span className="text-xs font-bold uppercase tracking-wider text-[#6AB547]">
                  {t("trustEngineBadge", "AI Multi-Factor Trust Engine")}
                </span>
                <h2 className="text-3xl sm:text-4xl font-black text-[#121714] leading-tight">
                  {t("trustEngineHeading", "Seller Reliability Calculated from Real Facts, Not Advertisements")}
                </h2>
                <p className="text-sm text-[#5B665F] leading-relaxed">
                  {t("trustEngineSub", "Unlike traditional e-commerce reviews which can be bought or faked with bots, SeedSure calculates seller scores mathematically across 5 verified vectors:")}
                </p>

                <div className="space-y-2.5 text-xs text-[#121714]">
                  <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#EEF3E6]">
                    <Check className="w-4 h-4 text-[#6AB547] shrink-0" />
                    <span>{t("trustFactor1", "Lab Certification Ratio (25%): Validated laboratory testing reports")}</span>
                  </div>
                  <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#EEF3E6]">
                    <Check className="w-4 h-4 text-[#6AB547] shrink-0" />
                    <span>{t("trustFactor2", "On-Time Logistics (25%): Proven delivery within promised dates")}</span>
                  </div>
                  <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#EEF3E6]">
                    <Check className="w-4 h-4 text-[#6AB547] shrink-0" />
                    <span>{t("trustFactor3", "Smart Escrow Gate (<40): Sellers below 40 are automatically blocked")}</span>
                  </div>
                </div>

                <div className="pt-2">
                  <Link to="/marketplace">
                    <PillButton variant="primary" size="md" withArrow>
                      {t("viewTopBreedersBtn", "View Top Rated Breeders")}
                    </PillButton>
                  </Link>
                </div>
              </div>

              <div className="lg:col-span-6 scroll-reveal-scale stagger-2">
                <TrustScoreCard
                  score={92}
                  sellerName="Punjab Agricultural Research Council (PARC)"
                  isVerified={true}
                  totalOrders={520}
                  metrics={{
                    labCertificationRatio: 0.98,
                    fulfillmentRate: 0.99,
                    completionRate: 0.97,
                    farmerRating: 4.9,
                    disputeLossRate: 0.01
                  }}
                />
              </div>
            </div>
          </div>

          {/* ==================================================== */}
          {/* ESCROW PROTECTION EXPLAINER WITH STEPPER (§11.5)     */}
          {/* ==================================================== */}
          <div className="tint-sage border-y border-[#E1E6DA] px-4 sm:px-10 lg:px-16 py-16 sm:py-20">
            <div className="max-w-3xl mx-auto text-center mb-10 scroll-reveal">
              <span className="text-xs font-bold uppercase tracking-wider text-[#6AB547]">
                {t("escrowBadge", "Non-Custodial Smart Escrow")}
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-[#121714] mt-1">
                {t("escrowHeading", "Zero Advance Risk for Seed Buyers")}
              </h2>
              <p className="text-xs sm:text-sm text-[#5B665F] mt-2">
                {t("escrowSub", "Click any milestone in the order timeline below to see how the smart contract protects your harvest payment at each step.")}
              </p>
            </div>

            <div className="scroll-reveal-scale stagger-1">
              <StatusStepper currentStep="escrowed" />
            </div>
          </div>

          {/* ==================================================== */}
          {/* SEED VERIFICATION / QR TAG SECTION (§11.5)           */}
          {/* ==================================================== */}
          <div className="px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            {/* Ambient Botanical Foliage */}
            <LeafDecor
              variant="fern"
              className="absolute -bottom-8 -right-8 w-44 h-44 opacity-15 pointer-events-none rotate-12 text-[#6AB547]"
            />

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center relative z-10">
              <div className="lg:col-span-6 scroll-reveal-scale">
                <div className="p-8 rounded-[24px] bg-white border border-[#E1E6DA] shadow-xs space-y-4 hover:shadow-lg transition-shadow">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#5B665F] uppercase">
                      {t("qrSecBadge", "Physical Bag Security Tag")}
                    </span>
                    <VerifiedBadge isValid={true} showDetails={true} />
                  </div>

                  <div className="p-4 rounded-2xl bg-[#F7F8F3] border border-[#E1E6DA] flex items-center gap-4 hover:border-[#6AB547]/50 transition-colors">
                    <div className="w-20 h-20 bg-white p-2 rounded-xl border border-[#E1E6DA] flex items-center justify-center shrink-0 shadow-inner">
                      <QrCode className="w-16 h-16 text-[#121714]" />
                    </div>
                    <div className="text-xs space-y-1">
                      <p className="font-extrabold text-[#121714]">
                        Wheat HD-2967 (Foundation Seed)
                      </p>
                      <p className="text-[#5B665F]">Lot #PB-2026-0819</p>
                      <p className="font-mono text-[10px] text-[#6AB547]">
                        SHA-256: 0x9f4a...d7b2 (Verified)
                      </p>
                    </div>
                  </div>

                  <p className="text-xs text-[#5B665F] leading-relaxed">
                    {t("qrScanSub", "Test the verification tool with your device camera or upload a test certificate to witness real-time cryptographic hash confirmation.")}
                  </p>

                  <div className="flex flex-wrap items-center gap-3">
                    <PillButton
                      variant="dark"
                      size="sm"
                      withArrow
                      onClick={() => setExecutionModalOpen(true)}
                    >
                      {t("launchTamperScannerBtn", "Launch Real-Time Tamper Scanner")}
                    </PillButton>
                    <Link
                      to="/verify/seed/1"
                      className="text-xs font-semibold text-[#5B665F] hover:text-[#121714] underline underline-offset-2 transition-colors"
                    >
                      {t("openPublicPortalLink", "Open Public Portal")}
                    </Link>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-6 space-y-4 scroll-reveal stagger-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#6AB547]">
                  {t("qrSecBadge", "Instant Cryptographic Check")}
                </span>
                <h2 className="text-3xl sm:text-4xl font-black text-[#121714] leading-tight">
                  {t("qrScanHeading", "One Scan with Any Smartphone Detects Counterfeits Instantly")}
                </h2>
                <p className="text-sm text-[#5B665F] leading-relaxed">
                  {t("qrScanSub", "Seed bags labeled with SeedSure QR codes cannot be forged. Even if a counterfeiter changes a single number (e.g. changing germination rate from 70% to 95%), the computed SHA-256 fingerprint changes entirely and fails the blockchain verification.")}
                </p>

                <div className="p-4 rounded-2xl bg-[#EEF3E6] border border-[#D2ECC3] text-xs text-[#121714] space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#2E9E57]" />
                    <span>{t("noSpecialAppTitle", "No Special Scanner App Needed")}</span>
                  </p>
                  <p className="text-[#5B665F]">
                    {t("noSpecialAppDesc", "Works with standard iPhone or Android camera apps, opening the public verification portal directly.")}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* ==================================================== */}
          {/* FOR FARMERS / FOR SELLERS TABS (§11.5)               */}
          {/* ==================================================== */}
          <div className="tint-sand border-y border-[#E1E6DA] px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            {/* Ambient Leaf Accents */}
            <LeafDecor
              variant="sprout"
              className="absolute -top-6 -left-6 w-32 h-32 opacity-15 pointer-events-none -rotate-12"
            />
            <LeafDecor
              variant="spray"
              className="absolute -bottom-8 -right-8 w-36 h-36 opacity-15 pointer-events-none rotate-45"
            />

            <div className="text-center max-w-xl mx-auto mb-10 scroll-reveal relative z-10">
              <span className="text-xs font-bold uppercase tracking-wider text-[#5B665F]">
                {t("tailoredExpBadge", "Tailored Experiences")}
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-[#121714] mt-1">
                {t("tailoredHeading", "Built for Both Seed Buyers & Honest Producers")}
              </h2>
              
              <div className="inline-flex p-1.5 rounded-full bg-white border border-[#E1E6DA] mt-6 shadow-xs scroll-reveal stagger-1">
                <button
                  onClick={() => setActiveGuideTab("farmer")}
                  className={`px-5 py-2 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    activeGuideTab === "farmer"
                      ? "bg-[#6AB547] text-white shadow-xs"
                      : "text-[#5B665F] hover:text-[#121714]"
                  }`}
                >
                  {t("forFarmersTab", "For Farmers (Seed Buyers)")}
                </button>
                <button
                  onClick={() => setActiveGuideTab("seller")}
                  className={`px-5 py-2 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    activeGuideTab === "seller"
                      ? "bg-[#121714] text-white shadow-xs"
                      : "text-[#5B665F] hover:text-[#121714]"
                  }`}
                >
                  {t("forBreedersTab", "For Breeders & Sellers (Producers)")}
                </button>
              </div>
            </div>

            {activeGuideTab === "farmer" ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto relative z-10">
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-1 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#6AB547] uppercase">Step 1</div>
                  <h4 className="font-extrabold text-[#121714]">{t("fStep1Title", "Browse Certified Seed Varieties")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("fStep1Desc", "Inspect laboratory germination %, genetic purity, and seller reliability score before purchasing.")}</p>
                </div>
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-2 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#6AB547] uppercase">Step 2</div>
                  <h4 className="font-extrabold text-[#121714]">{t("fStep2Title", "Safe Escrow Protection")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("fStep2Desc", "Payment is safely locked in smart contract until you receive the seed bags and test seedling viability.")}</p>
                </div>
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-3 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#6AB547] uppercase">Step 3</div>
                  <h4 className="font-extrabold text-[#121714]">{t("fStep4Title", "Raise Dispute if Defective")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("fStep4Desc", "Click 'Raise Dispute' anytime if germination fails to freeze funds for an arbitration refund.")}</p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto relative z-10">
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-1 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#121714] uppercase">Step 1</div>
                  <h4 className="font-extrabold text-[#121714]">{t("bStep1Title", "Institutional Accreditation")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("bStep1Desc", "Submit research credentials and obtain Certification Authority verification on-chain.")}</p>
                </div>
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-2 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#121714] uppercase">Step 2</div>
                  <h4 className="font-extrabold text-[#121714]">{t("bStep2Title", "Upload Lab Test Certificates")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("bStep2Desc", "Smart contracts generate cryptographic QR tags to label your physical seed packages.")}</p>
                </div>
                <div className="p-6 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs space-y-2 scroll-reveal stagger-3 hover:shadow-md hover:-translate-y-1 transition-all">
                  <div className="text-xs font-bold text-[#121714] uppercase">Step 3</div>
                  <h4 className="font-extrabold text-[#121714]">{t("bStep5Title", "Instant Payout & Score Boost")}</h4>
                  <p className="text-xs text-[#5B665F]">{t("bStep5Desc", "When delivery is confirmed, smart escrow unlocks payment automatically and boosts your trust score.")}</p>
                </div>
              </div>
            )}

            <div className="text-center mt-8 scroll-reveal stagger-2 relative z-10">
              <PillButton
                variant={activeGuideTab === "farmer" ? "primary" : "dark"}
                size="md"
                withArrow
                onClick={() =>
                  handlePortalQuickAccess(
                    activeGuideTab === "farmer" ? "farmer" : "seller",
                    activeGuideTab === "farmer" ? "/farmer" : "/seller"
                  )
                }
              >
                {activeGuideTab === "farmer" ? t("launchFarmerPortalBtn", "Launch Farmer Portal") : t("launchBreederHubBtn", "Launch Breeder Hub")}
              </PillButton>
            </div>
          </div>

          {/* ==================================================== */}
          {/* FAQ ACCORDION (§11.5)                                */}
          {/* ==================================================== */}
          <div id="faq" className="px-4 sm:px-10 lg:px-16 py-16 sm:py-20 relative overflow-hidden">
            <LeafDecor
              variant="fern"
              className="absolute top-1/3 -left-10 w-44 h-44 opacity-15 pointer-events-none -rotate-45"
            />

            <div className="text-center max-w-2xl mx-auto mb-12 scroll-reveal relative z-10">
              <span className="text-xs font-bold uppercase tracking-wider text-[#5B665F]">
                {t("faqBadge", "Clear Answers")}
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-[#121714] mt-1">
                {t("faqHeading", "Frequently Asked Questions")}
              </h2>
            </div>

            <div className="max-w-3xl mx-auto space-y-3 relative z-10">
              {faqs.map((faq, index) => {
                const isOpen = openFaq === index;
                return (
                  <div
                    key={index}
                    className={`p-5 rounded-[20px] bg-white border border-[#E1E6DA] shadow-xs transition-all scroll-reveal stagger-${(index % 4) + 1} hover:border-[#6AB547]/50`}
                  >
                    <button
                      onClick={() => toggleFaq(index)}
                      className="w-full text-left flex items-center justify-between gap-4 cursor-pointer"
                    >
                      <span className="text-sm font-extrabold text-[#121714]">
                        {faq.q}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-[#5B665F] shrink-0 transition-transform ${
                          isOpen ? "rotate-180 text-[#6AB547]" : ""
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <p className="mt-3 pt-3 border-t border-[#F1EFE6] text-xs text-[#5B665F] leading-relaxed">
                        {faq.a}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ==================================================== */}
          {/* CTA BAND IN DEEP GREEN (§11.5)                      */}
          {/* ==================================================== */}
          <div className="bg-[#163A24] text-white px-6 sm:px-12 py-16 sm:py-20 text-center relative overflow-hidden">
            {/* Ambient Foliage Glows */}
            <div className="absolute top-0 right-0 w-96 h-96 bg-[#6AB547]/10 blur-[100px] rounded-full pointer-events-none" />
            <div className="absolute bottom-0 left-0 w-96 h-96 bg-[#2E9E57]/10 blur-[100px] rounded-full pointer-events-none" />

            <LeafDecor
              variant="monstera"
              className="absolute -top-12 -right-12 w-52 h-52 opacity-20 pointer-events-none text-emerald-400 rotate-12"
            />
            <LeafDecor
              variant="spray"
              className="absolute -bottom-10 -left-10 w-44 h-44 opacity-20 pointer-events-none text-lime-400 -rotate-45"
            />

            <div className="max-w-3xl mx-auto relative z-10 space-y-5 scroll-reveal-scale">
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-white/10 text-[#6AB547] text-xs font-bold border border-white/10 backdrop-blur-xs">
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t("ctaNetworkBadge", "Join the Honest Agricultural Network")}</span>
              </div>
              <h2 className="text-3xl sm:text-5xl font-black tracking-tight text-white">
                {t("ctaMainHeading", "Start Purchasing Certified Seeds with Zero Upfront Risk Today")}
              </h2>
              <p className="text-xs sm:text-sm text-[#A2B1A8] max-w-xl mx-auto leading-relaxed">
                {t("ctaMainSub", "Connect with accredited breeders across India and protect every rupee of your hard-earned harvest investment.")}
              </p>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
                <Link to="/marketplace">
                  <PillButton variant="primary" size="lg" withArrow>
                    {t("exploreMarketplaceBtn", "Explore Seed Marketplace")}
                  </PillButton>
                </Link>
                <Link to="/login">
                  <PillButton variant="secondary" size="lg">
                    {t("loginKisanIdBtn", "Login with Kisan ID")}
                  </PillButton>
                </Link>
              </div>
            </div>
          </div>

        </div>
      </div>

      {/* ======================================================== */}
      {/* 3. DEEP GREEN FOOTER (§11.5)                            */}
      {/* ======================================================== */}
      <footer className="bg-[#163A24] text-white pt-12 pb-8 px-4 sm:px-6 lg:px-8 mt-12 border-t border-[#2A4D35]">
        <div className="max-w-7xl mx-auto space-y-8">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6 pb-8 border-b border-[#2A4D35]">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-[#6AB547] text-white flex items-center justify-center font-bold">
                <Sprout className="w-6 h-6" />
              </div>
              <div>
                <span className="font-extrabold text-xl tracking-tight text-white">
                  Seed<span className="text-[#6AB547]">Sure</span>
                </span>
                <p className="text-[11px] text-[#A2B1A8]">
                  Smart Seed Quality & Seller Trust Platform in AgriTech
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/5 border border-white/10 text-xs text-[#E1E6DA]">
              <Award className="w-4 h-4 text-[#6AB547]" />
              <span>Target IEEE Research Prototype • Ethereum Sepolia Testnet</span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#A2B1A8]">
            <p>
              Built for Farmer Protection & Seed Viability • Solidity + Ethers v6 + ML Multi-Factor Trust
            </p>
            <div className="flex items-center gap-5">
              <Link to="/marketplace" className="hover:text-white transition-colors">Marketplace</Link>
              <Link to="/farmer" className="hover:text-white transition-colors">Farmer Portal</Link>
              <Link to="/seller" className="hover:text-white transition-colors">Breeder Hub</Link>
              <Link to="/admin" className="hover:text-white transition-colors">CA Console</Link>
            </div>
          </div>
        </div>
      </footer>

      {/* Execution Protocol & Sprout Button Modal (§11.5) */}
      <ExecutionStepsModal
        isOpen={executionModalOpen}
        onClose={() => setExecutionModalOpen(false)}
        title="Live Tamper Scanner & Cryptographic Verification"
        batchNumber="Wheat HD-2967 // PB-2026-0819"
      />
    </div>
  );
};
