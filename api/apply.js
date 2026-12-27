// Lantern 00 Talent Network application: the form at the bottom of the site posts here.
// The resume is optional; one that is attached goes to Vercel Blob (an unguessable link), then the application becomes a row in the
// "Talent Network" database in Lantern 360, written through Lantern 360's connector with a personal token.
// Environment variables (Vercel project):
//   BLOB_READ_WRITE_TOKEN  set by the connected Blob store (lantern-talent-resumes)
//   FOLIO_TOKEN            a Lantern 360 personal token (folio_pat_…), Settings → Tokens
//   FOLIO_URL              optional, default https://lanternfolio.vercel.app
//   TALENT_DATABASE        optional, default "Talent Network"
// Optional, all three together: an email to the team for each application, sent through Resend.
//   RESEND_API_KEY         a Resend API key
//   APPLY_NOTIFY_TO        who is told (one address, or several separated by commas)
//   APPLY_NOTIFY_FROM      the sender, on a domain verified in Resend, e.g. "Lantern 00 <applications@example.com>"
//   TALENT_DATABASE_URL    optional, the link the email gives to the database (default: Lantern 360's home)

const crypto = require("crypto");

const LIMITS = { name: 100, email: 200, where: 120, linkedin: 200, role: 20, pitch: 2000, why: 2000 };
const MAX_RESUME = 3 * 1024 * 1024; // bytes, after decoding
const ROLES = { Founder: "Founder", Team: "Join the team", Other: "Other" };

const clean = (v, max) => String(v == null ? "" : v).replace(/\s+$/g, "").slice(0, max);

async function uploadResume(pdf, filename) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const storeId = token.split("_")[3] || "";
  const pathname = `resumes/${filename}`;
  const r = await fetch(`https://vercel.com/api/blob/?${new URLSearchParams({ pathname })}`, {
    method: "PUT",
    body: pdf,
    headers: {
      authorization: `Bearer ${token}`,
      "x-api-version": "13",
      "x-vercel-blob-store-id": storeId,
      "x-content-type": "application/pdf",
      "x-add-random-suffix": "1",
      "x-vercel-blob-access": "public",
    },
  });
  if (!r.ok) throw new Error(`blob ${r.status} ${await r.text()}`);
  const out = await r.json();
  if (!out.url) throw new Error("blob: no url");
  return out.url;
}

// One tools/call to Lantern 360's MCP endpoint (stateless, JSON or SSE answer).
async function folioCall(name, args) {
  const base = (process.env.FOLIO_URL || "https://lanternfolio.vercel.app").replace(/\/$/, "");
  const r = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.FOLIO_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`folio ${r.status} ${raw.slice(0, 300)}`);
  let msg = null;
  if ((r.headers.get("content-type") || "").includes("text/event-stream")) {
    for (const line of raw.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try { const m = JSON.parse(line.slice(5)); if (m.id === 1) msg = m; } catch {}
    }
  } else {
    msg = JSON.parse(raw);
  }
  if (!msg) throw new Error("folio: no answer");
  if (msg.error) throw new Error(`folio rpc ${JSON.stringify(msg.error).slice(0, 300)}`);
  if (msg.result && msg.result.isError) throw new Error(`folio tool ${JSON.stringify(msg.result.content).slice(0, 300)}`);
  return msg.result;
}

// Tells the team by email that an application arrived. The application is already saved when this runs, so a failure
// here is logged and never fails the request. Does nothing unless the three variables above are set.
async function notifyTeam(a, hasResume) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.APPLY_NOTIFY_FROM;
  const to = (process.env.APPLY_NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!key || !from || !to.length) return;
  const oneLine = (v) => String(v).replace(/\s+/g, " ").trim();
  const link = process.env.TALENT_DATABASE_URL || (process.env.FOLIO_URL || "https://lanternfolio.vercel.app").replace(/\/$/, "");
  const text = [
    `${oneLine(a.name)} applied to the Lantern 00 Talent Network.`,
    "",
    `Applying as: ${ROLES[a.role]}`,
    `School or city: ${oneLine(a.where)}`,
    `Email: ${a.email}`,
    `LinkedIn: ${a.linkedin}`,
    `Resume: ${hasResume ? "attached" : "none"}`,
    "",
    `The full application is in Lantern 360: ${link}`,
    "",
  ].join("\n");
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, reply_to: a.email, subject: `New Talent Network application: ${oneLine(a.name)}`, text }),
    });
    if (!r.ok) console.error("apply: notify failed", r.status, (await r.text()).slice(0, 200));
  } catch (err) {
    console.error("apply: notify failed", String(err && err.message || err));
  }
}

// The written answers are always in the row's page. They also go in the "Response" and "Why Lantern" text columns,
// so they show in the table. Lantern 360 refuses a row that names a column it doesn't have (and writes nothing), so
// a missing or renamed column must never lose an application: drop the optional columns and save it anyway.
async function saveApplication(row, a) {
  const database = process.env.TALENT_DATABASE || "Talent Network";
  const response = { Response: a.pitch };
  const attempts = [...(a.why ? [{ ...response, "Why Lantern": a.why }] : []), response, {}];
  for (const [i, extra] of attempts.entries()) {
    try {
      return await folioCall("create_rows", { database, rows: [{ ...row, values: { ...row.values, ...extra } }] });
    } catch (err) {
      if (i === attempts.length - 1 || !String(err.message).startsWith("folio tool")) throw err;
      console.warn("apply: saving without", Object.keys(extra).join(", "), "-", err.message);
    }
  }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== "object") return res.status(400).json({ error: "Bad request" });

  // bots fill the hidden "company" field; accept quietly and drop it
  if (body.company) return res.status(200).json({ ok: true });

  const a = {};
  for (const k of Object.keys(LIMITS)) a[k] = clean(body[k], LIMITS[k]).trim();

  if (!a.name || !a.where || !a.pitch || !a.linkedin) return res.status(400).json({ error: "Missing fields" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return res.status(400).json({ error: "Invalid email" });
  if (!ROLES[a.role]) return res.status(400).json({ error: "Invalid role" });
  if (!/^https?:\/\//i.test(a.linkedin)) a.linkedin = "https://" + a.linkedin;

  // the resume is optional; when attached it arrives as { name, content } with content base64; PDFs only
  const r0 = body.resume;
  let pdf = null;
  if (r0 && typeof r0.content === "string" && r0.content) {
    pdf = Buffer.from(r0.content, "base64");
    if (!pdf.length || pdf.length > MAX_RESUME) return res.status(400).json({ error: "Resume must be a PDF up to 3 MB" });
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") return res.status(400).json({ error: "Resume must be a PDF" });
  }

  if ((pdf && !process.env.BLOB_READ_WRITE_TOKEN) || !process.env.FOLIO_TOKEN) {
    console.error("apply: BLOB_READ_WRITE_TOKEN or FOLIO_TOKEN is not set");
    return res.status(503).json({ error: "Applications are not set up yet" });
  }

  const id = crypto.randomUUID();
  const slug = a.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "applicant";

  try {
    const resumeUrl = pdf ? await uploadResume(pdf, `${slug}-resume.pdf`) : null;
    const today = new Date().toISOString().slice(0, 10);
    await saveApplication({
      title: a.name,
      external_id: `talent:${id}`,
      if_exists: "skip",
      values: {
        Email: a.email,
        "School or city": a.where,
        LinkedIn: a.linkedin,
        Role: ROLES[a.role],
        ...(resumeUrl ? { Resume: resumeUrl } : {}),
        Status: "New",
        Applied: today,
      },
      content_md: `## What they're building / want to do\n\n${a.pitch.replace(/[<>]/g, "")}\n` +
        (a.why ? `\n## Why they're applying\n\n${a.why.replace(/[<>]/g, "")}\n` : ""),
    }, a);
    await notifyTeam(a, !!resumeUrl);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("apply: failed", String(err && err.message || err));
    return res.status(502).json({ error: "Could not send" });
  }
};
