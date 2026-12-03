import Script from "next/script";
import { EditorialInteractions } from "@/components/editorial-interactions";
import { HomeViews } from "@/components/home-views";
import { PageViews } from "@/components/page-views";
import { pageBody, pageScript, type PageId } from "@/lib/pages";

type LegacyPageProps = { pageId: PageId };

export function LegacyPage({ pageId }: LegacyPageProps) {
  const script = pageScript(pageId);

  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: pageBody(pageId) }} />
      {pageId === "index" ? <HomeViews /> : null}
      {pageId === "cfp" || pageId === "privacy" || pageId === "terms" || pageId === "registration" || pageId === "mypage" || pageId === "submission" ? <PageViews /> : null}
      {pageId === "index" || pageId === "cfp" ? <EditorialInteractions /> : null}
      {pageId === "program" ? <EditorialInteractions redirectToCurrentEdition={false} /> : null}
      <Script src="/legacy/role-nav.js" type="module" strategy="afterInteractive" />
      {script ? <Script src={`/legacy/${script}`} type="module" strategy="afterInteractive" /> : null}
    </>
  );
}
