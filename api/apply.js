// Lantern 00 Talent Network application: the form at the bottom of the site posts here.
// Each application is emailed to the team through Resend.
// Environment variables (set in the Vercel project):
//   RESEND_API_KEY  Resend API key
//   APPLY_TO        where applications go (comma-separated for several)
//   APPLY_FROM      sender on a Resend-verified domain, e.g. "Lantern 00 <apply@example.com>"

const LIMITS = { name: 100, email: 200, where: 120, linkedin: 200, role: 20, pitch: 800 };
const MAX_RESUME = 3 * 1024 * 1024; // bytes, after decoding
const ROLES = ["Founder", "Team", "Other"];

const clean = (v, max) => String(v == null ? "" : v).replace(/\s+$/g, "").slice(0, max);
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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

  // the resume arrives as { name, content } with content base64; PDFs only
  const r0 = body.resume;
  if (!r0 || typeof r0.content !== "string" || typeof r0.name !== "string") return res.status(400).json({ error: "Missing resume" });
  const pdf = Buffer.from(r0.content, "base64");
  if (!pdf.length || pdf.length > MAX_RESUME) return res.status(400).json({ error: "Resume must be a PDF up to 3 MB" });
  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") return res.status(400).json({ error: "Resume must be a PDF" });
  const resumeName = (r0.name.replace(/[^\w.\- ]+/g, "").slice(0, 80).replace(/\.pdf$/i, "") || "resume") + ".pdf";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return res.status(400).json({ error: "Invalid email" });
  if (!ROLES.includes(a.role)) return res.status(400).json({ error: "Invalid role" });
  if (a.linkedin && !/^https?:\/\//i.test(a.linkedin)) a.linkedin = "https://" + a.linkedin;

  const { RESEND_API_KEY, APPLY_TO, APPLY_FROM } = process.env;
  if (!RESEND_API_KEY || !APPLY_TO || !APPLY_FROM) {
    console.error("apply: RESEND_API_KEY, APPLY_TO or APPLY_FROM is not set");
    return res.status(503).json({ error: "Applications are not set up yet" });
  }

  const roleLabel = { Founder: "Founder", Team: "Wants to join the team", Other: "Other" }[a.role];
  const rows = [
    ["Name", a.name],
    ["Email", a.email],
    ["School or city", a.where],
    ["LinkedIn", a.linkedin],
    ["Resume", "attached (" + resumeName + ")"],
    ["Applying as", roleLabel],
  ];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\nWhat they're building / want to do:\n${a.pitch}\n`;
  const html =
    `<h2 style="font-family:sans-serif">Talent Network application</h2><table style="font-family:sans-serif;font-size:14px">` +
    rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td>${esc(v)}</td></tr>`).join("") +
    `</table><p style="font-family:sans-serif;font-size:14px;color:#666;margin-top:16px">What they're building / want to do</p>` +
    `<p style="font-family:sans-serif;font-size:14px;white-space:pre-wrap">${esc(a.pitch)}</p>`;

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: APPLY_FROM,
        to: APPLY_TO.split(",").map((s) => s.trim()).filter(Boolean),
        reply_to: a.email,
        subject: `Talent Network application: ${a.name} (${roleLabel})`,
        text,
        html,
        attachments: [{ filename: resumeName, content: pdf.toString("base64") }],
      }),
    });
    if (!r.ok) {
      console.error("apply: Resend error", r.status, await r.text());
      return res.status(502).json({ error: "Could not send" });
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("apply: send failed", err);
    return res.status(502).json({ error: "Could not send" });
  }
};
