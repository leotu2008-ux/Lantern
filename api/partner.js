// Lantern 00 partnership inquiries: the form on /partnerships posts here.
// Each inquiry becomes a person in Lantern 360's People pipeline at the "Prospect" stage, with the organization as
// "Role / company" and the message as the person's notes. Written through Lantern 360's connector, like api/apply.js.
// Environment variables (Vercel project), all shared with api/apply.js:
//   FOLIO_TOKEN            a Lantern 360 personal token (folio_pat_…), Settings → Tokens
//   FOLIO_URL              optional, default https://lanternfolio.vercel.app
// Optional, all three together: an email to the team for each inquiry, sent through Resend.
//   RESEND_API_KEY         a Resend API key
//   APPLY_NOTIFY_TO        who is told (one address, or several separated by commas)
//   APPLY_NOTIFY_FROM      the sender, on a domain verified in Resend

const crypto = require("crypto");

const LIMITS = { name: 100, email: 200, org: 120, link: 200, message: 1200 };

const clean = (v, max) => String(v == null ? "" : v).replace(/\s+$/g, "").slice(0, max);
const oneLine = (v) => String(v).replace(/\s+/g, " ").trim();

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

// Tells the team by email that an inquiry arrived. The inquiry is already saved when this runs, so a failure here is
// logged and never fails the request. Does nothing unless the three variables above are set.
async function notifyTeam(p) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.APPLY_NOTIFY_FROM;
  const to = (process.env.APPLY_NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!key || !from || !to.length) return;
  const text = [
    `${oneLine(p.name)} (${oneLine(p.org)}) sent a partnership inquiry through lantern.ventures/partnerships.`,
    "",
    `Email: ${p.email}`,
    `Link: ${p.link || "none"}`,
    "",
    p.message,
    "",
    "They are in Lantern 360's People pipeline as a Prospect.",
    "",
  ].join("\n");
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, reply_to: p.email, subject: `New partnership inquiry: ${oneLine(p.org)}`, text }),
    });
    if (!r.ok) console.error("partner: notify failed", r.status, (await r.text()).slice(0, 200));
  } catch (err) {
    console.error("partner: notify failed", String(err && err.message || err));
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

  const p = {};
  for (const k of Object.keys(LIMITS)) p[k] = clean(body[k], LIMITS[k]).trim();

  if (!p.name || !p.org || !p.message) return res.status(400).json({ error: "Missing fields" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) return res.status(400).json({ error: "Invalid email" });
  if (p.link && !/^https?:\/\//i.test(p.link)) p.link = "https://" + p.link;

  if (!process.env.FOLIO_TOKEN) {
    console.error("partner: FOLIO_TOKEN is not set");
    return res.status(503).json({ error: "Inquiries are not set up yet" });
  }

  const safe = (v) => String(v).replace(/[<>]/g, "");
  const today = new Date().toISOString().slice(0, 10);

  try {
    await folioCall("create_person", {
      name: p.name,
      email: p.email,
      role_company: p.org,
      stage: "Prospect",
      external_id: `partner:${crypto.randomUUID()}`,
      content_md: [
        "## Partnership inquiry",
        "",
        `Sent through lantern.ventures/partnerships on ${today}.`,
        "",
        `- Organization: ${safe(oneLine(p.org))}`,
        `- Email: ${safe(p.email)}`,
        `- Link: ${p.link ? safe(oneLine(p.link)) : "none"}`,
        "",
        "## What they have in mind",
        "",
        safe(p.message),
        "",
      ].join("\n"),
    });
    await notifyTeam(p);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("partner: failed", String(err && err.message || err));
    return res.status(502).json({ error: "Could not send" });
  }
};
