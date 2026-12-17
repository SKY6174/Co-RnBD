import Script from "next/script";
import { CheckinCamera } from "@/components/checkin-camera";
import { EditorialInteractions } from "@/components/editorial-interactions";
import { HomeViews } from "@/components/home-views";
import { PageViews } from "@/components/page-views";
import { pageBody, pageScript, type PageId } from "@/lib/pages";

type LegacyPageProps = { pageId: PageId };

// Pages whose data-page-view sections become one-at-a-time views on narrow screens.
const VIEW_PAGES: ReadonlySet<PageId> = new Set<PageId>([
  "cfp", "privacy", "terms", "registration", "mypage", "submission",
  "operations", "monitor", "document-admin", "staff",
]);

export function LegacyPage({ pageId }: LegacyPageProps) {
  const script = pageScript(pageId);
  const api = process.env.SUPABASE_URL;
  const preconnect = pageId === "registration" && api && URL.canParse(api)
    && new URL(api).protocol === "https:" ? new URL(api).origin : null;

  return (
    <>
      {preconnect && <link rel="preconnect" href={preconnect} crossOrigin="anonymous" />}
      {pageId === "registration" && <link rel="modulepreload" href="/legacy/member-documents.js" />}
      {script && (
        <>
          <link rel="modulepreload" href="/vendor/supabase-2.57.0.js" />
          <link rel="modulepreload" href="/legacy/conference-client.js" />
          <link rel="modulepreload" href={`/legacy/${script}`} />
        </>
      )}
      <div dangerouslySetInnerHTML={{ __html: pageBody(pageId) }} />
      {pageId === "index" ? <HomeViews /> : null}
      {pageId === "checkin-scan" ? <CheckinCamera /> : null}
      {VIEW_PAGES.has(pageId) ? <PageViews /> : null}
      {pageId === "index" || pageId === "cfp" ? <EditorialInteractions /> : null}
      {pageId === "program" ? <EditorialInteractions redirectToCurrentEdition={false} /> : null}
      <Script src="/legacy/role-nav.js" type="module" strategy="afterInteractive" />
      {script ? <Script src={`/legacy/${script}`} type="module" strategy="afterInteractive" /> : null}
    </>
  );
}
