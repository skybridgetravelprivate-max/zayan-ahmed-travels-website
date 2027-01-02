import {authorizeInternalFile} from "../management/internal-field-files";
import {moveInquiryQuestion} from "../../../../packages/config/inquiry-forms.cjs";
import {moveInternalFormStep} from "../../../../packages/config/internal-forms.cjs";
import {StudioBuildersService} from "../management/studio-builders";
import {StudioAutomationService} from "../management/studio-automation";
import {runStudioQuery} from "../reports/studio-query";
import {ReportsController} from "../reports/misc.controller";
import {ReportsService} from "../reports/reports.service";
import {AccountingService} from "../finance/accounting.service";
import {defaultStudioBuilders,moveReportView,workflowExecutionShape} from "../../../../packages/config/studio-builders.cjs";
import {InternalFieldsService} from "../management/internal-fields";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { WebsiteCmsService } from "./website-cms.service";
import {
  PublicWebsiteController,
  WebsiteMediaController,
} from "./website-media.controller";
import { AuditService } from "../common/audit.service";
import { StorageService } from "../common/storage.service";
import {PassThrough} from "node:stream";
import {finished} from "node:stream/promises";
import {DocumentPdfService} from "../documents/document-pdf.service";
import { DocumentsController,PdfController } from "../documents/documents.controller";
import {
  parseContent,
  WebsiteContent,
} from "../../../../packages/config/website-content.cjs";
import type { AuthUser } from "../auth/auth.types";

const draft = (title: string): WebsiteContent => ({
  schemaVersion: 1,
  category: "page",
  title,
  summary: "Synthetic website content",
  body: "No real customer data.",
  eyebrow: "Synthetic",
  image: "",
  imageAlt: "",
  actionLabel: "",
  actionHref: "",
  sections: [],
});
test(
  "PG17 CMS publishing, isolation, concurrency, rollback and real media persistence",
  { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL },
  async (t) => {
    const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.port, "55463");
    assert.equal(url.pathname, "/zat_synthetic_fullstack_20261028");
    const db = new PrismaClient({ datasourceUrl: url.href });
    const keys = [
      "NODE_ENV",
      "DOCUMENT_UPLOADS_ENABLED",
      "STORAGE_DRIVER",
      "LOCAL_STORAGE_PATH",
    ];
    const previous = new Map(keys.map((k) => [k, process.env[k]]));
    try {
      const [server] = await db.$queryRaw<
        { version: number }[]
      >`SELECT current_setting('server_version_num')::int AS version`;
      assert.ok(server.version >= 170000 && server.version < 180000);
      const staff = await db.user.create({
        data: {
          username: randomUUID(),
          email: `${randomUUID()}@example.test`,
          fullName: "Synthetic CMS editor",
          passwordHash: "invalid",
        },
      });
      const actor = {
        id: staff.id,
        isSuperAdmin: true,
        permissions: [],
        branchIds: [],
        defaultBranchId: null,
      } as unknown as AuthUser;
      const editor = {
        ...actor,
        isSuperAdmin: false,
        permissions: ["cms.view", "cms.edit"],
      };
      const stranger = { ...editor, permissions: [] };
      const audit = new AuditService(db as never),
        cms = new WebsiteCmsService(db as never, audit);
      const slug = `synthetic-${randomUUID()}`;
      let row = await cms.save(actor, slug, {
        version: 0,
        content: draft("First publication"),
      });
      await t.test(
        "draft read requires staff permission; public lookup and index exclude drafts",
        async () => {
          await assert.rejects(cms.read(stranger, slug), { status: 403 });
          await assert.rejects(cms.publicPage(slug), { status: 404 });
          assert.ok(!(await cms.publicPages()).some((p) => p.slug === slug));
          await assert.rejects(
            cms.transition(editor, slug, "publish", { version: row.version }),
            { status: 403 },
          );
          await assert.rejects(
            cms.transition(actor, slug, "publish", { version: row.version }),
            { status: 409 },
          );
        },
      );
      row = await cms.transition(editor, slug, "review", {
        version: row.version,
      });
      row = await cms.transition(actor, slug, "publish", {
        version: row.version,
      });
      const firstPublished = row.version;
      await t.test(
        "editing a published page retains its last public snapshot; edit invalidates review",
        async () => {
          row = await cms.save(editor, slug, {
            version: row.version,
            content: draft("Private changed title"),
          });
          assert.equal(
            (await cms.publicPage(slug)).content.title,
            "First publication",
          );
          assert.equal(row.title, "First publication");
          await assert.rejects(
            cms.transition(actor, slug, "publish", { version: row.version }),
            { status: 409 },
          );
        },
      );
      await t.test(
        "concurrent stale saves admit exactly one writer, with one audited revision",
        async () => {
          const before = row.version;
          const results = await Promise.allSettled([
            cms.save(editor, slug, {
              version: before,
              content: draft("Concurrent A"),
            }),
            cms.save(editor, slug, {
              version: before,
              content: draft("Concurrent B"),
            }),
          ]);
          assert.equal(
            results.filter((r) => r.status === "fulfilled").length,
            1,
          );
          assert.equal(
            results.filter(
              (r) =>
                r.status === "rejected" &&
                (r.reason as { status: number }).status === 409,
            ).length,
            1,
          );
          row = await db.cmsPage.findUniqueOrThrow({ where: { slug } });
          assert.equal(row.version, before + 1);
          assert.equal(
            await db.cmsPageRevision.count({
              where: { pageId: row.id, version: row.version },
            }),
            1,
          );
        },
      );
      await t.test(
        "audit failure rolls back content and revision together",
        async () => {
          const failing = new WebsiteCmsService(
            db as never,
            {
              log: async () => {
                throw new Error("Synthetic audit failure");
              },
            } as never,
          );
          const before = await db.cmsPageRevision.count({
            where: { pageId: row.id },
          });
          await assert.rejects(
            failing.save(editor, slug, {
              version: row.version,
              content: draft("Must roll back"),
            }),
          );
          assert.equal(
            (await db.cmsPage.findUniqueOrThrow({ where: { slug } })).version,
            row.version,
          );
          assert.equal(
            await db.cmsPageRevision.count({ where: { pageId: row.id } }),
            before,
          );
        },
      );
      await t.test(
        "revision restore is a draft; review/publish required, old versions reject",
        async () => {
          const old = row.version;
          row = await cms.transition(editor, slug, "rollback", {
            version: row.version,
            revision: firstPublished,
          });
          assert.equal(
            (row.draft as unknown as WebsiteContent).title,
            "First publication",
          );
          assert.equal(row.reviewState, "DRAFT");
          await assert.rejects(
            cms.transition(actor, slug, "review", { version: old }),
            { status: 409 },
          );
          row = await cms.transition(editor, slug, "review", {
            version: row.version,
          });
          row = await cms.transition(actor, slug, "publish", {
            version: row.version,
          });
          assert.equal((await cms.publicPage(slug)).version, row.version);
        },
      );
      await t.test(
        "unknown fields, dangerous links, remote images and HTML-like text stay bounded",
        async () => {
          assert.throws(() => parseContent({ ...draft("x"), unknown: "x" }));
          assert.throws(() =>
            parseContent({
              ...draft("x"),
              image: "https://example.test/track.jpg",
            }),
          );
          assert.throws(() =>
            parseContent({
              ...draft("x"),
              actionLabel: "Unsafe",
              actionHref: "javascript:alert(1)",
            }),
          );
          assert.throws(() =>
            parseContent({
              ...draft("x"),
              actionLabel: "Unsafe",
              actionHref: "/admin/users",
            }),
          );
          assert.equal(
            parseContent({
              ...draft("x"),
              body: '<img src=x onerror="alert(1)">',
            }).body,
            '<img src=x onerror="alert(1)">',
          ); // rendered as React text, never innerHTML
        },
      );
      await t.test("promotional banner uses existing draft, publication and revision rollback without financial writes", async () => {
        const before = { journals: await db.journalEntry.count(), leads: await db.lead.count() };
        const banner = {
          id: "synthetic-promotion", title: "Synthetic Umrah promotion", description: "No real package advertised", visible: true, layout: "banner" as const,
          promotion: { badge: "Synthetic", price: "250000.01", currency: "PKR" as const, priceNote: "Synthetic only", background: "navy" as const, spacing: "compact" as const, alignment: "center" as const },
          cards: [{ title: "Synthetic package", text: "No booking", image: "", imageAlt: "", href: "/get-free-quote?service=umrah", label: "Request quotation" }],
        };
        const content = { ...draft("Synthetic banner page"), sections: [banner] };
        const promoSlug = `promo-${randomUUID()}`;
        let promo = await cms.save(editor, promoSlug, { version: 0, content });
        await assert.rejects(cms.publicPage(promoSlug), { status: 404 });
        promo = await cms.transition(editor, promoSlug, "review", { version: promo.version });
        await assert.rejects(cms.transition(editor, promoSlug, "publish", { version: promo.version }), { status: 403 });
        promo = await cms.transition(actor, promoSlug, "publish", { version: promo.version });
        const publishedVersion = promo.version;
        assert.equal((await cms.publicPage(promoSlug)).content.sections[0].promotion?.price, "250000.01");
        const edited = structuredClone(content); edited.sections[0].promotion.price = "300000.02";
        promo = await cms.save(editor, promoSlug, { version: promo.version, content: edited });
        assert.equal((await cms.publicPage(promoSlug)).content.sections[0].promotion?.price, "250000.01");
        promo = await cms.transition(editor, promoSlug, "rollback", { version: promo.version, revision: publishedVersion });
        assert.equal(promo.reviewState, "DRAFT");
        assert.equal((promo.draft as unknown as WebsiteContent).sections[0].promotion?.price, "250000.01");
        await assert.rejects(cms.transition(actor, promoSlug, "publish", { version: promo.version }), { status: 409 });
        const bad = structuredClone(content); bad.sections[0].cards[0].image = "/api/public/website/media/not-registered"; bad.sections[0].cards[0].imageAlt = "Unavailable image";
        await assert.rejects(cms.save(editor, promoSlug, { version: promo.version, content: bad }), { status: 400 });
        assert.equal(await db.journalEntry.count(), before.journals);
        assert.equal(await db.lead.count(), before.leads);
      });
      Object.assign(process.env, {
        NODE_ENV: "test",
        DOCUMENT_UPLOADS_ENABLED: "true",
        STORAGE_DRIVER: "local",
        LOCAL_STORAGE_PATH: await mkdtemp(
          join(tmpdir(), "zat-synthetic-cms-media-"),
        ),
      });
      const storage = new StorageService(),
        documents = new DocumentsController(db as never, storage, audit),
        media = new WebsiteMediaController(db as never, storage, audit),
        publicApi = new PublicWebsiteController(cms, db as never, storage);
      const req = { user: actor } as never;
      const bytes = await sharp({
        create: { width: 320, height: 160, channels: 3, background: "#143d62" },
      })
        .jpeg()
        .withMetadata({
          exif: { IFD0: { Artist: "Synthetic private metadata" } },
        })
        .toBuffer();
      const file = {
        buffer: bytes,
        mimetype: "image/jpeg",
        originalname: "synthetic-public-art.jpg",
      } as Express.Multer.File;
      const doc = await documents.upload(
        file,
        { entityType: "cmsPage", entityId: row.id },
        req,
      );
      const image = await media.add(
        { documentId: doc.id, alt: "Synthetic navy rectangle" },
        req,
      );
      await t.test(
        "real images are re-encoded without metadata; draft-only images are not public",
        async () => {
          const saved = await db.storedDocument.findUniqueOrThrow({
            where: { id: doc.id },
          });
          assert.equal(saved.mimeType, "image/webp");
          const b = await storage.get(saved.storageKey);
          const metadata = await sharp(b).metadata();
          assert.equal(metadata.exif, undefined);
          assert.equal(metadata.width, 320);
          await assert.rejects(
            publicApi.media(image.id, { setHeader() {} } as never),
            { status: 404 },
          );
          let previewBytes: Buffer | undefined;
          await media.preview(image.id, req, { setHeader() {}, send(value: Buffer) { previewBytes = value; } } as never);
          assert.deepEqual(previewBytes, b);
          await assert.rejects(media.preview(image.id, { user: stranger } as never, { setHeader() {} } as never), { status: 403 });
          const privateDoc = await db.storedDocument.create({
            data: {
              fileName: "private.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 1,
              storageKey: "never-read",
              entityType: "customer",
              entityId: "synthetic-private",
            },
          });
          await assert.rejects(
            media.add({ documentId: privateDoc.id, alt: "No" }, req),
            { status: 404 },
          );
        },
      );
      await t.test(
        "publication gates image access; bytes persist across fresh storage objects; referenced deletion denied",
        async () => {
          row = await cms.save(actor, slug, {
            version: row.version,
            content: {
              ...draft("Artwork publication"),
              image: `/api/public/website/media/${image.id}`,
              imageAlt: "Synthetic navy rectangle",
            },
          });
          row = await cms.transition(actor, slug, "review", {
            version: row.version,
          });
          row = await cms.transition(actor, slug, "publish", {
            version: row.version,
          });
          let output: Buffer | undefined;
          const headers = new Map<string, string>();
          await publicApi.media(image.id, {
            setHeader(k: string, v: string) {
              headers.set(k.toLowerCase(), v);
            },
            send(b: Buffer) {
              output = b;
            },
          } as never);
          assert.equal(headers.get("cache-control"), "no-store");
          assert.equal(headers.get("x-content-type-options"), "nosniff");
          assert.ok(output);
          const saved = await db.storedDocument.findUniqueOrThrow({
            where: { id: doc.id },
          });
          assert.equal(
            createHash("sha256").update(output!).digest("hex"),
            createHash("sha256")
              .update(await new StorageService().get(saved.storageKey))
              .digest("hex"),
          );
          await assert.rejects(media.remove(image.id, req), { status: 400 });
          await assert.rejects(documents.delete(doc.id, req), { status: 400 });
        },
      );
      await t.test(
        "a banner-only media reference uses the existing publication gate",
        async () => {
          row = await cms.save(actor, slug, {
            version: row.version,
            content: { ...draft("Synthetic banner artwork"), sections: [{
              id: "approved-banner", title: "Synthetic artwork", description: "Approved image", visible: true, layout: "banner",
              promotion: { badge: "Synthetic", price: "", currency: "PKR", priceNote: "", background: "sky", spacing: "compact", alignment: "left" },
              cards: [{ title: "Synthetic", text: "", image: `/api/public/website/media/${image.id}`, imageAlt: "Synthetic navy rectangle", href: "/get-free-quote?service=umrah", label: "Request quotation" }],
            }] },
          });
          row = await cms.transition(actor, slug, "review", { version: row.version });
          row = await cms.transition(actor, slug, "publish", { version: row.version });
          assert.equal((await cms.publicPage(slug)).content.image, "");
          let sent = false;
          await publicApi.media(image.id, { setHeader() {}, send() { sent = true; } } as never);
          assert.equal(sent, true);
        },
      );
      await t.test(
        "unpublish immediately denies public page and image; revision history retains artwork",
        async () => {
          row = await cms.transition(actor, slug, "unpublish", {
            version: row.version,
          });
          await assert.rejects(cms.publicPage(slug), { status: 404 });
          await assert.rejects(
            publicApi.media(image.id, { setHeader() {} } as never),
            { status: 404 },
          );
          await assert.rejects(media.remove(image.id, req), { status: 400 });
        },
      );
      await t.test(
        "disabled uploads and mislabeled SVG fail without new metadata",
        async () => {
          const before = await db.storedDocument.count();
          process.env.DOCUMENT_UPLOADS_ENABLED = "false";
          await assert.rejects(
            documents.upload(
              file,
              { entityType: "cmsPage", entityId: row.id },
              req,
            ),
            { status: 503 },
          );
          process.env.DOCUMENT_UPLOADS_ENABLED = "true";
          await assert.rejects(
            documents.upload(
              {
                ...file,
                buffer: Buffer.from(
                  '<svg xmlns="http://www.w3.org/2000/svg"/>',
                ),
              },
              { entityType: "cmsPage", entityId: row.id },
              req,
            ),
            { status: 400 },
          );
          assert.equal(await db.storedDocument.count(), before);
        },
      );
      await t.test("private document layouts reuse CMS versions while denying website and settings-less readers",async()=>{
        const slug="document-layout";
        const layout={palette:"classic" as const,tagline:"Synthetic tagline",agencySignature:"Agency review",customerSignature:"Customer acknowledgement"};
        const initial:WebsiteContent={...draft("Private document presentation"),body:"",documentLayout:layout};
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]);const before=await counts();
        await assert.rejects(cms.save(actor,"wrong-document-scope",{version:0,content:initial}),{status:400});
        await assert.rejects(cms.save(editor,slug,{version:0,content:initial}),{status:403});
        const existing=await db.cmsPage.findUnique({where:{slug}});let row=await cms.save(actor,slug,{version:existing?.version??0,content:initial});const first=row.version;
        await assert.rejects(cms.read(editor,slug),{status:403});await assert.rejects(cms.revisions(editor,slug,row.version),{status:403});assert.equal((await cms.list(editor)).some(p=>p.slug===slug),false);
        await assert.rejects(cms.transition(actor,slug,"publish",{version:row.version}),{status:409});
        row=await cms.save(actor,slug,{version:row.version,content:{...initial,documentLayout:{...layout,palette:"ocean",quotationPage:{size:"A5",orientation:"portrait"},documentPages:{serviceInvoice:{size:"A5",orientation:"landscape"},receipt:{size:"LETTER",orientation:"portrait"}},quotation:{order:["items","details","terms","totals"],subheading:"PG PROPOSAL"},serviceInvoice:{order:["totals","items","details","terms"],subheading:"PG INVOICE GUIDE"},receipt:{order:["totals","details","terms"],subheading:"PG RECEIPT GUIDE"},ticketInvoice:{order:["items","totals","details","terms"],subheading:"PG TICKET GUIDE"},ticketRefund:{order:["totals","details","terms"],subheading:"PG REFUND GUIDE"},receiptBatch:{order:["items","totals","details","terms"],subheading:"PG BATCH GUIDE"}}}});
        row=await cms.transition(actor,slug,"review",{version:row.version});row=await cms.transition(actor,slug,"publish",{version:row.version});
        await assert.rejects(cms.publicPage(slug),{status:404});assert.equal((await cms.publicPages()).some(p=>p.slug===slug),false);
        assert.equal(((await db.cmsPage.findUniqueOrThrow({where:{slug}})).published as unknown as WebsiteContent).documentLayout!.palette,"ocean");
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic quotation branch"}});
        const quote=await db.quotation.create({data:{quotationNumber:"SYN-"+randomUUID(),branchId:branch.id,currency:"USD",sellingTotal:"123.45",net:"123.45",costTotal:"98765.43",terms:"PG QUOTATION TERMS 4321.09",items:{create:[{description:"PG ITEM A",quantity:2,sellingPrice:"50.00",cost:"98765.43"},{description:"PG ITEM B",quantity:1,sellingPrice:"23.45"}]}}});
        const sourceBefore=JSON.stringify(await db.quotation.findUnique({where:{id:quote.id},include:{items:true}}));
        for(const mode of ["INCLUDED","EXCLUDED"] as const){
          const pdf=new DocumentPdfService(db as never),original=pdf.pipeA4.bind(pdf),printed:string[]=[];
          pdf.pipeA4=(res,name,price,draw,options)=>original(res,name,price,(doc,brand,selected)=>{const text=doc.text.bind(doc);doc.text=((value:string,...args:unknown[])=>{printed.push(String(value));return (text as (...values:unknown[])=>PDFKit.PDFDocument)(value,...args);}) as typeof doc.text;draw(doc,brand,selected);},options);
          const controller=new PdfController(db as never,pdf);const stream=new PassThrough(),bytes:Buffer[]=[];stream.on("data",chunk=>bytes.push(chunk));const response=Object.assign(stream,{setHeader:()=>{}});
          await controller.quotation(quote.id,mode,response as never,{user:actor} as never);await finished(stream);assert.match(Buffer.concat(bytes).toString("latin1"),/^%PDF/);assert.match(Buffer.concat(bytes).toString("latin1"),/\/MediaBox\s*\[0 0 419.53 595.28\]/);const text=printed.join("|");assert.ok(text.includes("USD"));assert.ok(text.indexOf("PG ITEM A")<text.indexOf("Document no."));assert.ok(text.includes("PG PROPOSAL"));assert.equal(text.includes("PG QUOTATION TERMS"),mode==="INCLUDED");assert.equal(text.includes("4321.09"),mode==="INCLUDED");assert.equal(text.includes("Net: 123.45"),mode==="INCLUDED");assert.ok(!text.includes("98765.43"));
          await assert.rejects(controller.quotation(quote.id,mode,{} as never,{user:{...actor,isSuperAdmin:false,permissions:["quotation.view"],branchIds:[],defaultBranchId:null}} as never),{status:404});
        }
        assert.equal(JSON.stringify(await db.quotation.findUnique({where:{id:quote.id},include:{items:true}})),sourceBefore);
        const invoice=await db.serviceInvoice.create({data:{invoiceNumber:"SYN-INV-"+randomUUID(),branchId:branch.id,status:"CANCELLED",sellingPrice:"123.45",net:"123.45",paid:"23.45",cost:"98765.43",lines:{create:[{description:"PG SERVICE ITEM",qty:1,unitPrice:"123.45",amount:"123.45",unitCost:"98765.43"}]}}});
        const receipt=await db.receipt.create({data:{receiptNo:"SYN-RCP-"+randomUUID(),branchId:branch.id,amount:"23.45",method:"CASH",serviceInvoiceId:invoice.id}});
        const sourceDocuments=async()=>JSON.stringify(await Promise.all([db.serviceInvoice.findUnique({where:{id:invoice.id},include:{lines:true}}),db.receipt.findUnique({where:{id:receipt.id}})]));const beforePrint=await sourceDocuments(),beforePrintCounts=await counts();
        for(const family of ["serviceInvoice","receipt"] as const)for(const mode of ["INCLUDED","EXCLUDED"] as const){
          const pdf=new DocumentPdfService(db as never),original=pdf.pipeA4.bind(pdf),printed:string[]=[];
          pdf.pipeA4=(res,name,price,draw,options)=>original(res,name,price,(doc,brand,selected)=>{const text=doc.text.bind(doc);doc.text=((value:string,...args:unknown[])=>{printed.push(String(value));return (text as (...values:unknown[])=>PDFKit.PDFDocument)(value,...args);}) as typeof doc.text;draw(doc,brand,selected);},options);
          const controller=new PdfController(db as never,pdf),stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const response=Object.assign(stream,{setHeader:()=>{}}),id=family==="receipt"?receipt.id:invoice.id;
          await controller[family](id,mode,response as never,{user:actor} as never);await finished(stream);assert.match(Buffer.concat(chunks).toString("latin1"),/^%PDF/);assert.match(Buffer.concat(chunks).toString("latin1"),family==="receipt"?/\/MediaBox\s*\[0 0 612 792\]/:/\/MediaBox\s*\[0 0 595.28 419.53\]/);const text=printed.join("|");
          assert.ok(text.includes(family==="receipt"?"PG RECEIPT GUIDE":"PG INVOICE GUIDE"));assert.ok(!text.includes("98765.43"));
          if(family==="serviceInvoice"){assert.ok(text.includes("CANCELLED"));assert.equal(text.includes("Balance: 0.00"),mode==="INCLUDED");assert.ok(!text.includes("Balance: 100.00"));if(mode==="INCLUDED")assert.ok(text.indexOf("Net: 123.45")<text.indexOf("PG SERVICE ITEM"));}
          else assert.equal(text.includes("Amount: 23.45"),mode==="INCLUDED");
          await assert.rejects(controller[family](id,mode,{} as never,{user:{...actor,isSuperAdmin:false,permissions:["account.view"],branchIds:[],defaultBranchId:null}} as never),{status:404});
        }
        assert.equal(await sourceDocuments(),beforePrint);assert.deepEqual(await counts(),beforePrintCounts);
        await db.receipt.delete({where:{id:receipt.id}});await db.serviceInvoice.delete({where:{id:invoice.id}});
        const ticket=await db.ticketSale.create({data:{ticketNumber:"SYN-TICKET-"+randomUUID(),branchId:branch.id,status:"CANCELLED",currency:"PKR",net:"123.45",paidAmount:"23.45",cost:"98765.43"}});
        const refund=await db.ticketRefund.create({data:{ticketId:ticket.id,originalFare:"123.45",refundAmount:"12.34",netRefund:"12.34",reason:"PG REFUND REASON"}});
        const ticketSources=async()=>JSON.stringify(await Promise.all([db.ticketSale.findUnique({where:{id:ticket.id}}),db.ticketRefund.findUnique({where:{id:refund.id}})]));const priorTickets=await ticketSources();
        for(const family of ["ticketInvoice","ticketRefund"] as const)for(const mode of ["INCLUDED","EXCLUDED"] as const){
          const pdf=new DocumentPdfService(db as never),original=pdf.pipeA4.bind(pdf),printed:string[]=[];pdf.pipeA4=(res,name,price,draw,options)=>original(res,name,price,(doc,brand,selected)=>{const text=doc.text.bind(doc);doc.text=((value:string,...args:unknown[])=>{printed.push(String(value));return (text as (...values:unknown[])=>PDFKit.PDFDocument)(value,...args);}) as typeof doc.text;draw(doc,brand,selected);},options);
          const controller=new PdfController(db as never,pdf),stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const response=Object.assign(stream,{setHeader:()=>{}}),id=family==="ticketInvoice"?ticket.id:refund.id;await controller[family](id,mode,response as never,{user:actor} as never);await finished(stream);assert.match(Buffer.concat(chunks).toString("latin1"),/^%PDF/);const text=printed.join("|");
          assert.ok(text.includes(family==="ticketInvoice"?"PG TICKET GUIDE":"PG REFUND GUIDE"));assert.ok(!text.includes("98765.43"));assert.equal(text.includes(family==="ticketInvoice"?"Net: 123.45":"Net refund: 12.34"),mode==="INCLUDED");
          await assert.rejects(controller[family](id,mode,{} as never,{user:{...actor,isSuperAdmin:false,permissions:["ticket.view"],branchIds:[],defaultBranchId:null}} as never),{status:404});
        }
        assert.equal(await ticketSources(),priorTickets);
        await assert.rejects(cms.save(actor,slug,{version:first,content:initial}),{status:409});
        row=await cms.transition(actor,slug,"rollback",{version:row.version,revision:first});assert.equal(row.reviewState,"DRAFT");assert.equal((row.draft as unknown as WebsiteContent).documentLayout!.palette,"classic");assert.equal((row.draft as unknown as WebsiteContent).documentLayout!.quotation,undefined);assert.equal((row.published as unknown as WebsiteContent).documentLayout!.palette,"ocean");
        row=await cms.transition(actor,slug,"review",{version:row.version});row=await cms.transition(actor,slug,"publish",{version:row.version});await cms.transition(actor,slug,"unpublish",{version:row.version});assert.deepEqual(await counts(),before);
      });
      await t.test("internal custom fields are private, branch-scoped, versioned and preserve administrator values",async()=>{
        const slug="internal-forms",branch=await db.branch.create({data:{code:randomUUID(),name:"Custom branch"}}),other=await db.branch.create({data:{code:randomUUID(),name:"Other custom branch"}});const lead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"SYNTHETIC CUSTOM LEAD",mobile:"03120000000",branchId:branch.id}}),outside=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"SYNTHETIC OUTSIDE",mobile:"03120000000",branchId:other.id}});
        const form:WebsiteContent={...draft("Private record fields"),body:"",summary:"",internalForms:[{resource:"leads",title:"Additional lead data",fields:[{id:"q-staff",kind:"text",label:"Staff detail",required:true,maxLength:20},{id:"q-secret",kind:"text",label:"Administrator detail",required:true,adminOnly:true}]},{resource:"customers",title:"Customer extra data",fields:[{id:"q-customer",kind:"select",label:"Customer category",required:true,options:["First","Second"]}]},{resource:"suppliers",title:"Supplier private data",fields:[{id:"q-supplier",kind:"text",label:"Supplier detail",required:true,maxLength:30},{id:"q-supplier-secret",kind:"text",label:"Private supplier detail",required:false,adminOnly:true},{id:"q-supplier-file",kind:"file",label:"Supplier attachment",required:false}]}]};
        const svc=new InternalFieldsService(db as never),scoped={...editor,permissions:["lead.view","lead.edit","customer.view","customer.edit"],branchIds:[branch.id],defaultBranchId:branch.id};
        await assert.rejects(cms.save(editor,slug,{version:0,content:form}),{status:403});await assert.rejects(cms.save(actor,"public-form-fake",{version:0,content:form}),{status:400});
        let row=await cms.save(actor,slug,{version:0,content:form});const initial=row.version;assert.equal((await svc.read(scoped,"leads",lead.id)).definitionVersion,null);
        row=await cms.transition(actor,slug,"review",{version:row.version});row=await cms.transition(actor,slug,"publish",{version:row.version});
        await assert.rejects(cms.read(editor,slug),{status:403});assert.equal((await cms.list(editor)).some(p=>p.slug===slug),false);await assert.rejects(cms.publicPage(slug),{status:404});assert.equal((await cms.publicPages()).some(p=>p.slug===slug),false);
        const coreBefore=JSON.stringify(await db.lead.findUnique({where:{id:lead.id}}));const beforeFinance=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]);
        const admin=await svc.read(actor,"leads",lead.id);const saved=await svc.save(actor,"leads",lead.id,{version:admin.version,definitionVersion:admin.definitionVersion,values:{"q-staff":"First","q-secret":"SYNTHETIC PRIVATE"}});
        let seen=await svc.read(scoped,"leads",lead.id);assert.equal(seen.fields.length,1);assert.equal(JSON.stringify(seen).includes("SYNTHETIC PRIVATE"),false);assert.equal(seen.values["q-staff"],"First");
        await assert.rejects(svc.read(scoped,"leads",outside.id),{status:404});await assert.rejects(svc.save(scoped,"leads",outside.id,{version:0,definitionVersion:admin.definitionVersion,values:{"q-staff":"No"}}),{status:404});await assert.rejects(svc.save(scoped,"leads",lead.id,{version:saved.version,definitionVersion:admin.definitionVersion,values:{"q-staff":"Next","q-secret":"No"}}),{status:403});await assert.rejects(svc.save({...scoped,permissions:["lead.view"]},"leads",lead.id,{version:saved.version,definitionVersion:admin.definitionVersion,values:{"q-staff":"No"}}),{status:403});
        const attempts=await Promise.allSettled(Array.from({length:4},()=>svc.save(scoped,"leads",lead.id,{version:saved.version,definitionVersion:admin.definitionVersion,values:{"q-staff":"Updated"}})));assert.equal(attempts.filter(r=>r.status==="fulfilled").length,1);assert.ok(attempts.filter(r=>r.status==="rejected").every(r=>(r as PromiseRejectedResult).reason.status===409));
        seen=await svc.read(scoped,"leads",lead.id);assert.equal((await svc.read(actor,"leads",lead.id)).values["q-secret"],"SYNTHETIC PRIVATE");
        await assert.rejects(svc.save(scoped,"leads",lead.id,{version:seen.version,definitionVersion:admin.definitionVersion!-1,values:{"q-staff":"Stale"}}),{status:409});
        const audits=await db.auditLog.findMany({where:{entity:"CustomFieldRecord",entityId:"leads:"+lead.id}});assert.equal(JSON.stringify(audits).includes("SYNTHETIC PRIVATE"),false);
        assert.equal(JSON.stringify(await db.lead.findUnique({where:{id:lead.id}})),coreBefore);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),beforeFinance);
        const snapshot=JSON.stringify(await svc.read(actor,"leads",lead.id));
        await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_custom_field_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'CustomFieldRecord' THEN RAISE EXCEPTION 'SYNTHETIC_CUSTOM_AUDIT_FAILURE'; END IF; RETURN NEW; END $$");
        await db.$executeRawUnsafe('CREATE TRIGGER synthetic_custom_field_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_custom_field_audit_failure()');
        try{await assert.rejects(svc.save(scoped,"leads",lead.id,{version:seen.version,definitionVersion:admin.definitionVersion,values:{"q-staff":"Audit rejected"}}),/SYNTHETIC_CUSTOM_AUDIT_FAILURE/);}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_custom_field_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_custom_field_audit_failure()');}
        assert.equal(JSON.stringify(await svc.read(actor,"leads",lead.id)),snapshot);
        const customer=await db.customer.create({data:{customerNumber:randomUUID(),fullName:"SYNTHETIC CUSTOM CUSTOMER",branchId:branch.id}}),outsideCustomer=await db.customer.create({data:{customerNumber:randomUUID(),fullName:"SYNTHETIC OUTSIDE CUSTOMER",branchId:other.id}}),linkedCustomer=await db.customer.create({data:{customerNumber:randomUUID(),fullName:"SYNTHETIC CROSS-LINKED CUSTOMER",branchId:branch.id,leadId:outside.id}});
        const customerCore=JSON.stringify(await db.customer.findUnique({where:{id:customer.id}})),customerDefinition=await svc.read(scoped,"customers",customer.id);assert.equal(customerDefinition.fields.length,1);await svc.save(scoped,"customers",customer.id,{version:0,definitionVersion:customerDefinition.definitionVersion,values:{"q-customer":"Second"}});assert.equal((await svc.read(scoped,"customers",customer.id)).values["q-customer"],"Second");assert.equal(JSON.stringify(await db.customer.findUnique({where:{id:customer.id}})),customerCore);
        await assert.rejects(svc.read(scoped,"customers",outsideCustomer.id),{status:404});await assert.rejects(svc.read(scoped,"customers",linkedCustomer.id),{status:404});await assert.rejects(svc.save(scoped,"customers",customer.id,{version:1,definitionVersion:customerDefinition.definitionVersion,values:{"q-customer":"Forged"}}),{status:400});
        const supplier=await db.supplier.create({data:{name:"SYNTHETIC CUSTOM SUPPLIER"}}),supplierCore=JSON.stringify(await db.supplier.findUnique({where:{id:supplier.id}})),supplierUser={...scoped,permissions:["supplier.view","supplier.edit","document.view","document.create"]},supplierDefinition=await svc.read(supplierUser,"suppliers",supplier.id),supplierBefore=await Promise.all([db.journalEntry.count(),db.payment.count(),db.receipt.count(),db.storedDocument.count()]);
        await assert.rejects(svc.read(scoped,"suppliers",supplier.id),{status:403});await assert.rejects(svc.save({...supplierUser,permissions:["supplier.view"]},"suppliers",supplier.id,{version:0,definitionVersion:supplierDefinition.definitionVersion,values:{"q-supplier":"Denied"}}),{status:403});
        await svc.save(actor,"suppliers",supplier.id,{version:0,definitionVersion:supplierDefinition.definitionVersion,values:{"q-supplier":"Initial","q-supplier-secret":"PRIVATE SUPPLIER"}});const supplierView=await svc.read(supplierUser,"suppliers",supplier.id);assert.equal(JSON.stringify(supplierView).includes("PRIVATE SUPPLIER"),false);await assert.rejects(svc.save(supplierUser,"suppliers",supplier.id,{version:1,definitionVersion:supplierView.definitionVersion,values:{"q-supplier":"No","q-supplier-secret":"forged"}}),{status:403});await assert.rejects(svc.save(supplierUser,"suppliers",supplier.id,{version:1,definitionVersion:supplierView.definitionVersion,values:{"q-supplier":"No",balance:"100"}}),{status:403});
        const supplierWrites=await Promise.allSettled(Array.from({length:4},()=>svc.save(supplierUser,"suppliers",supplier.id,{version:1,definitionVersion:supplierView.definitionVersion,values:{"q-supplier":"Updated"}})));assert.equal(supplierWrites.filter(r=>r.status==="fulfilled").length,1);assert.ok(supplierWrites.filter(r=>r.status==="rejected").every(r=>(r as PromiseRejectedResult).reason.status===409));assert.equal((await svc.read(actor,"suppliers",supplier.id)).values["q-supplier-secret"],"PRIVATE SUPPLIER");await assert.rejects(svc.save(supplierUser,"suppliers",supplier.id,{version:2,definitionVersion:supplierView.definitionVersion!-1,values:{"q-supplier":"Stale"}}),{status:409});
        const descriptor="suppliers:"+supplier.id+":q-supplier-file";assert.equal((await authorizeInternalFile(db as never,supplierUser,descriptor,true)).resource,"suppliers");await assert.rejects(authorizeInternalFile(db as never,scoped,descriptor),{status:403});assert.equal(JSON.stringify(await db.supplier.findUnique({where:{id:supplier.id}})),supplierCore);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.payment.count(),db.receipt.count(),db.storedDocument.count()]),supplierBefore);assert.equal(JSON.stringify(await db.auditLog.findMany({where:{entity:"CustomFieldRecord",entityId:"suppliers:"+supplier.id}})).includes("PRIVATE SUPPLIER"),false);
        await db.supplier.update({where:{id:supplier.id},data:{deletedAt:new Date()}});await assert.rejects(svc.read(supplierUser,"suppliers",supplier.id),{status:404});await assert.rejects(authorizeInternalFile(db as never,supplierUser,descriptor),{status:404});
        const [security]=await db.$queryRaw<{rls:boolean;anon:boolean;authenticated:boolean}[]>`SELECT c.relrowsecurity AS rls,CASE WHEN EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN has_table_privilege('anon','public."CustomFieldRecord"','SELECT') ELSE false END AS anon,CASE WHEN EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN has_table_privilege('authenticated','public."CustomFieldRecord"','SELECT') ELSE false END AS authenticated FROM pg_class c WHERE c.oid='public."CustomFieldRecord"'::regclass`;assert.deepEqual(security,{rls:true,anon:false,authenticated:false});
        let started!:()=>void,resume!:()=>void;const ready=new Promise<void>(resolve=>{started=resolve;}),gate=new Promise<void>(resolve=>{resume=resolve;});
        const pausedDb=new Proxy(db,{get(target,key,receiver){if(key==="$transaction")return (run:(tx:Prisma.TransactionClient)=>Promise<unknown>,options:{isolationLevel:Prisma.TransactionIsolationLevel})=>db.$transaction(tx=>run(new Proxy(tx,{get(inner,field){if(field==="cmsPage")return {findUnique:async(query:Parameters<typeof tx.cmsPage.findUnique>[0])=>{const found=await inner.cmsPage.findUnique(query);if(query.where.slug===slug){started();await gate;}return found;}};return Reflect.get(inner,field);}})),options);return Reflect.get(target,key,receiver);}});
        const pendingRead=new InternalFieldsService(pausedDb as never).read(scoped,"leads",lead.id);await ready;
        try{const hidden:WebsiteContent={...form,internalForms:form.internalForms!.map(f=>({...f,fields:f.fields.map(field=>({...field,adminOnly:true}))}))};row=await cms.save(actor,slug,{version:row.version,content:hidden});row=await cms.transition(actor,slug,"review",{version:row.version});row=await cms.transition(actor,slug,"publish",{version:row.version});const current=await svc.read(actor,"leads",lead.id);await svc.save(actor,"leads",lead.id,{version:current.version,definitionVersion:current.definitionVersion,values:{"q-staff":"RECLASSIFIED PRIVATE","q-secret":"SYNTHETIC PRIVATE"}});}finally{resume();}
        assert.equal((await pendingRead).values["q-staff"],"Updated");assert.deepEqual((await svc.read(scoped,"leads",lead.id)).values,{});
        row=await cms.transition(actor,slug,"rollback",{version:row.version,revision:initial});assert.equal(row.reviewState,"DRAFT");await cms.transition(actor,slug,"unpublish",{version:row.version});assert.equal((await svc.read(scoped,"leads",lead.id)).definitionVersion,null);
      });

      await t.test("private attachments, repeating rows and steps persist only synthetic metadata with current field and branch authority",async()=>{
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic attachment branch"}}),other=await db.branch.create({data:{code:randomUUID(),name:"Synthetic other file branch"}});
        const lead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic attachments only",mobile:"03120000000",branchId:branch.id}}),outside=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic outside attachments",mobile:"03120000000",branchId:other.id}});
        const svc=new InternalFieldsService(db as never),scoped={...editor,permissions:["lead.view","lead.edit","document.create","document.view","document.delete"],branchIds:[branch.id],defaultBranchId:branch.id};
        const content:WebsiteContent={...draft("Synthetic files and steps"),body:"",summary:"",internalForms:[{resource:"leads",title:"Synthetic multi-step",steps:[{id:"s-main",title:"Main"},{id:"s-extra",title:"Extra"},{id:"s-private",title:"Private step"}],fields:[{id:"q-name",kind:"text",label:"Name detail",required:true},{id:"q-rows",kind:"repeater",label:"Guests",required:true,step:"s-extra",maxRows:2,fields:[{id:"q-passenger",kind:"text",label:"Passenger",required:true},{id:"q-age",kind:"number",label:"Age",required:false,minimum:"0",maximum:"120"}]},{id:"q-file",kind:"file",label:"Attachment",required:true,step:"s-extra"},{id:"q-secret-file",kind:"file",label:"Private attachment",required:false,adminOnly:true,step:"s-private"}]}]};
        let current:{version:number}=await cms.read(actor,"internal-forms");current=await cms.save(actor,"internal-forms",{version:current.version,content});current=await cms.transition(actor,"internal-forms","review",{version:current.version});current=await cms.transition(actor,"internal-forms","publish",{version:current.version});
        const core=JSON.stringify(await db.lead.findUnique({where:{id:lead.id}})),before=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]);
        const descriptor=(field:string,id=lead.id)=>"leads:"+id+":"+field;
        const pdfFile={buffer:Buffer.from("%PDF-1.4\nSYNTHETIC PRIVATE ATTACHMENT\n%%EOF"),mimetype:"application/pdf",originalname:"synthetic-private.pdf"} as Express.Multer.File;
        const upload=(user:AuthUser,field="q-file",id=lead.id,file=pdfFile)=>documents.upload(file,{entityType:"internalField",entityId:descriptor(field,id)},{user} as never);
        await assert.rejects(upload(scoped,"q-file",outside.id),{status:404});await assert.rejects(upload(scoped,"q-secret-file"),{status:404});
        await assert.rejects(upload({...scoped,permissions:["lead.view","document.create"]}),{status:403});
        await assert.rejects(upload(actor,"q-file",lead.id,{...pdfFile,mimetype:"text/plain",originalname:"bad.txt"} as Express.Multer.File),{status:400});
        await assert.rejects(upload(actor,"q-file",lead.id,{...pdfFile,buffer:Buffer.from("not PDF bytes")} as Express.Multer.File),{status:400});
        const uploaded=await upload(scoped),privateFile=await upload(actor,"q-secret-file");
        const seen=await svc.read(scoped,"leads",lead.id);assert.equal(seen.steps.length,2);assert.equal(seen.fields[0].step,"s-main");assert.equal(JSON.stringify(seen).includes("Private step"),false);assert.equal(seen.canUploadFile,true);
        const values={"q-name":"Synthetic","q-file":uploaded.id,"q-rows":[{"q-passenger":"One","q-age":"12.50"},{"q-passenger":"Two"}]};
        await assert.rejects(svc.save(scoped,"leads",lead.id,{version:0,definitionVersion:seen.definitionVersion,values:{...values,"q-file":privateFile.id}}),{status:400});
        const saved=await svc.save(actor,"leads",lead.id,{version:0,definitionVersion:seen.definitionVersion,values:{...values,"q-secret-file":privateFile.id}});
        assert.deepEqual((await svc.read(scoped,"leads",lead.id)).values,values);assert.deepEqual((await svc.read(actor,"leads",lead.id)).values["q-rows"],values["q-rows"]);
        for(const malformed of [[{tax:"1"}],Array(3).fill({"q-passenger":"One"}),[{"q-passenger":"One","q-age":"121"}]])await assert.rejects(svc.save(scoped,"leads",lead.id,{version:saved.version,definitionVersion:seen.definitionVersion,values:{...values,"q-rows":malformed}}),{status:400});
        let received:Buffer|undefined;const headers:Record<string,unknown>={};const response={setHeader:(key:string,value:unknown)=>{headers[key]=value;},send:(bytes:Buffer)=>{received=bytes;}};
        await documents.download(uploaded.id,response as never,{user:scoped} as never);assert.deepEqual(received,pdfFile.buffer);assert.equal(headers["Cache-Control"],"private, no-store");
        await assert.rejects(documents.download(privateFile.id,response as never,{user:scoped} as never),{status:404});await assert.rejects(documents.download(uploaded.id,response as never,{user:{...scoped,branchIds:[other.id],defaultBranchId:other.id}} as never),{status:404});
        await assert.rejects(documents.delete(uploaded.id,{user:scoped} as never),{status:400});
        const staffSave=await svc.save(scoped,"leads",lead.id,{version:saved.version,definitionVersion:seen.definitionVersion,values:{...values,"q-rows":[{"q-passenger":"Updated"}]}});assert.equal((await svc.read(actor,"leads",lead.id)).values["q-secret-file"],privateFile.id);
        const unlinked=await upload(actor);await documents.delete(unlinked.id,{user:actor} as never);assert.equal(await db.storedDocument.findUnique({where:{id:unlinked.id}}),null);
        await db.storedDocument.update({where:{id:uploaded.id},data:{status:"REJECTED"}});await assert.rejects(documents.download(uploaded.id,response as never,{user:scoped} as never),{status:404});await assert.rejects(svc.save(scoped,"leads",lead.id,{version:staffSave.version,definitionVersion:seen.definitionVersion,values}),{status:400});
        await db.storedDocument.update({where:{id:uploaded.id},data:{status:"UPLOADED"}});
        const storedBefore=JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${lead.id}`),fileCount=await db.storedDocument.count(),ordered:WebsiteContent={...content,internalForms:[moveInternalFormStep(content.internalForms![0],1,0)]};
        current=await cms.save(actor,"internal-forms",{version:current.version,content:ordered});assert.deepEqual((await svc.read(scoped,"leads",lead.id)).steps.map(s=>s.id),["s-main","s-extra"]);current=await cms.transition(actor,"internal-forms","review",{version:current.version});current=await cms.transition(actor,"internal-forms","publish",{version:current.version});const orderedView=await svc.read(scoped,"leads",lead.id);assert.deepEqual(orderedView.steps.map(s=>s.id),["s-extra","s-main"]);assert.equal(orderedView.fields.find(f=>f.id==="q-name")!.step,"s-main");assert.equal(orderedView.fields.some(f=>f.id==="q-secret-file"),false);assert.equal((await svc.read(actor,"leads",lead.id)).values["q-secret-file"],privateFile.id);await assert.rejects(svc.save(scoped,"leads",lead.id,{version:staffSave.version,definitionVersion:seen.definitionVersion,values}),{status:409});await documents.download(uploaded.id,response as never,{user:scoped} as never);assert.deepEqual(received,pdfFile.buffer);await assert.rejects(documents.download(privateFile.id,response as never,{user:scoped} as never),{status:404});
        current=await cms.transition(actor,"internal-forms","rollback",{version:current.version,revision:seen.definitionVersion!});assert.deepEqual((await svc.read(scoped,"leads",lead.id)).steps.map(s=>s.id),["s-extra","s-main"]);current=await cms.transition(actor,"internal-forms","review",{version:current.version});current=await cms.transition(actor,"internal-forms","publish",{version:current.version});assert.deepEqual((await svc.read(scoped,"leads",lead.id)).steps.map(s=>s.id),["s-main","s-extra"]);assert.equal(JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${lead.id}`),storedBefore);assert.equal(await db.storedDocument.count(),fileCount);
        const form=content.internalForms![0],fieldOrder:WebsiteContent={...content,internalForms:[{...form,fields:moveInquiryQuestion(form.fields,2,0).map(f=>f.kind==="repeater"?{...f,fields:moveInquiryQuestion(f.fields!,1,0)}:f)}]};
        current=await cms.save(actor,"internal-forms",{version:current.version,content:fieldOrder});assert.deepEqual((await svc.read(scoped,"leads",lead.id)).fields.map(f=>f.id),["q-name","q-rows","q-file"]);current=await cms.transition(actor,"internal-forms","review",{version:current.version});current=await cms.transition(actor,"internal-forms","publish",{version:current.version});const fieldView=await svc.read(scoped,"leads",lead.id);assert.deepEqual(fieldView.fields.map(f=>f.id),["q-file","q-name","q-rows"]);assert.deepEqual(fieldView.fields.find(f=>f.kind==="repeater")!.fields!.map(f=>f.id),["q-age","q-passenger"]);assert.deepEqual(fieldView.values["q-rows"],[{"q-passenger":"Updated"}]);assert.equal((await svc.read(actor,"leads",lead.id)).values["q-secret-file"],privateFile.id);assert.equal(JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${lead.id}`),storedBefore);assert.equal(await db.storedDocument.count(),fileCount);await documents.download(uploaded.id,response as never,{user:scoped} as never);assert.deepEqual(received,pdfFile.buffer);await assert.rejects(documents.download(privateFile.id,response as never,{user:scoped} as never),{status:404});await assert.rejects(svc.save(scoped,"leads",lead.id,{version:staffSave.version,definitionVersion:seen.definitionVersion,values}),{status:409});
        assert.equal(JSON.stringify(await db.lead.findUnique({where:{id:lead.id}})),core);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]),before);
        await cms.transition(actor,"internal-forms","unpublish",{version:current.version});await assert.rejects(documents.download(uploaded.id,response as never,{user:actor} as never),{status:404});assert.equal((await svc.read(actor,"leads",lead.id)).definitionVersion,null);
      });

      await t.test("Studio builders reuse private lifecycle and existing scoped follow-up writer with preview, concurrency and rollback",async()=>{
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Studio local"}}),other=await db.branch.create({data:{code:randomUUID(),name:"Studio other"}});const lead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic Studio lead",mobile:"03120000000",branchId:branch.id}}),outside=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic outside Studio lead",mobile:"03120000000",branchId:other.id}}),skipped=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic confirmed lead",mobile:"03120000000",branchId:branch.id,status:"CONFIRMED"}});
        const user={...editor,permissions:["lead.view","lead.edit","followup.view","followup.create","dashboard.view"],branchIds:[branch.id],defaultBranchId:branch.id},svc=new StudioBuildersService(db as never);const plan={id:"w-synthetic",title:"Synthetic contact plan",statuses:["NEW"],steps:[{subject:"Synthetic first contact",days:0,type:"CALL" as const},{subject:"Synthetic review",days:2,type:"MEETING" as const}]};const config={...defaultStudioBuilders,dashboard:{order:["balances","overview","vouchers","previews"] as typeof defaultStudioBuilders.dashboard.order,hidden:[]},reports:[{id:"r-synthetic",title:"Synthetic report",report:"trial-balance",columns:["debit","credit"]}],workflows:[plan]};
        const content:WebsiteContent={...draft("Private Studio"),body:"",summary:"",studioBuilders:config};await assert.rejects(cms.save(editor,"studio-builders",{version:0,content}),{status:403});await assert.rejects(cms.save(actor,"public-studio",{version:0,content}),{status:400});let row=await cms.save(actor,"studio-builders",{version:0,content});assert.equal((await svc.read(user)).version,null);row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});
        await assert.rejects(cms.publicPage("studio-builders"),{status:404});assert.equal((await cms.publicPages()).some(p=>p.slug==="studio-builders"),false);await assert.rejects(cms.read(editor,"studio-builders"),{status:403});assert.equal((await cms.list(editor)).some(p=>p.slug==="studio-builders"),false);assert.deepEqual((await svc.read(actor)).reports,config.reports);assert.deepEqual((await svc.read(user)).reports,[]);assert.equal((await svc.read({...user,permissions:["lead.view"]})).workflows.length,0);
        const before=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.followUp.count(),db.auditLog.count()]);const input={leadId:lead.id,workflowId:plan.id,definitionVersion:row.publishedVersion!,mode:"preview"};const preview=await svc.execute(user,input);assert.equal(preview.matched,true);assert.equal(preview.steps?.length,2);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.followUp.count(),db.auditLog.count()]),before);
        await assert.rejects(svc.execute({...user,permissions:["lead.view"]},input),{status:403});await assert.rejects(svc.execute(user,{...input,leadId:outside.id}),{status:404});await assert.rejects(svc.execute(user,{...input,definitionVersion:1}),{status:409});const noMatch=await svc.execute(user,{...input,leadId:skipped.id,mode:"run"});assert.equal(noMatch.matched,false);assert.equal(await db.followUp.count({where:{leadId:skipped.id}}),0);
        const results=await Promise.all(Array.from({length:4},()=>svc.execute(user,{...input,mode:"run"})));assert.equal(results.filter(r=>r.duplicate===false).length,1);assert.equal(await db.followUp.count({where:{leadId:lead.id}}),2);assert.equal(await db.auditLog.count({where:{action:"RUN_STUDIO_WORKFLOW",entityId:lead.id}}),1);assert.ok((await db.lead.findUniqueOrThrow({where:{id:lead.id}})).nextFollowUpAt);assert.equal((await svc.history(user,lead.id)).length,1);await assert.rejects(svc.history(user,outside.id),{status:404});
        row=await cms.save(actor,"studio-builders",{version:row.version,content:{...content,studioBuilders:{...config,workflows:[{...plan,title:"Renamed plan"}]}}});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});assert.equal((await svc.execute(user,{...input,definitionVersion:row.publishedVersion!,mode:"run"})).duplicate,true);assert.equal(await db.followUp.count({where:{leadId:lead.id}}),2);
        const moduleCounts=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.followUp.count(),db.storedDocument.count()]),disabledContent:WebsiteContent={...content,studioBuilders:{...config,modules:{workflows:false,reports:false,dashboardCharts:false}}};row=await cms.save(actor,"studio-builders",{version:row.version,content:disabledContent});assert.equal((await svc.read(actor)).workflows.length,1);row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});const disabled=await svc.read(actor);assert.deepEqual(disabled.workflows,[]);assert.deepEqual(disabled.reports,[]);assert.equal((await svc.history(user,lead.id)).length,1);await assert.rejects(svc.execute(user,{...input,definitionVersion:row.publishedVersion!,mode:"run"}),{status:409});await assert.rejects(runStudioQuery(db as never,{run:()=>assert.fail("Disabled saved queries cannot read native rows")} as never,config.reports[0].id,{}),{status:404});assert.equal((await new StudioAutomationService(db as never).tick()).processed,0);assert.equal(parseContent(row.published).studioBuilders!.workflows.length,1);assert.equal(parseContent(row.published).studioBuilders!.reports.length,1);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.followUp.count(),db.storedDocument.count()]),moduleCounts);row=await cms.save(actor,"studio-builders",{version:row.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});assert.equal((await svc.execute(user,{...input,definitionVersion:row.publishedVersion!,mode:"run"})).duplicate,true);assert.deepEqual((await svc.read(actor)).reports,config.reports);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.followUp.count(),db.storedDocument.count()]),moduleCounts);
        const rollbackLead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic rollback lead",mobile:"03120000000",branchId:branch.id}});await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_studio_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'StudioWorkflow' THEN RAISE EXCEPTION 'SYNTHETIC_STUDIO_FAIL'; END IF; RETURN NEW; END $$");await db.$executeRawUnsafe('CREATE TRIGGER synthetic_studio_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_studio_audit_failure()');try{await assert.rejects(svc.execute(user,{...input,leadId:rollbackLead.id,definitionVersion:row.publishedVersion!,mode:"run"}),/SYNTHETIC_STUDIO_FAIL/);}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_studio_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_studio_audit_failure()');}assert.equal(await db.followUp.count({where:{leadId:rollbackLead.id}}),0);assert.equal((await db.lead.findUniqueOrThrow({where:{id:rollbackLead.id}})).nextFollowUpAt,null);
        assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]),before.slice(0,3));row=await cms.transition(actor,"studio-builders","unpublish",{version:row.version});assert.deepEqual((await svc.read(actor)).workflows,[]);await assert.rejects(svc.execute(user,{...input,definitionVersion:row.version,mode:"run"}),{status:409});const historyCounts=await Promise.all([db.followUp.count(),db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count()]);const retained=await svc.history(user,lead.id);assert.equal(retained.length,1);const details=retained[0].after as {workflowId:string;definitionVersion:number;followUpIds:string[]};assert.equal(details.workflowId,plan.id);assert.equal(details.definitionVersion,input.definitionVersion);assert.equal(details.followUpIds.length,2);assert.equal((await svc.history(user,rollbackLead.id)).length,0);await assert.rejects(svc.history({...user,permissions:["lead.view"]},lead.id),{status:403});await assert.rejects(svc.history(user,outside.id),{status:404});assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count()]),historyCounts);
      });
      await t.test("durable lead events and daily schedules deduplicate across workers/restart, pause revoked publishers and retain failed cursors",async()=>{
        const role=await db.role.upsert({where:{name:"SUPER_ADMIN"},create:{name:"SUPER_ADMIN"},update:{}});await db.userRole.upsert({where:{userId_roleId:{userId:staff.id,roleId:role.id}},create:{userId:staff.id,roleId:role.id},update:{}});
        const step={subject:"Synthetic automatic follow-up",days:1,type:"CALL" as const},plans=[{id:"w-created",title:"New lead",statuses:["NEW"],steps:[step],trigger:{kind:"lead-created" as const}},{id:"w-status",title:"Changed status",statuses:["FOLLOW_UP"],steps:[step],trigger:{kind:"lead-status-changed" as const}},{id:"w-daily",title:"Daily",statuses:["INTERESTED"],steps:[step],trigger:{kind:"daily" as const,hourUtc:9}}];
        const content:WebsiteContent={...draft("Automatic Studio"),body:"",summary:"",studioBuilders:{...defaultStudioBuilders,workflows:plans,reports:[{id:"r-exact",title:"Exact synthetic query",report:"trial-balance",columns:[],query:{filters:[{column:"account",op:"contains",value:"SYN-QUERY-"}],groupBy:"account",metrics:[{column:"debit",operation:"sum"},{column:"debit",operation:"min"},{column:"debit",operation:"max"}],sort:"sum_debit",direction:"desc",limit:10},chart:{type:"bar",x:"group",y:"sum_debit",dashboard:true}}]}};
        let row=await cms.read(actor,"studio-builders");row=await cms.save(actor,"studio-builders",{version:row.version,content}) as typeof row;row=await cms.transition(actor,"studio-builders","review",{version:row.version}) as typeof row;row=await cms.transition(actor,"studio-builders","publish",{version:row.version}) as typeof row;const publication=await db.cmsPageRevision.findUniqueOrThrow({where:{pageId_version:{pageId:row.id,version:row.publishedVersion!}}}),base=publication.createdAt;
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic automatic branch"}}),make=(status:"NEW"|"FOLLOW_UP"|"INTERESTED",date:Date)=>db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic automatic",mobile:"03120000000",status,branchId:branch.id,createdAt:date}});
        const created=await make("NEW",new Date(+base+1000)),changed=await make("FOLLOW_UP",new Date(+base-1000)),daily=await make("INTERESTED",new Date(+base-1000));await db.auditLog.create({data:{action:"STATUS",entity:"lead",entityId:changed.id,before:{status:"NEW"},after:{status:"FOLLOW_UP"},createdAt:new Date(+base+2000)}});
        const now=new Date(+base+2*86400000);now.setUTCHours(12,0,0,0);const financial=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]);
        const a=new StudioAutomationService(db as never),b=new StudioAutomationService(db as never);await assert.rejects(a.check(stranger),{status:403});await Promise.all([a.tick(now),b.tick(now)]);for(const lead of [created,changed,daily])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),1);await new StudioAutomationService(db as never).tick(now);assert.equal(await db.followUp.count({where:{leadId:daily.id}}),1);
        await b.tick(new Date(+now+86400000));assert.equal(await db.followUp.count({where:{leadId:daily.id}}),2);assert.equal(await db.followUp.count({where:{leadId:created.id}}),1);
        const failed=await make("NEW",new Date(+now+86400000+1000)),stateBefore=JSON.stringify(await db.systemSetting.findMany({where:{key:{startsWith:"studio.automation."}},orderBy:{key:"asc"}}));await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_auto_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'StudioWorkflow' THEN RAISE EXCEPTION 'SYNTHETIC_AUTO_FAIL'; END IF; RETURN NEW; END $$");await db.$executeRawUnsafe('CREATE TRIGGER synthetic_auto_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_auto_audit_failure()');try{const result=await a.tick(new Date(+now+2*86400000));assert.ok(result.failed>0);assert.equal(await db.followUp.count({where:{leadId:failed.id}}),0);const createdCursorBefore=JSON.parse(stateBefore).find((x:{value:{time:string}})=>x.value.time===created.createdAt.toISOString());assert.ok(createdCursorBefore);assert.deepEqual((await db.systemSetting.findUniqueOrThrow({where:{key:createdCursorBefore.key}})).value,createdCursorBefore.value);}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_auto_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_auto_audit_failure()');}
        await a.tick(new Date(+now+2*86400000));assert.equal(await db.followUp.count({where:{leadId:failed.id}}),1);await db.user.update({where:{id:staff.id},data:{status:"INACTIVE"}});try{const count=await db.followUp.count(),result=await a.tick(new Date(+now+3*86400000));assert.ok(result.failed>0);assert.equal(await db.followUp.count(),count);}finally{await db.user.update({where:{id:staff.id},data:{status:"ACTIVE"}});}
        await db.chartOfAccount.create({data:{code:"SYN-QUERY-"+randomUUID(),name:"Synthetic query only",type:"ASSET"}});const reports=new ReportsService(db as never,new AccountingService(db as never,{} as never,{} as never));const query=await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"});assert.equal(query.rows.length,1);assert.equal(query.rows[0].sum_debit,"0");assert.equal(query.rows[0].min_debit,"0");assert.equal(query.rows[0].max_debit,"0");assert.equal(query.chart?.type,"bar");assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]),financial);
        const extra=await db.chartOfAccount.create({data:{code:"SYN-SECOND-"+randomUUID(),name:"Synthetic alternate query",type:"ASSET"}}),firstGroup=String(query.rows[0].group),basePreset=content.studioBuilders!.reports[0],matching:WebsiteContent={...content,studioBuilders:{...content.studioBuilders!,reports:[{...basePreset,query:{...basePreset.query!,match:"any",filters:[{column:"account",op:"eq",value:firstGroup},{column:"account",op:"contains",value:extra.code}]}}]}};
        const matchingBaseline=await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"});assert.equal(matchingBaseline.matchedRows,1);assert.equal(matchingBaseline.sourceRows,query.sourceRows+1);
        let queryRow=await cms.save(actor,"studio-builders",{version:row.version,content:matching});queryRow=await cms.transition(actor,"studio-builders","review",{version:queryRow.version});queryRow=await cms.transition(actor,"studio-builders","publish",{version:queryRow.version});const anyVersion=queryRow.publishedVersion!,anyQuery=await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"});assert.equal(anyQuery.matchedRows,2);assert.equal(anyQuery.rows.length,2);assert.deepEqual(anyQuery.nativeTotals,matchingBaseline.nativeTotals);assert.equal(anyQuery.rows.every(r=>r.sum_debit==="0"&&r.min_debit==="0"&&r.max_debit==="0"),true);assert.equal((await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01",definitionVersion:String(anyVersion)})).matchedRows,2);
        const allMatching:WebsiteContent={...matching,studioBuilders:{...matching.studioBuilders!,reports:matching.studioBuilders!.reports.map(r=>({...r,query:{...r.query!,match:"all"}}))}};queryRow=await cms.save(actor,"studio-builders",{version:queryRow.version,content:allMatching});assert.equal((await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"})).matchedRows,2);queryRow=await cms.transition(actor,"studio-builders","review",{version:queryRow.version});queryRow=await cms.transition(actor,"studio-builders","publish",{version:queryRow.version});const allVersion=queryRow.publishedVersion!;await assert.rejects(runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01",definitionVersion:String(anyVersion)}),{status:409});for(const definitionVersion of ["0","01","-1","1.5","NaN","9007199254740992"])await assert.rejects(runStudioQuery(db as never,reports,"r-exact",{definitionVersion}),{status:400});assert.equal((await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01",definitionVersion:String(allVersion)})).matchedRows,0);queryRow=await cms.transition(actor,"studio-builders","rollback",{version:queryRow.version,revision:anyVersion});assert.equal((await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"})).matchedRows,0);queryRow=await cms.transition(actor,"studio-builders","review",{version:queryRow.version});queryRow=await cms.transition(actor,"studio-builders","publish",{version:queryRow.version});assert.equal((await runStudioQuery(db as never,reports,"r-exact",{to:"2035-01-01"})).matchedRows,2);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]),financial);
        await cms.transition(actor,"studio-builders","unpublish",{version:queryRow.version});assert.equal((await a.tick(now)).processed,0);await assert.rejects(runStudioQuery(db as never,reports,"r-exact",{}),{status:404});await assert.rejects(runStudioQuery(db as never,reports,"r-exact",{definitionVersion:String(queryRow.publishedVersion)}),{status:404});
      });

      await t.test("reviewed saved queries preserve maximum precision and carried chart/CSV totals without business writes",async()=>{
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count(),db.lead.count(),db.followUp.count()]),before=await counts(),precision=Prisma.Decimal.precision;
        const maximum="999999999999999999999999999999.999999999999",rows=Array.from({length:5000},(_,i)=>({account:i<2000?"A":"B",amount:maximum})),snapshot=JSON.stringify(rows),totals={basis:"Synthetic native rows, not financial postings"};
        const total=(n:number)=>{const digits=(BigInt(maximum.replace(".",""))*BigInt(n)).toString();return (digits.slice(0,-12)+"."+digits.slice(-12)).replace(/0+$/,"").replace(/\.$/,"");};
        // Native report rows are deliberately injected: the database fixtures here
        // exercise the real reviewed definition, controller and CSV/chart boundary.
        const syntheticNative={async run(){return {rows,total:rows.length,totals};}};
        let row:{version:number;publishedVersion:number|null}=await cms.read(actor,"studio-builders");
        for(const type of ["bar","line","donut"] as const){
          const content:WebsiteContent={...draft("Synthetic exact report"),body:"",studioBuilders:{...defaultStudioBuilders,reports:[{id:"r-precision",title:"Precision acceptance",report:"trial-balance",columns:[],query:{filters:[],groupBy:"account",metrics:[{column:"amount",operation:"sum"}],sort:"sum_amount",direction:"desc",limit:20},chart:{type,x:"group",y:"sum_amount",dashboard:true}}]}};
          row=await cms.save(actor,"studio-builders",{version:row.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});
          const auditCount=await db.auditLog.count(),query={definitionVersion:String(row.publishedVersion)},result=await runStudioQuery(db as never,syntheticNative as never,"r-precision",query);
          assert.deepEqual(result.rows,[{group:"B",sum_amount:total(3000)},{group:"A",sum_amount:total(2000)}]);assert.deepEqual(result.nativeTotals,totals);assert.equal(result.chart?.type,type);assert.equal(result.sourceRows,5000);assert.equal(result.truncated,false);
          let csv="";const headers:Record<string,string>={};await new ReportsController(db as never,syntheticNative as never).studio("r-precision",{...query,format:"csv"},{setHeader(k:string,v:string){headers[k]=v;},send(value:string){csv=value;}} as never);
          assert.equal(headers["Cache-Control"],"private, no-store");assert.equal(headers["Content-Type"],"text/csv");assert.ok(csv.includes(total(3000)));assert.ok(csv.includes(total(2000)));assert.equal(await db.auditLog.count(),auditCount);assert.deepEqual(await counts(),before);
          const conditioned:WebsiteContent={...content,studioBuilders:{...content.studioBuilders!,reports:content.studioBuilders!.reports.map(r=>({...r,query:{...r.query!,having:[{column:"sum_amount",op:"gte",value:total(3000)}]}}))}};
          row=await cms.save(actor,"studio-builders",{version:row.version,content:conditioned});assert.equal((await runStudioQuery(db as never,syntheticNative as never,"r-precision",{})).rows.length,2);row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});
          const conditionedAudit=await db.auditLog.count(),filtered=await runStudioQuery(db as never,syntheticNative as never,"r-precision",{});assert.deepEqual(filtered.rows,[{group:"B",sum_amount:total(3000)}]);assert.equal(filtered.groupedRows,2);assert.equal(filtered.matchedRows,5000);assert.deepEqual(filtered.nativeTotals,totals);assert.equal(filtered.chart?.type,type);
          csv="";await new ReportsController(db as never,syntheticNative as never).studio("r-precision",{format:"csv",definitionVersion:String(row.publishedVersion)},{setHeader(){},send(value:string){csv=value;}} as never);assert.ok(csv.includes(total(3000)));assert.equal(csv.includes(total(2000)),false);assert.equal(await db.auditLog.count(),conditionedAudit);assert.deepEqual(await counts(),before);

        }
        await assert.rejects(runStudioQuery(db as never,{run:async()=>({rows:[...rows,rows[0]],total:5001,totals})} as never,"r-precision",{}),/5000/);
        await assert.rejects(runStudioQuery(db as never,{run:async()=>({rows:[{account:"A",amount:"1000000000000000000000000000000"}],total:1,totals})} as never,"r-precision",{}),{status:400});
        const operatorContent=parseContent((await cms.read(actor,"studio-builders")).draft),operatorPreset=operatorContent.studioBuilders!.reports[0],operatorCases=[{source:false,column:"group",op:"neq" as const,value:"A",expected:[{group:"B",sum_amount:total(3000)}]},{source:false,column:"group",op:"notContains" as const,value:"b",expected:[{group:"A",sum_amount:total(2000)}]},{source:false,column:"sum_amount",op:"gt" as const,value:total(2000),expected:[{group:"B",sum_amount:total(3000)}]},{source:false,column:"sum_amount",op:"lt" as const,value:total(3000),expected:[{group:"A",sum_amount:total(2000)}]},{source:true,column:"account",op:"neq" as const,value:"B",expected:[{group:"A",sum_amount:total(2000)}]},{source:true,column:"account",op:"notContains" as const,value:"b",expected:[{group:"A",sum_amount:total(2000)}]},{source:true,column:"amount",op:"gt" as const,value:maximum,expected:[]},{source:true,column:"amount",op:"lt" as const,value:maximum,expected:[]}];
        for(const item of operatorCases){const {column,op,value}=item,condition={column,op,value},configured:WebsiteContent={...operatorContent,studioBuilders:{...operatorContent.studioBuilders!,reports:[{...operatorPreset,query:{...operatorPreset.query!,filters:item.source?[condition]:[],having:item.source?[]:[condition]}}]}};row=await cms.save(actor,"studio-builders",{version:row.version,content:configured});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});const audit=await db.auditLog.count(),result=await runStudioQuery(db as never,syntheticNative as never,"r-precision",{definitionVersion:String(row.publishedVersion)});assert.deepEqual(result.rows,item.expected);assert.deepEqual(result.nativeTotals,totals);assert.equal(await db.auditLog.count(),audit);assert.deepEqual(await counts(),before);}
        const orderSource=await cms.read(actor,"studio-builders"),orderContent=parseContent(orderSource.draft),first=orderContent.studioBuilders!.reports[0],pair=[first,{...first,id:"r-order-copy",title:"Order copy"}],ordered=moveReportView(pair,1,0),next:WebsiteContent={...orderContent,studioBuilders:{...orderContent.studioBuilders!,reports:ordered}};
        row=await cms.save(actor,"studio-builders",{version:row.version,content:next});assert.deepEqual((await new StudioBuildersService(db as never).read(actor)).reports.map(r=>r.id),[first.id]);row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(actor,"studio-builders","publish",{version:row.version});assert.deepEqual((await new StudioBuildersService(db as never).read(actor)).reports,ordered);assert.deepEqual((await runStudioQuery(db as never,syntheticNative as never,first.id,{})).rows,(await runStudioQuery(db as never,syntheticNative as never,"r-order-copy",{})).rows);assert.deepEqual(await counts(),before);
        assert.equal(JSON.stringify(rows),snapshot);assert.equal(Prisma.Decimal.precision,precision);assert.deepEqual(await counts(),before);await cms.transition(actor,"studio-builders","unpublish",{version:row.version});
      });

      await t.test("reviewed per-plan pause preserves cursors, assignment conditions and completed history across resume",async()=>{
        const prior=await cms.read(actor,"studio-builders"),counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),financial=await counts(),step={subject:"Synthetic paused-plan follow-up",days:1,type:"CALL" as const};
        const manual={id:"w-pause-manual",title:"Unassigned manual",enabled:true,assignment:"unassigned" as const,statuses:["NEW"],steps:[step]},event={id:"w-pause-created",title:"Assigned event",enabled:true,assignment:"assigned" as const,statuses:["NEW"],steps:[step],trigger:{kind:"lead-created" as const}},dailyPlan={id:"w-pause-daily",title:"Assigned daily",enabled:true,assignment:"assigned" as const,statuses:["INTERESTED"],steps:[step],trigger:{kind:"daily" as const,hourUtc:9}};
        const content:WebsiteContent={...draft("Individual workflow control"),body:"",studioBuilders:{...defaultStudioBuilders,workflows:[manual,event,dailyPlan]}};
        let saved=await cms.save(actor,"studio-builders",{version:prior.version,content});saved=await cms.transition(actor,"studio-builders","review",{version:saved.version});saved=await cms.transition(actor,"studio-builders","publish",{version:saved.version});const initialVersion=saved.publishedVersion!,publication=await db.cmsPageRevision.findUniqueOrThrow({where:{pageId_version:{pageId:saved.id,version:initialVersion}}}),base=publication.createdAt;
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic pause branch"}}),make=(name:string,status:"NEW"|"INTERESTED",assigned:boolean,date:Date)=>db.lead.create({data:{leadNumber:randomUUID(),fullName:name,mobile:"03120000000",status,branchId:branch.id,assignedUserId:assigned?staff.id:null,createdAt:date}});
        await db.userBranch.create({data:{userId:staff.id,branchId:branch.id}});
        const target=await make("Synthetic unassigned manual","NEW",false,new Date(+base-2000)),fresh=await make("Synthetic fresh manual","NEW",false,new Date(+base-1000)),assignedManual=await make("Synthetic assigned manual","NEW",true,new Date(+base-2000)),created=await make("Synthetic assigned event","NEW",true,new Date(+base+1000)),excluded=await make("Synthetic unassigned event","NEW",false,new Date(+base+2000)),daily=await make("Synthetic assigned daily","INTERESTED",true,new Date(+base-1000)),dailyExcluded=await make("Synthetic unassigned daily","INTERESTED",false,new Date(+base-1000));
        const svc=new StudioBuildersService(db as never),input={leadId:target.id,workflowId:manual.id,definitionVersion:initialVersion,mode:"preview"};assert.equal((await svc.execute(actor,input)).matched,true);assert.equal((await svc.execute(actor,{...input,leadId:assignedManual.id})).matched,false);await svc.execute(actor,{...input,mode:"run"});assert.equal(await db.followUp.count({where:{leadId:target.id}}),1);
        const now=new Date(+base+2*86400000);now.setUTCHours(12,0,0,0);await new StudioAutomationService(db as never).tick(now);assert.equal(await db.followUp.count({where:{leadId:created.id}}),1);assert.equal(await db.followUp.count({where:{leadId:excluded.id}}),0);assert.equal(await db.followUp.count({where:{leadId:daily.id}}),1);assert.equal(await db.followUp.count({where:{leadId:dailyExcluded.id}}),0);
        const paused:WebsiteContent={...content,studioBuilders:{...content.studioBuilders!,workflows:content.studioBuilders!.workflows.map(w=>({...w,enabled:false}))}};saved=await cms.save(actor,"studio-builders",{version:saved.version,content:paused});assert.equal((await svc.execute(actor,{...input,leadId:fresh.id})).matched,true);saved=await cms.transition(actor,"studio-builders","review",{version:saved.version});saved=await cms.transition(actor,"studio-builders","publish",{version:saved.version});const pausedVersion=saved.publishedVersion!,workBefore=await db.followUp.count(),cursorBefore=await db.systemSetting.findMany({where:{key:{startsWith:"studio.automation."}},orderBy:{key:"asc"}});
        const backlog=await make("Synthetic assigned backlog","NEW",true,new Date(+now+1000));await assert.rejects(svc.execute(actor,{...input,definitionVersion:pausedVersion,mode:"run"}),{status:409});await assert.rejects(svc.execute(actor,{...input,definitionVersion:pausedVersion}),{status:409});await assert.rejects(svc.execute(actor,{...input,mode:"run"}),{status:409});assert.equal((await new StudioAutomationService(db as never).tick(new Date(+now+86400000))).processed,0);assert.equal(await db.followUp.count(),workBefore);assert.deepEqual(await db.systemSetting.findMany({where:{key:{startsWith:"studio.automation."}},orderBy:{key:"asc"}}),cursorBefore);assert.equal((await svc.history(actor,target.id)).length,1);
        saved=await cms.save(actor,"studio-builders",{version:saved.version,content});saved=await cms.transition(actor,"studio-builders","review",{version:saved.version});saved=await cms.transition(actor,"studio-builders","publish",{version:saved.version});const resumedVersion=saved.publishedVersion!;await Promise.all([new StudioAutomationService(db as never).tick(new Date(+now+86400000)),new StudioAutomationService(db as never).tick(new Date(+now+86400000))]);assert.equal(await db.followUp.count({where:{leadId:backlog.id}}),1);assert.equal(await db.followUp.count({where:{leadId:created.id}}),1);assert.equal(await db.followUp.count({where:{leadId:daily.id}}),2);assert.equal((await svc.execute(actor,{...input,definitionVersion:resumedVersion,mode:"run"})).duplicate,true);assert.equal(await db.followUp.count({where:{leadId:target.id}}),1);const attempts=await Promise.all(Array.from({length:4},()=>svc.execute(actor,{...input,leadId:fresh.id,definitionVersion:resumedVersion,mode:"run"})));assert.equal(attempts.filter(r=>r.duplicate===false).length,1);assert.equal(await db.followUp.count({where:{leadId:fresh.id}}),1);assert.deepEqual(await counts(),financial);
        saved=await cms.transition(actor,"studio-builders","rollback",{version:saved.version,revision:prior.version});assert.deepEqual((saved.draft as unknown as WebsiteContent).studioBuilders,(prior.draft as unknown as WebsiteContent).studioBuilders);await cms.transition(actor,"studio-builders","unpublish",{version:saved.version});
      });
      await t.test("automation polls share their bounded budget across plans and isolate failed cursors",async()=>{
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic fair polling"}}),outside=await db.branch.create({data:{code:randomUUID(),name:"Synthetic outside fairness"}}),publisher=await db.user.create({data:{username:"fair-"+randomUUID(),email:randomUUID()+"@example.test",fullName:"Synthetic scoped publisher",passwordHash:"synthetic-no-login",status:"ACTIVE",defaultBranchId:branch.id}}),role=await db.role.create({data:{name:"SYN-FAIR-"+randomUUID()}}),permissions=["settings.manage","cms.publish","lead.view","lead.edit","followup.view","followup.create"];
        await db.userBranch.create({data:{userId:publisher.id,branchId:branch.id}});await db.userRole.create({data:{userId:publisher.id,roleId:role.id}});for(const code of permissions){const permission=await db.permission.upsert({where:{code},create:{code},update:{}});await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}const scoped:AuthUser={id:publisher.id,email:publisher.email,username:publisher.username,fullName:publisher.fullName,permissions,roleNames:[role.name],branchIds:[branch.id],defaultBranchId:branch.id,isSuperAdmin:false};
        const plan=(id:string,status:string,subject:string)=>({id,title:subject,statuses:[status],steps:[{subject,days:1,type:"CALL" as const}],trigger:{kind:"daily" as const,hourUtc:9}}),busy=plan("w-fair-busy","NEW","Synthetic busy fair plan"),failedPlan=plan("w-fair-failed","FOLLOW_UP","Synthetic failed fair plan"),later=plan("w-fair-later","INTERESTED","Synthetic later fair plan"),prior=await cms.read(actor,"studio-builders"),content:WebsiteContent={...draft("Fair bounded automation"),body:"",studioBuilders:{...defaultStudioBuilders,workflows:[busy,failedPlan,later]}};
        let saved=await cms.save(actor,"studio-builders",{version:prior.version,content});saved=await cms.transition(actor,"studio-builders","review",{version:saved.version});saved=await cms.transition(scoped,"studio-builders","publish",{version:saved.version});const base=(await db.cmsPageRevision.findUniqueOrThrow({where:{pageId_version:{pageId:saved.id,version:saved.publishedVersion!}}})).createdAt,createdAt=new Date(+base-1000),now=new Date(+base+2*86400000);now.setUTCHours(12,0,0,0);
        await db.lead.createMany({data:Array.from({length:30},()=>({leadNumber:randomUUID(),fullName:"Synthetic busy backlog",mobile:"03120000000",status:"NEW" as const,branchId:branch.id,createdAt}))});const failedLead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic failed cursor",mobile:"03120000000",status:"FOLLOW_UP",branchId:branch.id,createdAt}}),laterLead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic later turn",mobile:"03120000000",status:"INTERESTED",branchId:branch.id,createdAt}}),foreignLead=await db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic denied turn",mobile:"03120000000",status:"INTERESTED",branchId:outside.id,createdAt}}),failureKey="studio.automation."+createHash("sha256").update(JSON.stringify({...workflowExecutionShape(failedPlan),trigger:failedPlan.trigger})).digest("hex"),counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),financial=await counts();
        await db.$executeRawUnsafe(`CREATE FUNCTION public.synthetic_fair_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'StudioWorkflow' AND NEW."after"->>'workflowId' = 'w-fair-failed' THEN RAISE EXCEPTION 'SYNTHETIC_FAIR_FAIL'; END IF; RETURN NEW; END $$`);await db.$executeRawUnsafe('CREATE TRIGGER synthetic_fair_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_fair_failure()');
        try{const result=await new StudioAutomationService(db as never).tick(now);assert.equal(result.processed,20);assert.equal(result.failed,1);assert.equal(await db.followUp.count({where:{leadId:laterLead.id}}),1);assert.equal(await db.followUp.count({where:{subject:busy.steps[0].subject}}),19);assert.equal(await db.followUp.count({where:{leadId:failedLead.id}}),0);assert.equal(await db.followUp.count({where:{leadId:foreignLead.id}}),0);assert.equal(await db.systemSetting.findUnique({where:{key:failureKey}}),null);const resumed=await new StudioAutomationService(db as never).tick(now);assert.equal(resumed.processed,11);assert.equal(resumed.failed,1);assert.equal(await db.followUp.count({where:{subject:busy.steps[0].subject}}),30);assert.equal(await db.followUp.count({where:{leadId:laterLead.id}}),1);assert.equal(await db.systemSetting.findUnique({where:{key:failureKey}}),null);
        }finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_fair_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_fair_failure()');}
        const retry=await new StudioAutomationService(db as never).tick(now);assert.equal(retry.processed,1);assert.equal(retry.failed,0);assert.equal(await db.followUp.count({where:{leadId:failedLead.id}}),1);assert.equal((await new StudioAutomationService(db as never).tick(now)).processed,0);assert.equal(await db.followUp.count({where:{lead:{branchId:branch.id}}}),32);assert.deepEqual(await counts(),financial);await cms.transition(actor,"studio-builders","unpublish",{version:saved.version});
      });
      for(const schedule of ["weekly","monthly"] as const)await t.test(schedule+" UTC automation coalesces missed periods and preserves scoped retry safety across workers",async()=>{
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),before=await counts(),branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic weekly branch"}}),outside=await db.branch.create({data:{code:randomUUID(),name:"Synthetic weekly outside"}}),owner=await db.user.create({data:{username:"weekly-"+randomUUID(),email:randomUUID()+"@example.test",fullName:"Synthetic weekly publisher",passwordHash:"synthetic-no-login",status:"ACTIVE",defaultBranchId:branch.id}}),role=await db.role.create({data:{name:"SYN-WEEKLY-"+randomUUID()}}),permissions=["settings.manage","cms.publish","lead.view","lead.edit","followup.view","followup.create"];
        await db.userRole.create({data:{userId:owner.id,roleId:role.id}});await db.userBranch.create({data:{userId:owner.id,branchId:branch.id}});for(const code of permissions){const permission=await db.permission.upsert({where:{code},create:{code},update:{}});await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}
        const user:AuthUser={id:owner.id,email:owner.email,username:owner.username,fullName:owner.fullName,roleNames:[role.name],permissions,branchIds:[branch.id],defaultBranchId:branch.id,isSuperAdmin:false},plan={id:"w-"+schedule+"-accept",title:schedule+" acceptance",statuses:["NEW"],priorities:["HIGH"],steps:[{subject:"Synthetic "+schedule+" acceptance",days:2,type:"CALL" as const}],trigger:schedule==="weekly"?{kind:"weekly" as const,hourUtc:9,weekdayUtc:1}:{kind:"monthly" as const,hourUtc:9,dayOfMonth:31}},content:WebsiteContent={...draft("Weekly acceptance"),body:"",studioBuilders:{...defaultStudioBuilders,workflows:[plan]}};
        const prior=await cms.read(actor,"studio-builders");let row=await cms.save(actor,"studio-builders",{version:prior.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(user,"studio-builders","publish",{version:row.version});const base=(await db.cmsPageRevision.findUniqueOrThrow({where:{pageId_version:{pageId:row.id,version:row.publishedVersion!}}})).createdAt,slot=schedule==="monthly"?new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+1,0,9)):new Date(base);if(schedule==="weekly"){slot.setUTCHours(9,0,0,0);slot.setUTCDate(slot.getUTCDate()+(1-slot.getUTCDay()+7)%7);if(slot<=base)slot.setUTCDate(slot.getUTCDate()+7);}else if(slot<=base){slot.setUTCDate(1);slot.setUTCMonth(slot.getUTCMonth()+2,0);}
        const make=(createdAt:Date,priority:"LOW"|"HIGH"="HIGH",branchId=branch.id)=>db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic weekly lead",mobile:"03120000000",status:"NEW",priority,branchId,createdAt}}),early=await make(new Date(+slot-1000)),late=await make(new Date(+slot+1000)),low=await make(new Date(+slot-1000),"LOW"),foreign=await make(new Date(+slot-1000),"HIGH",outside.id),key="studio.automation."+createHash("sha256").update(JSON.stringify({...workflowExecutionShape(plan),trigger:plan.trigger})).digest("hex");
        assert.equal((await new StudioAutomationService(db as never).tick(new Date(+slot-1))).processed,0);assert.equal(await db.systemSetting.findUnique({where:{key}}),null);const attempts=await Promise.all([new StudioAutomationService(db as never).tick(slot),new StudioAutomationService(db as never).tick(slot)]);assert.equal(attempts.reduce((n,r)=>n+r.processed,0),1);assert.ok(attempts.every(r=>r.failed===0));assert.equal(await db.followUp.count({where:{leadId:early.id}}),1);assert.equal((await db.followUp.findFirstOrThrow({where:{leadId:early.id}})).dueAt.toISOString(),new Date(+slot+2*86400000).toISOString());for(const lead of [late,low,foreign])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),0);assert.equal((await new StudioAutomationService(db as never).tick(new Date(+slot+6*86400000))).processed,0);
        const missed=schedule==="monthly"?new Date(Date.UTC(slot.getUTCFullYear(),slot.getUTCMonth()+4,0,13)):new Date(+slot+21*86400000+4*3600000),retryLead=await make(new Date(+missed-5*3600000)),cursorBefore=(await db.systemSetting.findUniqueOrThrow({where:{key}})).value;
        await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_weekly_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'StudioWorkflow' THEN RAISE EXCEPTION 'SYNTHETIC_WEEKLY_FAIL'; END IF; RETURN NEW; END $$");await db.$executeRawUnsafe('CREATE TRIGGER synthetic_weekly_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_weekly_failure()');try{const failed=await new StudioAutomationService(db as never).tick(missed);assert.equal(failed.failed,1);assert.equal(failed.processed,0);assert.deepEqual((await db.systemSetting.findUniqueOrThrow({where:{key}})).value,cursorBefore);assert.equal(await db.followUp.count({where:{lead:{branchId:branch.id}}}),1);}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_weekly_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_weekly_failure()');}
        const recovered=await new StudioAutomationService(db as never).tick(missed);assert.equal(recovered.processed,3);assert.equal(recovered.failed,0);assert.equal(await db.followUp.count({where:{leadId:early.id}}),2);for(const lead of [late,retryLead])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),1);const laterDue=schedule==="monthly"?new Date(Date.UTC(slot.getUTCFullYear(),slot.getUTCMonth()+4,0,9)+2*86400000).toISOString():new Date(+slot+23*86400000).toISOString();assert.equal(await db.followUp.count({where:{lead:{branchId:branch.id},dueAt:new Date(laterDue)}}),3);for(const lead of [low,foreign])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),0);assert.equal((await new StudioAutomationService(db as never).tick(missed)).processed,0);const execution=await db.auditLog.findFirstOrThrow({where:{entity:"StudioWorkflow",entityId:retryLead.id}});assert.equal((execution.after as {trigger:string}).trigger,schedule);assert.deepEqual(await counts(),before);const moduleCursor=(await db.systemSetting.findUniqueOrThrow({where:{key}})).value,moduleFollowUps=await db.followUp.count();row=await cms.save(actor,"studio-builders",{version:row.version,content:{...content,studioBuilders:{...content.studioBuilders!,modules:{workflows:false,reports:true,dashboardCharts:true}}}});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(user,"studio-builders","publish",{version:row.version});assert.equal((await new StudioAutomationService(db as never).tick(new Date(+missed+7*86400000))).processed,0);assert.deepEqual((await db.systemSetting.findUniqueOrThrow({where:{key}})).value,moduleCursor);row=await cms.save(actor,"studio-builders",{version:row.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(user,"studio-builders","publish",{version:row.version});assert.equal((await new StudioAutomationService(db as never).tick(missed)).processed,0);assert.equal(await db.followUp.count(),moduleFollowUps);assert.deepEqual((await db.systemSetting.findUniqueOrThrow({where:{key}})).value,moduleCursor);await cms.transition(actor,"studio-builders","unpublish",{version:row.version});assert.equal((await new StudioAutomationService(db as never).tick(new Date(+missed+7*86400000))).processed,0);
      });

      await t.test("reviewed priority conditions apply to manual, event and daily plans with scoped duplicate safety",async()=>{
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),before=await counts();
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic priority branch"}}),outside=await db.branch.create({data:{code:randomUUID(),name:"Synthetic priority outside"}}),owner=await db.user.create({data:{username:"priority-"+randomUUID(),email:randomUUID()+"@example.test",fullName:"Synthetic priority publisher",passwordHash:"synthetic-no-login",status:"ACTIVE",defaultBranchId:branch.id}}),role=await db.role.create({data:{name:"SYN-PRIORITY-"+randomUUID()}}),permissions=["settings.manage","cms.publish","lead.view","lead.edit","followup.view","followup.create"];
        await db.userRole.create({data:{userId:owner.id,roleId:role.id}});await db.userBranch.create({data:{userId:owner.id,branchId:branch.id}});for(const code of permissions){const permission=await db.permission.upsert({where:{code},create:{code},update:{}});await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}
        const user:AuthUser={id:owner.id,email:owner.email,username:owner.username,fullName:owner.fullName,roleNames:[role.name],permissions,branchIds:[branch.id],defaultBranchId:branch.id,isSuperAdmin:false},makePlan=(id:string,trigger?:{kind:"lead-created"|"lead-status-changed"}|{kind:"daily";hourUtc:number})=>({id,title:"Synthetic priority "+id,statuses:["NEW"],priorities:["HIGH","URGENT"],steps:[{subject:"Synthetic priority "+id,days:1,type:"CALL" as const}],...(trigger?{trigger}:{})}),manual=makePlan("w-priority-manual"),createdPlan=makePlan("w-priority-created",{kind:"lead-created"}),statusPlan=makePlan("w-priority-status",{kind:"lead-status-changed"}),daily=makePlan("w-priority-daily",{kind:"daily",hourUtc:9});
        const content:WebsiteContent={...draft("Priority workflows"),body:"",studioBuilders:{...defaultStudioBuilders,workflows:[manual,createdPlan,statusPlan,daily]}};
        const prior=await cms.read(actor,"studio-builders");let row=await cms.save(actor,"studio-builders",{version:prior.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(user,"studio-builders","publish",{version:row.version});const base=(await db.cmsPageRevision.findUniqueOrThrow({where:{pageId_version:{pageId:row.id,version:row.publishedVersion!}}})).createdAt;
        const make=(priority:"LOW"|"MEDIUM"|"HIGH"|"URGENT",offset:number,branchId=branch.id)=>db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic priority lead",mobile:"03120000000",status:"NEW",priority,branchId,createdAt:new Date(+base+offset)}}),manualLead=await make("MEDIUM",-3000),created=await make("URGENT",1000),changed=await make("HIGH",-2000),dailyLead=await make("HIGH",-1000),low=await make("LOW",2000),foreign=await make("HIGH",1000,outside.id),svc=new StudioBuildersService(db as never),input={leadId:manualLead.id,workflowId:manual.id,definitionVersion:row.publishedVersion!,mode:"preview"};
        const readCounts=await Promise.all([db.followUp.count(),db.auditLog.count()]);assert.equal((await svc.execute(user,input)).matched,false);assert.equal((await svc.execute(user,{...input,mode:"run"})).matched,false);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),readCounts);await assert.rejects(svc.execute({...user,permissions:["lead.view"]},input),{status:403});await assert.rejects(svc.execute(user,{...input,leadId:foreign.id}),{status:404});
        await db.lead.update({where:{id:manualLead.id},data:{priority:"HIGH"}});assert.equal((await svc.execute(user,input)).matched,true);const outcomes=await Promise.all(Array.from({length:4},()=>svc.execute(user,{...input,mode:"run"})));assert.equal(outcomes.filter(r=>r.duplicate===false).length,1);assert.equal(await db.followUp.count({where:{leadId:manualLead.id,subject:manual.steps[0].subject}}),1);
        await db.auditLog.create({data:{action:"STATUS",entity:"Lead",entityId:changed.id,before:{status:"FOLLOW_UP"},after:{status:"NEW"},createdAt:new Date(+base+3000)}});const now=new Date(+base+2*86400000);now.setUTCHours(12,0,0,0);assert.equal((await new StudioAutomationService(db as never).tick(now)).failed,0);
        assert.equal(await db.followUp.count({where:{leadId:created.id,subject:createdPlan.steps[0].subject}}),1);assert.equal(await db.followUp.count({where:{leadId:changed.id,subject:statusPlan.steps[0].subject}}),1);assert.equal(await db.followUp.count({where:{subject:daily.steps[0].subject,lead:{branchId:branch.id}}}),4);assert.equal(await db.followUp.count({where:{leadId:dailyLead.id,subject:daily.steps[0].subject}}),1);for(const lead of [low,foreign])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),0);
        const completed=await db.followUp.count();assert.equal((await new StudioAutomationService(db as never).tick(now)).processed,0);assert.equal(await db.followUp.count(),completed);assert.deepEqual(await counts(),before);await cms.transition(actor,"studio-builders","unpublish",{version:row.version});
      });

      await t.test("conditional follow-up paths use locked lead state and retain atomic event retries",async()=>{
        const branch=await db.branch.create({data:{code:randomUUID(),name:"Synthetic conditional paths"}}),outside=await db.branch.create({data:{code:randomUUID(),name:"Synthetic path outside"}}),owner=await db.user.create({data:{username:"paths-"+randomUUID(),email:randomUUID()+"@example.test",fullName:"Synthetic path publisher",passwordHash:"synthetic-no-login",status:"ACTIVE",defaultBranchId:branch.id}}),role=await db.role.create({data:{name:"SYN-PATH-"+randomUUID()}}),permissions=["settings.manage","cms.publish","lead.view","lead.edit","followup.view","followup.create"];
        await db.userRole.create({data:{userId:owner.id,roleId:role.id}});await db.userBranch.create({data:{userId:owner.id,branchId:branch.id}});for(const code of permissions){const permission=await db.permission.upsert({where:{code},create:{code},update:{}});await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}const user:AuthUser={id:owner.id,email:owner.email,username:owner.username,fullName:owner.fullName,permissions,roleNames:[role.name],branchIds:[branch.id],defaultBranchId:branch.id,isSuperAdmin:false},svc=new StudioBuildersService(db as never),finance=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]);
        const steps=(prefix:string)=>[{subject:prefix+" HIGH",days:0,type:"CALL" as const,when:{statuses:["NEW"],priorities:["HIGH"],assignment:"unassigned" as const}},{subject:prefix+" LOW",days:2,type:"MEETING" as const,when:{priorities:["LOW"],assignment:"unassigned" as const}}];const content:WebsiteContent={...draft("Synthetic conditional paths"),body:"",studioBuilders:{...defaultStudioBuilders,workflows:[{id:"w-path-manual",title:"Manual paths",statuses:["NEW"],steps:steps("MANUAL")},{id:"w-path-event",title:"Event paths",statuses:["NEW"],trigger:{kind:"lead-created"},steps:steps("EVENT")},{id:"w-path-daily",title:"Daily paths",statuses:["NEW"],trigger:{kind:"daily",hourUtc:9},steps:steps("DAILY")}]}};
        let row:{version:number;publishedVersion:number|null}=await cms.read(actor,"studio-builders");row=await cms.save(actor,"studio-builders",{version:row.version,content});row=await cms.transition(actor,"studio-builders","review",{version:row.version});row=await cms.transition(user,"studio-builders","publish",{version:row.version});const start=new Date(Date.now()+1000),slot=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth(),start.getUTCDate()+1,9));
        const make=(priority:"HIGH"|"LOW"|"MEDIUM",extra={})=>db.lead.create({data:{leadNumber:randomUUID(),fullName:"Synthetic path "+priority,mobile:"03120000000",branchId:branch.id,priority,createdAt:start,...extra}}),high=await make("HIGH"),low=await make("LOW"),none=await make("MEDIUM"),foreign=await make("HIGH",{branchId:outside.id}),assigned=await make("HIGH",{assignedUserId:owner.id});const input={leadId:high.id,workflowId:"w-path-manual",definitionVersion:row.publishedVersion!,mode:"preview"};const before=await Promise.all([db.followUp.count(),db.auditLog.count()]);const preview=await svc.execute(user,input);assert.deepEqual(preview.steps?.map(s=>s.subject),["MANUAL HIGH"]);assert.deepEqual((await svc.execute(user,{...input,leadId:low.id})).steps?.map(s=>s.subject),["MANUAL LOW"]);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),before);for(const lead of [none,assigned])assert.equal((await svc.execute(user,{...input,leadId:lead.id,mode:"run"})).matched,false);assert.equal(await db.auditLog.count(),before[1]);await assert.rejects(svc.execute(user,{...input,leadId:foreign.id}),{status:404});await assert.rejects(svc.execute({...user,permissions:["lead.view"]},input),{status:403});
        const writes=await Promise.all(Array.from({length:4},()=>svc.execute(user,{...input,mode:"run"})));assert.equal(writes.filter(r=>r.duplicate===false).length,1);assert.equal(await db.followUp.count({where:{leadId:high.id,subject:"MANUAL HIGH"}}),1);await db.lead.update({where:{id:high.id},data:{priority:"LOW"}});assert.equal((await svc.execute(user,{...input,mode:"run"})).duplicate,true);assert.equal(await db.followUp.count({where:{leadId:high.id,subject:"MANUAL LOW"}}),0);await db.lead.update({where:{id:high.id},data:{priority:"HIGH"}});await svc.execute(user,{...input,leadId:low.id,mode:"run"});
        await Promise.all([new StudioAutomationService(db as never).tick(new Date(+start+100)),new StudioAutomationService(db as never).tick(new Date(+start+100))]);for(const [lead,subject] of [[high,"EVENT HIGH"],[low,"EVENT LOW"]] as const)assert.equal(await db.followUp.count({where:{leadId:lead.id,subject}}),1);for(const lead of [none,assigned,foreign])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),0);
        await Promise.all([new StudioAutomationService(db as never).tick(slot),new StudioAutomationService(db as never).tick(slot)]);for(const [lead,subject] of [[high,"DAILY HIGH"],[low,"DAILY LOW"]] as const)assert.equal(await db.followUp.count({where:{leadId:lead.id,subject}}),1);for(const lead of [none,assigned,foreign])assert.equal(await db.followUp.count({where:{leadId:lead.id}}),0);assert.equal((await svc.history(user,none.id)).length,0);
        const retry=await make("HIGH",{createdAt:new Date(+slot+1000)}),cursor=JSON.stringify(await db.systemSetting.findMany({where:{key:{startsWith:"studio.automation."}},orderBy:{key:"asc"}}));await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_path_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity = 'StudioWorkflow' THEN RAISE EXCEPTION 'SYNTHETIC_PATH_FAIL'; END IF; RETURN NEW; END $$");await db.$executeRawUnsafe('CREATE TRIGGER synthetic_path_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_path_audit_failure()');try{assert.ok((await new StudioAutomationService(db as never).tick(new Date(+slot+2000))).failed>0);assert.equal(await db.followUp.count({where:{leadId:retry.id}}),0);assert.equal(JSON.stringify(await db.systemSetting.findMany({where:{key:{startsWith:"studio.automation."}},orderBy:{key:"asc"}})),cursor);}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_path_audit ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_path_audit_failure()');}await new StudioAutomationService(db as never).tick(new Date(+slot+2000));assert.equal(await db.followUp.count({where:{leadId:retry.id,subject:"EVENT HIGH"}}),1);assert.equal((await new StudioAutomationService(db as never).tick(new Date(+slot+2000))).processed,0);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.storedDocument.count()]),finance);await cms.transition(actor,"studio-builders","unpublish",{version:row.version});
      });

      await t.test("private reusable templates retain reviewed revisions and media without making library-only artwork public",async()=>{
        const financial=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]);const empty:WebsiteContent={...draft("Template library"),body:"",summary:"",library:[]};let lib=await cms.save(actor,"studio-library",{version:0,content:empty});
        const uploaded=await documents.upload(file,{entityType:"cmsPage",entityId:lib.id},req),art=await media.add({documentId:uploaded.id,alt:"Synthetic reusable artwork"},req);const leaf:WebsiteContent={...draft("Synthetic reusable page"),image:"/api/public/website/media/"+art.id,imageAlt:"Synthetic reusable artwork"};const content:WebsiteContent={...empty,library:[{id:"t-page",name:"Reusable page",kind:"page",content:leaf}]};await assert.rejects(cms.save(editor,"studio-library",{version:lib.version,content}),{status:403});await assert.rejects(cms.save(actor,"public-library",{version:0,content}),{status:400});await assert.rejects(cms.save(actor,"studio-library",{version:lib.version,content:{...content,library:[{...content.library![0],content:{...leaf,image:"/api/public/website/media/missing"}}]}}),{status:400});
        lib=await cms.save(actor,"studio-library",{version:lib.version,content});lib=await cms.transition(actor,"studio-library","review",{version:lib.version});lib=await cms.transition(actor,"studio-library","publish",{version:lib.version});const version=lib.publishedVersion!;await assert.rejects(cms.publicPage("studio-library"),{status:404});assert.equal((await cms.publicPages()).some(p=>p.slug==="studio-library"),false);assert.equal((await cms.list(editor)).some(p=>p.slug==="studio-library"),false);await assert.rejects(cms.read(editor,"studio-library"),{status:403});await assert.rejects(publicApi.media(art.id,{setHeader(){}} as never),{status:404});
        const target="synthetic-template-"+randomUUID();let copy=await cms.save(actor,target,{version:0,content:leaf});await assert.rejects(publicApi.media(art.id,{setHeader(){}} as never),{status:404});copy=await cms.transition(actor,target,"review",{version:copy.version});copy=await cms.transition(actor,target,"publish",{version:copy.version});let bytes:Buffer|undefined;await publicApi.media(art.id,{setHeader(){},send(value:Buffer){bytes=value;}} as never);assert.ok(bytes?.length);
        lib=await cms.save(actor,"studio-library",{version:lib.version,content:{...content,library:[{...content.library![0],name:"Private renamed draft"}]}});assert.equal(((await cms.publicPage(target)).content).title,leaf.title);lib=await cms.transition(actor,"studio-library","rollback",{version:lib.version,revision:version});assert.equal(lib.reviewState,"DRAFT");assert.equal(lib.publishedVersion,version);await cms.transition(actor,target,"unpublish",{version:copy.version});await assert.rejects(publicApi.media(art.id,{setHeader(){}} as never),{status:404});await assert.rejects(media.remove(art.id,req),{status:400});await cms.transition(actor,"studio-library","unpublish",{version:lib.version});assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]),financial);
      });

      await t.test("gallery order is reviewed, uses registered media and restores without business writes",async()=>{
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]),before=await counts(),gallerySlug="synthetic-gallery-"+randomUUID(),legacy=draft("Gallery page");let saved=await cms.save(editor,gallerySlug,{version:0,content:legacy});saved=await cms.transition(editor,gallerySlug,"review",{version:saved.version});saved=await cms.transition(actor,gallerySlug,"publish",{version:saved.version});const legacyVersion=saved.version;
        const gallery:WebsiteContent={...legacy,sections:[{id:"photos",title:"Travel photos",description:"Synthetic only",visible:true,layout:"gallery",cards:["First","Second"].map(title=>({title,text:"Caption",image:"/api/public/website/media/"+image.id,imageAlt:title+" photograph",href:"",label:""}))}]};saved=await cms.save(editor,gallerySlug,{version:saved.version,content:gallery});assert.equal((await cms.publicPage(gallerySlug)).content.sections.length,0);await assert.rejects(cms.transition(editor,gallerySlug,"publish",{version:saved.version}),{status:403});saved=await cms.transition(editor,gallerySlug,"review",{version:saved.version});saved=await cms.transition(actor,gallerySlug,"publish",{version:saved.version});
        const {moveWebsiteCard}=await import("../../../../packages/config/website-content.cjs");const reordered:WebsiteContent={...gallery,sections:[{...gallery.sections[0],cards:moveWebsiteCard(gallery.sections[0].cards,1,0)}]},prior=saved.version;saved=await cms.save(editor,gallerySlug,{version:saved.version,content:reordered});assert.equal((await cms.publicPage(gallerySlug)).content.sections[0].cards[0].title,"First");await assert.rejects(cms.save(editor,gallerySlug,{version:prior,content:gallery}),{status:409});await assert.rejects(cms.save(editor,gallerySlug,{version:saved.version,content:{...gallery,sections:[{...gallery.sections[0],cards:[{...gallery.sections[0].cards[0],image:"/api/public/website/media/missing-gallery-image"}]}]}}),{status:400});saved=await cms.transition(editor,gallerySlug,"review",{version:saved.version});saved=await cms.transition(actor,gallerySlug,"publish",{version:saved.version});assert.equal((await cms.publicPage(gallerySlug)).content.sections[0].cards[0].title,"Second");
        saved=await cms.transition(editor,gallerySlug,"rollback",{version:saved.version,revision:legacyVersion});assert.equal((saved.draft as unknown as WebsiteContent).sections.length,0);assert.equal((await cms.publicPage(gallerySlug)).content.sections[0].layout,"gallery");saved=await cms.transition(editor,gallerySlug,"review",{version:saved.version});saved=await cms.transition(actor,gallerySlug,"publish",{version:saved.version});assert.equal((await cms.publicPage(gallerySlug)).content.sections.length,0);await cms.transition(actor,gallerySlug,"unpublish",{version:saved.version});assert.deepEqual(await counts(),before);
      });
      await t.test("FAQ sections share review, stale-write denial and revision rollback without business writes",async()=>{
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]),before=await counts(),faqSlug="synthetic-faq-"+randomUUID(),legacy=draft("Synthetic FAQ page");let saved=await cms.save(editor,faqSlug,{version:0,content:legacy});saved=await cms.transition(editor,faqSlug,"review",{version:saved.version});saved=await cms.transition(actor,faqSlug,"publish",{version:saved.version});const legacyVersion=saved.version;
        const faq:WebsiteContent={...legacy,sections:[{id:"travel-questions",title:"Travel questions",description:"Synthetic answers",visible:true,layout:"faq",cards:[{title:"How do I request a quotation?",text:"Contact our desk for confirmation.",image:"",imageAlt:"",href:"/contact",label:"Contact"}]}]};
        saved=await cms.save(editor,faqSlug,{version:saved.version,content:faq});assert.equal((await cms.publicPage(faqSlug)).content.sections.length,0);await assert.rejects(cms.transition(editor,faqSlug,"publish",{version:saved.version}),{status:403});await assert.rejects(cms.transition(actor,faqSlug,"publish",{version:saved.version}),{status:409});saved=await cms.transition(editor,faqSlug,"review",{version:saved.version});saved=await cms.transition(actor,faqSlug,"publish",{version:saved.version});assert.deepEqual((await cms.publicPage(faqSlug)).content.sections,faq.sections);
        await assert.rejects(cms.save(editor,faqSlug,{version:saved.version-1,content:legacy}),{status:409});await assert.rejects(cms.save(editor,faqSlug,{version:saved.version,content:{...faq,sections:[{...faq.sections[0],cards:[{...faq.sections[0].cards[0],text:""}]}]}}),{status:400});await assert.rejects(cms.read(stranger,faqSlug),{status:403});
        saved=await cms.transition(editor,faqSlug,"rollback",{version:saved.version,revision:legacyVersion});assert.equal((saved.draft as unknown as WebsiteContent).sections.length,0);assert.equal((await cms.publicPage(faqSlug)).content.sections[0].layout,"faq");saved=await cms.transition(editor,faqSlug,"review",{version:saved.version});saved=await cms.transition(actor,faqSlug,"publish",{version:saved.version});assert.equal((await cms.publicPage(faqSlug)).content.sections.length,0);await cms.transition(actor,faqSlug,"unpublish",{version:saved.version});assert.deepEqual(await counts(),before);
      });
      await t.test("media search pages, scoped usage and audited alternative-text compare-and-save preserve existing pages",async()=>{
        const term="SYN-SEARCH-"+randomUUID(),docs=Array.from({length:51},()=>({id:randomUUID(),fileName:"synthetic-search.webp",mimeType:"image/webp",sizeBytes:1,storageKey:"synthetic-never-read",entityType:"cmsPage"}));await db.storedDocument.createMany({data:docs});await db.cmsMedia.createMany({data:docs.map((d,i)=>({id:randomUUID(),documentId:d.id,alt:term+" "+i}))});const first=await media.list(req,term),second=await media.list(req,term,first.at(-1)!.id);assert.equal(first.length,50);assert.equal(second.length,1);assert.equal(new Set([...first,...second].map(m=>m.id)).size,51);await assert.rejects(media.list(req,"x".repeat(81)),{status:400});await assert.rejects(media.list(req,"","bad/id"),{status:400});
        const chosen=first[0],leaf:WebsiteContent={...draft("Usage page"),image:"/api/public/website/media/"+chosen.id,imageAlt:"Page-specific alternative"},publicSlug="synthetic-usage-"+randomUUID();let publicRow=await cms.save(actor,publicSlug,{version:0,content:leaf});publicRow=await cms.transition(actor,publicSlug,"review",{version:publicRow.version});publicRow=await cms.transition(actor,publicSlug,"publish",{version:publicRow.version});const library=await cms.read(actor,"studio-library");const libraryContent:WebsiteContent={...draft("Private usage"),body:"",summary:"",library:[{id:"t-usage",name:"Private usage",kind:"page",content:leaf}]};await cms.save(actor,"studio-library",{version:library.version,content:libraryContent});
        const {websiteMediaUsage}=await import("./website-media-usage");const counts=await Promise.all([db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]);const adminUsage=await websiteMediaUsage(db as never,actor,chosen.id),editorUsage=await websiteMediaUsage(db as never,editor,chosen.id);assert.ok(adminUsage.pages.some(p=>p.slug==="studio-library"));assert.equal(editorUsage.pages.some(p=>p.slug==="studio-library"),false);const usage=editorUsage.pages.find(p=>p.slug===publicSlug)!;assert.equal(usage.draft,true);assert.equal(usage.published,true);assert.ok(usage.revisions>=3);await assert.rejects(websiteMediaUsage(db as never,stranger,chosen.id),{status:403});assert.deepEqual(await Promise.all([db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]),counts);
        await assert.rejects(media.updateAlt(chosen.id,{alt:"No",expectedAlt:chosen.alt},{user:{...editor,permissions:["cms.view"]}} as never),{status:403});await media.updateAlt(chosen.id,{alt:"Corrected library alternative",expectedAlt:chosen.alt},req);await assert.rejects(media.updateAlt(chosen.id,{alt:"Stale",expectedAlt:chosen.alt},req),{status:409});assert.equal((await cms.publicPage(publicSlug)).content.imageAlt,"Page-specific alternative");await assert.rejects(media.remove(chosen.id,req),{status:400});
        await db.$executeRawUnsafe("CREATE FUNCTION public.synthetic_media_alt_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'cms.media.alt' THEN RAISE EXCEPTION 'SYNTHETIC_MEDIA_ALT_FAIL'; END IF; RETURN NEW; END $$");await db.$executeRawUnsafe('CREATE TRIGGER synthetic_media_alt BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION public.synthetic_media_alt_failure()');try{await assert.rejects(media.updateAlt(chosen.id,{alt:"Must roll back",expectedAlt:"Corrected library alternative"},req));assert.equal((await db.cmsMedia.findUniqueOrThrow({where:{id:chosen.id}})).alt,"Corrected library alternative");}finally{await db.$executeRawUnsafe('DROP TRIGGER synthetic_media_alt ON "AuditLog"');await db.$executeRawUnsafe('DROP FUNCTION public.synthetic_media_alt_failure()');}await db.cmsPageRevision.createMany({data:Array.from({length:1000},(_,i)=>({pageId:publicRow.id,version:1000+i,action:"SYNTHETIC_BUDGET",userId:staff.id,content:{...leaf,body:"x".repeat(9000)} as Prisma.InputJsonValue}))});await assert.rejects(websiteMediaUsage(db as never,actor,chosen.id),{status:400});await cms.transition(actor,publicSlug,"unpublish",{version:publicRow.version});assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]),counts.slice(1));
      });

      await t.test("inquiry form definitions share CMS publication, permissions and restoration without lead writes",async()=>{
        const slug="site-settings";
        const base:WebsiteContent={...draft("Synthetic form settings"),settings:{companyName:"Synthetic forms",tagline:"",email:"",phones:[],address:"",whatsapp:"",logo:"",logoAlt:"",nav:[],social:[],announcement:"",seoTitle:"",seoDescription:""}};
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]);const before=await counts();
        const existing=await db.cmsPage.findUnique({where:{slug}});
        let saved=await cms.save(actor,slug,{version:existing?.version??0,content:base});
        saved=await cms.transition(editor,slug,"review",{version:saved.version});saved=await cms.transition(actor,slug,"publish",{version:saved.version});const legacy=saved.version;
        const forms:WebsiteContent={...base,settings:{...base.settings!,inquiryForms:[{service:"umrah",title:"Preferences",questions:[{id:"q-room",kind:"select",label:"Room arrangement",required:true,options:["Twin","Triple"]}]}]}};
        saved=await cms.save(editor,slug,{version:saved.version,content:forms});assert.equal((await cms.publicPage(slug)).content.settings!.inquiryForms,undefined);
        await assert.rejects(cms.transition(editor,slug,"publish",{version:saved.version}),{status:403});
        await assert.rejects(cms.transition(actor,slug,"publish",{version:saved.version}),{status:409});
        saved=await cms.transition(editor,slug,"review",{version:saved.version});saved=await cms.transition(actor,slug,"publish",{version:saved.version});
        assert.deepEqual((await cms.publicPage(slug)).content.settings!.inquiryForms,forms.settings!.inquiryForms);
        const bad=JSON.parse(JSON.stringify(forms));bad.settings.inquiryForms[0].questions[0].kind="file";
        await assert.rejects(cms.save(editor,slug,{version:saved.version,content:bad}),{status:400});
        saved=await cms.transition(editor,slug,"rollback",{version:saved.version,revision:legacy});
        assert.equal((saved.draft as unknown as WebsiteContent).settings!.inquiryForms,undefined);assert.equal(saved.reviewState,"DRAFT");assert.deepEqual((await cms.publicPage(slug)).content.settings!.inquiryForms,forms.settings!.inquiryForms);
        saved=await cms.transition(editor,slug,"review",{version:saved.version});await cms.transition(actor,slug,"publish",{version:saved.version});
        assert.equal((await cms.publicPage(slug)).content.settings!.inquiryForms,undefined);assert.deepEqual(await counts(),before);
      });
      await t.test("central themes use existing draft/review/publication/revisions without financial writes",async()=>{
        const themeSlug="site-settings";
        const settings={companyName:"Synthetic theme",tagline:"",email:"",phones:[],address:"",whatsapp:"",logo:"",logoAlt:"",nav:[],social:[],announcement:"",seoTitle:"",seoDescription:""};
        const legacy:WebsiteContent={...draft("Synthetic central settings"),settings};
        const counts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count()]);const before=await counts();
        await assert.rejects(cms.save(actor,"synthetic-theme-"+randomUUID(),{version:0,content:legacy}),{status:400});
        const existingTheme=await db.cmsPage.findUnique({where:{slug:themeSlug}});
        let saved=await cms.save(actor,themeSlug,{version:existingTheme?.version ?? 0,content:legacy});
        saved=await cms.transition(editor,themeSlug,"review",{version:saved.version});saved=await cms.transition(actor,themeSlug,"publish",{version:saved.version});const legacyVersion=saved.version;
        const themed:WebsiteContent={...legacy,settings:{...settings,theme:{palette:"ocean",corners:"square",spacing:"compact",workspaceAccent:"forest",fontFamily:"serif",textSize:"large",cardShadow:"none"}}};
        saved=await cms.save(editor,themeSlug,{version:saved.version,content:themed});
        assert.equal((await cms.publicPage(themeSlug)).content.settings!.theme,undefined);
        await assert.rejects(cms.transition(editor,themeSlug,"publish",{version:saved.version}),{status:403});
        await assert.rejects(cms.transition(actor,themeSlug,"publish",{version:saved.version}),{status:409});
        saved=await cms.transition(editor,themeSlug,"review",{version:saved.version});saved=await cms.transition(actor,themeSlug,"publish",{version:saved.version});
        assert.deepEqual((await cms.publicPage(themeSlug)).content.settings!.theme,themed.settings!.theme);
        const bad=JSON.parse(JSON.stringify(themed));bad.settings.theme.palette="url(https://example.test)";
        await assert.rejects(cms.save(editor,themeSlug,{version:saved.version,content:bad}),{status:400});
        for(const key of ["fontFamily","textSize","cardShadow"]){const invalid=JSON.parse(JSON.stringify(themed));invalid.settings.theme[key]="url(https://example.test/untrusted)";await assert.rejects(cms.save(editor,themeSlug,{version:saved.version,content:invalid}),{status:400});}
        const beforeVersion=saved.version;saved=await cms.save(editor,themeSlug,{version:saved.version,content:{...themed,settings:{...settings,theme:{...themed.settings!.theme!,palette:"forest"}}}});
        assert.equal((await cms.publicPage(themeSlug)).content.settings!.theme!.palette,"ocean");
        await assert.rejects(cms.save(editor,themeSlug,{version:beforeVersion,content:legacy}),{status:409});
        saved=await cms.transition(editor,themeSlug,"rollback",{version:saved.version,revision:legacyVersion});
        assert.equal((saved.draft as unknown as WebsiteContent).settings!.theme,undefined);assert.equal(saved.reviewState,"DRAFT");assert.equal((await cms.publicPage(themeSlug)).content.settings!.theme!.palette,"ocean");
        saved=await cms.transition(editor,themeSlug,"review",{version:saved.version});await cms.transition(actor,themeSlug,"publish",{version:saved.version});
        assert.equal((await cms.publicPage(themeSlug)).content.settings!.theme,undefined);assert.deepEqual(await counts(),before);
      });
    } finally {
      for (const [key, v] of previous) {
        if (v === undefined) delete process.env[key];
        else process.env[key] = v;
      }
      await db.$disconnect();
    }
  },
);
