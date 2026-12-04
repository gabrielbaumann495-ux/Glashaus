// GLASHAUS Worker (Cloudflare): Wetter, Turniere, Wochenbericht, Sicherung, KI-Zusammenfassung.
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, ANTHROPIC_API_KEY, BREVO_API_KEY, REPORT_TO, REPORT_FROM, RUN_KEY
// Optional: ALLOWED_ORIGIN (Adresse der App), ANTHROPIC_MODEL. Binding optional: BACKUP (R2-Bucket).

const LAT = 47.343, LON = 8.472; // TCW Wettswil
const TZ = 'Europe/Zurich';

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date()); // YYYY-MM-DD
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dm = ymd => ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.';
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const wd = ymd => WD[new Date(ymd + 'T12:00:00Z').getUTCDay()];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- Supabase mit dem service_role key ---------- */
function sbHeaders(env, extra = {}) {
  return { apikey: env.SUPABASE_SERVICE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY, 'content-type': 'application/json', ...extra };
}
async function getColl(env, coll) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/docs?coll=eq.${encodeURIComponent(coll)}&select=id,data`, { headers: sbHeaders(env) });
  if (!r.ok) throw new Error('Supabase ' + coll + ': ' + r.status);
  return Object.fromEntries((await r.json()).map(x => [x.id, x.data]));
}
async function putDoc(env, coll, id, data) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/docs`, {
    method: 'POST', headers: sbHeaders(env, { prefer: 'resolution=merge-duplicates' }),
    body: JSON.stringify({ coll, id, data, updated_at: new Date().toISOString() })
  });
  if (!r.ok) throw new Error('Supabase schreiben ' + coll + '/' + id + ': ' + r.status + ' ' + await r.text());
}

/* ---------- Wetter ---------- */
async function weather(env) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max&timezone=${encodeURIComponent(TZ)}&forecast_days=10`;
  const r = await fetch(u);
  if (!r.ok) throw new Error('Open-Meteo ' + r.status);
  const d = (await r.json()).daily;
  const days = d.time.map((date, i) => ({ date, tmax: Math.round(d.temperature_2m_max[i]), tmin: Math.round(d.temperature_2m_min[i]), rain: d.precipitation_probability_max[i] ?? 0, wind: Math.round(d.wind_speed_10m_max[i]), code: d.weather_code[i] }));
  const now = new Intl.DateTimeFormat('de-CH', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date()).replace(',', '');
  await putDoc(env, 'weather', 'forecast', { place: 'Wettswil am Albis', updated: now, source: 'Open-Meteo', days });
  return days.length + ' Tage Wetter';
}

/* ---------- Turniere von Swiss Tennis Padel ---------- */
async function tournaments(env) {
  const H = { tenant: 'switz', source: 'web', language: 'de', referer: 'https://swisstennis-padel.stupaevents.com/', accept: 'application/json' };
  const base = 'https://api-eu.stupaevents.com/ott/v1/';
  const seasons = ((await (await fetch(base + 'list_seasons?limit=100', { headers: H })).json()).seasons || []).filter(s => ['ongoing', 'upcoming'].includes(s.status));
  if (!seasons.length) throw new Error('Keine Saisons gefunden');
  const ev = [];
  for (const s of seasons) for (let p = 1; p < 20; p++) {
    const j = await (await fetch(`${base}get_events?published=true&page_num=${p}&per_page=100&season_ids=${s.id}&fetch_event_default_venues=true`, { headers: H })).json();
    const data = j.data || []; ev.push(...data); if (data.length < 100) break;
  }
  const ST = { 'Registration Open': 'open', 'Registration Closed': 'closed', 'Draws Out': 'closed', 'Ongoing': 'live', 'Upcoming': 'soon' };
  const t0 = today(), seen = new Set(), items = [];
  for (const e of ev) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    const from = String(e.event_start_date || '').slice(0, 10), to = String(e.event_end_date || from).slice(0, 10);
    if (!from || to < t0 || e.event_type !== 'T' || e.event_status_description === 'Cancelled' || !/^P\d+$/.test(e.event_level)) continue;
    const vs = e.event_venues || [], v = (vs.find(x => x.is_default) || vs[0] || {}).venue || {};
    const m = String(v.address || '').match(/\b\d{4}\s+([^,]+)/);
    const it = { id: e.id, from, to, name: String(e.name || '').trim().slice(0, 90), place: String(v.name || '').trim().slice(0, 60), ort: m ? m[1].trim().slice(0, 40) : '', cat: e.event_level, st: ST[e.event_status_description] || '' };
    if (typeof v.latitude === 'number' && v.latitude) { it.lat = +v.latitude.toFixed(4); it.lon = +v.longitude.toFixed(4); }
    items.push(it);
  }
  if (!items.length) throw new Error('Keine Turniere erhalten');
  const old = (await getColl(env, 'tournaments')).list;
  const dl = new Map(((old && old.items) || []).filter(x => x.deadline).map(x => [x.id, x.deadline]));
  items.forEach(x => { if (dl.has(x.id)) x.deadline = dl.get(x.id); });
  items.sort((a, b) => (a.from + a.name).localeCompare(b.from + b.name));
  await putDoc(env, 'tournaments', 'list', { updated: dm(t0) + t0.slice(0, 4), source: 'Swiss Tennis Padel, Anmelde-Plattform', scope: 'Alle offiziellen Turniere von P20 bis P1000 der laufenden und der nächsten Saison.', items });
  return items.length + ' Turniere';
}

/* ---------- Wochenbericht ---------- */
async function report(env) {
  const [sessions, signups, profiles, coachdata, hosted, joins, weatherDoc] = await Promise.all(['sessions', 'signups', 'profiles', 'coachdata', 'hosted', 'joins', 'weather'].map(c => getColl(env, c)));
  const name = u => (profiles[u] && profiles[u].nick) || 'Spieler:in';
  const t0 = today(), dow = new Date(t0 + 'T12:00:00Z').getUTCDay();
  const mon = addDays(t0, ((8 - dow) % 7) || 7), sun = addDays(mon, 6), in4 = addDays(t0, 28);
  const att = (id, s) => {
    if (s.private) return (s.invited || []).filter(u => !(signups[u] && signups[u].s && signups[u].s[id] && signups[u].s[id].st === 'out'));
    return Object.entries(signups).filter(([u, d]) => d.s && d.s[id] && d.s[id].st === 'in').sort((a, b) => a[1].s[id].t - b[1].s[id].t).map(([u]) => u).slice(0, +s.max || 99);
  };
  const outs = id => Object.entries(signups).filter(([u, d]) => d.s && d.s[id] && d.s[id].st === 'out').map(([u, d]) => name(u) + (d.s[id].why ? ' (' + d.s[id].why + ')' : ''));
  const reviews = Object.entries(coachdata).filter(([k]) => k.startsWith('review-')).map(([, v]) => v).sort((a, b) => String(a.date).localeCompare(b.date));
  const SK = { vh_volley: 'Vorhand-Volley', rh_volley: 'Rückhand-Volley', bandeja: 'Bandeja', vibora: 'Víbora', smash: 'Smash', lob: 'Lob', rueckwand: 'Rückwand', seitenwand: 'Seitenwand', return: 'Return', aufschlag: 'Aufschlag', chiquita: 'Chiquita', beinarbeit: 'Beinarbeit', position: 'Positionsspiel', kommunikation: 'Kommunikation', kondition: 'Kondition' };
  const openWeak = u => { const st = {}; for (const r of reviews) { const p = r.players && r.players[u]; if (!p) continue; (p.weak || []).forEach(k => st[k] = true); (p.fixed || []).forEach(k => { if (st[k]) st[k] = false; }); } return Object.keys(st).filter(k => st[k] && SK[k]).map(k => SK[k]); };
  const rain = Object.fromEntries(((weatherDoc.forecast && weatherDoc.forecast.days) || []).map(d => [d.date, d.rain]));
  const week = Object.entries(sessions).filter(([, s]) => s.date >= mon && s.date <= sun).sort((a, b) => (a[1].date + a[1].start).localeCompare(b[1].date + b[1].start));
  const sec = [];
  if (week.length) sec.push('<h3>Trainings</h3><ul>' + week.map(([id, s]) => {
    const a = att(id, s), o = outs(id), w = a.map(u => [u, openWeak(u)]).filter(x => x[1].length);
    return `<li><b>${wd(s.date)} ${dm(s.date)} ${esc(s.start)} bis ${esc(s.end)}</b>, ${esc(s.place || '')}${s.private ? ', privat' : ''}${s.status === 'cancelled' ? ', <b>abgesagt</b>' : ''}<br>Dabei: ${esc(a.map(name).join(', ') || 'noch niemand')}${o.length ? '<br>Abgesagt: ' + esc(o.join(', ')) : ''}${w.length ? '<br>Im Blick: ' + esc(w.map(([u, ks]) => name(u) + ': ' + ks.join(', ')).join('. ')) : ''}${rain[s.date] > 60 ? `<br><b>Regenrisiko ${rain[s.date]} %</b>, ab 60 % findet das Training nicht statt.` : ''}</li>`;
  }).join('') + '</ul>');
  const res = Object.values(sessions).filter(s => s.date >= t0 && s.date <= in4 && ((s.status !== 'cancelled' && !s.reserved) || (s.status === 'cancelled' && s.reserved))).sort((a, b) => a.date.localeCompare(b.date));
  if (res.length) sec.push('<h3>Platzreservationen</h3><ul>' + res.map(s => `<li>${wd(s.date)} ${dm(s.date)} ${esc(s.start)} bis ${esc(s.end)}, ${esc(s.place || '')}: ${s.status === 'cancelled' ? 'Reservation stornieren' : 'noch reservieren'}</li>`).join('') + '</ul>');
  const matches = [];
  for (const [h, d] of Object.entries(hosted)) for (const [mid, m] of Object.entries((d && d.m) || {})) {
    if (!m || m.status === 'cancelled' || m.date < mon || m.date > sun) continue;
    const k = h + '~' + mid, n = Object.values(joins).filter(j => j && j.j && j.j[k]).length;
    matches.push(`<li>${wd(m.date)} ${dm(m.date)} ${esc(m.start)}, ${esc(m.place || 'TCW Wettswil')}: ${Math.min(n, 4)} von 4${m.status === 'confirmed' ? ', bestätigt' : ''}</li>`);
  }
  if (matches.length) sec.push('<h3>Matches</h3><ul>' + matches.join('') + '</ul>');
  const subject = `GLASHAUS Wochenbericht, Woche ab ${dm(mon)}`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5"><h2>${esc(subject)}</h2>${sec.join('') || '<p>In dieser Woche gibt es kein Training und kein Match.</p>'}</div>`;
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { email: env.REPORT_FROM, name: 'GLASHAUS' }, to: [{ email: env.REPORT_TO }], subject, htmlContent: html })
  });
  if (!r.ok) throw new Error('Brevo ' + r.status + ' ' + await r.text());
  return 'Bericht verschickt';
}

/* ---------- Sicherung in R2 ---------- */
async function backup(env) {
  if (!env.BACKUP) return 'Sicherung übersprungen, kein R2-Bucket verbunden';
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/docs?select=coll,id,data,updated_at`, { headers: sbHeaders(env) });
  if (!r.ok) throw new Error('Supabase Sicherung ' + r.status);
  const body = await r.text();
  await env.BACKUP.put(`docs-${today()}.json`, body, { httpMetadata: { contentType: 'application/json' } });
  const cut = addDays(today(), -84), list = await env.BACKUP.list({ prefix: 'docs-' });
  for (const o of list.objects) { const d = o.key.slice(5, 15); if (d < cut) await env.BACKUP.delete(o.key); }
  return 'Sicherung ' + Math.round(body.length / 1024) + ' KB';
}

/* ---------- KI-Zusammenfassung für Coaches ---------- */
async function summarize(req, env) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_SERVICE_KEY, authorization: 'Bearer ' + token } });
  if (!u.ok) return json({ error: 'not_signed_in' }, 403, env);
  const uid = (await u.json()).id;
  const m = await fetch(`${env.SUPABASE_URL}/rest/v1/members?auth_id=eq.${uid}&select=role`, { headers: sbHeaders(env) });
  const role = ((await m.json())[0] || {}).role;
  if (!['coach', 'owner'].includes(role)) return json({ error: 'not_allowed' }, 403, env);
  const { prompt } = await req.json();
  if (typeof prompt !== 'string' || !prompt.trim()) return json({ error: 'no_prompt' }, 400, env);
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL || 'claude-haiku-5-5', max_tokens: 1500, system: 'Antworte ausschliesslich mit gültigem JSON, ohne Text davor oder danach.', messages: [{ role: 'user', content: prompt.slice(0, 12000) }] })
  });
  if (!r.ok) return json({ error: 'ai_failed', status: r.status }, 502, env);
  const text = ((await r.json()).content || []).map(c => c.text || '').join('').replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return json(JSON.parse(text), 200, env); } catch (e) { return json({ error: 'invalid_json' }, 502, env); }
}

function cors(env) {
  return { 'access-control-allow-origin': env.ALLOWED_ORIGIN || '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
}
function json(obj, status, env) { return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...cors(env) } }); }

async function run(env, tasks) {
  const out = [];
  for (const t of tasks) {
    try { out.push(t + ': ' + await ({ weather, tournaments, report, backup }[t])(env)); }
    catch (e) { out.push(t + ': FEHLER ' + e.message); }
  }
  console.log(out.join(' | '));
  return out;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    if (url.pathname === '/summarize' && req.method === 'POST') return summarize(req, env);
    if (url.pathname === '/run') {
      if (!env.RUN_KEY || url.searchParams.get('key') !== env.RUN_KEY) return new Response('Falscher Schlüssel', { status: 403 });
      const t = url.searchParams.get('task') || 'weather';
      const tasks = t === 'all' ? ['weather', 'tournaments', 'backup'] : [t];
      return new Response((await run(env, tasks)).join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    return new Response('GLASHAUS Worker läuft.', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
  async scheduled(event, env, ctx) {
    // Stündlich: Wetter. Sonntagabend: Turniere, Bericht, Sicherung.
    const tasks = String(event.cron).startsWith('40 17') ? ['tournaments', 'report', 'backup'] : ['weather'];
    ctx.waitUntil(run(env, tasks));
  }
};
