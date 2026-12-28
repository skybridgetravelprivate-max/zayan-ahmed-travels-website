import { test } from "node:test";
import assert from "node:assert/strict";
import { getPublishedInquiryForms } from "./website-content";
import { defaultWebsiteSettings, emptyWebsitePage } from "../config/website";
test("submission settings fail closed on outage/malformed data and distinguish a genuinely absent configuration", async () => {
    const original = globalThis.fetch;
    const previous = process.env.API_URL;
    process.env.API_URL = "http://127.0.0.1:4000";
    try {
        globalThis.fetch = async (url, init) => { assert.equal(String(url), "http://127.0.0.1:4000/api/public/website/pages/site-settings"); assert.equal(init?.cache, "no-store"); assert.equal(init?.redirect, "error"); return Response.json({ message: "Not found" }, { status: 404 }); };
        assert.equal(await getPublishedInquiryForms(), undefined);
        globalThis.fetch = async () => Response.json({ message: "unavailable" }, { status: 503 });
        await assert.rejects(getPublishedInquiryForms());
        globalThis.fetch = async () => { throw new Error("offline"); };
        await assert.rejects(getPublishedInquiryForms());
        globalThis.fetch = async () => Response.json({ slug: "wrong", version: 1, content: {} });
        await assert.rejects(getPublishedInquiryForms());
        const forms = [{ service: "umrah" as const, title: "Preferences", questions: [{ id: "q-room", label: "Room arrangement", kind: "select" as const, required: true, options: ["Twin", "Triple"] }] }];
        const row = { slug: "site-settings", version: 3, content: { ...emptyWebsitePage("Settings"), settings: { ...defaultWebsiteSettings, inquiryForms: forms } } };
        globalThis.fetch = async () => Response.json(row);
        assert.deepEqual(await getPublishedInquiryForms(), forms);
        globalThis.fetch = async () => Response.json({ ...row, content: { ...row.content, settings: { ...row.content.settings, inquiryForms: [{ ...forms[0], service: "users" }] } } });
        await assert.rejects(getPublishedInquiryForms());
    }
    finally {
        globalThis.fetch = original;
        if (previous === undefined)
            delete process.env.API_URL;
        else
            process.env.API_URL = previous;
    }
});
