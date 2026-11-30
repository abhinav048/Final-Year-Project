import { Sprout } from "lucide-react";

export function LoadingScreen() {
  return (
    <section className="route-loader" role="status">
      <span className="route-loader__mark" aria-hidden="true"><Sprout size={26} /></span>
      <span>Loading SeedSure…</span>
      <span className="route-loader__track" aria-hidden="true" />
    </section>
  );
}
