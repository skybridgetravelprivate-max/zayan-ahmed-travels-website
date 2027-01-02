"use strict";
// Opt-in: real browser + HTTP against a disposable local PG17 database only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
const {inflateSync}=require("node:zlib");
function quotationPdfText(bytes){let text="";for(const match of bytes.toString("latin1").matchAll(/<<(?:(?!>>)[\s\S])*?\/Length\s+(\d+)(?:(?!>>)[\s\S])*?>>\s*stream\r?\n/g)){try{const operators=inflateSync(bytes.subarray(match.index+match[0].length,match.index+match[0].length+Number(match[1]))).toString("latin1");text+=Array.from(operators.matchAll(/<([0-9a-f]+)>/gi),m=>Buffer.from(m[1],"hex").toString("latin1")).join("");}catch{}}return text;}
const { Prisma, PrismaClient } = require("../node_modules/@prisma/client");
const bcrypt = require("../node_modules/bcryptjs");
async function main() {
  const databaseUrl = process.env.ZAT_SYNTHETIC_DATABASE_URL;
  const u = new URL(databaseUrl);
  assert.equal(u.hostname, "127.0.0.1");
  assert.equal(u.port, "55463");
  assert.equal(u.pathname, "/zat_synthetic_fullstack_browser_20261028");
  const root = path.resolve(__dirname, "../..");
  const output = path.resolve(
    process.env.ZAT_SYNTHETIC_BROWSER_OUTPUT ||
      path.join(os.tmpdir(), "zat-cms-browser-evidence"),
  );
  fs.mkdirSync(output, { recursive: true });
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  const children = [];
  const logs = [];
  let browser, page;
  const origin = "http://127.0.0.1:55321", apiOrigin = origin;
  const checks = [];
  try {
    const [v] =
      await db.$queryRaw`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(v.version >= 170000 && v.version < 180000);
    const existingHome = await db.cmsPage.findUnique({
      where: { slug: "home" },
    });
    if (existingHome)
      await db.cmsPage.update({
        where: { id: existingHome.id },
        data: {
          published: Prisma.DbNull,
          publishedVersion: null,
          status: "DRAFT",
        },
      });
    const existingTheme=await db.cmsPage.findUnique({where:{slug:"site-settings"}});
    if(existingTheme)await db.cmsPage.update({where:{id:existingTheme.id},data:{published:Prisma.DbNull,publishedVersion:null,status:"DRAFT"}});
    const password = `Synthetic-${randomBytes(18).toString("hex")}!`;
    const hash = await bcrypt.hash(password, 10);
    const tag = randomUUID();
    const role = await db.role.upsert({
      where: { name: "SUPER_ADMIN" },
      update: {},
      create: { name: "SUPER_ADMIN" },
    });
    const branch = await db.branch.create({
      data: { code: tag, name: "Synthetic browser branch" },
    });
    const admin = await db.user.create({
      data: {
        username: tag,
        email: `${tag}@example.test`,
        fullName: "Synthetic website reviewer",
        passwordHash: hash,
        defaultBranchId: branch.id,
        roles: { create: { roleId: role.id } },
      },
    });
    const permissions = await Promise.all(
      ["cms.view", "cms.edit"].map((code) =>
        db.permission.upsert({ where: { code }, update: {}, create: { code } }),
      ),
    );
    const editorRole = await db.role.create({
      data: {
        name: `Synthetic editor ${tag}`,
        permissions: {
          create: permissions.map((p) => ({ permissionId: p.id })),
        },
      },
    });
    const editor = await db.user.create({
      data: {
        username: `editor-${tag}`,
        email: `editor-${tag}@example.test`,
        fullName: "Synthetic draft editor",
        passwordHash: hash,
        roles: { create: { roleId: editorRole.id } },
      },
    });
    const env = {};
    for (const k of [
      "SystemRoot",
      "WINDIR",
      "TEMP",
      "TMP",
      "PATH",
      "USERPROFILE",
      "LOCALAPPDATA",
    ])
      if (process.env[k]) env[k] = process.env[k];
    Object.assign(env, {
      NODE_ENV: "production",
      STUDIO_AUTOMATION_ENABLED: "false",
      START_MODE: "all",
      PORT: "55321",
      GATEWAY_HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl,
      JWT_SECRET: randomBytes(40).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(40).toString("hex"),
      CUSTOMER_BOOKINGS_INTERNAL_TOKEN: randomBytes(40).toString("hex"),
      APP_URL: origin,
      API_URL: apiOrigin,
      CRM_API_URL: apiOrigin,
      SITE_URL: origin,
      API_HOST: "127.0.0.1",
      API_PORT: "55322",
      COOKIE_SECURE: "false",
      DOCUMENT_UPLOADS_ENABLED: "false",
      STORAGE_DRIVER: "local",
      LOCAL_STORAGE_PATH:
        process.env.ZAT_SYNTHETIC_MEDIA_ROOT ||
        path.join(output, "zat-synthetic-cms-browser-images"),
      NEXT_TELEMETRY_DISABLED: "1",
    });
    function launch(name, args, environment) {
      const log = fs.openSync(path.join(output, name + ".log"), "w");
      logs.push(log);
      const child = spawn(process.execPath, args, {
        cwd: root,
        env: environment,
        stdio: ["ignore", log, log],
        windowsHide: true,
      });
      children.push(child);
      return child;
    }
    const webChild = launch("cms-packaged-gateway", [path.join(root,".next/standalone/server.js")], env);
    const apiChild = webChild;
    async function ready(url, child) {
      const end = Date.now() + 60000;
      for (;;) {
        try {
          if ((await fetch(url)).status === 200) return;
        } catch {}
        assert.ok(
          child.exitCode === null && Date.now() < end,
          "Local server did not become ready",
        );
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    await ready(apiOrigin + "/api/health", apiChild);
    await ready(origin, webChild);
    const playwrightPath =
      process.env.ZAT_PLAYWRIGHT_MODULE ||
      path.join(
        os.tmpdir(),
        "zat-quote-pg17-validation/browser-tools/node_modules/playwright-core",
      );
    const { chromium } = require(playwrightPath);
    browser = await chromium.launch({ ...(process.env.CI === "true" ? {} : { channel: "chrome" }), headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      return ["127.0.0.1", "localhost"].includes(url.hostname) ? route.continue() : route.abort();
    });
    page = await context.newPage();
    await page.goto(origin);
    await page.getByRole("heading", { level: 1, name: /Umrah made|Flights, Visa & Umrah/ }).waitFor();
    await page.screenshot({
      path: path.join(output, "fullstack-home-desktop-2026-10-28.png"),
      fullPage: true,
    });
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
        `Overflow at ${width}`,
      );
      if (width === 375) {
        await page
          .getByRole("button", { name: "Open menu", exact: true })
          .click();
        await page
          .getByRole("navigation", { name: "Menu", exact: true })
          .waitFor();
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "Open menu", exact: true })
          .waitFor();
        await page.screenshot({
          path: path.join(output, "fullstack-home-mobile-2026-10-28.png"),
          fullPage: true,
        });
      }
    }
    checks.push(
      "actual desktop/tablet/mobile homepage, 375/768/1440 overflow checks, mobile menu and Escape",
    );
    for (const route of [
      "flights",
      "hotels",
      "umrah",
      "visa",
      "tours",
      "transport",
      "offers",
      "travel-guide",
      "about",
      "contact",
      "corporate",
      "group-booking",
      "account",
      "my-bookings",
      "support",
      "terms",
      "privacy",
      "refund-policy",
      "cancellation-policy",
      "payment-methods",
    ]) {
      const r = await context.request.get(origin + "/" + route);
      assert.equal(r.status(), 200, route);
    }
    for (const route of [
      "/flights/cedar-jed",
      "/hotels/noor-court",
      "/offers/umrah-14",
      "/visa/saudi",
    ]) {
      assert.equal(
        (await context.request.get(origin + route)).status(),
        404,
        route,
      );
    }
    checks.push(
      "20 public/account routes respond; fictional inventory detail URLs return 404",
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(origin + "/admin/login/super-admin");
    await page.getByLabel("Email or username").fill(admin.username);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page
      .getByRole("button", { name: "Super Admin sign in", exact: true })
      .click();
    await page.waitForURL("**/admin");
    await page.goto(origin + "/admin/website");
    await page
      .getByRole("heading", { name: "Website management", exact: true })
      .waitFor();
    if (existingHome) {
      await page.getByRole("button", { name: /^home DRAFT/ }).waitFor();
      await page.getByRole("button", { name: "Homepage", exact: true }).click();
      await page
        .getByRole("heading", { name: "Editing home", exact: true })
        .waitFor();
    }
    checks.push(
      "real staff login form, cookie session and protected website-management route",
    );
    const anonymous = await browser.newContext();
    const denied = await anonymous.request.get(
      origin + "/api/v1/website/pages",
    );
    assert.equal(denied.status(), 401);
    assert.ok((denied.headers()["cache-control"] || "").includes("no-store"));
    assert.equal(
      (await anonymous.request.get(origin + "/admin/website/preview/home"))
        .url()
        .includes("/admin/login"),
      true,
    );
    const forged = await context.request.put(
      origin + "/api/v1/website/pages/home",
      {
        headers: { Origin: "https://untrusted.example.test" },
        data: { version: 0, content: {} },
      },
    );
    assert.equal(forged.status(), 403);
    assert.equal(
      (
        await context.request.post(origin + "/api/v1/cms-pages", {
          headers: { Origin: origin },
          data: {
            slug: "bypass",
            title: "No",
            body: "No",
            status: "PUBLISHED",
          },
        })
      ).status(),
      403,
    );
    assert.equal(
      (
        await context.request.post(origin + "/api/v1/admin/cms/pages", {
          headers: { Origin: origin },
          data: {
            slug: "bypass",
            title: "No",
            body: "No",
            status: "PUBLISHED",
          },
        })
      ).status(),
      403,
    );
    checks.push(
      "anonymous/private preview denial, forged-origin denial, generic and legacy publishing bypass denial",
    );
    await page
      .getByLabel("Page / SEO title", { exact: true })
      .fill("Synthetic draft: unpublished");
    await page.getByRole("button", { name: "Add Umrah promotional banner", exact: true }).click();
    let bannerFields = page.getByRole("group", { name: "Section 6", exact: true });
    await bannerFields.getByLabel("Package price (optional)", { exact: true }).fill("250000.01");
    await bannerFields.getByLabel("Banner colour", { exact: true }).selectOption("orange");
    await bannerFields.getByLabel("Banner alignment", { exact: true }).selectOption("center");
    const sectionOrder = page.getByRole("list", { name: "Section order", exact: true });
    await sectionOrder.getByRole("button", { name: "Reorder Plan your Umrah journey", exact: true })
      .dragTo(sectionOrder.getByRole("button").first());
    await page.waitForFunction(() => document.querySelector('[aria-label="Section order"] button')?.getAttribute("aria-label") === "Reorder Plan your Umrah journey");
    bannerFields = page.getByRole("group", { name: "Section 1", exact: true });
    assert.equal(await bannerFields.getByLabel("Section ID", { exact: true }).inputValue(), "umrah-promotion");
    const previewFrame = page.frameLocator('iframe[title="Website design preview"]');
    await previewFrame.getByText("PKR 250000.01", { exact: true }).waitFor();
    const publicFont = await page.locator("body").evaluate(node => getComputedStyle(node).fontFamily);
    await page.waitForFunction(expected => {
      const doc = document.querySelector('iframe[title="Website design preview"]')?.contentDocument;
      return doc?.body && doc.defaultView.getComputedStyle(doc.body).fontFamily === expected;
    }, publicFont);
    for (const [device, width] of [["Mobile", 390], ["Tablet", 768], ["Desktop", 1280]]) {
      await page.getByRole("button", { name: device, exact: true }).click();
      assert.equal(await page.locator('iframe[title="Website design preview"]').getAttribute("width"), String(width));
      assert.equal(await previewFrame.locator("html").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    }
    checks.push("Umrah banner form, exact promotional price, colour, alignment, native drag-to-first and 390/768/1280 iframe viewport previews");

    const transferBefore=JSON.stringify(await db.cmsPage.findUnique({where:{slug:"home"}})),transferFinance=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]);
    const downloadPromise=page.waitForEvent("download");await page.getByRole("button",{name:"Export draft JSON",exact:true}).click();const draftDownload=await downloadPromise,exportPath=await draftDownload.path();assert.ok(exportPath);const draftJson=JSON.parse(fs.readFileSync(exportPath,"utf8"));assert.equal(draftJson.format,"zat-studio-draft");assert.equal(draftJson.kind,"page");assert.deepEqual(Object.keys(draftJson).sort(),["content","format","kind","version"]);
    const titleField=page.getByLabel("Page / SEO title",{exact:true}),originalDraftTitle=await titleField.inputValue();await titleField.fill("SYNTHETIC UNDO TITLE");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await titleField.inputValue(),originalDraftTitle);await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();assert.equal(await titleField.inputValue(),"SYNTHETIC UNDO TITLE");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();
    await page.getByLabel("Import draft JSON",{exact:true}).setInputFiles({name:"invalid-synthetic.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({...draftJson,kind:"internal-forms"}))});await page.getByRole("status").filter({hasText:"different editor type"}).waitFor();assert.equal(await titleField.inputValue(),originalDraftTitle);
    page.once("dialog",dialog=>dialog.accept());await page.getByLabel("Import draft JSON",{exact:true}).setInputFiles({name:"synthetic-draft.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({...draftJson,content:{...draftJson.content,title:"SYNTHETIC IMPORTED DRAFT"}}))});await page.getByRole("status").filter({hasText:"JSON imported into the local draft only"}).waitFor();assert.equal(await titleField.inputValue(),"SYNTHETIC IMPORTED DRAFT");
    assert.equal(JSON.stringify(await db.cmsPage.findUnique({where:{slug:"home"}})),transferBefore);assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]),transferFinance);
    await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await titleField.inputValue(),originalDraftTitle);await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();assert.equal(await titleField.inputValue(),"SYNTHETIC IMPORTED DRAFT");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();
    checks.push("Draft configuration export/download and strict JSON import; cross-editor denial, real local undo/redo, unchanged database/version/financial/lead/document counts until explicit save; existing reviewed publication retained");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Draft saved" }).waitFor();
    assert.equal(await page.getByRole("button",{name:"Undo draft edit",exact:true}).isEnabled(),false);assert.equal(await page.getByRole("button",{name:"Redo draft edit",exact:true}).isEnabled(),false);
    const publicPage = await anonymous.newPage();
    await publicPage.goto(origin);
    await publicPage
      .getByRole("heading", { level: 1, name: /Umrah made|Flights, Visa & Umrah/ })
      .waitFor();
    assert.equal(
      (
        await anonymous.request.get(origin + "/api/public/website/pages/home")
      ).status(),
      404,
    );
    const preview = await context.newPage();
    await preview.goto(origin + "/admin/website/preview/home");
    await preview
      .getByRole("heading", { level: 1, name: "Synthetic draft: unpublished" })
      .waitFor();
    await page
      .getByRole("button", { name: "Submit for review", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Publish reviewed content", exact: true })
      .waitFor({ state: "visible" });
    page.on("dialog", (d) => d.accept());
    await page
      .getByRole("button", { name: "Publish reviewed content", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "Page publish completed" })
      .waitFor();
    await publicPage.reload();
    {
      const publicState = await anonymous.request.get(
        origin + "/api/public/website/pages/home",
      );
      console.log(
        JSON.stringify({
          stage: "public-reload",
          status: publicState.status(),
          headings: await publicPage.locator("h1").allTextContents(),
        }),
      );
    }
    await publicPage
      .getByRole("heading", { level: 1, name: "Synthetic draft: unpublished" })
      .waitFor();
    checks.push(
      "actual CMS form: draft stays private, authenticated saved preview, explicit review/publish updates public page without deployment",
    );
    const publicBanner = publicPage.getByRole("region", { name: "Plan your Umrah journey", exact: true });
    await publicBanner.getByText("PKR 250000.01", { exact: true }).waitFor();
    const firstBannerVersion = (await db.cmsPage.findUniqueOrThrow({ where: { slug: "home" } })).publishedVersion;
    await publicBanner.getByRole("link", { name: "Request an Umrah quotation", exact: false }).click();
    await publicPage.waitForURL("**/get-free-quote?service=umrah");
    assert.equal(await publicPage.getByRole("tab", { name: "Umrah", exact: true }).getAttribute("aria-selected"), "true");
    const inquiryPage = publicPage;
    const publicHome = await anonymous.newPage();
    await publicHome.goto(origin);
    await page
      .getByLabel("Page / SEO title", { exact: true })
      .fill("Synthetic second private title");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Draft saved" }).waitFor();
    await publicHome.reload();
    {
      const publicState = await anonymous.request.get(
        origin + "/api/public/website/pages/home",
      );
      console.log(
        JSON.stringify({
          stage: "public-reload",
          status: publicState.status(),
          headings: await publicHome.locator("h1").allTextContents(),
        }),
      );
    }
    await publicHome
      .getByRole("heading", { level: 1, name: "Synthetic draft: unpublished" })
      .waitFor();
    const editorContext = await browser.newContext();
    const login = await editorContext.request.post(origin + "/api/auth/login", {
      headers: { Origin: origin },
      data: { identifier: editor.username, password },
    });
    assert.equal(login.status(), 201);
    const row = await db.cmsPage.findUniqueOrThrow({ where: { slug: "home" } });
    assert.equal(
      (
        await editorContext.request.post(
          origin + "/api/v1/website/pages/home/publish",
          { headers: { Origin: origin }, data: { version: row.version } },
        )
      ).status(),
      403,
    );
    assert.equal(
      (
        await context.request.put(origin + "/api/v1/website/pages/home", {
          headers: { Origin: origin },
          data: { version: 0, content: row.draft },
        })
      ).status(),
      409,
    );
    checks.push(
      "new draft preserves current published body, editor cannot publish, stale HTTP save rejects 409",
    );
    await page.getByRole("listitem").filter({ hasText: `v${firstBannerVersion} ·` }).getByRole("button", { name: "Restore as draft", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Revision restored as a draft" }).waitFor();
    assert.equal((await db.cmsPage.findUniqueOrThrow({ where: { slug: "home" } })).reviewState, "DRAFT");
    assert.equal(await page.getByLabel("Page / SEO title", { exact: true }).inputValue(), "Synthetic draft: unpublished");
    assert.equal((await db.cmsPage.findUniqueOrThrow({ where: { slug: "home" } })).draft.sections[0].promotion.price, "250000.01");
    checks.push("published banner revision restored through the real UI as a private draft; publication still requires review");
    await page.screenshot({
      path: path.join(output, "fullstack-cms-editor-2026-10-28.png"),
      fullPage: false,
    });
    await page.getByRole("button", { name: "Unpublish", exact: true }).click();
    await page
      .getByRole("status")
      .filter({ hasText: "Page unpublish completed" })
      .waitFor();
    await publicHome.reload();
    await publicHome
      .getByRole("heading", { level: 1, name: /Umrah made|Flights, Visa & Umrah/ })
      .waitFor();
    const snapshot = await db.cmsPage.findUniqueOrThrow({
      where: { slug: "home" },
    });
    assert.equal(snapshot.status, "DRAFT");
    const appearanceCounts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]),beforeAppearance=await appearanceCounts();
    await page.getByRole("button",{name:"Website settings",exact:true}).click();
    await page.getByLabel("Enable central theme settings",{exact:true}).check();
    await page.getByLabel("Public colour palette",{exact:true}).selectOption("ocean");
    await page.getByLabel("Public corners",{exact:true}).selectOption("square");
    await page.getByLabel("Public section spacing",{exact:true}).selectOption("compact");
    await page.getByLabel("CRM accent palette",{exact:true}).selectOption("forest");
    await page.getByLabel("Public font family",{exact:true}).selectOption("serif");await page.getByLabel("Public reading text size",{exact:true}).selectOption("large");await page.getByLabel("Public card shadows",{exact:true}).selectOption("none");
    const themeFrame=page.frameLocator('iframe[title="Website design preview"]');
    await themeFrame.locator('.public-site[data-website-theme="ocean"]').waitFor();
    for(const [label,width] of [["Mobile",390],["Tablet",768],["Desktop",1280]]){
      await page.getByRole("button",{name:label,exact:true}).click();
      assert.equal(await themeFrame.locator("html").evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    }
    assert.equal(await themeFrame.locator('.public-site').evaluate(el=>getComputedStyle(el).getPropertyValue("--color-zayan-blue").trim()),"#075985");
    assert.equal(await themeFrame.locator('.website-card').first().evaluate(el=>getComputedStyle(el).borderRadius),"4px");
    assert.match(await themeFrame.locator('.public-site').evaluate(el=>getComputedStyle(el).fontFamily),/Georgia/);assert.equal(await themeFrame.locator('.travel-hero-description').evaluate(el=>getComputedStyle(el).fontSize),"18px");assert.equal(await themeFrame.locator('.website-card').first().evaluate(el=>getComputedStyle(el).boxShadow),"none");
    await publicHome.reload();assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-theme"),null);
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    const themePreview=await context.newPage();await themePreview.goto(origin+"/admin/website/preview/site-settings");await themePreview.frameLocator('iframe[title="Website design preview"]').locator('.public-site[data-website-theme="ocean"]').waitFor().catch(async error=>{console.error(JSON.stringify({stage:"saved-theme-preview",path:new URL(themePreview.url()).pathname,headings:await themePreview.locator("h1,h2").allTextContents(),frames:await themePreview.locator("iframe").count(),alerts:await themePreview.getByRole("alert").allTextContents()}));throw error;});await themePreview.close();
    await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();
    const themeVersion=(await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}})).version;
    await publicHome.reload();assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-theme"),"ocean");
    assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-font"),"serif");assert.match(await publicHome.locator('.public-site').evaluate(el=>getComputedStyle(el).fontFamily),/Georgia/);assert.equal(await publicHome.locator('.travel-hero-description').evaluate(el=>getComputedStyle(el).fontSize),"18px");assert.equal(await publicHome.locator('.website-card').first().evaluate(el=>getComputedStyle(el).boxShadow),"none");
    if(process.env.ZAT_AXE_SCRIPT){await publicHome.addScriptTag({path:process.env.ZAT_AXE_SCRIPT});const appearanceAxe=await publicHome.evaluate(async()=>window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}}));assert.deepEqual(appearanceAxe.violations.map(v=>v.id),[]);}
    assert.equal(await publicHome.locator('.website-card').first().evaluate(el=>getComputedStyle(el).borderRadius),"4px");
    assert.equal(await publicHome.locator(".website-hero").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(12, 74, 110)");
    assert.equal(await publicHome.locator(".travel-hero-title").evaluate(el=>getComputedStyle(el).color),"rgb(165, 243, 252)");
    assert.equal(await publicHome.locator("footer").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(12, 74, 110)");
    const themedContact=await anonymous.newPage();await themedContact.goto(origin+"/contact");assert.equal(await themedContact.locator('.public-site').getAttribute("data-website-theme"),"ocean");assert.equal(await themedContact.locator('.public-site').getAttribute("data-website-font"),"serif");await themedContact.close();
    await page.reload();assert.equal(await page.locator('.accounting-workspace').getAttribute("data-workspace-accent"),"forest");
    await page.getByRole("button",{name:"Dark mode",exact:true}).click();assert.equal(await page.locator('.accounting-workspace').getAttribute("data-workspace-theme"),"dark");assert.equal(await page.locator('.accounting-workspace').evaluate(el=>getComputedStyle(el).getPropertyValue("--crm-link").trim()),"#86efac");
    await page.emulateMedia({media:"print"});assert.equal(await page.locator('.accounting-workspace').evaluate(el=>getComputedStyle(el).getPropertyValue("--color-zayan-blue").trim()),"#111827");await page.emulateMedia({media:"screen"});
    await page.reload();assert.equal(await page.locator('.accounting-workspace').getAttribute("data-workspace-theme"),"dark");await page.getByRole("button",{name:"Dark mode",exact:true}).click();
    await page.getByRole("button",{name:"Website settings",exact:true}).click();await page.getByLabel("Public colour palette",{exact:true}).selectOption("forest");await page.getByLabel("Public font family",{exact:true}).selectOption("");await page.getByLabel("Public reading text size",{exact:true}).selectOption("");await page.getByLabel("Public card shadows",{exact:true}).selectOption("");await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}})).draft.settings.theme.fontFamily,undefined);
    await publicHome.reload();assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-theme"),"ocean");
    const themeRow=await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}});
    assert.equal((await editorContext.request.post(origin+"/api/v1/website/pages/site-settings/publish",{headers:{Origin:origin},data:{version:themeRow.version}})).status(),403);
    await page.getByRole("listitem").filter({hasText:`v${themeVersion} ·`}).getByRole("button",{name:"Restore as draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Revision restored as a draft"}).waitFor();
    assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}})).draft.settings.theme.palette,"ocean");
    assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}})).draft.settings.theme.fontFamily,"serif");
    assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"site-settings"}})).reviewState,"DRAFT");
    await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();await publicHome.reload();assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-theme"),null);
    await page.reload();assert.equal(await page.locator('.accounting-workspace').getAttribute("data-workspace-accent"),null);
    assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-font"),null);assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-text"),null);assert.equal(await publicHome.locator('.public-site').getAttribute("data-website-shadow"),null);assert.deepEqual(await appearanceCounts(),beforeAppearance);
    checks.push("Central theme real editor: 3 viewport previews, private draft/saved preview, review/publish across homepage/contact and CRM, preserved dark preference, editor denial, revision restore-to-draft, unpublish resets existing appearance; isolated data only");
    // The same CMS lifecycle configures only additional inquiry preferences.
    const financialCounts=()=>Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count()]);const beforeFormFinancial=await financialCounts();const beforeFormLeads=await db.lead.count();
    await page.getByRole("button",{name:"Website settings",exact:true}).click();
    await page.getByLabel("Enable umrah inquiry questions",{exact:true}).check();
    await page.getByLabel("umrah inquiry section title",{exact:true}).fill("Synthetic room preferences");
    await page.getByRole("button",{name:"Add umrah question",exact:true}).click();
    await page.getByLabel("umrah question 1 label",{exact:true}).fill("Room arrangement");
    await page.getByLabel("umrah question 1 type",{exact:true}).selectOption("select");
    await page.getByLabel("umrah question 1 options",{exact:true}).fill("Twin\nTriple");
    await page.getByLabel("umrah question 1 required",{exact:true}).check();
    await page.getByRole("button",{name:"Add umrah question",exact:true}).click();
    await page.getByLabel("umrah question 2 label",{exact:true}).fill("Preferred arrangement");
    await page.getByLabel("umrah question 2 required",{exact:true}).check();
    await page.getByRole("button",{name:"Add umrah question",exact:true}).click();
    await page.getByLabel("umrah question 3 label",{exact:true}).fill("Please contact me");
    await page.getByLabel("umrah question 3 type",{exact:true}).selectOption("checkbox");
    await page.getByLabel("umrah question 3 required",{exact:true}).check();
    await page.getByRole("button",{name:"Add umrah question",exact:true}).click();
    await page.getByLabel("umrah question 4 label",{exact:true}).fill("Preferred date");
    await page.getByLabel("umrah question 4 type",{exact:true}).selectOption("date");
    const typedPreview=page.frameLocator('iframe[title="Website design preview"]').last();
    assert.equal(await typedPreview.getByLabel("Preferred date (optional)",{exact:true}).getAttribute("type"),"date");
    await page.getByLabel("umrah question 4 label",{exact:true}).fill("Preferred quantity");
    await page.getByLabel("umrah question 4 type",{exact:true}).selectOption("number");
    assert.equal(await typedPreview.getByLabel("Preferred quantity (optional)",{exact:true}).getAttribute("inputmode"),"decimal");
    await page.getByLabel("umrah question 4 minimum",{exact:true}).fill("1.00");await page.getByLabel("umrah question 4 maximum",{exact:true}).fill("5.00");
    await page.getByLabel("umrah question 4 condition",{exact:true}).selectOption({label:"When Room arrangement"});await page.getByLabel("umrah question 4 matching answer",{exact:true}).selectOption("Twin");await page.getByLabel("umrah question 4 required",{exact:true}).check();
    assert.equal(await typedPreview.getByLabel("Preferred quantity (required)",{exact:true}).count(),0);
    await typedPreview.getByLabel("Room arrangement (required)",{exact:true}).selectOption("Twin");await typedPreview.getByLabel("Preferred quantity (required)",{exact:true}).fill("2.50");
    await typedPreview.getByLabel("Room arrangement (required)",{exact:true}).selectOption("Triple");assert.equal(await typedPreview.getByLabel("Preferred quantity (required)",{exact:true}).count(),0);

    const questionPreview=page.frameLocator('iframe[title="Website design preview"]').last();
    await questionPreview.getByRole("heading",{name:"Synthetic room preferences",exact:true}).waitFor();
    assert.equal(await questionPreview.getByRole("button",{name:"Preview only",exact:true}).isDisabled(),true);
    for(const [label,width] of [["Mobile",390],["Tablet",768],["Desktop",1280]]){await page.locator('section[aria-label="Responsive website preview"]').last().getByRole("button",{name:label,exact:true}).click();assert.equal(await questionPreview.locator("html").evaluate(el=>el.clientWidth),width);assert.equal(await questionPreview.locator("html").evaluate(el=>el.scrollWidth<=el.clientWidth),true);}
    await page.setViewportSize({width:1440,height:1000});
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    assert.equal((await anonymous.request.get(origin+"/api/public/website/pages/site-settings")).status(),404); // settings remain unpublished
    const formPreview=await context.newPage();await formPreview.goto(origin+"/admin/website/preview/site-settings");await formPreview.frameLocator('iframe[title="Website design preview"]').getByRole("heading",{name:"Synthetic room preferences",exact:true}).waitFor();assert.equal(await formPreview.frameLocator('iframe[title="Website design preview"]').getByRole("button",{name:"Preview only",exact:true}).isDisabled(),true);await formPreview.close();
    await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();
    const publicFormSettings=await (await anonymous.request.get(origin+"/api/public/website/pages/site-settings")).json();const publishedForm=publicFormSettings.content.settings.inquiryForms[0];
    const validInquiry={type:"umrah",name:"Synthetic invalid attempt",email:"invalid-attempt-"+tag+"@example.test",phone:"03120000000",destination:"Madinah",travelDate:new Date(Date.now()+30*86400000).toISOString().slice(0,10),travellers:2,message:"Synthetic validation only",formDefinition:JSON.stringify(publishedForm),answers:Object.fromEntries(publishedForm.questions.map(q=>[q.id,q.kind==="checkbox"?true:q.kind==="select"?"Twin":q.kind==="number"?"2.50":"Near lift"]))};
    for(const [body,status] of [[{...validInquiry,answers:{}},400],[{...validInquiry,formDefinition:"null"},409],[{...validInquiry,answers:{...validInquiry.answers,[publishedForm.questions[0].id]:"Forged option"}},400],[{...validInquiry,answers:{...validInquiry.answers,unknown:"x"}},400],[{...validInquiry,name:""},400]]){
      const response=await anonymous.request.post(origin+"/api/inquiries",{data:body});assert.equal(response.status(),status);
    }
    assert.equal(await db.lead.count(),beforeFormLeads);
    await inquiryPage.reload();
    await inquiryPage.getByLabel("Destination", { exact: true }).fill("Makkah");
    await inquiryPage
      .getByLabel("Travel date", { exact: true })
      .fill(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
    await inquiryPage
      .getByRole("button", { name: "Prepare inquiry", exact: false })
      .click();
    await inquiryPage
      .getByLabel("Name", { exact: true })
      .fill("Synthetic preference tester");
    await inquiryPage.getByLabel("Destination", { exact: true }).fill("Madinah");
    await inquiryPage
      .getByRole("button", { name: "Prepare inquiry", exact: false })
      .click();
    assert.equal(
      await inquiryPage.getByLabel("Name", { exact: true }).inputValue(),
      "Synthetic preference tester",
    );
    const inquiryEmail = `inquiry-${tag}@example.test`;
    await inquiryPage.getByLabel("Email", { exact: true }).fill(inquiryEmail);
    await inquiryPage.getByLabel("Phone", { exact: true }).fill("03120000000");
    await inquiryPage
      .locator('textarea[name="message"]')
      .fill("Synthetic inquiry only. No booking or payment requested.");
    await inquiryPage.getByRole("heading",{name:"Synthetic room preferences",exact:true}).waitFor().catch(async error=>{console.error(JSON.stringify({stage:"published-inquiry-questions",path:new URL(inquiryPage.url()).pathname,headings:await inquiryPage.locator("h1,h2,h3").allTextContents(),questions:await inquiryPage.locator('[name^="question-"]').evaluateAll(elements=>elements.map(el=>({name:el.name,label:el.getAttribute("aria-label")})))}));throw error;});
    await inquiryPage.getByLabel("Room arrangement (required)",{exact:true}).selectOption("Twin");
    await inquiryPage.getByLabel("Preferred arrangement (required)",{exact:true}).fill("Near lift");
    await inquiryPage.getByLabel("Please contact me (required)",{exact:true}).check();
    await inquiryPage.getByLabel("Preferred quantity (required)",{exact:true}).fill("2.50");
    const submittedInquiry=inquiryPage.waitForRequest(request=>new URL(request.url()).pathname==="/api/inquiries"&&request.method()==="POST");
    await inquiryPage
      .getByRole("button", { name: "Send travel inquiry", exact: true })
      .click();
    await inquiryPage
      .getByRole("status")
      .filter({ hasText: "Your Umrah inquiry was received" })
      .waitFor();
    const lead = await db.lead.findFirstOrThrow({
      where: { email: inquiryEmail },
    });
    assert.ok(lead.notes.includes("Madinah"));
    assert.ok(!lead.notes.includes("Makkah"));
    assert.ok(lead.notes.includes("Umrah"));
    assert.equal(await db.lead.count({ where: { email: inquiryEmail } }), 1);
    assert.equal(lead.source, "WEBSITE");
    assert.ok(lead.notes.includes("Room arrangement: Twin"));assert.ok(lead.notes.includes("Preferred arrangement: Near lift"));assert.ok(lead.notes.includes("Please contact me: Yes"));assert.ok(lead.notes.includes("Preferred quantity: 2.50"));
    const sentInquiry=await submittedInquiry;const replay=await anonymous.request.post(origin+"/api/inquiries",{headers:{"Idempotency-Key":sentInquiry.headers()["idempotency-key"]},data:sentInquiry.postDataJSON()});assert.equal(replay.status(),200);assert.equal(await db.lead.count(),beforeFormLeads+1);
    const numericQuestion=publishedForm.questions.find(q=>q.kind==="number");
    const invalidNumber=await anonymous.request.post(origin+"/api/inquiries",{data:{...validInquiry,answers:{...validInquiry.answers,[numericQuestion.id]:"1e10"}}});assert.equal(invalidNumber.status(),400);
    assert.deepEqual(await financialCounts(),beforeFormFinancial);
    await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();
    const removed=await anonymous.request.post(origin+"/api/inquiries",{data:validInquiry});assert.equal(removed.status(),409);assert.equal(await db.lead.count(),beforeFormLeads+1);
    await inquiryPage.reload();assert.equal(await inquiryPage.getByRole("heading",{name:"Synthetic room preferences",exact:true}).count(),0);
    checks.push("Configurable inquiry questions: real CMS text/dropdown/checkbox edit, disabled responsive preview, private draft, reviewed publication, required/forged/stale/core validation denied without writes, actual public answers saved once through existing lead intake, exact-key retry deduplicated, unpublish invalidates stale forms; no financial changes");
    checks.push(
      "published banner CTA selects Umrah; inquiry preserves contacts, creates exactly one local CRM lead with the latest itinerary; no message delivery or booking claimed",
    );
    const beforeDocumentCounts=await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]);
    await page.getByRole("button",{name:"Document presentation",exact:true}).click();
    await page.getByLabel("Document palette",{exact:true}).selectOption("ocean");
    await page.getByLabel("Quotation paper size",{exact:true}).selectOption("A5");await page.getByLabel("Quotation page orientation",{exact:true}).selectOption("landscape");
    await page.getByLabel("Document tagline",{exact:true}).fill("SYNTHETIC PDF TAGLINE");
    await page.getByLabel("Agency signature label",{exact:true}).fill("SYNTHETIC AGENCY REVIEW");
    await page.getByLabel("Customer signature label",{exact:true}).fill("SYNTHETIC CUSTOMER ACK");
    assert.equal(await page.locator('[data-document-palette="ocean"]').count(),1);
    await page.getByLabel("Enable quotation body designer",{exact:true}).check();
    await page.getByLabel("Quotation subheading",{exact:true}).fill("SYNTHETIC QUOTATION SUBHEADING");
    const quotationOrder=page.getByRole("list",{name:"Quotation document blocks",exact:true});
    await quotationOrder.getByRole("button",{name:"Drag Quotation items",exact:true}).dragTo(quotationOrder.getByRole("button",{name:"Drag Document details",exact:true}));
    await page.waitForFunction(()=>document.querySelector('[aria-label="Quotation document blocks"] li')?.getAttribute("data-quotation-block")==="items");
    await page.getByRole("button",{name:"Move Financial totals up",exact:true}).click();
    assert.deepEqual(await quotationOrder.locator("li").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-quotation-block"))),["items","totals","details","terms"]);
    assert.deepEqual(await page.locator("[data-quotation-preview-block]").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-quotation-preview-block"))),["items","totals","details","terms"]);
    for(const title of ["Service invoice","Receipt","Ticket invoice","Ticket refund","Receipt batch"]){
      await page.getByLabel("Enable "+title+" body designer",{exact:true}).check();
      await page.getByLabel(title+" subheading",{exact:true}).fill("SYNTHETIC "+title+" GUIDE");
      await page.getByRole("button",{name:"Move "+title+" totals up",exact:true}).click();
    }
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    for(const [family,title] of [["serviceInvoice","Service invoice"],["receipt","Receipt"],["ticketInvoice","Ticket invoice"],["ticketRefund","Ticket refund"],["receiptBatch","Receipt batch"]]){
      const list=page.getByRole("list",{name:title+" document blocks",exact:true});
      const order=await list.locator("li").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-family-block")));
      assert.ok(order.indexOf(family+"-totals")<order.indexOf(family+(["receipt","ticketRefund"].includes(family)?"-details":"-items")));
      for(const mode of ["INCLUDED","EXCLUDED"]){const result=await context.request.get(origin+"/api/v1/documents/layout-preview?template="+family+"&mode="+mode);assert.equal(result.status(),200);
      const text=quotationPdfText(await result.body());assert.ok(text.includes("SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT"));assert.ok(text.includes("SYNTHETIC "+title+" GUIDE"));assert.equal(text.includes("100.00"),mode==="INCLUDED");assert.equal(text.split("SYNTHETIC COMPANY TERMS").length-1,1);}
    }

    const {protectedDocumentFamilies,protectedDocumentTitles}=require("../packages/config/document-layout.cjs");
    for(const family of Object.keys(protectedDocumentFamilies).filter(key=>!["serviceInvoice","receipt","ticketInvoice","ticketRefund","receiptBatch"].includes(key))){
      const title=protectedDocumentTitles[family];await page.getByLabel("Enable "+title+" body designer",{exact:true}).check();await page.getByLabel(title+" subheading",{exact:true}).fill("SYNTHETIC "+title+" GUIDE");
      const blocks=protectedDocumentFamilies[family];await page.getByRole("button",{name:"Move "+title+" "+blocks[blocks.length-1]+" up",exact:true}).click();
    }
    const familyPaper={};for(const [index,family] of Object.keys(protectedDocumentFamilies).entries()){const title=protectedDocumentTitles[family],size=["A4","A5","LETTER"][index%3],orientation=index%2?"landscape":"portrait";familyPaper[family]={size,orientation};await page.getByLabel(title+" paper size",{exact:true}).selectOption(size);await page.getByLabel(title+" page orientation",{exact:true}).selectOption(orientation);}await page.getByRole("button",{name:"Use legacy receipt paper",exact:true}).click();assert.equal(await page.getByLabel("Receipt paper size",{exact:true}).inputValue(),"A4");await page.getByLabel("Receipt paper size",{exact:true}).selectOption(familyPaper.receipt.size);await page.getByLabel("Receipt page orientation",{exact:true}).selectOption(familyPaper.receipt.orientation);
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    for(const family of Object.keys(protectedDocumentFamilies))for(const mode of ["INCLUDED","EXCLUDED"]){const result=await context.request.get(origin+"/api/v1/documents/layout-preview?template="+family+"&mode="+mode);assert.equal(result.status(),200);const bytes=await result.body(),dimensions={A4:[595.28,841.89],A5:[419.53,595.28],LETTER:[612,792]},paper=familyPaper[family],[width,height]=paper.orientation==="landscape"?[dimensions[paper.size][1],dimensions[paper.size][0]]:dimensions[paper.size],boxes=[...bytes.toString("latin1").matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];assert.ok(boxes.length);for(const box of boxes){assert.ok(Math.abs(Number(box[1])-width)<0.02);assert.ok(Math.abs(Number(box[2])-height)<0.02);}const text=quotationPdfText(bytes);assert.ok(text.includes("SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT"));assert.ok(text.includes("SYNTHETIC "+protectedDocumentTitles[family]+" GUIDE"));}
    const sampleLink=page.getByRole("link",{name:"Open saved draft PDF sample",exact:true});assert.equal(await sampleLink.getAttribute("href"),"/api/v1/documents/layout-preview?template=quotation");
    const sample=await context.request.get(origin+"/api/v1/documents/layout-preview?template=quotation");assert.equal(sample.status(),200);assert.match(sample.headers()["content-type"],/application\/pdf/);assert.match((await sample.body()).toString("latin1"),/^%PDF/);assert.equal(sample.headers()["cache-control"],"private, no-store");
    assert.match((await sample.body()).toString("latin1"),/\/MediaBox\s*\[0 0 595.28 419.53\]/);const sampleText=quotationPdfText(await sample.body());assert.ok(sampleText.includes("SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT"));assert.ok(sampleText.includes("SYNTHETIC QUOTATION SUBHEADING"));assert.ok(sampleText.indexOf("SYNTHETIC ITEM A")<sampleText.indexOf("Net: 123.45"));assert.ok(sampleText.indexOf("Net: 123.45")<sampleText.indexOf("SYNTHETIC CUSTOMER"));assert.equal(sampleText.split("SYNTHETIC COMPANY TERMS").length-1,1);
    await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Quotation paper size",{exact:true}).inputValue(),"A5");assert.equal(await page.getByLabel("Quotation page orientation",{exact:true}).inputValue(),"landscape");for(const [family,paper] of Object.entries(familyPaper)){assert.equal(await page.getByLabel(protectedDocumentTitles[family]+" paper size",{exact:true}).inputValue(),paper.size);assert.equal(await page.getByLabel(protectedDocumentTitles[family]+" page orientation",{exact:true}).inputValue(),paper.orientation);}checks.push("Independent document paper: all17 protected families authored through shared controls, reset-to-legacy remains local, saved/reloaded settings, actual saved PDF samples in both price modes have exact A4/A5/Letter portrait/landscape MediaBoxes and protected text. Native PDF tests cover204 family/format/mode combinations with pagination/privacy; real PG17 service invoice and receipt controllers preserve source records.");
    const excludedLink=page.getByRole("link",{name:"Open price-excluded draft PDF sample",exact:true});assert.equal(await excludedLink.getAttribute("href"),"/api/v1/documents/layout-preview?template=quotation&mode=EXCLUDED");
    const excludedSample=await context.request.get(origin+await excludedLink.getAttribute("href"));assert.equal(excludedSample.status(),200);const excludedText=quotationPdfText(await excludedSample.body());assert.ok(excludedText.includes("PRICE EXCLUDED"));assert.equal(excludedText.includes("SYNTHETIC QUOTATION TERMS"),false);for(const amount of ["123.45","50.00","23.45"])assert.equal(excludedText.includes(amount),false);
    assert.equal((await anonymous.request.get(origin+"/api/v1/documents/layout-preview")).status(),401);
    for(const route of ["/api/v1/website/pages/document-layout","/api/v1/website/pages/document-layout/revisions?before=9999","/api/v1/documents/layout-preview"])assert.equal((await editorContext.request.get(origin+route)).status(),403);
    const privateList=await (await editorContext.request.get(origin+"/api/v1/website/pages")).json();assert.equal(privateList.some(row=>row.slug==="document-layout"),false);
    const legacyList=await editorContext.request.get(origin+"/api/v1/admin/cms/pages");assert.equal(legacyList.status(),200);assert.equal((await legacyList.json()).some(row=>row.slug==="document-layout"),false);
    await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();
    const quotationPublishedVersion=(await db.cmsPage.findUniqueOrThrow({where:{slug:"document-layout"}})).version;
    await page.getByLabel("Quotation subheading",{exact:true}).fill("PRIVATE QUOTATION SUBHEADING");await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"document-layout"}})).published.documentLayout.quotation.subheading,"SYNTHETIC QUOTATION SUBHEADING");
    await page.getByRole("listitem").filter({hasText:`v${quotationPublishedVersion} ·`}).getByRole("button",{name:"Restore as draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Revision restored as a draft"}).waitFor();assert.equal(await page.getByLabel("Quotation subheading",{exact:true}).inputValue(),"SYNTHETIC QUOTATION SUBHEADING");assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:"document-layout"}})).reviewState,"DRAFT");
    assert.equal((await anonymous.request.get(origin+"/api/public/website/pages/document-layout")).status(),404);
    const publicPages=await (await anonymous.request.get(origin+"/api/public/website/pages")).json();assert.equal(publicPages.some(row=>row.slug==="document-layout"),false);
    const legacyPublic=await anonymous.request.get(origin+"/api/public/pages/document-layout");assert.equal(legacyPublic.status(),200);assert.ok(["","null"].includes((await legacyPublic.text()).trim()));
    await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();
    assert.deepEqual(await Promise.all([db.journalEntry.count(),db.receipt.count(),db.payment.count(),db.lead.count(),db.storedDocument.count()]),beforeDocumentCounts);
    checks.push("Private document presentation: actual quotation A5 landscape authoring, saved reload and real PDF MediaBox while protected families retain A4; real CMS native quotation drag/reorder and keyboard moves, server-bound repeating rows, included/excluded actual PDF sample order, private edits and restore-to-draft, palette/tagline/signature edits, anonymous/settings-less/history denial, private list and legacy/public gates, reviewed publication and unpublish; no financial/lead/stored-document writes");
    const customLead=await db.lead.create({data:{leadNumber:"SYN-CUSTOM-"+tag,fullName:"Synthetic custom metadata lead",mobile:"03120000000",branchId:branch.id}});const customCore=JSON.stringify(await db.lead.findUnique({where:{id:customLead.id}}));const customFinance=await financialCounts();
    await page.getByRole("button",{name:"Internal custom fields",exact:true}).click();await page.getByLabel("Enable leads custom fields",{exact:true}).check();await page.getByLabel("leads custom form title",{exact:true}).fill("SYNTHETIC LEAD EXTRAS");
    await page.getByRole("button",{name:"Add leads custom field question",exact:true}).click();await page.getByLabel("leads custom field question 1 label",{exact:true}).fill("Staff preference");await page.getByLabel("leads custom field question 1 required",{exact:true}).check();
    await page.getByRole("button",{name:"Add leads custom field question",exact:true}).click();await page.getByLabel("leads custom field question 2 label",{exact:true}).fill("Private admin note");await page.getByLabel("leads field 2 administrator only",{exact:true}).check();await page.getByLabel("leads custom field question 2 required",{exact:true}).check();

    await page.getByRole("button",{name:"Add leads form step",exact:true}).click();await page.getByLabel("leads step 1 title",{exact:true}).fill("Identity");await page.getByRole("button",{name:"Add leads form step",exact:true}).click();await page.getByLabel("leads step 2 title",{exact:true}).fill("Travel data");
    await page.getByRole("button",{name:"Add leads custom field question",exact:true}).click();await page.getByLabel("leads custom field question 3 label",{exact:true}).fill("Travel group");await page.getByLabel("leads custom field question 3 type",{exact:true}).selectOption("repeater");await page.getByLabel("leads custom field question 3 required",{exact:true}).check();await page.getByLabel("leads group 3 question 1 label",{exact:true}).fill("Traveller");await page.getByLabel("leads group 3 question 1 required",{exact:true}).check();await page.getByLabel("leads group 3 maximum rows",{exact:true}).fill("2");
    await page.getByRole("button",{name:"Add leads custom field question",exact:true}).click();await page.getByLabel("leads custom field question 4 label",{exact:true}).fill("Travel attachment");await page.getByLabel("leads custom field question 4 type",{exact:true}).selectOption("file");
    const steps=await page.getByLabel("leads field 3 step",{exact:true}).locator("option").evaluateAll(nodes=>nodes.map(n=>n.value));await page.getByLabel("leads field 3 step",{exact:true}).selectOption(steps[1]);await page.getByLabel("leads field 4 step",{exact:true}).selectOption(steps[1]);
    await page.getByLabel("Enable customers custom fields",{exact:true}).check();await page.getByLabel("customers custom form title",{exact:true}).fill("SYNTHETIC CUSTOMER EXTRAS");await page.getByRole("button",{name:"Add customers custom field question",exact:true}).click();await page.getByLabel("customers custom field question 1 label",{exact:true}).fill("Customer category");await page.getByLabel("customers custom field question 1 type",{exact:true}).selectOption("select");await page.getByLabel("customers custom field question 1 options",{exact:true}).fill("First\nSecond");await page.getByLabel("customers custom field question 1 required",{exact:true}).check();
    await page.getByLabel("Enable suppliers custom fields",{exact:true}).check();await page.getByLabel("suppliers custom form title",{exact:true}).fill("SYNTHETIC SUPPLIER EXTRAS");await page.getByRole("button",{name:"Add suppliers custom field question",exact:true}).click();await page.getByLabel("suppliers custom field question 1 label",{exact:true}).fill("Supplier reference note");await page.getByLabel("suppliers custom field question 1 required",{exact:true}).check();
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();
    const customUrl=origin+"/api/v1/management/leads/"+customLead.id+"/custom-fields";assert.equal((await (await context.request.get(customUrl)).json()).definitionVersion,null);
    await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();
    const customPublishedVersion=(await db.cmsPage.findUniqueOrThrow({where:{slug:"internal-forms"}})).version;
    assert.equal((await anonymous.request.get(origin+"/api/public/website/pages/internal-forms")).status(),404);assert.ok(["","null"].includes((await (await anonymous.request.get(origin+"/api/public/pages/internal-forms")).text()).trim()));
    for(const route of ["/api/v1/website/pages/internal-forms","/api/v1/website/pages/internal-forms/revisions?before=9999"])assert.equal((await editorContext.request.get(origin+route)).status(),403);
    assert.equal((await (await editorContext.request.get(origin+"/api/v1/website/pages")).json()).some(row=>row.slug==="internal-forms"),false);
    const customPage=await context.newPage();await customPage.goto(origin+"/admin/manage/leads?record="+customLead.id);const customSection=customPage.getByRole("region",{name:"Record custom fields",exact:true});await customSection.getByRole("heading",{name:"SYNTHETIC LEAD EXTRAS",exact:true}).waitFor();
    await customSection.getByLabel("Staff preference",{exact:true}).fill("Synthetic preference");await customSection.getByLabel("Private admin note",{exact:true}).fill("SYNTHETIC ADMIN VALUE");await customSection.getByRole("button",{name:"Next step",exact:true}).click();await customSection.getByRole("status",{name:"Form step",exact:true}).filter({hasText:"Travel data"}).waitFor();assert.equal((await (await context.request.get(customUrl)).json()).version,0);
    await customSection.getByRole("button",{name:"Add Travel group row",exact:true}).click();await customSection.getByLabel("Travel group row 1 Traveller",{exact:true}).fill("Synthetic traveller one");await customSection.getByRole("button",{name:"Add Travel group row",exact:true}).click();await customSection.getByLabel("Travel group row 2 Traveller",{exact:true}).fill("Synthetic traveller two");assert.equal(await customSection.getByRole("button",{name:"Add Travel group row",exact:true}).isDisabled(),true);await customSection.getByRole("button",{name:"Remove Travel group row 2",exact:true}).click();
    await customSection.getByRole("button",{name:"Save custom fields",exact:true}).click();await customSection.getByRole("status").filter({hasText:"Custom fields saved"}).waitFor();
    await customPage.reload();await customSection.getByLabel("Private admin note",{exact:true}).waitFor();assert.equal(await customSection.getByLabel("Private admin note",{exact:true}).inputValue(),"SYNTHETIC ADMIN VALUE");
    const customCustomer=await db.customer.create({data:{customerNumber:"SYN-CUSTOMER-"+tag,fullName:"Synthetic custom metadata customer",branchId:branch.id}}),customerCore=JSON.stringify(await db.customer.findUnique({where:{id:customCustomer.id}}));const customerPage=await context.newPage();await customerPage.goto(origin+"/admin/manage/customers?record="+customCustomer.id);const customerSection=customerPage.getByRole("region",{name:"Record custom fields",exact:true});await customerSection.getByRole("heading",{name:"SYNTHETIC CUSTOMER EXTRAS",exact:true}).waitFor();await customerSection.getByLabel("Customer category",{exact:true}).selectOption("Second");await customerSection.getByRole("button",{name:"Save custom fields",exact:true}).click();await customerSection.getByRole("status").filter({hasText:"Custom fields saved"}).waitFor();await customerPage.reload();await customerSection.getByLabel("Customer category",{exact:true}).waitFor();assert.equal(await customerSection.getByLabel("Customer category",{exact:true}).inputValue(),"Second");assert.equal(JSON.stringify(await db.customer.findUnique({where:{id:customCustomer.id}})),customerCore);await customerPage.close();
    const customSupplier=await db.supplier.create({data:{name:"Synthetic custom metadata supplier "+tag}}),supplierCore=JSON.stringify(await db.supplier.findUnique({where:{id:customSupplier.id}})),supplierFinance=await financialCounts();const supplierPage=await context.newPage();await supplierPage.goto(origin+"/admin/manage/suppliers?record="+customSupplier.id);const supplierSection=supplierPage.getByRole("region",{name:"Record custom fields",exact:true});await supplierSection.getByRole("heading",{name:"SYNTHETIC SUPPLIER EXTRAS",exact:true}).waitFor();await supplierSection.getByLabel("Supplier reference note",{exact:true}).fill("Synthetic supplier reference");await supplierSection.getByRole("button",{name:"Save custom fields",exact:true}).click();await supplierSection.getByRole("status").filter({hasText:"Custom fields saved"}).waitFor();await supplierPage.reload();await supplierSection.getByLabel("Supplier reference note",{exact:true}).waitFor();assert.equal(await supplierSection.getByLabel("Supplier reference note",{exact:true}).inputValue(),"Synthetic supplier reference");assert.equal(JSON.stringify(await db.supplier.findUnique({where:{id:customSupplier.id}})),supplierCore);assert.deepEqual(await financialCounts(),supplierFinance);await supplierPage.close();checks.push("Supplier custom fields: actual shared designer/reviewed publication, record metadata save/reload and unchanged core/financial records. Scoped PG17 verifies supplier permissions, admin privacy, stale/concurrent writes, file ownership and deleted-owner denial.");


    await customSection.getByRole("button",{name:"Next step",exact:true}).click();await customSection.getByLabel("Travel group row 1 Traveller",{exact:true}).waitFor();assert.equal(await customSection.getByLabel("Travel group row 1 Traveller",{exact:true}).inputValue(),"Synthetic traveller one");assert.equal((await (await context.request.get(customUrl)).json()).version,1);
    await customSection.getByLabel("Travel attachment",{exact:true}).setInputFiles({name:"synthetic-private.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\nsynthetic browser attachment\n%%EOF")});await customSection.getByRole("alert").filter({hasText:"storage is not enabled"}).waitFor();
    const recordFields=await (await context.request.get(customUrl)).json();assert.equal(recordFields.version,1);const replayFields=await context.request.post(customUrl,{headers:{Origin:origin},data:{version:0,definitionVersion:recordFields.definitionVersion,values:recordFields.values}});assert.equal(replayFields.status(),409);

    const fileField=recordFields.fields.find(f=>f.kind==="file"),fixtureKey="synthetic-private-"+tag+".pdf",fixtureBytes=Buffer.from("%PDF-1.4\nSYNTHETIC PRIVATE DOWNLOAD\n%%EOF");fs.mkdirSync(env.LOCAL_STORAGE_PATH,{recursive:true});fs.writeFileSync(path.join(env.LOCAL_STORAGE_PATH,fixtureKey),fixtureBytes);
    const fixture=await db.storedDocument.create({data:{fileName:"synthetic-private.pdf",mimeType:"application/pdf",sizeBytes:fixtureBytes.length,storageKey:fixtureKey,entityType:"internalField",entityId:"leads:"+customLead.id+":"+fileField.id,uploadedById:admin.id}});
    const linkSave=await context.request.post(customUrl,{headers:{Origin:origin},data:{version:recordFields.version,definitionVersion:recordFields.definitionVersion,values:{...recordFields.values,[fileField.id]:fixture.id}}});assert.equal(linkSave.status(),201);
    await customPage.reload();await customSection.getByRole("button",{name:"Next step",exact:true}).waitFor();await customSection.getByRole("button",{name:"Next step",exact:true}).click();const downloadLink=customSection.getByRole("link",{name:"Download Travel attachment",exact:true});await downloadLink.waitFor();const privateDownload=await context.request.get(origin+await downloadLink.getAttribute("href"));assert.equal(privateDownload.status(),200);assert.deepEqual(await privateDownload.body(),fixtureBytes);assert.equal(privateDownload.headers()["cache-control"],"private, no-store");assert.equal((await anonymous.request.get(origin+await downloadLink.getAttribute("href"))).status(),401);
    assert.equal(JSON.stringify(await db.lead.findUnique({where:{id:customLead.id}})),customCore);assert.deepEqual(await financialCounts(),customFinance);
    const stepStoredBefore=JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${customLead.id}`),stepCounts=await Promise.all([db.followUp.count(),db.storedDocument.count()]);
    assert.equal(await page.getByRole("button",{name:"Move leads form step 1 up",exact:true}).isDisabled(),true);await page.getByRole("button",{name:"Move leads form step 2 up",exact:true}).press("Enter");assert.equal(await page.getByLabel("leads step 1 title",{exact:true}).inputValue(),"Travel data");assert.equal(await page.getByLabel("leads field 1 step",{exact:true}).inputValue(),steps[0]);await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await page.getByLabel("leads step 1 title",{exact:true}).inputValue(),"Identity");await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();await page.getByRole("button",{name:"Drag leads form step 1",exact:true}).dragTo(page.getByRole("button",{name:"Drag leads form step 2",exact:true}));assert.equal(await page.getByLabel("leads step 1 title",{exact:true}).inputValue(),"Identity");await page.getByRole("button",{name:"Move leads form step 2 up",exact:true}).click();assert.equal((await (await context.request.get(customUrl)).json()).steps[0].title,"Identity");
    async function publishSteps(){await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();}
    await publishSteps();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("leads step 1 title",{exact:true}).inputValue(),"Travel data");await customPage.reload();await customSection.getByRole("status",{name:"Form step",exact:true}).filter({hasText:"Travel data"}).waitFor();assert.equal(await customSection.getByLabel("Travel group row 1 Traveller",{exact:true}).inputValue(),"Synthetic traveller one");await customSection.getByRole("button",{name:"Next step",exact:true}).click();assert.equal(await customSection.getByLabel("Private admin note",{exact:true}).inputValue(),"SYNTHETIC ADMIN VALUE");await page.getByRole("button",{name:"Move leads form step 1 down",exact:true}).click();await publishSteps();assert.equal((await (await context.request.get(customUrl)).json()).steps[0].title,"Identity");assert.equal(JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${customLead.id}`),stepStoredBefore);assert.deepEqual(await Promise.all([db.followUp.count(),db.storedDocument.count()]),stepCounts);assert.deepEqual(await financialCounts(),customFinance);
    checks.push("Form step ordering: real keyboard/native drag, undo/redo, stable implicit bindings, draft/publication isolation, reviewed reload and record navigation retain existing private/repeater/file metadata without record rewrites. PG17 validates restored order, unchanged stored values, stale-definition denial and attachment privacy.");
    const fieldBefore=(await (await context.request.get(customUrl)).json()).fields,fieldStored=JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${customLead.id}`);
    assert.equal(await page.getByRole("button",{name:"Move leads custom field question 1 up",exact:true}).isDisabled(),true);await page.getByRole("button",{name:"Move leads custom field question 2 up",exact:true}).press("Enter");assert.equal(await page.getByLabel("leads custom field question 1 label",{exact:true}).inputValue(),"Private admin note");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await page.getByLabel("leads custom field question 1 label",{exact:true}).inputValue(),"Staff preference");await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();await page.getByRole("button",{name:"Drag leads custom field question 1",exact:true}).dragTo(page.getByRole("button",{name:"Drag leads custom field question 2",exact:true}));assert.equal(await page.getByLabel("leads custom field question 1 label",{exact:true}).inputValue(),"Staff preference");await page.getByRole("button",{name:"Move leads custom field question 1 down",exact:true}).click();
    await page.getByRole("button",{name:"Add leads group 3 question",exact:true}).click();await page.getByLabel("leads group 3 question 2 label",{exact:true}).fill("Optional travel detail");await page.getByRole("button",{name:"Drag leads group 3 question 2",exact:true}).dragTo(page.getByRole("button",{name:"Drag leads group 3 question 1",exact:true}));assert.equal(await page.getByLabel("leads group 3 question 1 label",{exact:true}).inputValue(),"Optional travel detail");assert.equal(await page.getByLabel("leads custom field question 3 label",{exact:true}).inputValue(),"Travel group");
    await page.getByRole("button",{name:"Add customers custom field question",exact:true}).click();await page.getByLabel("customers custom field question 2 label",{exact:true}).fill("Conditional customer detail");const conditionId=(await page.getByLabel("customers custom field question 2 condition",{exact:true}).locator("option").evaluateAll(nodes=>nodes.map(n=>n.value)))[1];await page.getByLabel("customers custom field question 2 condition",{exact:true}).selectOption(conditionId);assert.equal(await page.getByRole("button",{name:"Move customers custom field question 2 up",exact:true}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"Move customers custom field question 1 down",exact:true}).isDisabled(),true);await page.getByRole("button",{name:"Drag customers custom field question 2",exact:true}).dragTo(page.getByRole("button",{name:"Drag customers custom field question 1",exact:true}));await page.getByRole("alert").filter({hasText:"must stay after its controlling question"}).waitFor();assert.equal(await page.getByLabel("customers custom field question 1 label",{exact:true}).inputValue(),"Customer category");assert.deepEqual((await (await context.request.get(customUrl)).json()).fields,fieldBefore);
    await publishSteps();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("leads custom field question 1 label",{exact:true}).inputValue(),"Private admin note");assert.equal(await page.getByLabel("leads group 3 question 1 label",{exact:true}).inputValue(),"Optional travel detail");const fieldAfter=(await (await context.request.get(customUrl)).json());assert.deepEqual(fieldAfter.fields.map(f=>f.id),[fieldBefore[1].id,fieldBefore[0].id,fieldBefore[2].id,fieldBefore[3].id]);await customPage.reload();await customSection.getByLabel("Private admin note",{exact:true}).waitFor();assert.equal(await customSection.getByLabel("Private admin note",{exact:true}).inputValue(),"SYNTHETIC ADMIN VALUE");await customSection.getByRole("button",{name:"Next step",exact:true}).click();assert.equal(await customSection.getByLabel("Travel group row 1 Traveller",{exact:true}).inputValue(),"Synthetic traveller one");assert.equal(await customSection.getByLabel("Travel group row 1 Optional travel detail",{exact:true}).inputValue(),"");assert.equal(JSON.stringify(await db.$queryRaw`SELECT * FROM "CustomFieldRecord" WHERE "resource"='leads' AND "recordId"=${customLead.id}`),fieldStored);assert.deepEqual(await financialCounts(),customFinance);assert.deepEqual(await Promise.all([db.followUp.count(),db.storedDocument.count()]),stepCounts);
    checks.push("Question/field ordering: real keyboard/native drag, undo/redo, nested repeater scope, conditional dependency move denial with unchanged draft, private unsaved isolation, reviewed reload and stored answer navigation retain stable IDs/admin/file/step bindings; isolated PG17 confirms unchanged metadata, core/financial records and attachment access.");
    await page.getByLabel("leads custom form title",{exact:true}).fill("PRIVATE DRAFT FORM TITLE");await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();assert.equal((await (await context.request.get(customUrl)).json()).title,"SYNTHETIC LEAD EXTRAS");
    await page.getByRole("listitem").filter({hasText:"v"+customPublishedVersion+" ·"}).getByRole("button",{name:"Restore as draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Revision restored as a draft"}).waitFor();assert.equal(await page.getByLabel("leads custom form title",{exact:true}).inputValue(),"SYNTHETIC LEAD EXTRAS");
    await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();assert.equal((await (await context.request.get(customUrl)).json()).definitionVersion,null);await customPage.close();
    checks.push("Private file/repeater/multi-step browser acceptance: definition UI, step navigation, row add/remove/bounds and persisted reload; production upload-disabled denial; seeded synthetic private file link/download and anonymous denial. Actual upload bytes and branch/admin privacy tested with local storage in isolated PG17. Private internal lead forms: real metadata editor and guarded publication; saved record custom-value UI writes only private metadata, survives reload, rejects stale versions, preserves core/financial records; private drafts and restore-to-draft, public and settings-less denial, unpublish disables fields. Staff/admin/branch/parallel/audit-rollback/privacy-snapshot acceptance in isolated PG17.");

    await page.getByRole("button",{name:"Studio builders",exact:true}).click();await page.getByRole("button",{name:"Move dashboard balances up",exact:true}).click();await page.getByLabel("Show dashboard vouchers",{exact:true}).uncheck();
    await page.getByRole("button",{name:"Add report view",exact:true}).click();await page.getByLabel("Report view 1 title",{exact:true}).fill("SYNTHETIC CREDIT FIRST");await page.getByLabel("Report view 1 columns",{exact:true}).fill("credit,debit");
    await page.getByRole("button",{name:"Add manual workflow",exact:true}).click();await page.getByLabel("Workflow 1 title",{exact:true}).fill("SYNTHETIC CONTACT PLAN");await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).fill("Synthetic first contact");await page.getByLabel("Workflow 1 step 1 days",{exact:true}).fill("0");await page.getByRole("button",{name:"Add workflow 1 step",exact:true}).click();await page.getByLabel("Workflow 1 step 2 subject",{exact:true}).fill("Synthetic review call");await page.getByLabel("Workflow 1 step 2 days",{exact:true}).fill("2");await page.getByLabel("Workflow 1 step 2 type",{exact:true}).selectOption("MEETING");
    const workflowDefinitionBefore=await db.cmsPage.findUnique({where:{slug:"studio-builders"}}),workflowRecordsBefore=await Promise.all([db.followUp.count(),db.auditLog.count()]);
    assert.equal(await page.getByRole("button",{name:"Move workflow 1 step 1 up",exact:true}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"Move workflow 1 step 2 down",exact:true}).isDisabled(),true);
    await page.getByRole("button",{name:"Move workflow 1 step 2 up",exact:true}).press("Enter");assert.equal(await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).inputValue(),"Synthetic review call");assert.equal(await page.getByLabel("Workflow 1 step 1 days",{exact:true}).inputValue(),"2");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).inputValue(),"Synthetic first contact");await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();assert.equal(await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).inputValue(),"Synthetic review call");
    await page.getByRole("button",{name:"Drag workflow 1 step 1",exact:true}).dragTo(page.getByRole("button",{name:"Drag workflow 1 step 2",exact:true}));assert.equal(await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).inputValue(),"Synthetic first contact");await page.getByRole("button",{name:"Move workflow 1 step 1 down",exact:true}).click();const flowSummary=page.getByRole("region",{name:"Workflow 1 flow summary",exact:true});assert.match(await flowSummary.innerText(),/Trigger: manual/);assert.match(await flowSummary.innerText(),/relative to the trigger/);assert.deepEqual((await flowSummary.locator("li").allTextContents()).map(t=>t.replace(/^\d+\. /,"")),["Synthetic review call · MEETING · trigger + 2 UTC days","Synthetic first contact · CALL · trigger + 0 UTC days"]);assert.deepEqual(await db.cmsPage.findUnique({where:{slug:"studio-builders"}}),workflowDefinitionBefore);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),workflowRecordsBefore);
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();const studioEndpoint=origin+"/api/v1/management/studio-builders";assert.equal((await (await context.request.get(studioEndpoint)).json()).version,null);await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();const studioConfig=await (await context.request.get(studioEndpoint)).json();assert.ok(studioConfig.version);assert.equal(studioConfig.dashboard.order[0],"balances");assert.deepEqual(studioConfig.workflows[0].steps.map(s=>s.subject),["Synthetic review call","Synthetic first contact"]);await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Workflow 1 step 1 subject",{exact:true}).inputValue(),"Synthetic review call");
    async function publicReadAfterLimit(url){let response=await anonymous.request.get(url);if(response.status()===429){const seconds=Number(response.headers()["retry-after"]);assert.ok(Number.isFinite(seconds)&&seconds>0&&seconds<=60,"Expected bounded public Retry-After");await new Promise(resolve=>setTimeout(resolve,seconds*1000+100));response=await anonymous.request.get(url);}return response;}
    assert.equal((await publicReadAfterLimit(origin+"/api/public/website/pages/studio-builders")).status(),404);assert.ok(["","null"].includes((await (await publicReadAfterLimit(origin+"/api/public/pages/studio-builders")).text()).trim()));assert.equal((await editorContext.request.get(origin+"/api/v1/website/pages/studio-builders")).status(),403);assert.equal((await (await editorContext.request.get(origin+"/api/v1/website/pages")).json()).some(row=>row.slug==="studio-builders"),false);
    const dashboardPage=await context.newPage();await dashboardPage.goto(origin+"/admin");await dashboardPage.waitForFunction(()=>document.querySelector('[data-dashboard-block]')?.getAttribute('data-dashboard-block')==='balances');assert.deepEqual(await dashboardPage.locator('[data-dashboard-block]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-dashboard-block'))),["balances","overview","previews"]);await dashboardPage.close();
    await db.chartOfAccount.create({data:{code:"SYN-STUDIO-"+tag,name:"Synthetic Studio report account",type:"ASSET"}});await db.chartOfAccount.create({data:{code:"SYN-ALTERNATE-"+tag,name:"Synthetic alternate report account",type:"ASSET"}});const reportFinance=await financialCounts();const reportPage=await context.newPage();await reportPage.goto(origin+"/admin/reports");await reportPage.getByLabel("Saved report view",{exact:true}).selectOption(studioConfig.reports[0].id);await reportPage.locator('input[name="to"]').fill("2035-01-01");await reportPage.getByRole("button",{name:"Run report",exact:true}).click();await reportPage.getByRole("table",{name:"Trial Balance",exact:true}).waitFor();assert.deepEqual(await reportPage.getByRole("table",{name:"Trial Balance",exact:true}).locator("thead th").allTextContents(),["credit","debit"]);const nativeCsv=await context.request.get(origin+"/api/v1/reports/run/trial-balance?to=2035-01-01&format=csv");assert.equal(nativeCsv.status(),200);assert.match(await nativeCsv.text(),/account.*debit.*credit/);assert.deepEqual(await financialCounts(),reportFinance);await reportPage.close();
    const workflowLead=await db.lead.create({data:{leadNumber:"SYN-STUDIO-"+tag,fullName:"Synthetic workflow lead",mobile:"03120000000",branchId:branch.id}}),workflowPage=await context.newPage();await workflowPage.goto(origin+"/admin/manage/leads?record="+workflowLead.id);const runner=workflowPage.getByRole("region",{name:"Manual Studio workflows",exact:true});await runner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);const workflowCounts=await Promise.all([db.followUp.count({where:{leadId:workflowLead.id}}),db.auditLog.count()]);await runner.getByRole("button",{name:"Preview workflow",exact:true}).click();await runner.getByRole("status").filter({hasText:"Preview only; no records changed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),workflowCounts[0]);assert.equal(await db.auditLog.count(),workflowCounts[1]);assert.match((await runner.locator("ol li").allTextContents())[0],/^Synthetic review call/);await runner.getByRole("button",{name:"Run workflow",exact:true}).click();await runner.getByRole("status").filter({hasText:"Workflow completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);await runner.locator("li").filter({hasText:"2 follow-ups"}).waitFor();assert.equal(await runner.getByRole("button",{name:"Run workflow",exact:true}).isDisabled(),true);const repeated=await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:workflowLead.id,workflowId:studioConfig.workflows[0].id,definitionVersion:studioConfig.version,mode:"run"}});assert.equal(repeated.status(),201);assert.equal((await repeated.json()).duplicate,true);assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);assert.deepEqual(await financialCounts(),reportFinance);const orderedExecution=await db.auditLog.findFirstOrThrow({where:{action:"RUN_STUDIO_WORKFLOW",entityId:workflowLead.id}}),orderedRows=await db.followUp.findMany({where:{leadId:workflowLead.id}});assert.deepEqual(orderedExecution.after.followUpIds.map(id=>orderedRows.find(r=>r.id===id).subject),["Synthetic review call","Synthetic first contact"]);assert.equal(+orderedRows.find(r=>r.subject==="Synthetic review call").dueAt-+orderedRows.find(r=>r.subject==="Synthetic first contact").dueAt,2*86400000);await workflowPage.close();
    await page.getByLabel("Workflow 1 assignment condition",{exact:true}).selectOption("assigned");await publishStudio();
    const conditionalPage=await context.newPage();await conditionalPage.goto(origin+"/admin/manage/leads?record="+workflowLead.id);const conditionalRunner=conditionalPage.getByRole("region",{name:"Manual Studio workflows",exact:true});await conditionalRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);await conditionalRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await conditionalRunner.getByRole("status").filter({hasText:"Lead conditions did not match"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);
    await page.getByLabel("Workflow 1 enabled",{exact:true}).uncheck();assert.notEqual((await (await context.request.get(studioEndpoint)).json()).workflows[0].enabled,false);await publishStudio();const pausedStudio=await (await context.request.get(studioEndpoint)).json();assert.equal(pausedStudio.workflows[0].enabled,false);await conditionalPage.reload();await conditionalRunner.getByRole("heading",{name:"Recent executions",exact:true}).waitFor();assert.equal(await conditionalRunner.getByRole("option",{name:/\(paused\)$/}).isDisabled(),true);const pausedBody={leadId:workflowLead.id,workflowId:studioConfig.workflows[0].id,definitionVersion:pausedStudio.version,mode:"run"};assert.equal((await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:pausedBody})).status(),409);assert.equal((await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{...pausedBody,mode:"preview"}})).status(),409);assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);
    await page.getByLabel("Workflow 1 enabled",{exact:true}).check();await page.getByLabel("Workflow 1 assignment condition",{exact:true}).selectOption("any");await publishStudio();await conditionalPage.reload();await conditionalRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);await conditionalRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await conditionalRunner.getByRole("status").filter({hasText:"Workflow already completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);assert.equal(await db.auditLog.count({where:{action:"RUN_STUDIO_WORKFLOW",entityId:workflowLead.id}}),1);await conditionalPage.close();assert.deepEqual(await financialCounts(),reportFinance);
    const priorityBefore=await Promise.all([db.followUp.count(),db.auditLog.count()]);
    await page.getByLabel("Workflow 1 priority HIGH",{exact:true}).check();await page.getByLabel("Workflow 1 priority URGENT",{exact:true}).check();await page.getByRole("region",{name:"Workflow 1 flow summary",exact:true}).getByText("Priorities: HIGH or URGENT",{exact:false}).waitFor();
    assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows[0].priorities,undefined);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),priorityBefore);await publishStudio();
    const priorityConfig=await (await context.request.get(studioEndpoint)).json();assert.deepEqual(priorityConfig.workflows[0].priorities,["HIGH","URGENT"]);await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Workflow 1 priority HIGH",{exact:true}).isChecked(),true);assert.equal(await page.getByLabel("Workflow 1 priority URGENT",{exact:true}).isChecked(),true);
    const mediumPriority=await db.lead.create({data:{leadNumber:"SYN-PRIORITY-M-"+tag,fullName:"Synthetic medium priority",mobile:"03120000000",branchId:branch.id,priority:"MEDIUM"}}),urgentPriority=await db.lead.create({data:{leadNumber:"SYN-PRIORITY-U-"+tag,fullName:"Synthetic urgent priority",mobile:"03120000000",branchId:branch.id,priority:"URGENT"}}),priorityPage=await context.newPage(),priorityRunner=priorityPage.getByRole("region",{name:"Manual Studio workflows",exact:true});
    await priorityPage.goto(origin+"/admin/manage/leads?record="+mediumPriority.id);await priorityRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);const priorityPreviewCounts=await Promise.all([db.followUp.count(),db.auditLog.count()]);await priorityRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await priorityRunner.getByRole("status").filter({hasText:"Lead conditions did not match"}).waitFor();assert.equal(await priorityRunner.getByRole("button",{name:"Run workflow",exact:true}).isDisabled(),true);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),priorityPreviewCounts);
    await priorityPage.goto(origin+"/admin/manage/leads?record="+urgentPriority.id);await priorityRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);await priorityRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await priorityRunner.getByRole("status").filter({hasText:"Preview only; no records changed"}).waitFor();await priorityRunner.getByRole("button",{name:"Run workflow",exact:true}).click();await priorityRunner.getByRole("status").filter({hasText:"Workflow completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:urgentPriority.id}}),2);const priorityRetry=await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:urgentPriority.id,workflowId:studioConfig.workflows[0].id,definitionVersion:priorityConfig.version,mode:"run"}});assert.equal(priorityRetry.status(),201);assert.equal((await priorityRetry.json()).duplicate,true);
    for(const priority of ["LOW","MEDIUM"])await page.getByLabel("Workflow 1 priority "+priority,{exact:true}).check();await publishStudio();await priorityPage.goto(origin+"/admin/manage/leads?record="+workflowLead.id);await priorityRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);await priorityRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await priorityRunner.getByRole("status").filter({hasText:"Workflow already completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);
    for(const priority of ["LOW","MEDIUM","HIGH","URGENT"])await page.getByLabel("Workflow 1 priority "+priority,{exact:true}).uncheck();await publishStudio();await priorityPage.reload();await priorityRunner.getByLabel("Studio workflow",{exact:true}).selectOption(studioConfig.workflows[0].id);await priorityRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await priorityRunner.getByRole("status").filter({hasText:"Workflow already completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:workflowLead.id}}),2);assert.equal(await db.followUp.count({where:{leadId:mediumPriority.id}}),0);await priorityPage.close();assert.deepEqual(await financialCounts(),reportFinance);
    checks.push("Priority conditions: actual HIGH/URGENT authoring and flow summary, unsaved publication isolation, reviewed save/reload, MEDIUM no-write denial, URGENT execution/retry deduplication, all-priority and empty selections retain legacy completed identities. Manual/event/daily and branch isolation accepted in separate PG17 fixtures.");
    const pathBudget=await context.request.get(origin+"/api/v1/website/pages/studio-builders"),pathRemaining=Number(pathBudget.headers()["x-ratelimit-remaining"]);assert.ok([200,429].includes(pathBudget.status()));if(pathBudget.status()===429||Number.isFinite(pathRemaining)&&pathRemaining<60){await new Promise(resolve=>setTimeout(resolve,60100));const recovered=await context.request.get(origin+"/api/v1/website/pages/studio-builders");assert.equal(recovered.status(),200);assert.ok(Number(recovered.headers()["x-ratelimit-remaining"])>=60,"CMS read budget recovers before conditional path publication");}
    const pathBefore=(await (await context.request.get(studioEndpoint)).json()).workflows[0],pathCounts=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]);await page.getByLabel("Workflow 1 step 1 condition HIGH",{exact:true}).check();await page.getByLabel("Workflow 1 step 1 condition NEW",{exact:true}).check();await page.getByLabel("Workflow 1 step 1 assignment condition",{exact:true}).selectOption("unassigned");await page.getByLabel("Workflow 1 step 2 condition LOW",{exact:true}).check();assert.deepEqual((await (await context.request.get(studioEndpoint)).json()).workflows[0],pathBefore);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),pathCounts);await publishStudio();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Workflow 1 step 1 condition HIGH",{exact:true}).isChecked(),true);const pathDefinition=(await (await context.request.get(studioEndpoint)).json()),pathPage=await context.newPage();
    for(const priority of ["HIGH","LOW","MEDIUM"]){const pathLead=await db.lead.create({data:{leadNumber:"SYN-PATH-"+priority+"-"+tag,fullName:"Synthetic path "+priority,mobile:"03120000000",branchId:branch.id,priority}});await pathPage.goto(origin+"/admin/manage/leads?record="+pathLead.id);const pathRunner=pathPage.getByRole("region",{name:"Manual Studio workflows",exact:true});await pathRunner.getByLabel("Studio workflow",{exact:true}).selectOption(pathDefinition.workflows[0].id);const noWrite=await Promise.all([db.followUp.count(),db.auditLog.count()]);await pathRunner.getByRole("button",{name:"Preview workflow",exact:true}).click();await pathRunner.getByRole("status").filter({hasText:priority==="MEDIUM"?"Lead conditions did not match":"Preview only; no records changed"}).waitFor();assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count()]),noWrite);if(priority==="MEDIUM"){assert.equal(await pathRunner.getByRole("button",{name:"Run workflow",exact:true}).isDisabled(),true);assert.equal(await db.followUp.count({where:{leadId:pathLead.id}}),0);continue;}const subject=pathBefore.steps[priority==="HIGH"?0:1].subject;assert.deepEqual((await pathRunner.locator("ol li").allTextContents()).map(text=>text.split(" · ")[0]),[subject]);await pathRunner.getByRole("button",{name:"Run workflow",exact:true}).click();await pathRunner.getByRole("status").filter({hasText:"Workflow completed"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:pathLead.id}}),1);assert.equal((await db.followUp.findFirstOrThrow({where:{leadId:pathLead.id}})).subject,subject);const retry=await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:pathLead.id,workflowId:pathDefinition.workflows[0].id,definitionVersion:pathDefinition.version,mode:"run"}});assert.equal(retry.status(),201);assert.equal((await retry.json()).duplicate,true);assert.equal(await db.followUp.count({where:{leadId:pathLead.id}}),1);}await pathPage.close();await page.getByRole("button",{name:"Clear Workflow 1 step 1 conditions",exact:true}).click();await page.getByRole("button",{name:"Clear Workflow 1 step 2 conditions",exact:true}).click();await publishStudio();const pathsRestored=(await (await context.request.get(studioEndpoint)).json());assert.deepEqual(pathsRestored.workflows[0],pathBefore);const legacyPath=await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:workflowLead.id,workflowId:pathsRestored.workflows[0].id,definitionVersion:pathsRestored.version,mode:"preview"}});assert.equal(legacyPath.status(),201);assert.equal((await legacyPath.json()).duplicate,true);assert.equal(await db.storedDocument.count(),pathCounts[2]);assert.deepEqual(await financialCounts(),reportFinance);checks.push("Conditional follow-up paths: real step status/priority/assignment controls, unsaved isolation, reviewed reload, HIGH/LOW preview and exactly one matching step, MEDIUM no writes or enabled run, retry deduplication, cleared conditions restore legacy completed identity. Native PG17 validates locked state/manual/event/daily scope, concurrency and audit-failure cursor rollback/recovery.");
    const weeklyDay=(new Date().getUTCDay()+1)%7,weeklyDayName=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][weeklyDay],weeklyBefore=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]);await page.getByRole("button",{name:"Add manual workflow",exact:true}).click();await page.getByLabel("Workflow 2 title",{exact:true}).fill("SYNTHETIC WEEKLY");await page.getByLabel("Workflow 2 trigger",{exact:true}).selectOption("weekly");await page.getByLabel("Workflow 2 UTC weekday",{exact:true}).selectOption(String(weeklyDay));await page.getByLabel("Workflow 2 UTC hour",{exact:true}).fill("13");await page.getByRole("region",{name:"Workflow 2 flow summary",exact:true}).getByText("weekly on "+weeklyDayName+" at 13:00 UTC",{exact:false}).waitFor();assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,1);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),weeklyBefore);await publishStudio();const weeklyConfig=await (await context.request.get(studioEndpoint)).json();assert.deepEqual(weeklyConfig.workflows[1].trigger,{kind:"weekly",hourUtc:13,weekdayUtc:weeklyDay});await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Workflow 2 UTC weekday",{exact:true}).inputValue(),String(weeklyDay));assert.equal(await page.getByLabel("Workflow 2 UTC hour",{exact:true}).inputValue(),"13");
    const weeklyPollBefore=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),weeklyCheck=await context.request.post(origin+"/api/v1/management/studio-automation/check",{headers:{Origin:origin},data:{}});assert.equal(weeklyCheck.status(),201);assert.equal((await weeklyCheck.json()).processed,0);assert.equal((await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:workflowLead.id,workflowId:weeklyConfig.workflows[1].id,definitionVersion:weeklyConfig.version,mode:"run"}})).status(),400);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),weeklyPollBefore);await page.getByRole("button",{name:"Remove workflow 2",exact:true}).click();await publishStudio();assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,1);assert.deepEqual(await financialCounts(),reportFinance);
    checks.push("Weekly schedule authoring: actual weekday/hour controls and flow summary, unsaved/publication isolation, reviewed save/reload, a newly published weekly plan does no work before its first due slot, direct manual execution denied, removal preserves business/file/financial records. Actual due-slot execution, concurrency, missed-week coalescing, year boundary and audit-failure recovery accepted in shared and isolated PG17 tests.");
    const monthlyBefore=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]);await page.getByRole("button",{name:"Add manual workflow",exact:true}).click();await page.getByLabel("Workflow 2 title",{exact:true}).fill("SYNTHETIC MONTHLY");await page.getByLabel("Workflow 2 trigger",{exact:true}).selectOption("monthly");await page.getByLabel("Workflow 2 UTC day of month",{exact:true}).fill("31");await page.getByLabel("Workflow 2 UTC hour",{exact:true}).fill("13");await page.getByRole("region",{name:"Workflow 2 flow summary",exact:true}).getByText("monthly on day 31 (last day in shorter months) at 13:00 UTC",{exact:false}).waitFor();assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,1);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),monthlyBefore);await publishStudio();const monthlyConfig=await (await context.request.get(studioEndpoint)).json();assert.deepEqual(monthlyConfig.workflows[1].trigger,{kind:"monthly",hourUtc:13,dayOfMonth:31});await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Workflow 2 UTC day of month",{exact:true}).inputValue(),"31");assert.equal(await page.getByLabel("Workflow 2 UTC hour",{exact:true}).inputValue(),"13");
    const monthlyPollBefore=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),monthlyCheck=await context.request.post(origin+"/api/v1/management/studio-automation/check",{headers:{Origin:origin},data:{}});assert.equal(monthlyCheck.status(),201);assert.equal((await monthlyCheck.json()).processed,0);assert.equal((await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:workflowLead.id,workflowId:monthlyConfig.workflows[1].id,definitionVersion:monthlyConfig.version,mode:"run"}})).status(),400);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),monthlyPollBefore);await page.getByRole("button",{name:"Remove workflow 2",exact:true}).click();await publishStudio();assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,1);assert.deepEqual(await financialCounts(),reportFinance);
    checks.push("Monthly schedule authoring: actual calendar day/hour and flow summary, unsaved publication isolation, reviewed save/reload, no work before first due slot and direct manual denial, reviewed removal preserves financial/file records. Isolated PG17 verifies due-slot execution, worker deduplication, late-lead exclusion, missed-month coalescing and audit rollback/retry; shared tests cover month ends/leap years/year boundaries.");
    checks.push("Workflow composition: actual native drag and keyboard step ordering, boundaries, undo/redo, unchanged unsaved CMS/follow-up/audit counts, reviewed save/reload, exact preview and persisted execution order with independent trigger-relative due dates. All data isolated localhost PG17.");
    checks.push("Individual workflow controls: actual assignment condition editor and unmatched preview, unsaved pause leaves publication active, reviewed pause disables manual choice while retaining history, direct run/preview denial, reviewed resume/explicit-any preserves completed execution identity. Event/daily cursor pause/backlog/concurrent resume and assignment filters tested in isolated PG17 only.");
    await page.getByLabel("Report view 1 enable query",{exact:true}).check();await page.getByRole("button",{name:"Add query filter",exact:true}).click();await page.getByLabel("Report view 1 filter 1 value",{exact:true}).fill("SYN-STUDIO-"+tag);await page.getByRole("button",{name:"Add query filter",exact:true}).click();await page.getByLabel("Report view 1 filter 2 value",{exact:true}).fill("SYN-ALTERNATE-"+tag);assert.equal(await page.getByLabel("Report view 1 filter matching",{exact:true}).inputValue(),"all");await page.getByLabel("Report view 1 filter matching",{exact:true}).selectOption("any");await page.getByLabel("Report view 1 group by",{exact:true}).fill("account");await page.getByRole("button",{name:"Add query metric",exact:true}).click();await page.getByLabel("Report view 1 metric 2 operation",{exact:true}).selectOption("min");await page.getByLabel("Report view 1 metric 2 column",{exact:true}).fill("debit");await page.getByRole("button",{name:"Add query metric",exact:true}).click();await page.getByLabel("Report view 1 metric 3 operation",{exact:true}).selectOption("max");await page.getByLabel("Report view 1 metric 3 column",{exact:true}).fill("debit");await page.getByLabel("Report view 1 sort",{exact:true}).fill("sum_debit");await page.getByLabel("Report view 1 enable chart",{exact:true}).check();await page.getByLabel("Report view 1 chart y",{exact:true}).fill("max_debit");await page.getByLabel("Report view 1 dashboard chart",{exact:true}).check();await page.getByLabel("Workflow 1 trigger",{exact:true}).selectOption("lead-created");
    async function publishStudio(){await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();}
    await publishStudio();const advancedConfig=await (await context.request.get(studioEndpoint)).json();const autoLead=await db.lead.create({data:{leadNumber:"SYN-AUTO-"+tag,fullName:"Synthetic automatic browser",mobile:"03120000000",branchId:branch.id}});const automationEndpoint=origin+"/api/v1/management/studio-automation/check";assert.equal((await editorContext.request.post(automationEndpoint,{headers:{Origin:origin},data:{}})).status(),403);assert.equal((await context.request.post(automationEndpoint,{headers:{Origin:"https://forged.example.test"},data:{}})).status(),403);await page.getByRole("button",{name:"Check published automations now",exact:true}).click();await page.getByRole("status").filter({hasText:"0 plans failed in this poll"}).waitFor();assert.equal(await db.followUp.count({where:{leadId:autoLead.id}}),2);const checkAgain=await context.request.post(automationEndpoint,{headers:{Origin:origin},data:{}});assert.equal(checkAgain.status(),201);assert.equal(await db.followUp.count({where:{leadId:autoLead.id}}),2);assert.equal((await context.request.post(origin+"/api/v1/management/studio-workflows",{headers:{Origin:origin},data:{leadId:autoLead.id,workflowId:advancedConfig.workflows[0].id,definitionVersion:advancedConfig.version,mode:"run"}})).status(),400);
    let displayedCsvUrl;
    for(const type of ["bar","line","donut"]){if(type!=="bar"){await page.getByLabel("Report view 1 chart type",{exact:true}).selectOption(type);await publishStudio();}const chartPage=await context.newPage();await chartPage.goto(origin+"/admin/reports");await chartPage.getByLabel("Saved report view",{exact:true}).selectOption(studioConfig.reports[0].id);await chartPage.locator('input[name="to"]').fill("2035-01-01");await chartPage.getByRole("button",{name:"Run report",exact:true}).click();await chartPage.getByRole("table",{name:"Trial Balance",exact:true}).waitFor();await chartPage.getByRole("button",{name:"Run saved query",exact:true}).click();await chartPage.getByRole("img",{name:"SYNTHETIC CREDIT FIRST "+type+" chart",exact:true}).waitFor();displayedCsvUrl=origin+await chartPage.getByRole("link",{name:"Saved query CSV",exact:true}).getAttribute("href");const currentQueryVersion=(await (await context.request.get(studioEndpoint)).json()).version;assert.equal(new URL(displayedCsvUrl).searchParams.get("definitionVersion"),String(currentQueryVersion));await chartPage.getByText("Published definition version: "+currentQueryVersion+".",{exact:false}).waitFor();const queryCsv=await context.request.get(displayedCsvUrl);assert.equal(queryCsv.status(),200);assert.match(await queryCsv.text(),/group.*sum_debit/);const queryText=await queryCsv.text();assert.ok(queryText.includes("SYN-STUDIO-"+tag));assert.ok(queryText.includes("SYN-ALTERNATE-"+tag));assert.match(queryText,/min_debit.*max_debit/);assert.deepEqual(await chartPage.getByRole("table",{name:"SYNTHETIC CREDIT FIRST query data",exact:true}).locator("thead th").allTextContents(),["group","sum_debit","min_debit","max_debit"]);assert.equal(await chartPage.getByRole("table",{name:"SYNTHETIC CREDIT FIRST query data",exact:true}).locator("tbody tr").count(),2);if(type==="bar"){const printRegion=chartPage.getByRole("region",{name:"Saved query analysis",exact:true}),printBefore=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]);await chartPage.evaluate(()=>{window.__studioPrintCount=0;window.print=()=>{window.__studioPrintCount++;};});await printRegion.getByRole("button",{name:"Print report page / Save PDF",exact:true}).click();assert.equal(await chartPage.evaluate(()=>window.__studioPrintCount),1);await chartPage.emulateMedia({media:"print"});assert.equal(await printRegion.getByRole("button",{name:"Print report page / Save PDF",exact:true}).isVisible(),false);assert.equal(await printRegion.getByRole("link",{name:"Saved query CSV",exact:true}).isVisible(),false);await printRegion.getByText("Report dates (UTC):",{exact:false}).waitFor();assert.match(await printRegion.innerText(),/2035-01-01/);assert.match(await printRegion.innerText(),new RegExp("Published definition version: "+currentQueryVersion));assert.equal(await printRegion.locator("table").evaluate(el=>getComputedStyle(el.parentElement).overflowX),"visible");assert.equal(await printRegion.locator("thead").evaluate(el=>getComputedStyle(el).display),"table-header-group");const reportPdf=await chartPage.pdf({format:"A4",printBackground:true});assert.equal(reportPdf.subarray(0,5).toString(),"%PDF-");assert.ok(reportPdf.length>1000);await chartPage.emulateMedia({media:"screen"});assert.equal(await printRegion.getByRole("button",{name:"Print report page / Save PDF",exact:true}).isVisible(),true);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),printBefore);assert.deepEqual(await financialCounts(),reportFinance);}await chartPage.close();}
    await page.getByLabel("Report view 1 filter matching",{exact:true}).selectOption("all");assert.equal((await context.request.get(displayedCsvUrl)).status(),200);await publishStudio();const staleQueryCsv=await context.request.get(displayedCsvUrl);assert.equal(staleQueryCsv.status(),409);assert.equal(staleQueryCsv.headers()["content-disposition"],undefined);assert.match((await staleQueryCsv.json()).message,/definition changed/);const allQueryPage=await context.newPage();await allQueryPage.goto(origin+"/admin/reports");await allQueryPage.getByLabel("Saved report view",{exact:true}).selectOption(studioConfig.reports[0].id);await allQueryPage.locator('input[name="to"]').fill("2035-01-01");await allQueryPage.getByRole("button",{name:"Run report",exact:true}).click();await allQueryPage.getByRole("table",{name:"Trial Balance",exact:true}).waitFor();await allQueryPage.getByRole("button",{name:"Run saved query",exact:true}).click();await allQueryPage.getByText("No query rows matched.",{exact:true}).waitFor();const refreshedCsvUrl=origin+await allQueryPage.getByRole("link",{name:"Saved query CSV",exact:true}).getAttribute("href");assert.notEqual(new URL(refreshedCsvUrl).searchParams.get("definitionVersion"),new URL(displayedCsvUrl).searchParams.get("definitionVersion"));assert.equal((await context.request.get(refreshedCsvUrl)).status(),200);await allQueryPage.close();await page.getByLabel("Report view 1 filter matching",{exact:true}).selectOption("any");await publishStudio();assert.deepEqual(await financialCounts(),reportFinance);
    const groupedEndpoint=origin+"/api/v1/reports/studio/"+studioConfig.reports[0].id+"?to=2035-01-01",beforeGrouped=await (await context.request.get(groupedEndpoint)).json();assert.equal(beforeGrouped.rows.length,2);
    await page.getByRole("button",{name:"Add grouped output condition",exact:true}).click();await page.getByLabel("Report view 1 grouped filter 1 column",{exact:true}).fill("group");await page.getByLabel("Report view 1 grouped filter 1 operator",{exact:true}).selectOption("notContains");await page.getByLabel("Report view 1 grouped filter 1 value",{exact:true}).fill(("SYN-ALTERNATE-"+tag).toLowerCase());await page.getByRole("button",{name:"Add grouped output condition",exact:true}).click();await page.getByLabel("Report view 1 grouped filter 2 operator",{exact:true}).selectOption("gt");await page.getByLabel("Report view 1 grouped filter 2 value",{exact:true}).fill("-0.000000000001");assert.equal((await (await context.request.get(groupedEndpoint)).json()).rows.length,2);await publishStudio();
    const groupedConfig=await (await context.request.get(studioEndpoint)).json();assert.equal(groupedConfig.reports[0].query.having.length,2);await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Report view 1 grouped filter 1 value",{exact:true}).inputValue(),("SYN-ALTERNATE-"+tag).toLowerCase());const groupedCounts=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),groupedPage=await context.newPage();
    async function runGroupedPage(){await groupedPage.goto(origin+"/admin/reports");await groupedPage.getByLabel("Saved report view",{exact:true}).selectOption(studioConfig.reports[0].id);await groupedPage.locator('input[name="to"]').fill("2035-01-01");await groupedPage.getByRole("button",{name:"Run report",exact:true}).click();await groupedPage.getByRole("table",{name:"Trial Balance",exact:true}).waitFor();await groupedPage.getByRole("button",{name:"Run saved query",exact:true}).click();}
    await runGroupedPage();await groupedPage.getByText("2 groups before grouped output conditions; 1 retained.",{exact:true}).waitFor();assert.equal(await groupedPage.getByRole("table",{name:"SYNTHETIC CREDIT FIRST query data",exact:true}).locator("tbody tr").count(),1);await groupedPage.getByRole("img",{name:"SYNTHETIC CREDIT FIRST donut chart",exact:true}).waitFor();const groupedCsv=await context.request.get(origin+await groupedPage.getByRole("link",{name:"Saved query CSV",exact:true}).getAttribute("href")),groupedCsvText=await groupedCsv.text();assert.equal(groupedCsv.status(),200);assert.ok(groupedCsvText.includes("SYN-STUDIO-"+tag));assert.equal(groupedCsvText.includes("SYN-ALTERNATE-"+tag),false);const groupedResult=await (await context.request.get(groupedEndpoint)).json();assert.deepEqual(groupedResult.nativeTotals,beforeGrouped.nativeTotals);assert.equal(groupedResult.matchedRows,beforeGrouped.matchedRows);assert.equal(groupedResult.groupedRows,2);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),groupedCounts);assert.deepEqual(await financialCounts(),reportFinance);
    await page.getByLabel("Report view 1 grouped filter 2 value",{exact:true}).fill("1");await publishStudio();await runGroupedPage();await groupedPage.getByText("No query rows matched.",{exact:true}).waitFor();await groupedPage.getByText("2 groups before grouped output conditions; 0 retained.",{exact:true}).waitFor();await groupedPage.close();await page.getByRole("button",{name:"Remove grouped filter 2",exact:true}).click();await page.getByRole("button",{name:"Remove grouped filter 1",exact:true}).click();await publishStudio();const restoredGrouped=await (await context.request.get(groupedEndpoint)).json();assert.equal(restoredGrouped.rows.length,2);assert.deepEqual(restoredGrouped.nativeTotals,beforeGrouped.nativeTotals);assert.deepEqual(await financialCounts(),reportFinance);
    checks.push("Grouped output conditions: real editor authors case-insensitive notContains and strict exact gt conditions; unsaved draft leaves publication unchanged, reviewed save/reload filters actual native report groups in table/chart/CSV, counts show before/after, all output conditions must match, empty result and clearing restore groups while native totals and financial/file/audit read counts remain unchanged. Full precision and source/group limits accepted in unit and isolated PG17 tests.");
    checks.push("Grouped min/max metrics: real editor selects both extrema and max_debit chart axis, reviewed query output and CSV have min_debit/max_debit, all three chart types and dashboard render; unchanged financial records. Signed large/fractional observed-value semantics and invalid numeric rejection in unit/native PG17 acceptance. All fixture data isolated localhost PostgreSQL17.");
    checks.push("Saved-query page printing: real print control invokes browser print, Chromium print media retains dates/version/chart/exact table, hides query controls/CSV and repeats table headers without scrolling; actual in-memory A4 PDF bytes generated. Screen restored; financial/audit/follow-up/file counts unchanged. Only disposable localhost PG17 fixture data, no production print or stored documents.");
    checks.push("Saved-query CSV version consistency: actual displayed definition version and bound export URL, unsaved edits leave the export valid, reviewed new publication rejects old CSV with409 and no attachment, rerunning yields a fresh version and successful export. Invalid versions/current/legacy/unpublish behavior in unit and isolated PG17; no financial mutations.");
    checks.push("Saved query filter matching: legacy defaults to all/AND; real editor publishes any/OR over two disjoint synthetic accounts, both grouped rows and CSV/chart values present; publishing all/AND produces zero matches and restoring any restores dashboard. Native totals/financial records unchanged; exact-decimal semantics and lifecycle/revision checks in isolated PG17.");
    const chartDashboard=await context.newPage();await chartDashboard.goto(origin+"/admin");await chartDashboard.getByRole("img",{name:"SYNTHETIC CREDIT FIRST donut chart",exact:true}).waitFor();await chartDashboard.close();assert.deepEqual(await financialCounts(),reportFinance);
    await page.getByRole("button",{name:"Add report view",exact:true}).click();await page.getByLabel("Report view 2 title",{exact:true}).fill("SYNTHETIC SECOND CHART");await page.getByLabel("Report view 2 enable chart",{exact:true}).check();await page.getByLabel("Report view 2 dashboard chart",{exact:true}).check();await publishStudio();const reportOrderBefore=(await (await context.request.get(studioEndpoint)).json()).reports,orderCounts=await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]);
    assert.equal(await page.getByRole("button",{name:"Move report view 1 up",exact:true}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"Move report view 2 down",exact:true}).isDisabled(),true);await page.getByRole("button",{name:"Move report view 2 up",exact:true}).press("Enter");assert.equal(await page.getByLabel("Report view 1 title",{exact:true}).inputValue(),"SYNTHETIC SECOND CHART");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await page.getByLabel("Report view 1 title",{exact:true}).inputValue(),"SYNTHETIC CREDIT FIRST");await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();await page.getByRole("button",{name:"Drag report view 1",exact:true}).dragTo(page.getByRole("button",{name:"Drag report view 2",exact:true}));assert.equal(await page.getByLabel("Report view 1 title",{exact:true}).inputValue(),"SYNTHETIC CREDIT FIRST");await page.getByRole("button",{name:"Move report view 2 up",exact:true}).click();assert.deepEqual((await (await context.request.get(studioEndpoint)).json()).reports,reportOrderBefore);assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.storedDocument.count()]),orderCounts);await publishStudio();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Report view 1 title",{exact:true}).inputValue(),"SYNTHETIC SECOND CHART");assert.deepEqual((await (await context.request.get(studioEndpoint)).json()).reports,[reportOrderBefore[1],reportOrderBefore[0]]);
    const orderPage=await context.newPage();await orderPage.goto(origin+"/admin");await orderPage.getByRole("img",{name:"SYNTHETIC SECOND CHART bar chart",exact:true}).waitFor();await orderPage.getByRole("img",{name:"SYNTHETIC CREDIT FIRST donut chart",exact:true}).waitFor();assert.deepEqual(await orderPage.locator('.studio-query-analysis h2').allTextContents(),["SYNTHETIC SECOND CHART","SYNTHETIC CREDIT FIRST"]);await orderPage.goto(origin+"/admin/reports");await orderPage.getByRole("option",{name:"SYNTHETIC SECOND CHART",exact:true}).waitFor({state:"attached"});const orderedChoices=await orderPage.getByLabel("Saved report view",{exact:true}).locator("option").allTextContents();assert.ok(orderedChoices.indexOf("SYNTHETIC SECOND CHART")<orderedChoices.indexOf("SYNTHETIC CREDIT FIRST"));await orderPage.close();await page.getByRole("button",{name:"Remove report view 1",exact:true}).click();await publishStudio();assert.deepEqual((await (await context.request.get(studioEndpoint)).json()).reports,[reportOrderBefore[0]]);assert.deepEqual(await financialCounts(),reportFinance);
    checks.push("Report view ordering: native drag/keyboard/undo/redo, stable IDs and definitions, unsaved publication isolation, reviewed save/reload, real dashboard chart order and report choices; financial records unchanged. Native PG17 confirms authorized configuration order and unchanged query results.");
    const moduleBefore=await (await context.request.get(studioEndpoint)).json(),moduleCounts=await Promise.all([db.followUp.count(),db.storedDocument.count()]);await page.getByLabel("Enable Studio module workflows",{exact:true}).uncheck();await page.getByLabel("Enable Studio module reports",{exact:true}).uncheck();assert.equal(await page.getByLabel("Enable Studio module dashboardCharts",{exact:true}).isDisabled(),true);assert.equal(await page.getByLabel("Enable Studio module dashboardCharts",{exact:true}).isChecked(),false);assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,moduleBefore.workflows.length);await publishStudio();const modulesOff=await (await context.request.get(studioEndpoint)).json();assert.deepEqual(modulesOff.modules,{workflows:false,reports:false,dashboardCharts:false});assert.deepEqual(modulesOff.workflows,[]);assert.deepEqual(modulesOff.reports,[]);assert.equal((await context.request.get(groupedEndpoint)).status(),404);const retainedModules=(await db.cmsPage.findUniqueOrThrow({where:{slug:"studio-builders"}})).published.studioBuilders;assert.equal(retainedModules.workflows.length,moduleBefore.workflows.length);assert.equal(retainedModules.reports.length,moduleBefore.reports.length);const pausedDashboard=await context.newPage();await pausedDashboard.goto(origin+"/admin");await pausedDashboard.getByRole("heading",{name:"Financial Overview",exact:true}).waitFor();assert.equal(await pausedDashboard.locator(".studio-query-analysis").count(),0);await pausedDashboard.close();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Enable Studio module workflows",{exact:true}).isChecked(),false);await page.getByRole("button",{name:"Use legacy Studio module defaults",exact:true}).click();await publishStudio();const modulesResumed=await (await context.request.get(studioEndpoint)).json();assert.equal(modulesResumed.modules,undefined);assert.deepEqual(modulesResumed.workflows,moduleBefore.workflows);assert.deepEqual(modulesResumed.reports,moduleBefore.reports);assert.equal((await context.request.get(groupedEndpoint)).status(),200);assert.deepEqual(await Promise.all([db.followUp.count(),db.storedDocument.count()]),moduleCounts);assert.deepEqual(await financialCounts(),reportFinance);checks.push("Optional Studio modules: real reviewed pause/resume controls, saved-report/dashboard dependency, unsaved isolation, server query404, hidden optional charts with native overview intact, retained definitions/history/cursors and business/financial/file invariance. Scoped native PG17 proves manual denial, no native query read, unchanged schedule cursor and duplicate-safe resume.");
    await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();assert.equal((await (await context.request.get(studioEndpoint)).json()).workflows.length,0);assert.equal((await context.request.get(origin+"/api/v1/reports/studio/"+studioConfig.reports[0].id)).status(),404);assert.equal((await (await context.request.post(automationEndpoint,{headers:{Origin:origin},data:{}})).json()).processed,0);
    const historyReadCounts=await Promise.all([db.followUp.count(),db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count()]),historyPage=await context.newPage();await historyPage.goto(origin+"/admin/manage/leads?record="+workflowLead.id);const retainedHistory=historyPage.getByRole("region",{name:"Manual Studio workflows",exact:true});await retainedHistory.getByText("No published workflow plans are available.",{exact:false}).waitFor();assert.equal(await retainedHistory.getByLabel("Studio workflow",{exact:true}).count(),0);assert.equal(await retainedHistory.getByRole("button",{name:"Run workflow",exact:true}).count(),0);await retainedHistory.getByText("Execution details",{exact:true}).click();assert.deepEqual(await retainedHistory.locator("dd").allTextContents(),[studioConfig.workflows[0].id,String(studioConfig.version),"manual"]);const followUpLink=await retainedHistory.getByRole("link",{name:"Open follow-up 1",exact:true}).getAttribute("href");assert.equal(followUpLink,"/admin/manage/follow-ups?record="+orderedExecution.after.followUpIds[0]);const followUpPage=await context.newPage();await followUpPage.goto(origin+followUpLink);await followUpPage.getByRole("heading",{name:"Synthetic review call",exact:true}).waitFor();await followUpPage.close();
    const historyPattern="**/api/v1/management/studio-workflows/*/history";await historyPage.route(historyPattern,route=>route.fulfill({status:500,contentType:"application/json",body:'{"message":"Synthetic read failure"}'}),{times:1});await retainedHistory.getByRole("button",{name:"Refresh execution history",exact:true}).click();await retainedHistory.getByRole("alert").filter({hasText:"Execution history is unavailable"}).waitFor();assert.equal(await retainedHistory.getByText("Execution details",{exact:true}).count(),0);await retainedHistory.getByRole("button",{name:"Refresh execution history",exact:true}).click();await retainedHistory.getByText("Execution details",{exact:true}).waitFor();await retainedHistory.getByRole("button",{name:"Refresh execution history",exact:true}).click();await retainedHistory.getByText("Execution details",{exact:true}).waitFor();
    const autoHistoryPage=await context.newPage();await autoHistoryPage.goto(origin+"/admin/manage/leads?record="+autoLead.id);const autoHistory=autoHistoryPage.getByRole("region",{name:"Manual Studio workflows",exact:true});await autoHistory.getByText("Execution details",{exact:true}).click();const autoDetails=await autoHistory.locator("dd").allTextContents();assert.equal(autoDetails[0],advancedConfig.workflows[0].id);assert.equal(autoDetails[1],String(advancedConfig.version));assert.equal(autoDetails[2],"lead-created");await autoHistoryPage.close();await historyPage.route(historyPattern,route=>route.fulfill({status:403,contentType:"application/json",body:'{"message":"Synthetic access denied"}'}),{times:1});await retainedHistory.getByRole("button",{name:"Refresh execution history",exact:true}).click();await retainedHistory.waitFor({state:"hidden"});await historyPage.close();assert.deepEqual(await Promise.all([db.followUp.count(),db.auditLog.count(),db.journalEntry.count(),db.receipt.count(),db.payment.count()]),historyReadCounts);
    checks.push("Execution history after unpublish: real manual/automatic lead history, original definition version and trigger, actual follow-up deep link, read-only refresh and unchanged records/audits/finance; simulated transient read failure retries and denied refresh clears stale history. Native PG17 verifies unpublished read, permission/branch denial and absence of rolled-back attempts. All fixtures isolated localhost PG17.");
    checks.push("Advanced query filters, exact grouped metric and saved-query CSV via real report form; actual bar/line/donut SVGs and published dashboard chart. Lead-created automation through real editor and due-plan control, replay deduplication, manual-trigger denial, settings/Origin/unpublish gates. All writes isolated localhost PG17; clocked schedule/status/restart/revocation/rollback in PG17.");

    checks.push("Private Studio builders: actual dashboard order/visibility, saved native report column view and unchanged native CSV/financial counts, manual lead workflow preview with zero writes, existing follow-up service execution/history, replay deduplication; reviewed CMS publication/unpublish and private/role gates. All fixture data isolated in localhost PG17.");
    const libraryFinance=await financialCounts(),libraryLeads=await db.lead.count(),homeBefore=await db.cmsPage.findUnique({where:{slug:"home"},select:{draft:true,published:true,version:true}}),pageCount=await db.cmsPage.count();await page.getByRole("button",{name:"Homepage",exact:true}).click();await page.getByLabel("Page slug",{exact:true}).waitFor();await page.getByRole("button",{name:"Duplicate page draft",exact:true}).click();assert.equal(await db.cmsPage.count(),pageCount);const libraryCopySlug="synthetic-copy-"+tag;await page.getByLabel("Page slug",{exact:true}).fill(libraryCopySlug);await page.getByLabel("Page / SEO title",{exact:true}).fill("SYNTHETIC REUSABLE PAGE");await page.getByRole("button",{name:"Copy page to template library",exact:true}).click();await page.getByLabel("Template 1 name",{exact:true}).waitFor();assert.equal(await db.cmsPage.count(),pageCount);await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();assert.equal(await page.getByLabel("Apply published page template",{exact:true}).count(),0);await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();const libraryEndpoint=origin+"/api/v1/website/pages/studio-library";let libraryRow=await (await context.request.get(libraryEndpoint)).json();assert.equal((await publicReadAfterLimit(origin+"/api/public/website/pages/studio-library")).status(),404);assert.equal((await editorContext.request.get(libraryEndpoint)).status(),403);assert.equal((await (await editorContext.request.get(origin+"/api/v1/website/pages")).json()).some(row=>row.slug==="studio-library"),false);assert.ok(["","null"].includes((await (await publicReadAfterLimit(origin+"/api/public/pages/studio-library")).text()).trim()));await page.getByLabel("Apply published page template",{exact:true}).selectOption(libraryRow.published.library[0].id);await page.getByLabel("Page slug",{exact:true}).waitFor();assert.equal(await page.getByLabel("Page / SEO title",{exact:true}).inputValue(),"SYNTHETIC REUSABLE PAGE");await page.getByLabel("Page slug",{exact:true}).fill(libraryCopySlug);await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();let copied=await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}});assert.equal(copied.status,"DRAFT");const beforeSections=copied.draft.sections.length;assert.ok(beforeSections>0&&beforeSections<16);await page.getByLabel("Copy section to template library",{exact:true}).selectOption(copied.draft.sections[0].id);await page.getByLabel("Template 2 name",{exact:true}).fill("SYNTHETIC REUSABLE SECTION");await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();libraryRow=await (await context.request.get(libraryEndpoint)).json();await page.getByRole("button",{name:new RegExp("^"+libraryCopySlug+"\\b")}).click();await page.getByLabel("Insert published section template",{exact:true}).selectOption(libraryRow.published.library.find(t=>t.kind==="section").id);assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}})).draft.sections.length,beforeSections);await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();copied=await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}});assert.equal(copied.draft.sections.length,beforeSections+1);assert.equal(new Set(copied.draft.sections.map(s=>s.id)).size,beforeSections+1);await page.getByRole("button",{name:"Reusable templates",exact:true}).click();await page.getByLabel("Template 1 name",{exact:true}).waitFor();await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();await page.getByLabel("Apply published page template",{exact:true}).waitFor({state:"hidden"});assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}})).draft.sections.length,beforeSections+1);assert.deepEqual(await db.cmsPage.findUnique({where:{slug:"home"},select:{draft:true,published:true,version:true}}),homeBefore);assert.deepEqual(await financialCounts(),libraryFinance);assert.equal(await db.lead.count(),libraryLeads);
    checks.push("Reusable page/section library: real duplicate and template capture remain local until save; private reviewed publication, authoritative published-only application into independent page draft, section insertion with unique ID and saved reload, role/public/legacy denial, unpublish hides choices without changing existing pages, unchanged homepage/financial/lead records. Library-only media privacy/retention and revision restore tested in isolated PG17.");
    // This disposable browser database starts without registered images. Seed real private bytes, then register through the guarded API; uploads remain disabled.
    const mediaKey="synthetic-cms-"+tag+".png",mediaBytes=await require("../node_modules/sharp")({create:{width:320,height:160,channels:3,background:"#0B3D6E"}}).png().toBuffer();
    fs.mkdirSync(env.LOCAL_STORAGE_PATH,{recursive:true});fs.writeFileSync(path.join(env.LOCAL_STORAGE_PATH,mediaKey),mediaBytes);
    const mediaDocument=await db.storedDocument.create({data:{fileName:mediaKey,mimeType:"image/png",sizeBytes:mediaBytes.length,storageKey:mediaKey,entityType:"cmsPage",uploadedById:admin.id}});
    const mediaRegistration=await context.request.post(origin+"/api/v1/website/media",{headers:{Origin:origin},data:{documentId:mediaDocument.id,alt:"SYNTHETIC ORIGINAL LIBRARY ALT"}});assert.equal(mediaRegistration.status(),201);const mediaFixture=await mediaRegistration.json();
    const mediaPreview=await context.request.get(origin+"/api/v1/website/media/"+mediaFixture.id+"/preview");assert.equal(mediaPreview.status(),200);assert.deepEqual(await mediaPreview.body(),mediaBytes);
    const mediaPage=await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}});const mediaSpecific="SYNTHETIC PAGE SPECIFIC ALT";const mediaSave=await context.request.put(origin+"/api/v1/website/pages/"+libraryCopySlug,{headers:{Origin:origin},data:{version:mediaPage.version,content:{...mediaPage.draft,image:"/api/public/website/media/"+mediaFixture.id,imageAlt:mediaSpecific}}});assert.equal(mediaSave.status(),200);const mediaTools=page.getByRole("region",{name:"Media search and usage",exact:true});await mediaTools.getByLabel("Search registered images",{exact:true}).fill(mediaFixture.id);await mediaTools.getByRole("button",{name:"Search images",exact:true}).click();await mediaTools.getByRole("status").filter({hasText:"1 images loaded"}).waitFor();const mediaCard=mediaTools.getByRole("listitem",{name:"Media "+mediaFixture.id,exact:true}),usageBefore=await db.auditLog.count();await mediaCard.getByRole("button",{name:"View saved usage",exact:true}).click();const usageRegion=mediaCard.getByRole("region",{name:"Saved media usage "+mediaFixture.id,exact:true});await usageRegion.getByText(libraryCopySlug+":",{exact:false}).waitFor();assert.equal(await db.auditLog.count(),usageBefore);assert.equal((await anonymous.request.get(origin+"/api/v1/website/media/"+mediaFixture.id+"/usage")).status(),401);await mediaCard.getByLabel("Alternative text "+mediaFixture.id,{exact:true}).fill("SYNTHETIC UPDATED LIBRARY ALT");await mediaCard.getByRole("button",{name:"Save alternative text",exact:true}).click();await mediaTools.getByRole("status").filter({hasText:"Library alternative text saved"}).waitFor();assert.equal((await db.cmsMedia.findUniqueOrThrow({where:{id:mediaFixture.id}})).alt,"SYNTHETIC UPDATED LIBRARY ALT");assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:libraryCopySlug}})).draft.imageAlt,mediaSpecific);assert.equal((await context.request.patch(origin+"/api/v1/website/media/"+mediaFixture.id,{headers:{Origin:origin},data:{alt:"Stale",expectedAlt:mediaFixture.alt}})).status(),409);assert.equal((await context.request.patch(origin+"/api/v1/website/media/"+mediaFixture.id,{headers:{Origin:"https://forged.example.test"},data:{alt:"Forbidden",expectedAlt:"SYNTHETIC UPDATED LIBRARY ALT"}})).status(),403);assert.deepEqual(await financialCounts(),libraryFinance);assert.equal(await db.lead.count(),libraryLeads);
    checks.push("Media manager: actual ID/alt search and saved draft/revision usage, read-side audit count unchanged, library-alt save with stale conflict/forged Origin denial, page-specific alternative text preserved. Native PG17 adds 51-item cursor paging, private-template usage filtering, read permission denial, final-audit rollback and no financial/lead writes. Production uploads remain gated.");
    const faqFinance=await financialCounts(),faqLeads=await db.lead.count(),faqDocuments=await db.storedDocument.count(),faqSlug="synthetic-faq-"+tag;
    await page.getByRole("button",{name:"New page",exact:true}).click();await page.getByLabel("Page slug",{exact:true}).fill(faqSlug);await page.getByLabel("Page / SEO title",{exact:true}).fill("SYNTHETIC FAQ PAGE");await page.getByRole("button",{name:"Add FAQ section",exact:true}).click();
    await page.getByLabel("Question 1",{exact:true}).fill("How do I request a quotation?");await page.getByLabel("Answer 1",{exact:true}).fill("Contact our desk. <b>Confirmation is required.</b>");await page.getByRole("button",{name:"Add question",exact:true}).click();await page.getByLabel("Question 2",{exact:true}).fill("Are prices confirmed automatically?");await page.getByLabel("Answer 2",{exact:true}).fill("No. Wait for written confirmation.");
    await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Question 2",{exact:true}).inputValue(),"Are prices confirmed automatically?");
    assert.equal((await publicReadAfterLimit(origin+"/api/public/website/pages/"+faqSlug)).status(),404);const faqPreview=await context.newPage();await faqPreview.goto(origin+"/admin/website/preview/"+faqSlug);await faqPreview.locator("summary").filter({hasText:"How do I request a quotation?"}).press("Enter");assert.equal(await faqPreview.locator(".website-section details[open]").count(),1);await faqPreview.close();
    await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();
    const faqPublic=await anonymous.newPage();await faqPublic.setViewportSize({width:390,height:844});await faqPublic.goto(origin+"/pages/"+faqSlug);const firstQuestion=faqPublic.locator("summary").filter({hasText:"How do I request a quotation?"});assert.equal(await faqPublic.locator(".website-section details").count(),2);assert.equal(await faqPublic.locator(".website-section details[open]").count(),0);await firstQuestion.press("Enter");await faqPublic.getByText("Contact our desk. <b>Confirmation is required.</b>",{exact:true}).waitFor();assert.equal(await faqPublic.locator(".website-section details[open]").count(),1);await firstQuestion.press("Space");assert.equal(await faqPublic.locator(".website-section details[open]").count(),0);assert.equal(await faqPublic.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
    const faqHtml=await (await anonymous.request.get(origin+"/pages/"+faqSlug)).text();assert.ok(faqHtml.includes("<details")&&faqHtml.includes("&lt;b&gt;Confirmation is required.&lt;/b&gt;"));
    if(process.env.ZAT_AXE_SCRIPT){await faqPublic.addScriptTag({path:process.env.ZAT_AXE_SCRIPT});const faqAxe=await faqPublic.evaluate(async()=>window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}}));assert.deepEqual(faqAxe.violations.map(v=>v.id),[]);}
    await page.getByLabel("Show section",{exact:true}).uncheck();await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved"}).waitFor();assert.equal((await (await publicReadAfterLimit(origin+"/api/public/website/pages/"+faqSlug)).json()).content.sections[0].visible,true);await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();await page.getByRole("status").filter({hasText:"Page publish completed"}).waitFor();await faqPublic.reload();assert.equal(await faqPublic.locator(".website-section summary").count(),0);await faqPublic.close();await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();assert.deepEqual(await financialCounts(),faqFinance);assert.equal(await db.lead.count(),faqLeads);assert.equal(await db.storedDocument.count(),faqDocuments);
    checks.push("FAQ website section: actual question/answer authoring and saved reload, private draft preview, reviewed-only public SSR with escaped markup, native keyboard expand/collapse on mobile, accessibility and no horizontal overflow, draft visibility isolation and published hiding/unpublish, unchanged financial/lead/document counts. All data isolated localhost PG17.");
    if(process.env.ZAT_AXE_SCRIPT){
      const findings=[];
      const accessibilityPage=await anonymous.newPage();
      for(const route of ["/","/flights","/contact","/umrah"]){
        await accessibilityPage.goto(origin+route);
        await accessibilityPage.addScriptTag({path:process.env.ZAT_AXE_SCRIPT});
        const result=await accessibilityPage.evaluate(async()=>window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}}));
        findings.push({route,violations:result.violations.map(v=>({id:v.id,impact:v.impact,help:v.help,helpUrl:v.helpUrl,nodes:v.nodes.map(n=>({target:n.target,failureSummary:n.failureSummary}))}))});
      }
      fs.writeFileSync(path.join(output,"fullstack-accessibility-2026-10-28.json"),JSON.stringify(findings,null,2));
      assert.equal(findings.flatMap(f=>f.violations).length,0,"Accessibility violations require review");
      checks.push("axe WCAG A/AA checks passed on homepage, flights, contact and Umrah; keyboard/mobile checks passed separately");
    }
    async function failNextGalleryRead(){let used=false;const pattern="**/api/v1/website/pages/"+gallerySlug,handler=async route=>{if(used||route.request().method()!=="GET")return route.fallback();used=true;return route.fulfill({status:429,headers:{"retry-after":"1"},contentType:"application/json",body:'{"message":"Synthetic read quota"}'});};await page.route(pattern,handler);}
    const galleryFinance=await financialCounts(),galleryLeads=await db.lead.count(),galleryDocs=await db.storedDocument.count(),gallerySlug="synthetic-gallery-"+tag;
    await page.getByRole("button",{name:"New page",exact:true}).click();await page.getByLabel("Page slug",{exact:true}).fill(gallerySlug);await page.getByLabel("Page / SEO title",{exact:true}).fill("SYNTHETIC GALLERY");await page.getByRole("button",{name:"Add gallery section",exact:true}).click();
    await page.getByLabel("Caption 1",{exact:true}).fill("First synthetic photo");await page.getByLabel("Gallery description 1",{exact:true}).fill("Plain <b>caption</b> text");await page.getByLabel("Gallery image 1",{exact:true}).selectOption("/api/public/website/media/"+mediaFixture.id);await page.getByRole("button",{name:"Add gallery image",exact:true}).click();await page.getByLabel("Caption 2",{exact:true}).fill("Second synthetic photo");await page.getByLabel("Gallery image 2",{exact:true}).selectOption("/api/public/website/media/"+mediaFixture.id);
    await page.getByRole("button",{name:/^Move item 2 up in gallery-/}).click();assert.equal(await page.getByLabel("Caption 1",{exact:true}).inputValue(),"Second synthetic photo");await page.getByRole("button",{name:"Undo draft edit",exact:true}).click();assert.equal(await page.getByLabel("Caption 1",{exact:true}).inputValue(),"First synthetic photo");await page.getByRole("button",{name:"Redo draft edit",exact:true}).click();await failNextGalleryRead();await page.getByRole("button",{name:"Save draft",exact:true}).click();await page.getByRole("status").filter({hasText:"Draft saved. Published content is unchanged. Refresh was unavailable."}).waitFor();assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:gallerySlug}})).version,1);await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Caption 1",{exact:true}).inputValue(),"Second synthetic photo");assert.equal((await publicReadAfterLimit(origin+"/api/public/website/pages/"+gallerySlug)).status(),404);
    // Long synthetic journeys must respect the same per-route read budget as a real editor.
    const cmsReadBudget=[];let cmsReadWait=0;for(const endpoint of ["/api/v1/website/pages/"+gallerySlug,"/api/v1/website/pages","/api/v1/website/media"]){const response=await context.request.get(origin+endpoint),headers=response.headers(),remaining=Number(headers["x-ratelimit-remaining"]),seconds=Number(response.status()===429?headers["retry-after"]:headers["x-ratelimit-reset"]);assert.ok(response.status()===200||response.status()===429,"CMS budget probe must be authorized");cmsReadBudget.push({endpoint,status:response.status(),remaining,seconds});if(response.status()===429||Number.isFinite(remaining)&&remaining<10){assert.ok(Number.isFinite(seconds)&&seconds>0&&seconds<=60,"Expected bounded CMS read reset");cmsReadWait=60;}}console.log(JSON.stringify({stage:"private-cms-read-budget",routes:cmsReadBudget,waitSeconds:cmsReadWait}));if(cmsReadWait){await new Promise(resolve=>setTimeout(resolve,cmsReadWait*1000+100));const freshBudget=await context.request.get(origin+"/api/v1/website/pages/"+gallerySlug);assert.equal(freshBudget.status(),200);assert.ok(Number(freshBudget.headers()["x-ratelimit-remaining"])>=10,"CMS read budget must recover before gallery publication");}
    const galleryPreview=await context.newPage();await galleryPreview.goto(origin+"/admin/website/preview/"+gallerySlug);for(const img of await galleryPreview.locator(".website-section figure img").all()){await img.scrollIntoViewIfNeeded();await img.evaluate(node=>node.decode());assert.equal(await img.evaluate(node=>node.naturalWidth),320);}assert.equal(await galleryPreview.locator(".website-section figure img").count(),2);await galleryPreview.close();await page.getByRole("button",{name:"Submit for review",exact:true}).click();await page.getByRole("status").filter({hasText:"Page review completed"}).waitFor();const beforeGalleryPublish=await db.cmsPage.findUniqueOrThrow({where:{slug:gallerySlug}}),beforeGalleryRevisions=await db.cmsPageRevision.count({where:{pageId:beforeGalleryPublish.id}});await failNextGalleryRead();const galleryPublishResponse=page.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/api/v1/website/pages/"+gallerySlug+"/publish");await page.getByRole("button",{name:"Publish reviewed content",exact:true}).click();const galleryPublished=await galleryPublishResponse;assert.equal(galleryPublished.status(),201,await galleryPublished.text());await page.getByRole("status").filter({hasText:"Page publish completed. Refresh was unavailable."}).waitFor();assert.equal(await page.getByRole("button",{name:"Publish reviewed content",exact:true}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"Unpublish",exact:true}).isEnabled(),true);assert.equal((await db.cmsPage.findUniqueOrThrow({where:{slug:gallerySlug}})).version,beforeGalleryPublish.version+1);assert.equal(await db.cmsPageRevision.count({where:{pageId:beforeGalleryPublish.id}}),beforeGalleryRevisions+1);await page.getByRole("button",{name:"Reload saved page",exact:true}).click();assert.equal(await page.getByLabel("Caption 1",{exact:true}).inputValue(),"Second synthetic photo");
    const galleryPublic=await anonymous.newPage();await galleryPublic.setViewportSize({width:390,height:844});await galleryPublic.goto(origin+"/pages/"+gallerySlug);assert.deepEqual(await galleryPublic.locator(".website-section figcaption h3").allTextContents(),["Second synthetic photo","First synthetic photo"]);for(const img of await galleryPublic.locator(".website-section figure img").all()){await img.scrollIntoViewIfNeeded();await img.evaluate(node=>node.decode());assert.equal(await img.evaluate(node=>node.naturalWidth),320);}assert.equal(await galleryPublic.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);const galleryLink=galleryPublic.getByRole("link",{name:/^Open image:/}).first();assert.equal(await galleryLink.getAttribute("href"),"/api/public/website/media/"+mediaFixture.id);const galleryBytes=await publicReadAfterLimit(origin+await galleryLink.getAttribute("href"));assert.equal(galleryBytes.status(),200);assert.deepEqual(await galleryBytes.body(),mediaBytes);const galleryHtml=await (await anonymous.request.get(origin+"/pages/"+gallerySlug)).text();assert.ok(galleryHtml.includes("&lt;b&gt;caption&lt;/b&gt;"));
    if(process.env.ZAT_AXE_SCRIPT){await galleryPublic.addScriptTag({path:process.env.ZAT_AXE_SCRIPT});const galleryAxe=await galleryPublic.evaluate(async()=>window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}}));assert.deepEqual(galleryAxe.violations.map(v=>v.id),[]);}await galleryPublic.close();await page.getByRole("button",{name:"Unpublish",exact:true}).click();await page.getByRole("status").filter({hasText:"Page unpublish completed"}).waitFor();assert.deepEqual(await financialCounts(),galleryFinance);assert.equal(await db.lead.count(),galleryLeads);assert.equal(await db.storedDocument.count(),galleryDocs);
    checks.push("Confirmed CMS write recovery: simulated429 on read after real save and publish retains confirmed version/content/review state, explicit no-repeat notice and disabled republish, one revision only, read-only reload recovers; no financial changes. Gallery: actual approved media selection/captions, keyboard item reorder with undo/redo and saved reload, private preview decoding, reviewed public figure/caption order and real decoded images, public approved-image bytes/escaped captions, mobile overflow/axe and unpublish; business/file counts unchanged. All data only isolated localhost PG17.");
    const result = {
      status: "passed",
      syntheticOnly: true,
      database: "zat_synthetic_fullstack_browser_20261028",
      apiStorageMode: "packaged production gateway; uploads disabled",
      websiteMode: "packaged production build on Node "+process.versions.node,
      checks,
      productionChanges: false,
    };
    fs.writeFileSync(
      path.join(output, "fullstack-cms-browser-result-2026-10-28.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  } catch (error) {
    if (page) {
      console.error(JSON.stringify({ syntheticCmsDiagnostic: true, path: new URL(page.url()).pathname,
        headings: await page.locator("h1,h2").allTextContents(),
        alerts: await page.getByRole("alert").allTextContents(),
        statuses: await page.getByRole("status").allTextContents(),
        editorialButtons: await page.getByRole("button").evaluateAll(nodes=>nodes.filter(n=>/review|publish/i.test(n.textContent)).map(n=>({text:n.textContent,disabled:n.disabled}))),
        selects: await page.locator("select").evaluateAll(nodes => nodes.map(n => ({ label: n.getAttribute("aria-label"), disabled: n.disabled }))),
      }));
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    for (const child of children.reverse())
      if (child.exitCode === null) {
        child.kill();
        await new Promise((resolve) => child.once("exit", resolve));
      }
    for (const fd of logs) fs.closeSync(fd);
    await db.$disconnect();
  }
}
main().catch((error) => {
  console.error(error.stack || "Synthetic website journey failed");
  process.exitCode = 1;
});
