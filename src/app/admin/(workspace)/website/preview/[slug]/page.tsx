import {WebsitePreviewFrame} from "@/components/admin/WebsitePreviewFrame";
import {WebsiteThemePreview} from "@/components/admin/WebsiteThemePreview";
import { notFound } from "next/navigation";
import { staffRequest } from "@/server/staff-api";
import { parseContent } from "@/lib/website-content";
import { WebsiteView } from "@/components/website/WebsiteView";
export const metadata = {
  title: "Private website preview",
  robots: { index: false, follow: false },
};
export default async function Preview({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (!/^[a-z][a-z0-9-]{0,79}$/.test(slug)) notFound();
  const r = await staffRequest(`/api/v1/website/pages/${slug}`);
  if (!r?.ok) notFound();
  const row = await r.json();
  const content = parseContent(row.draft);
  return (
    <>
      <p className="mb-5 rounded-xl border border-line bg-white p-4 text-sm font-bold">
        Private saved draft preview · {slug} · version {row.version} · not
        published
      </p>
      {content.documentLayout ? <><a href={"/api/v1/documents/layout-preview"+(content.documentLayout.quotation?"?template=quotation":"")} target="_blank" rel="noopener">Open saved draft PDF sample - not valid for travel or payment</a>{content.documentLayout.quotation&&<a href="/api/v1/documents/layout-preview?template=quotation&mode=EXCLUDED" target="_blank" rel="noopener">Open price-excluded draft PDF sample</a>}</> : content.settings ? (
        <>
          <p>Saved settings preview · sample homepage and CRM accents · not published</p>
          <WebsitePreviewFrame><WebsiteThemePreview settings={content.settings}/></WebsitePreviewFrame>
        </>
      ) : (
          <WebsiteView content={content} home={slug === "home"} privatePreview />
      )}
    </>
  );
}
