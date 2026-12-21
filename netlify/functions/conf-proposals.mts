// ההצעות שחברי וחברות הקהילה שולחים לכנס החינוך במופ"ת (ICER 2027), בחלון בעמוד הראשי (21.12.2026).
// כל חבר/ת קהילה (קוד הקהילה או הקוד האישי) מוסיפים הצעה ומעדכנים כל הצעה: שם המחקר, כותרת משנה, צוות המחקר ותקציר.
// ארבע ההרצאות בסימפוזיון של קבוצת העניין מופיעות מראש (conf-proposals-seed.mts).
// בכל עדכון נשמרת הגרסה הקודמת (עד 10), כדי שאפשר יהיה לשחזר. מחיקה רק בכניסת ניהול.
import type { Config } from "@netlify/functions";
import { json, store, validToken } from "../lib/shared.mts";
import { communityOK } from "../lib/member-code.mts";
import { SEED } from "../lib/conf-proposals-seed.mts";

const data = () => store("hosen-data");
const PREFIX = "conf-proposals/";
const clip = (v: unknown, n: number) => String(v ?? "").replace(/\r/g, "").trim().slice(0, n);

type Version = { title: string; subtitle: string; team: string; abstract: string; at: string };
type Proposal = Version & { id: string; createdAt: string; updatedAt: string; history?: Version[] };

async function listAll(): Promise<Proposal[]> {
  const st = data();
  const { blobs } = await st.list({ prefix: PREFIX });
  const rows = (await Promise.all(blobs.map(b => st.get(b.key, { type: "json" }).catch(() => null)))).filter(Boolean) as (Proposal & { deleted?: boolean })[];
  // ההרצאות בסימפוזיון (conf-proposals-seed.mts) מופיעות עד שנשמרת להן גרסה בשרת או סימון מחיקה
  const have = new Set(rows.map(r => r.id));
  const all = [...rows.filter(r => !r.deleted), ...SEED.filter(x => !have.has(x.id)).map(x => ({ ...x, at: x.updatedAt, history: [] }))];
  return (all as Proposal[]).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const pub = (x: Proposal) => ({ id: x.id, title: x.title, subtitle: x.subtitle, team: x.team, abstract: x.abstract, createdAt: x.createdAt, updatedAt: x.updatedAt });

export default async (req: Request) => {
  if (req.method === "GET") return json({ items: (await listAll()).map(pub) });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const body = await req.json().catch(() => ({} as any));
  const action = clip(body.action, 20);
  const st = data();
  const admin = await validToken(req, "admin");

  if (action === "delete") {
    if (!admin) return json({ error: "unauthorized", message: "מחיקה אפשרית רק בכניסת ניהול." }, 401);
    const pid = clip(body.id, 60);
    if (!/^[\w-]{6,60}$/.test(pid)) return json({ error: "bad_request" }, 400);
    // הצעה מהנוסח הקבוע נשמרת כסימון מחיקה, כדי שלא תחזור
    if (SEED.some(x => x.id === pid)) await st.setJSON(PREFIX + pid, { id: pid, deleted: true, at: new Date().toISOString() });
    else await st.delete(PREFIX + pid);
    return json({ ok: true });
  }

  if (action !== "save") return json({ error: "bad_request" }, 400);
  if (!admin && !(await communityOK(req, body.code))) return json({ error: "invalid_code", message: "הקוד לא נכון. אפשר להקליד את קוד הקהילה או את הקוד האישי." }, 401);

  const v = { title: clip(body.title, 220), subtitle: clip(body.subtitle, 260), team: clip(body.team, 1500), abstract: clip(body.abstract, 4000) };
  if (!v.title || !v.team || !v.abstract) return json({ error: "missing", message: "נשמח לשם המחקר, לצוות המחקר ולתקציר." }, 400);
  const now = new Date().toISOString();

  const pid = clip(body.id, 60);
  if (pid) {
    if (!/^[\w-]{6,60}$/.test(pid)) return json({ error: "bad_request" }, 400);
    let old = await st.get(PREFIX + pid, { type: "json" }) as (Proposal & { deleted?: boolean }) | null;
    if (old?.deleted) old = null;
    if (!old) { const s = SEED.find(x => x.id === pid); if (s) old = { ...s, at: s.updatedAt, history: [] }; }
    if (!old) return json({ error: "not_found", message: "ההצעה לא נמצאה. אולי נמחקה." }, 404);
    const prev: Version = { title: old.title, subtitle: old.subtitle, team: old.team, abstract: old.abstract, at: old.updatedAt };
    const next: Proposal = { ...old, ...v, updatedAt: now, history: [prev, ...(old.history || [])].slice(0, 10) };
    await st.setJSON(PREFIX + pid, next);
    return json({ ok: true, item: pub(next) });
  }

  const all = await listAll();
  if (all.length >= 200) return json({ error: "full", message: "יש כבר הרבה הצעות. נשמח לפנות למנהלת האתר." }, 429);
  const item: Proposal = { id: crypto.randomUUID(), ...v, at: now, createdAt: now, updatedAt: now, history: [] };
  await st.setJSON(PREFIX + item.id, item);
  return json({ ok: true, item: pub(item) });
};

export const config: Config = { path: "/api/conf-proposals" };
