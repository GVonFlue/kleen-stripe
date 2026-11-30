import Header from "@/components/Header";
import Footer from "@/components/Footer";
import PromoBanner from "@/components/PromoBanner";
import { content } from "@/lib/content";

/**
 * Every visitor-facing route. Split out of the root layout so the client portal
 * (app/portal) gets a plain page instead of the site's header, CTA and footer.
 * The markup is the same as it was in app/layout.tsx; only where it lives moved.
 */
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-[var(--ink)] focus:px-4 focus:py-2 focus:text-[var(--surface)]"
      >
        {content.ui.skip_link}
      </a>
      <PromoBanner />
      <Header />
      <main id="main" className="flex-1">
        {children}
      </main>
      <Footer />
    </>
  );
}
