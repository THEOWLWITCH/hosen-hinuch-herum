import type { Config } from "@netlify/functions";
import { json, looksHuman, store, validToken } from "../lib/shared.mts";
import { communityOK } from "../lib/member-code.mts";
import { addRequest } from "../lib/requests.mts";
import { bareTitle, getCall, isOpen, israelToday, mailConfigured, sendMail, siteUrl } from "../lib/calls.mts";
import {
  TEAM_STATUS, type Team, type TeamAccess, type TeamStatus, clip, cleanUrl, createTeam, deleteTeam, getTeam, hashKey, issueKey, listTeams, newItemId, newKey,
  openTeamAccess, publicTeam, saveTeam, workspaceTeam, hashLock, lockOK, cleanAttachments, applySuggestion,
} from "../lib/teams.mts";

// מה שסביבת העבודה מקבלת: הקבוצה, התפקיד של מי שנכנס/ה (מוביל/ה או חבר/ה) והשם שלו/ה.
const view = (t: Team, a: Pick<TeamAccess, "role" | "me">) => ({ ...workspaceTeam(t), role: a.role, me: a.me, ...(a.role === "lead" && t.locked ? { lockCode: t.lockCode || "" } : {}) });

const CREDIT_ROLES = ["concept", "data", "analysis", "funding", "investigation", "method", "admin", "resources", "software", "supervision", "validation", "visual", "draft", "editing"];

// פעולות שרק המוביל/ה עושה: מחיקה, ניהול הקבוצה והחברים/ות, אישור בקשות.
const LEAD_ONLY = new Set(["section-remove", "task-remove", "link-remove", "meta", "request-approve", "request-decline", "delete", "lock", "unlock"]);

// מרחב סגור: ההודעה למי שמנסה להצטרף, ולמי שנכנס/ת בלי קוד הצוות.
const closedMsg = (t: Team) => `הצוות התגבש, והמרחב סגור להצטרפות. אפשר לפנות ל${t.lead.name}, שמוביל/ה את הצוות.`;
// 22.11.2026: הצטרפות עצמית רק בסטטוס "מחפשים שותפים ושותפות". המוביל/ה עדיין יכול/ה להזמין ולהוסיף לצוות.
const NOT_RECRUITING = "הצוות לא מחפש שותפים ושותפות כרגע. אפשר לפנות למוביל/ה של היוזמה.";
const lockedRes = () => json({ error: "locked", message: "המרחב סגור לצוות. כדי להיכנס צריך את קוד הצוות שקיבלת מהמוביל/ה." }, 423);


const ADMIN_NAME = "מנהלת הקהילה";

function workspaceLink(site: string, t: Team, key: string) {
  return `${site}/match#team=${t.id}.${key}`;
}

// מרחבי עבודה שנפתחים מהקוד (19.11.2026, בבקשת מנהלת האתר). כל אחד נוצר פעם אחת, ואז מתנהל כרגיל.
// סימון ב-teams-seeded/ מונע ממנו לחזור אחרי מחיקה. leadKeyHash: גיבוב בלבד של הקישור למוביל/ה.
// המייל של המוביל/ה נלקח מהכרטיס שלו/ה בעמוד חברות וחברי הקהילה (לפי nameMatch), כדי לאפשר כניסה חוזרת במייל.
const SEED_TEAMS = [{
  id: "gamishut-nesibatit-yitaron-shitufi",
  title: "גמישות נסיבתית ויתרון שיתופי",
  summary: "שמירה על רציפות חינוכית בחירום. שאלת המחקר: אילו פרקטיקות פורמליות ובלתי פורמליות ברמות המשילות הארצית, המקומית והבית־ספרית הודגמו לשמירה על רציפות חינוכית במלחמת \"חרבות ברזל\"?\n\nשתי פרקטיקות משלימות: גמישות נסיבתית (פרקטיקה פורמלית: היענות גמישה של שחקני המשילות הרב־רמתית למצב הבלתי צפוי שיצרה המלחמה) ויתרון שיתופי (פרקטיקה בלתי פורמלית: סינרגיה בין שחקנים ממשלתיים ולא־ממשלתיים בעלי משאבים, ניסיון ומומחיות שונים).\n\nהמחקר מוצג כהצעה למושב סימפוזיון בכנס ICER 2027: \"מנהיגות אינטגרטיבית לשמירה על רציפות חינוכית בחירום\".",
  need: "כל חברות וחברי הקהילה מוזמנים להצטרף",
  leadName: "ד״ר שרי שרה גנון-שילון",
  nameMatch: "גנון",
  fallbackEmail: "sherryshilon@gmail.com",
  leadKeyHash: "5d87072a446686ba3a4eb8cc317ac430e66b972c8438d027bd970e153ecb0ff1",
  links: [{ label: "המצגת: גמישות נסיבתית ויתרון שיתופי (Google Slides)", url: "https://docs.google.com/presentation/d/1ETH2QORVQSTHGvqtPGUvSys6IpZkUeoz/edit?usp=drive_link&ouid=106449635832792688421&rtpof=true&sd=true" }],
}];
async function cardOf(nameMatch: string): Promise<{ email?: string; phone?: string } | null> {
  const st = store("hosen-data");
  const { blobs } = await st.list({ prefix: "people/" });
  for (const b of blobs) {
    const p = await st.get(b.key, { type: "json" }) as any;
    if (p && !p.deleted && String(p.name || "").includes(nameMatch)) return { email: p.email || "", phone: p.phone || "" };
  }
  return null;
}
async function ensureSeedTeams() {
  const st = store("hosen-data");
  for (const s of SEED_TEAMS) {
    const marker = `teams-seeded/${s.id}`;
    try {
      if (await st.get(marker)) continue;
      if (!(await getTeam(s.id))) {
        const email = (await cardOf(s.nameMatch).catch(() => null))?.email || s.fallbackEmail;
        const t = createTeam({ title: s.title, summary: s.summary, need: s.need, leadName: s.leadName, leadEmail: email }, s.leadKeyHash);
        t.id = s.id;
        t.keyOwners = { [s.leadKeyHash]: s.leadName };
        t.links = s.links.map(l => ({ id: newItemId(), label: l.label, url: l.url }));
        t.activeAt = t.createdAt;
        await saveTeam(t);
      }
      await st.set(marker, new Date().toISOString());
    } catch (e) { console.error("team seed failed", s.id, e); }
  }
}

function sameEmail(a: unknown, b: unknown) {
  const n = (s: unknown) => String(s ?? "").trim().toLowerCase();
  return !!n(a) && n(a) === n(b);
}

function esc(s: string) {
  return String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] || c));
}

async function mail(to: string | undefined, subject: string, lines: string[], link?: [string, string]) {
  if (!to || !to.includes("@") || !mailConfigured()) return false;
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:8px 18px;color:#1d3445;line-height:1.7;font-size:15px">${lines.map(l => `<p>${esc(l)}</p>`).join("")}${link ? `<p><a href="${esc(link[1])}" style="color:#17649a"><strong>${esc(link[0])}</strong></a></p>` : ""}<p style="font-size:12px;color:#6b7d88">בינה מלאכותית: חוסן-חינוך-חרום</p></div>`;
  try {
    await sendMail(to, subject, html, lines.join("\n\n") + (link ? `\n\n${link[0]}: ${link[1]}` : ""));
    return true;
  } catch {
    return false;
  }
}

export default async (req: Request) => {
  const u = new URL(req.url);
  const site = siteUrl(u.origin);

  if (req.method === "GET") {
    await ensureSeedTeams();
    if (u.searchParams.get("admin") === "1") {
      if (!(await validToken(req, "admin"))) return json({ error: "unauthorized" }, 401);
      return json((await listTeams()).map(t => ({ ...publicTeam(t), leadEmail: t.lead.email || "", updatedAt: t.updatedAt, lockCode: t.locked ? (t.lockCode || "") : "" })));
    }
    const teamId = clip(u.searchParams.get("id"), 80);
    if (teamId) {
      const a = await openTeamAccess(teamId, clip(req.headers.get("x-team-key"), 200));
      if (!a) return json({ error: "forbidden", message: "הקישור לסביבת העבודה לא תקין." }, 403);
      if (!(await lockOK(a.team, a.role, req.headers.get("x-team-code")))) return lockedRes();
      // פתיחת המרחב נחשבת פעילות (נורית "פעיל השבוע"). נשמר לכל היותר פעם בשעה.
      if (Date.now() - Date.parse(a.team.activeAt || "1970-01-01") > 3600_000) { a.team.activeAt = new Date().toISOString(); a.team = await saveTeam(a.team); }
      return json(view(a.team, a));
    }
    const all = (await listTeams()).filter(t => t.status !== "closed");
    return json(all.map(publicTeam));
  }

  if (req.method !== "POST") return json({ error: "method" }, 405);
  const body = await req.json().catch(() => ({} as any));
  const action = clip(body.action, 40);

  // ----- הקמת קבוצה ובקשת הצטרפות: בקוד הקהילה -----
  if (action === "create" || action === "join") {
    if (!looksHuman(body)) return json({ ok: true });
    // הקמת קבוצה מתפרסמת מיד — בקוד הקהילה. בקשת הצטרפות מגיעה לאישור המובילה — בלי קוד.
    if (action === "create" && !(await communityOK(req, body.communityCode))) return json({ error: "invalid_code", message: "הקוד שגוי. אפשר להקליד את קוד הקהילה או את הקוד האישי." }, 401);
    const name = clip(body.name, 160);
    const email = clip(body.email, 240);
    if (!name || !email.includes("@")) return json({ error: "missing_fields", message: "נא למלא שם ומייל." }, 400);

    if (action === "create") {
      let callTitle = "", funder = clip(body.funder, 200), deadline = clip(body.deadline, 10);
      const callId = clip(body.callId, 80);
      if (callId) {
        const c = await getCall(callId);
        if (!c || !isOpen(c, israelToday())) return json({ error: "not_found", message: "הקול הקורא לא נמצא או שכבר נסגר." }, 404);
        callTitle = c.title; funder = funder || c.funder || ""; deadline = deadline || c.endDate || "";
      }
      const title = clip(body.title, 200) || (callTitle ? `הגשה משותפת: ${bareTitle(callTitle)}` : "");
      if (!title) return json({ error: "missing_fields", message: "נא לתת שם לקבוצה." }, 400);
      const key = newKey();
      const t = createTeam({ title, summary: clip(body.summary, 1500), need: clip(body.need, 600), callId, callTitle, funder, deadline, leadName: name, leadEmail: email, origin: clip(body.origin, 20) }, await hashKey(key));
      t.keyOwners = { [t.keyHash]: name };
      // שותפות ושותפים מטופס הפתיחה (21.11.2026): שם בכל שורה, ואפשר מייל אחרי פסיק. נכנסים לרשימת הצוות;
      // כשהם מצטרפים מהמרחב עם אותו שם או מייל, הם מזוהים כחברי/ות צוות קיימים.
      const partners = String(body.partners || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 15);
      for (const line of partners) {
        const [rawName, rawEmail = ""] = line.split(/[,،]/).map(x => x.trim());
        const pn = clip(rawName, 160), pe = clip(rawEmail, 240);
        if (!pn || t.members.some(m => m.name === pn || (!!pe && !!m.email && sameEmail(m.email, pe)))) continue;
        t.members.push({ name: pn, email: pe.includes("@") ? pe : "", role: "", joinedAt: t.createdAt });
      }
      await saveTeam(t);
      const link = workspaceLink(site, t, key);
      return json({ ok: true, id: t.id, key, link, mailed: false });
    }

    const t = await getTeam(clip(body.id, 80));
    if (!t || t.status === "closed") return json({ error: "not_found", message: "הקבוצה לא נמצאה." }, 404);
    if (t.locked && !t.members.some(m => m.name === name)) return json({ error: "locked", message: closedMsg(t) }, 423);
    if (t.status !== "recruiting" && !t.members.some(m => m.name === name)) return json({ error: "not_recruiting", message: NOT_RECRUITING }, 423);
    if (t.members.some(m => m.name === name) || t.requests.some(r => r.name === name))
      return json({ ok: true, already: true });
    t.requests.push({ id: newItemId(), name, email, note: clip(body.note, 600), at: new Date().toISOString() });
    t.requests = t.requests.slice(-40);
    await saveTeam(t);
    await mail(t.lead.email, `בקשת הצטרפות לקבוצה "${t.title}"`,
      [`שלום ${t.lead.name},`, `${name} ביקשה להצטרף לקבוצת המשימה "${t.title}".`, body.note ? `מה היא כתבה: ${clip(body.note, 600)}` : "", "אפשר לאשר את הבקשה בסביבת העבודה של הקבוצה."].filter(Boolean),
      ["לאתר", `${site}/calls`]);
    return json({ ok: true });
  }

  // ----- הצטרפות ישירה לצוות: חברות הקהילה, בקוד הקהילה -----
  if (action === "join-direct") {
    if (!looksHuman(body)) return json({ ok: true });
    if (!(await communityOK(req, body.communityCode))) return json({ error: "invalid_code", message: "הקוד שגוי. אפשר להקליד את קוד הקהילה או את הקוד האישי." }, 401);
    const name = clip(body.name, 160);
    const email = clip(body.email, 240);
    if (!name || !email.includes("@")) return json({ error: "missing_fields", message: "נשמח לשם ולמייל." }, 400);
    const t = await getTeam(clip(body.id, 80));
    if (!t || t.status === "closed") return json({ error: "not_found", message: "הקבוצה לא נמצאה." }, 404);
    const at = new Date().toISOString();
    // מי שכבר בצוות (לפי שם או מייל) לא נוסף/ה שוב: מקבל/ת קישור חדש ונכנס/ת.
    const existing = t.members.find(m => m.name === name || (!!m.email && sameEmail(m.email, email)));
    if (t.locked && !existing) return json({ error: "locked", message: closedMsg(t) }, 423);
    if (t.status !== "recruiting" && !existing) return json({ error: "not_recruiting", message: NOT_RECRUITING }, 423);
    if (!existing) t.members.push({ name, email, role: clip(body.role, 120), joinedAt: at });
    else if (!existing.email) existing.email = email;
    t.requests = t.requests.filter(r => r.name !== name);
    // הרשאת ניהול רק למי שמזוהה במייל של המוביל/ה; כל השאר חברים/ות בצוות.
    const isLead = !!t.lead.email && sameEmail(t.lead.email, email);
    const key = await issueKey(t, isLead ? "lead" : "member", existing?.name || name);
    await saveTeam(t);
    const link = workspaceLink(site, t, key);
    // בלי מייל: מי שמצטרף/ת נכנס/ת מיד, ובפעם הבאה במייל ובקוד הקהילה. מיילים יוצאים רק להזמנות.
    return json({ ok: true, id: t.id, key, link, mailed: false, name: existing?.name || name, returning: !!existing });
  }

  // ----- כניסה חוזרת: מי שכבר בצוות (המוביל/ה או חבר/ה), ממכשיר או מדפדפן אחר -----
  // הזיהוי לפי המייל שאיתו הקים/ה את הקבוצה או הצטרף/ה, יחד עם קוד הקהילה או הקוד האישי.
  if (action === "enter") {
    if (!looksHuman(body)) return json({ ok: true });
    if (!(await communityOK(req, body.communityCode))) return json({ error: "invalid_code", message: "הקוד שגוי. אפשר להקליד את קוד הקהילה או את הקוד האישי." }, 401);
    const email = clip(body.email, 240);
    if (!email.includes("@")) return json({ error: "missing_fields", message: "נשמח למייל שאיתו נכנסת לקבוצה." }, 400);
    const t = await getTeam(clip(body.id, 80));
    if (!t || t.status === "closed") return json({ error: "not_found", message: "הקבוצה לא נמצאה." }, 404);
    const m = t.members.find(x => !!x.email && sameEmail(x.email, email))
      || (t.lead.email && sameEmail(t.lead.email, email) ? t.members.find(x => x.name === t.lead.name) || { name: t.lead.name, email: t.lead.email, joinedAt: t.createdAt } : null);
    if (!m) return json({ error: "not_member", message: "המייל הזה לא מופיע ברשימת הצוות. אם נכנסת עם מייל אחר, אפשר לנסות אותו. מי שעדיין לא בצוות יכול/ה להצטרף בכפתור \"הצטרפות לצוות\"." }, 404);
    if (!t.members.includes(m as any)) t.members.unshift(m as any);
    const isLead = !!t.lead.email && sameEmail(t.lead.email, email);
    const key = await issueKey(t, isLead ? "lead" : "member", m.name);
    await saveTeam(t);
    return json({ ok: true, id: t.id, key, link: workspaceLink(site, t, key), name: m.name });
  }

  // ----- ניהול מערכת -----
  // מנהלת המערכת: הוצאת חבר/ה מקבוצה. כשיוצא/ת המוביל/ה, ההובלה עוברת לחבר/ה הבא/ה ברשימה.
  if (action === "admin-member-remove") {
    if (!(await validToken(req, "admin"))) return json({ error: "unauthorized" }, 401);
    const t = await getTeam(clip(body.id, 80));
    if (!t) return json({ error: "not_found" }, 404);
    const m = t.members.find(x => x.name === clip(body.member, 160));
    if (!m) return json({ error: "not_found", message: "השם לא נמצא ברשימת הקבוצה." }, 404);
    if (m.name === t.lead.name) {
      const next = t.members.find(x => x !== m);
      if (!next) return json({ error: "last_member", message: "זה/זו החבר/ה היחיד/ה בקבוצה. אפשר למחוק את הקבוצה." }, 409);
      t.lead = { name: next.name, email: next.email || "" };
    }
    t.members = t.members.filter(x => x !== m);
    t.messages.push({ id: newItemId(), name: m.name, text: "יצא/ה מהקבוצה.", at: new Date().toISOString() });
    await saveTeam(t);
    return json({ ok: true, lead: t.lead.name });
  }

  // מנהלת המערכת: סגירת צוות בקוד, החלפת קוד, ופתיחה מחדש (5.11.2026: "תן לי אפשרות לסגור קבוצות ולהחליט על קוד").
  if (action === "admin-lock" || action === "admin-unlock") {
    if (!(await validToken(req, "admin"))) return json({ error: "unauthorized" }, 401);
    const t = await getTeam(clip(body.id, 80));
    if (!t) return json({ error: "not_found" }, 404);
    const at = new Date().toISOString();
    if (action === "admin-unlock") {
      t.locked = false; delete t.lockHash; delete t.lockCode; t.lockedAt = "";
      t.messages.push({ id: newItemId(), name: "מנהלת האתר", text: "🔓 המרחב נפתח מחדש להצטרפות.", at });
    } else {
      const code = clip(body.teamCode, 60);
      if (code.length < 4) return json({ error: "short_code", message: "קוד הצוות צריך להיות באורך 4 תווים לפחות." }, 400);
      const was = !!t.locked;
      t.locked = true; t.lockHash = await hashLock(t.id, code); t.lockCode = code; t.lockedAt = at; t.requests = [];
      t.messages.push({ id: newItemId(), name: "מנהלת האתר", text: was ? "🔒 קוד הצוות הוחלף." : "🔒 הצוות התגבש והמרחב נסגר: אין הצטרפות חדשה, והדיון והחומרים נפתחים רק עם קוד הצוות.", at });
    }
    t.messages = t.messages.slice(-300);
    await saveTeam(t);
    return json({ ok: true, locked: !!t.locked });
  }

  // מנהלת הקהילה נכנסת לכל מרחב עבודה בהרשאת מוביל/ה (1.12.2026: "איני יכולה להכנס לצוות כדי לעזור לו / למחוק/לערוך").
  // כניסה בקוד הניהול בלבד. המפתח נרשם על "מנהלת הקהילה", בלי להוסיף אותה לרשימת הצוות. עובד גם במרחב סגור.
  if (action === "admin-enter") {
    if (!(await validToken(req, "admin"))) return json({ error: "unauthorized", message: "קוד הניהול שגוי או שפג תוקף הכניסה. אפשר להקליד אותו שוב." }, 401);
    const t = await getTeam(clip(body.id, 80));
    if (!t) return json({ error: "not_found", message: "הקבוצה לא נמצאה." }, 404);
    const key = await issueKey(t, "lead", ADMIN_NAME);
    await saveTeam(t);
    return json({ ok: true, id: t.id, key, link: workspaceLink(site, t, key), name: ADMIN_NAME });
  }

  if (action === "admin-delete" || action === "admin-rekey") {
    if (!(await validToken(req, "admin"))) return json({ error: "unauthorized" }, 401);
    const t = await getTeam(clip(body.id, 80));
    if (!t) return json({ error: "not_found" }, 404);
    if (action === "admin-delete") { await deleteTeam(t.id); return json({ ok: true }); }
    const key = newKey();
    await saveTeam({ ...t, keyHash: await hashKey(key), keysV2: true, keyOwners: { ...(t.keyOwners || {}), [await hashKey(key)]: t.lead.name } });
    return json({ ok: true, link: workspaceLink(site, t, key) });
  }

  // ----- פעולות בתוך סביבת העבודה: רק עם המפתח של הקבוצה -----
  const key = clip(req.headers.get("x-team-key"), 200);
  const access = await openTeamAccess(clip(body.id, 80), key);
  if (!access) return json({ error: "forbidden", message: "הקישור לסביבת העבודה לא תקין." }, 403);
  const t = access.team;
  const isLead = access.role === "lead";
  if (!(await lockOK(t, access.role, req.headers.get("x-team-code")))) return lockedRes();
  t.activeAt = new Date().toISOString(); // כל פעולה במרחב היא פעילות
  if (LEAD_ONLY.has(action) && !isLead)
    return json({ error: "lead_only", message: `רק מי שמוביל/ה את הקבוצה (${t.lead.name}) יכול/ה לעשות את זה. אפשר לכתוב, להוסיף ולהשתתף בדיון.` }, 403);
  const who = access.me || clip(body.name, 160) || "חבר/ת קבוצה";
  const at = new Date().toISOString();
  const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

  // יציאה מהמרחב: החבר/ה יוצא/ת מרשימת הקבוצה, והדפדפן שוכח את הקישור.
  // מוביל/ה שיוצא/ת מעביר/ה את ההובלה לחבר/ה אחר/ת. מוביל/ה יחיד/ה: מוחקים את המרחב.
  if (action === "leave") {
    const m = t.members.find(x => x.name === clip(body.member, 160));
    if (!m) return json({ ok: true, left: false });
    // חבר/ה יוצא/ת רק בשם שלו/ה. המוביל/ה יכול/ה להוציא כל אחד/ת.
    if (!isLead && (m.name === t.lead.name || (access.me && m.name !== access.me)))
      return json({ error: "forbidden", message: "אפשר לצאת מהקבוצה רק בשם שלך." }, 403);
    // הקישורים של מי שיוצא/ת מפסיקים לעבוד.
    const owners = t.keyOwners || {};
    const mine = new Set(Object.keys(owners).filter(h => owners[h] === m.name));
    if (!isLead) mine.add(access.hash);
    t.memberKeys = (t.memberKeys || []).filter(h => !mine.has(h));
    if (m.name === t.lead.name) {
      const next = t.members.find(x => x !== m && x.name === clip(body.newLead, 160));
      if (!next) {
        if (t.members.length === 1) return json({ error: "last_member", message: "את/ה החבר/ה היחיד/ה במרחב. אם הוא כבר לא נחוץ, אפשר למחוק אותו." }, 409);
        return json({ error: "need_lead", message: "לפני היציאה, נשמח לבחירה: מי מוביל/ה את הקבוצה מעכשיו." }, 400);
      }
      t.lead = { name: next.name, email: next.email || "" };
      next.role = next.role || "מוביל/ה";
      // ההובלה עוברת: הקישורים של המוביל/ה הקודם/ת נסגרים, והקישורים של המוביל/ה החדש/ה מקבלים הרשאת ניהול.
      const nextKeys = Object.keys(owners).filter(h => owners[h] === next.name);
      t.memberKeys = (t.memberKeys || []).filter(h => !nextKeys.includes(h));
      t.leadKeys = nextKeys;
      t.keyHash = await hashKey(newKey());
      t.keysV2 = true;
      await mail(next.email, `את/ה מוביל/ה עכשיו את קבוצת המשימה: ${t.title}`,
        [`שלום ${next.name},`, `${m.name} יצא/ה מקבוצת המשימה "${t.title}" והעביר/ה אליך את ההובלה.`, "בקשות הצטרפות חדשות יגיעו מעכשיו אליך."],
        ["לאתר", `${site}/match#teams`]);
    }
    t.members = t.members.filter(x => x !== m);
    t.messages.push({ id: newItemId(), name: m.name, text: "יצא/ה מהקבוצה.", at });
    await saveTeam(t);
    return json({ ok: true, left: true });
  }

  // מחיקת המרחב: רק המוביל/ה, עם המייל שאיתו הקבוצה הוקמה, או מנהלת הקהילה (בכניסת ניהול). המחיקה סופית.
  if (action === "delete") {
    const byAdmin = await validToken(req, "admin");
    if (!byAdmin && (!t.lead.email || norm(body.email) !== norm(t.lead.email)))
      return json({ error: "forbidden", message: "רק מי שמוביל/ה את הקבוצה יכול/ה למחוק את המרחב, עם המייל שאיתו הקבוצה הוקמה." }, 403);
    await deleteTeam(t.id);
    try { const fs = store("hosen-files"); const { blobs } = await fs.list({ prefix: `teamfiles/${t.id}/` }); for (const b of blobs) await fs.delete(b.key); } catch {}
    for (const x of t.members) {
      if (norm(x.email) === norm(t.lead.email)) continue;
      await mail(x.email, `מרחב העבודה "${t.title}" נמחק`,
        [`שלום ${x.name},`, `${byAdmin ? ADMIN_NAME : t.lead.name} מחק/ה את מרחב העבודה של קבוצת המשימה "${t.title}".`, "הקישור למרחב כבר לא פעיל."]);
    }
    return json({ ok: true, deleted: true });
  }

  // הזמנה במייל: חבר/ה בצוות שולח/ת קישור הצטרפות לאנשים שהוא/היא בוחר/ת. זה המייל היחיד שיוצא בהצטרפות.
  // סגירת המרחב בקוד צוות / פתיחה מחדש. רק המוביל/ה.
  if (action === "lock") {
    const code = clip(body.teamCode, 60);
    if (code.length < 4) return json({ error: "short_code", message: "קוד הצוות צריך להיות באורך 4 תווים לפחות." }, 400);
    const was = !!t.locked;
    t.locked = true; t.lockHash = await hashLock(t.id, code); t.lockCode = code; t.lockedAt = at;
    t.requests = [];
    t.messages.push({ id: newItemId(), name: who, text: was ? "🔒 קוד הצוות הוחלף. הקוד החדש נשלח לחברי/ות הצוות בנפרד." : "🔒 הצוות התגבש והמרחב נסגר: אין הצטרפות חדשה, והדיון והחומרים נפתחים רק עם קוד הצוות. בעמוד יוזמות הקהילה מוצגים רק התקציר ושמות החוקרים/ות.", at });
    t.messages = t.messages.slice(-300);
    return json({ ok: true, team: view(await saveTeam(t), access) });
  }
  if (action === "unlock") {
    t.locked = false; delete t.lockHash; delete t.lockCode; t.lockedAt = "";
    t.messages.push({ id: newItemId(), name: who, text: "🔓 המרחב נפתח מחדש להצטרפות.", at });
    return json({ ok: true, team: view(await saveTeam(t), access) });
  }

  if (action === "invite") {
    if (t.locked) return json({ error: "locked", message: "המרחב סגור לצוות. כדי להזמין שותפים/ות חדשים/ות, המוביל/ה פותח/ת אותו מחדש (בלשונית \"הצוות\")." }, 423);
    const emails = [...new Set(String(body.emails ?? "").split(/[\s,;]+/).map(e => e.trim()).filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))].slice(0, 10);
    if (!emails.length) return json({ error: "missing_fields", message: "נשמח לכתובת מייל אחת לפחות." }, 400);
    if (!mailConfigured()) return json({ ok: true, sent: 0, mailConfigured: false, link: `${site}/match#join-team=${t.id}` });
    const note = clip(body.note, 600);
    let sent = 0;
    for (const to of emails) {
      if (await mail(to, `${who} מזמין/ה אותך לקבוצת המשימה: ${t.title}`,
        [`שלום,`, `${who} מזמין/ה אותך להצטרף לקבוצת המשימה "${t.title}" בקהילה "בינה מלאכותית: חוסן-חינוך-חרום".`, note, t.summary ? `על הקבוצה: ${clip(t.summary, 400)}` : "", "מצטרפים בקישור, עם השם, המייל וקוד הקהילה."].filter(Boolean),
        ["להצטרפות לקבוצה", `${site}/match#join-team=${t.id}`])) sent++;
    }
    return json({ ok: true, sent, total: emails.length });
  }

  switch (action) {
    case "section-save": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      if (!s) return json({ error: "not_found" }, 404);
      // מניעת דריסה: שומרים רק אם הנוסח לא השתנה מאז שנפתח.
      if (Number(body.version) !== s.version) return json({ error: "conflict", section: s }, 409);
      Object.assign(s, { text: clip(body.text, 40000), version: s.version + 1, updatedBy: who, updatedAt: at });
      break;
    }
    // ---------- מעקב שינויים והערות (6.11.2026) ----------
    case "track": {
      t.trackChanges = !!body.on;
      t.messages.push({ id: newItemId(), name: who, text: t.trackChanges ? "🔁 מעקב שינויים הופעל: שמירה בסעיף נשמרת כהצעה, ואחרים מקבלים או דוחים אותה." : "🔁 מעקב שינויים כובה: שמירה בסעיף משנה אותו ישירות.", at });
      t.messages = t.messages.slice(-300);
      break;
    }
    case "suggest": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      if (!s) return json({ error: "not_found" }, 404);
      const to = clip(body.text, 40000);
      if (to === s.text) return json({ error: "no_change", message: "אין שינוי לעומת הנוסח הנוכחי." }, 400);
      s.suggestions = (s.suggestions || []).filter(x => x.status === "open" || Date.parse(x.decidedAt || x.at) > Date.now() - 30 * 86400000);
      if (s.suggestions.filter(x => x.status === "open").length >= 20) return json({ error: "too_many", message: "יש כבר 20 הצעות פתוחות בסעיף. כדאי לקבל או לדחות חלק מהן קודם." }, 400);
      s.suggestions.push({ id: newItemId(), by: who, at, from: s.text, to, note: clip(body.note, 600), status: "open", comments: [] });
      break;
    }
    case "suggestion-decide": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      const g = s?.suggestions?.find(x => x.id === clip(body.suggestionId, 20));
      if (!s || !g || g.status !== "open") return json({ error: "not_found", message: "ההצעה כבר לא פתוחה." }, 404);
      const decision = String(body.decision || "");
      if (decision === "withdraw") {
        if (g.by !== who && !isLead) return json({ error: "forbidden", message: "רק מי שהציע/ה יכול/ה לבטל." }, 403);
        g.status = "withdrawn";
      } else if (decision === "reject") {
        g.status = "rejected";
      } else if (decision === "accept") {
        const next = applySuggestion(s.text, g.from, g.to);
        if (next === null) return json({ error: "stale", message: "הסעיף השתנה מאז ההצעה, באותו מקום. אפשר לפתוח את ההצעה, להעתיק ממנה ולשלב ידנית." }, 409);
        Object.assign(s, { text: next, version: s.version + 1, updatedBy: who, updatedAt: at });
        g.status = "accepted";
      } else return json({ error: "bad_decision" }, 400);
      g.decidedBy = who; g.decidedAt = at;
      break;
    }
    case "suggestion-comment": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      const g = s?.suggestions?.find(x => x.id === clip(body.suggestionId, 20));
      const text = clip(body.text, 1500);
      if (!g || !text) return json({ error: "missing_fields" }, 400);
      g.comments.push({ id: newItemId(), by: who, at, text });
      break;
    }
    case "note-add": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      const text = clip(body.text, 1500);
      if (!s || !text) return json({ error: "missing_fields", message: "נשמח לתוכן ההערה." }, 400);
      s.notes = [...(s.notes || []), { id: newItemId(), by: who, at, quote: clip(body.quote, 400), text, replies: [] }].slice(-100);
      break;
    }
    case "note-reply": case "note-resolve": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      const n = s?.notes?.find(x => x.id === clip(body.noteId, 20));
      if (!n) return json({ error: "not_found" }, 404);
      if (action === "note-resolve") { n.resolved = !n.resolved; n.resolvedBy = n.resolved ? who : ""; }
      else { const text = clip(body.text, 1500); if (!text) return json({ error: "missing_fields" }, 400); n.replies = [...(n.replies || []), { id: newItemId(), by: who, at, text }]; }
      break;
    }
    case "section-add": {
      const title = clip(body.title, 120);
      if (!title) return json({ error: "missing_fields" }, 400);
      t.sections.push({ id: "s" + newItemId(), title, hint: "", text: "", version: 0 });
      break;
    }
    case "section-remove": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      if (s && !s.text.trim()) t.sections = t.sections.filter(x => x !== s);
      break;
    }
    case "task-add": {
      const text = clip(body.text, 400);
      if (!text) return json({ error: "missing_fields" }, 400);
      t.tasks.push({ id: newItemId(), text, owner: clip(body.owner, 160), due: /^\d{4}-\d{2}-\d{2}$/.test(String(body.due)) ? String(body.due) : "", done: false });
      t.tasks = t.tasks.slice(-200);
      break;
    }
    case "task-toggle": {
      const x = t.tasks.find(k => k.id === clip(body.taskId, 20));
      if (x) x.done = !x.done;
      break;
    }
    case "task-remove":
      t.tasks = t.tasks.filter(k => k.id !== clip(body.taskId, 20));
      break;
    case "message": {
      const text = clip(body.text, 4000);
      const attachments = cleanAttachments(t.id, body.attachments, who);
      if (!text && !attachments.length) return json({ error: "missing_fields" }, 400);
      t.messages.push({ id: newItemId(), name: who, text, at, ...(attachments.length ? { attachments } : {}) });
      t.messages = t.messages.slice(-300);
      break;
    }
    case "link-add": {
      // קובץ שהועלה למרחב, או קישור.
      const key = clip(body.key, 400);
      if (key) {
        if (!key.startsWith(`teamfiles/${t.id}/`)) return json({ error: "bad_key" }, 400);
        t.links.push({ id: newItemId(), label: clip(body.label, 160) || "קובץ", url: "", key, size: Number(body.size) || 0 });
        break;
      }
      const url = cleanUrl(body.url);
      if (!url) return json({ error: "invalid_url", message: "יש להזין קישור תקין." }, 400);
      t.links.push({ id: newItemId(), label: clip(body.label, 160) || url, url });
      break;
    }
    // מצורפים לסעיף בהצעה: כל חבר/ה מצרף/ת. מסיר/ה: המוביל/ה, או מי שצירף/ה.
    case "section-attach": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      if (!s) return json({ error: "not_found" }, 404);
      const add = cleanAttachments(t.id, body.attachments, who);
      if (!add.length) return json({ error: "missing_fields", message: "יש לבחור קובץ או להזין קישור תקין." }, 400);
      s.attachments = [...(s.attachments || []), ...add].slice(-40);
      break;
    }
    case "section-detach": {
      const s = t.sections.find(x => x.id === clip(body.sectionId, 40));
      const a = s?.attachments?.find(x => x.id === clip(body.attachmentId, 20));
      if (!s || !a) return json({ error: "not_found" }, 404);
      if (!isLead && a.by !== who) return json({ error: "forbidden", message: "רק מי שצירף/ה, או המוביל/ה, יכול/ה להסיר." }, 403);
      s.attachments = (s.attachments || []).filter(x => x !== a);
      break;
    }
    case "link-remove":
      t.links = t.links.filter(l => l.id !== clip(body.linkId, 20));
      break;
    // פרטי הקבוצה (כותרת, תקציר, "מחפשים/ות", גוף מממן, מועד): כל חבר/ה בצוות יכול/ה לעדכן (5.11.2026).
    // הסטטוס, הסגירה והמחיקה נשארים בידי המוביל/ה.
    case "details":
    case "meta": {
      if (action === "meta" && body.status && TEAM_STATUS[body.status as TeamStatus]) t.status = body.status;
      if (action === "meta" && typeof body.private === "boolean") (t as any).private = body.private; // הסתרה מחלון הראווה: רק המוביל/ה
      if (body.title !== undefined) t.title = clip(body.title, 200) || t.title;
      if (body.summary !== undefined) t.summary = clip(body.summary, 1500);
      if (body.need !== undefined) t.need = clip(body.need, 600);
      if (body.deadline !== undefined) t.deadline = /^\d{4}-\d{2}-\d{2}$/.test(String(body.deadline)) ? String(body.deadline) : "";
      if (body.funder !== undefined) t.funder = clip(body.funder, 200);
      break;
    }
    // קרדיט לתוצר (10.11.2026, מהסקר): תפקידי CRediT לכל חבר/ה ורישיון. כל חבר/ה בצוות יכול/ה לעדכן.
    // "בקשה לפרסום" נכנסת לתיבת הפניות; ההעלאה ל-Zenodo נעשית ידנית בידי מנהלת המערכת.
    case "credit": {
      const roles: Record<string, string[]> = {};
      const src = body.roles && typeof body.roles === "object" ? body.roles : {};
      for (const m of t.members) { const r = Array.isArray(src[m.name]) ? src[m.name].map(String).filter((x: string) => CREDIT_ROLES.includes(x)) : []; if (r.length) roles[m.name] = [...new Set(r)]; }
      const prev: any = (t as any).credit || {};
      const credit: any = {
        product: clip(body.product, 300), kind: clip(body.kind, 60), license: ["CC-BY-4.0", "CC-BY-NC-4.0", "none"].includes(body.license) ? body.license : "CC-BY-4.0",
        roles, updatedBy: who, updatedAt: at, requestedAt: prev.requestedAt || "", doi: prev.doi || "",
      };
      if (body.publish === true) {
        if (!credit.product) return json({ error: "missing", message: "נשמח לשם התוצר לפני בקשת הפרסום." }, 400);
        if (!Object.keys(roles).length) return json({ error: "missing", message: "נשמח לסמן לפחות תפקיד אחד לאחד או אחת מחברי הצוות." }, 400);
        credit.requestedAt = at;
        const lines = Object.entries(roles).map(([n, r]) => `${n}: ${r.join(", ")}`);
        await addRequest({ type: "feedback", name: who, email: "", subject: `📦 תוצר לפרסום ב-Zenodo: ${credit.product}`,
          body: [`קבוצה: ${t.title}`, `סוג התוצר: ${credit.kind || "לא צוין"}`, `רישיון: ${credit.license}`, "", "תרומות (CRediT):", ...lines, "", "ההעלאה ל-Zenodo נעשית ידנית. את הקובץ הסופי מבקשים מהצוות."].join("\n"), link: "/match" });
        t.messages.push({ id: newItemId(), name: who, text: `📦 נשלחה בקשה לפרסום התוצר "${credit.product}" ב-Zenodo, ברישיון ${credit.license}. מנהלת האתר תיצור קשר להעלאה.`, at } as any);
        t.messages = t.messages.slice(-300);
      }
      (t as any).credit = credit;
      break;
    }
    case "request-approve":
    case "request-decline": {
      const r = t.requests.find(x => x.id === clip(body.requestId, 20));
      if (!r) return json({ error: "not_found" }, 404);
      t.requests = t.requests.filter(x => x !== r);
      if (action === "request-approve") {
        t.members.push({ name: r.name, email: r.email, role: clip(body.role, 120), joinedAt: at });
        // קישור אישי של חבר/ה — לא הקישור של המוביל/ה.
        const memberKey = await issueKey(t, "member", r.name);
        await saveTeam(t);
        const link = workspaceLink(site, t, memberKey);
        const mailed = await mail(r.email, `הצטרפת לקבוצת המשימה: ${t.title}`,
          [`שלום ${r.name},`, `הבקשה שלך להצטרף לקבוצת המשימה "${t.title}" אושרה.`, "זה הקישור לסביבת העבודה. שמרי אותו — רק איתו נכנסים."],
          ["כניסה לסביבת העבודה", link]);
        return json({ ok: true, team: view(t, access), mailed, member: { name: r.name, email: r.email || "" }, link });
      }
      break;
    }
    case "member-join": {
      // הצטרפות מתוך סביבת העבודה: מי שיש לה את הקישור מצטרפת לרשימת חברות הצוות.
      const name = clip(body.member, 160);
      if (!name) return json({ error: "missing_fields", message: "נשמח לשם." }, 400);
      if (t.locked && !t.members.some(x => x.name === name)) return json({ error: "locked", message: closedMsg(t) }, 423);
      if (!t.members.some(x => x.name === name)) {
        t.members.push({ name, email: clip(body.email, 240), role: clip(body.role, 120), joinedAt: at });
        t.requests = t.requests.filter(r => r.name !== name);
      }
      if (!isLead && !access.me) { t.keyOwners = { ...(t.keyOwners || {}), [access.hash]: name }; access.me = name; }
      break;
    }
    case "member-add": {
      // הוספת חבר/ת צוות בידי המוביל/ה (21.11.2026).
      if (!isLead) return json({ error: "lead_only", message: "רק המוביל/ה יכול/ה להוסיף חברים וחברות לצוות." }, 403);
      const name = clip(body.member, 160), email = clip(body.email, 240);
      if (!name) return json({ error: "missing_fields", message: "נשמח לשם." }, 400);
      if (t.members.some(x => x.name === name || (email.includes("@") && !!x.email && sameEmail(x.email, email))))
        return json({ error: "exists", message: `${name} כבר בצוות.` }, 409);
      t.members.push({ name, email: email.includes("@") ? email : "", role: clip(body.role, 120), joinedAt: at });
      t.requests = t.requests.filter(r => r.name !== name);
      break;
    }
    case "member-update": {
      const m = t.members.find(x => x.name === clip(body.member, 160));
      if (m) {
        if (body.remove) {
          if (!isLead) return json({ error: "lead_only", message: "רק המוביל/ה יכול/ה להסיר חברים/ות מהקבוצה." }, 403);
          if (m.name !== t.lead.name) t.members = t.members.filter(x => x !== m);
        } else if (body.role !== undefined) {
          if (!isLead && m.name !== access.me) return json({ error: "forbidden", message: "אפשר לעדכן רק את התפקיד שלך." }, 403);
          m.role = clip(body.role, 120);
        }
      }
      break;
    }
    default:
      return json({ error: "unknown_action" }, 400);
  }

  return json({ ok: true, team: view(await saveTeam(t), access) });
};

export const config: Config = {
  path: "/api/teams",
  rateLimit: { windowLimit: 90, windowSize: 60, aggregateBy: ["ip"] },
};
