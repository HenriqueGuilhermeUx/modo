import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Root from "./Root";
import PwaChrome from "./PwaChrome";
import { capturePrerendered } from "./prerender-snapshot";
import { installFriendlyFetch } from "./friendly-fetch";
import { initMetaPixel } from "./meta-pixel";
import "./styles.css";
import "./pwa-mobile.css";
import "./creative-engine.css";
import "./pricing.css";
import "./portal.css";
import "./workspace.css";
import "./portal-action.css";
import "./billing.css";
import "./billing-lifecycle.css";
import "./creative-director.css";
import "./landing-enhancements.css";
import "./director.css";
import "./director-prefill.css";
import "./linkedin.css";
import "./integrations.css";
import "./signal.css";
import "./admin.css";
import "./onboarding.css";
import "./smart-onboarding.css";
import "./marketing-clarity.css";
import "./quick-start.css";
import "./reference-start.css";
import "./studio.css";
import "./video.css";
import "./week.css";
import "./consumer-enhancements.css";
import "./diagnostic-impact.css";
import "./diagnostic-impact-bridge.css";
import "./fishing-landing.css";
import "./agency.css";
import "./agency-workspace.css";
import "./agency-workspace-additions.css";
import "./agency-approval.css";
import "./partner.css";
import "./marketplace.css";
import "./smartbots.css";
import "./campaign.css";
import "./activation.css";
import "./strategy-network.css";
import "./visual-composer.css";
import "./human-operations-admin.css";
import "./curation-discreet.css";
import "./product-path-guide.css";
import "./publisher-v2.css";
import "./prospector.css";
import "./demand.css";
import "./demand-public.css";
import "./legal.css";
const rootElement = document.getElementById("root")!;
capturePrerendered(rootElement);
initMetaPixel();

installFriendlyFetch(import.meta.env.VITE_API_URL || "http://localhost:4000");
createRoot(rootElement).render(
  <StrictMode>
    <Root />
    <PwaChrome />
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.warn("[MODO PWA] service worker não registrado:", error);
    });
  });
}
