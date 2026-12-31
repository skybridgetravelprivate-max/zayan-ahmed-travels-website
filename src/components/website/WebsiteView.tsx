import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { WebsiteContent, WebsiteSection } from "@/lib/website-content";
import { websiteImageUrl } from "@/lib/website-content";
import { TravelIllustration } from "@/components/home/TravelIllustration";
import { SearchCard } from "@/components/home/SearchCard";
import { TravelIcon } from "@/components/ui/TravelIcon";
import type { WebsiteSettings } from "@/lib/website-content";
export function WebsiteSections({
  sections,
  packageContent,
  testimonialContent,
  privatePreview = false,
}: {
  sections: WebsiteSection[];
  packageContent?: ReactNode;
  testimonialContent?: ReactNode;
  privatePreview?: boolean;
}) {
  return (
    <>
      {sections
        .filter((s) => s.visible)
        .map((s) => s.promotion ? (
          <PromotionalBanner key={s.id} section={s} privatePreview={privatePreview} />
        ) : (
          <section
            id={s.id}
            key={s.id}
            className={`website-section travel-section-${s.id} ${s.layout === "banner" ? "website-banner" : ""}`}
          >
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold tracking-tight text-zayan-blue sm:text-3xl">
                  {s.title}
                </h2>
                <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">
                  {s.description}
                </p>
              </div>
              {s.id === "packages" && (
                <Link
                  prefetch={false}
                  href="/umrah"
                  className="text-sm font-bold text-zayan-blue underline underline-offset-4"
                >
                  View all packages →
                </Link>
              )}
            </div>
            {s.id === "packages" && packageContent}
            {s.layout === "testimonials" && testimonialContent}
            {s.layout === "gallery" ? (
              <div className="website-card-grid" role="group" aria-label={`${s.title} images`}>
                {s.cards.map((c,i)=><figure key={`${s.id}-${i}`} className="website-card min-w-0">
                  {c.image && <a href={websiteImageUrl(c.image,privatePreview)} target="_blank" rel="noopener" aria-label={`Open image: ${c.imageAlt}`} className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-zayan-blue"><Image unoptimized src={websiteImageUrl(c.image,privatePreview)} alt={c.imageAlt} width={640} height={400} loading="lazy" className="aspect-[8/5] h-auto w-full bg-sky-50 object-contain" /></a>}
                  <figcaption className="space-y-2 break-words p-5"><h3 className="text-lg font-bold text-zayan-blue">{c.title}</h3>{c.text&&<p className="whitespace-pre-wrap text-sm leading-7 text-muted">{c.text}</p>}{c.href&&<Link prefetch={false} href={c.href} className="inline-flex min-h-11 items-center text-sm font-bold text-zayan-blue underline underline-offset-4">{c.label} →</Link>}</figcaption>
                </figure>)}
              </div>
            ) : s.layout === "faq" ? (
              <div className="space-y-3">
                {s.cards.map((c, i) => <details key={`${s.id}-${i}`} className="rounded-xl border border-line bg-white p-5">
                  <summary className="min-h-11 cursor-pointer break-words text-lg font-bold text-zayan-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-zayan-blue">{c.title}</summary>
                  <div className="mt-3 space-y-3">
                    {c.image && <Image unoptimized src={websiteImageUrl(c.image, privatePreview)} alt={c.imageAlt} width={640} height={400} loading="lazy" className="h-auto w-full max-w-xl rounded-lg" />}
                    <p className="whitespace-pre-wrap break-words text-sm leading-7 text-muted">{c.text}</p>
                    {c.href && <Link prefetch={false} href={c.href} className="inline-flex min-h-11 items-center text-sm font-bold text-zayan-blue underline underline-offset-4">{c.label} →</Link>}
                  </div>
                </details>)}
              </div>
            ) : s.cards.length ? (
              <div
                className={`website-card-grid ${s.id === "services" ? "website-services" : s.id === "destinations" ? "website-destinations" : ""}`}
              >
                {s.cards.map((c, i) => (
                  <article className="website-card" key={`${s.id}-${i}`}>
                    {c.image ? (
                      <div className="aspect-[16/10] overflow-hidden bg-sky-50">
                        <Image
                          unoptimized
                          src={websiteImageUrl(c.image, privatePreview)}
                          alt={c.imageAlt}
                          width={640}
                          height={400}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : s.id === "offers" ? (
                      <div className="travel-card-art">
                        <TravelIcon name="flight" />
                      </div>
                    ) : s.id === "services" ? (
                      <div
                        className="mx-5 mt-5 flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-xl font-bold text-zayan-blue"
                        aria-hidden="true"
                      >
                        <TravelIcon
                          name={
                            c.href === "/umrah"
                              ? "umrah"
                              : c.href === "/visa"
                                ? "visa"
                                : c.href === "/tours"
                                  ? "tour"
                                  : "flight"
                          }
                        />
                      </div>
                    ) : null}
                    <div className="p-5">
                      <h3 className="text-lg font-bold text-zayan-blue">
                        {c.title}
                      </h3>
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted">
                        {c.text}
                      </p>
                      {c.href && (
                        <Link
                          prefetch={false}
                          className="mt-4 inline-flex min-h-11 items-center text-sm font-bold text-zayan-blue underline decoration-zayan-orange decoration-2 underline-offset-4"
                          href={c.href}
                        >
                          {c.label} →
                        </Link>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            ) : s.layout === "testimonials" && !testimonialContent ? (
              <p className="rounded-xl border border-line bg-white p-5 text-sm text-muted">
                Traveller stories will appear here when shared with permission.
                In the meantime, talk to our Abbottabad desk about your journey.
              </p>
            ) : null}
          </section>
        ))}
    </>
  );
}
function PromotionalBanner({ section: s, privatePreview }: { section: WebsiteSection; privatePreview: boolean }) {
  const p = s.promotion!;
  const c = s.cards[0];
  const colours = {
    navy: { backgroundColor: "#0B3D6E", color: "#FFFFFF" },
    orange: { backgroundColor: "#E86A17", color: "#152536" },
    white: { backgroundColor: "#FFFFFF", color: "#0B3D6E" },
    sky: { backgroundColor: "#EAF4FC", color: "#0B3D6E" },
  } as const;
  const padding = { compact: "1.25rem", comfortable: "2rem", generous: "3rem" };
  return (
    <section id={s.id} aria-label={s.title} className="my-8 overflow-hidden rounded-2xl border border-line"
      style={{ ...colours[p.background], padding: padding[p.spacing], textAlign: p.alignment }}>
      {p.badge && <p className="mb-3 text-sm font-bold uppercase tracking-wide">{p.badge}</p>}
      <h2 className="break-words text-2xl font-bold sm:text-3xl">{s.title}</h2>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7">{s.description}</p>
      <div className={`mt-6 grid min-w-0 items-center gap-6 ${c.image ? "md:grid-cols-2" : ""}`}>
        {c.image && <Image unoptimized src={websiteImageUrl(c.image, privatePreview)} alt={c.imageAlt} width={900} height={600}
          className="aspect-[3/2] h-auto w-full rounded-xl object-cover" loading="lazy" />}
        <div className="min-w-0">
          <h3 className="break-words text-xl font-bold">{c.title}</h3>
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7">{c.text}</p>
          {p.price && <p className="mt-5 break-words text-2xl font-bold">{p.currency} {p.price}</p>}
          {p.priceNote && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{p.priceNote}</p>}
          <Link prefetch={false} href={c.href}
            className="mt-5 inline-flex min-h-11 max-w-full items-center justify-center rounded-lg border-2 border-current bg-white px-5 py-3 text-sm font-bold text-[#0B3D6E] underline underline-offset-4">
            {c.label} →
          </Link>
        </div>
      </div>
    </section>
  );
}
export function WebsiteHero({
  content: c,
  home = false,
  settings,
  privatePreview = false,
}: {
  content: WebsiteContent;
  home?: boolean;
  settings?: WebsiteSettings;
  privatePreview?: boolean;
}) {
  return (
    <section className={`website-hero ${home ? "website-hero-home" : ""}`}>
      <div className="travel-container travel-hero-grid">
        <div>
          <p className="travel-eyebrow">{c.eyebrow}</p>
          <h1 className="travel-hero-title">
            {home && c.title === "Umrah made easier with us" ? (
              <>
                Umrah made
                <br />
                <span className="text-[#c95000]">easier with us</span>
              </>
            ) : (
              c.title
            )}
          </h1>
          <p className="travel-hero-description">{c.summary}</p>
          {c.actionHref && !home && (
            <Link
              prefetch={false}
              className="website-cta mt-7"
              href={c.actionHref}
            >
              {c.actionLabel} →
            </Link>
          )}
          <p className="travel-hero-note">
            Personalised planning · Written quotations · Abbottabad travel desk
          </p>
        </div>
        {home && c.searchEnabled !== false ? (
          <SearchCard
            title={c.searchTitle}
            initialService={
              c.actionHref.startsWith("/umrah") ? "Umrah" : "Flights"
            }
            whatsapp={settings?.whatsapp}
          />
        ) : c.image ? (
          <div className="overflow-hidden rounded-[2rem] shadow-xl">
            <Image
              unoptimized
              src={websiteImageUrl(c.image, privatePreview)}
              alt={c.imageAlt}
              width={900}
              height={600}
              fetchPriority={home ? "high" : "auto"}
              className="aspect-[3/2] h-auto w-full object-cover"
            />
          </div>
        ) : (
          <div className="mx-auto w-full max-w-xl">
            <TravelIllustration />
          </div>
        )}
      </div>
    </section>
  );
}
export function WebsiteView({
  content,
  home = false,
  packageContent,
  testimonialContent,
  settings,
  privatePreview = false,
}: {
  content: WebsiteContent;
  home?: boolean;
  packageContent?: ReactNode;
  testimonialContent?: ReactNode;
  settings?: WebsiteSettings;
  privatePreview?: boolean;
}) {
  return (
    <>
      <WebsiteHero content={content} home={home} settings={settings} privatePreview={privatePreview} />
      {home && (
        <div className="travel-container">
          <ul className="travel-proof-strip">
            {(
              [
                ["pin", "Abbottabad", "Visit our travel desk"],
                ["quote", "Written quotes", "Review before you decide"],
                ["umrah", "Tailored planning", "Your dates and preferences"],
                ["phone", "Personal support", "Phone, WhatsApp and email"],
              ] as const
            ).map(([icon, label, text]) => (
              <li key={label}>
                <TravelIcon name={icon} />
                <div>
                  <strong>{label}</strong>
                  <span>{text}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {content.body && (
        <div className="website-body mx-auto max-w-4xl whitespace-pre-wrap px-5 py-10 text-base leading-8">
          {content.body}
        </div>
      )}
      <div className="travel-container">
        <WebsiteSections
          sections={content.sections}
          packageContent={packageContent}
          testimonialContent={testimonialContent}
          privatePreview={privatePreview}
        />
      </div>
    </>
  );
}
