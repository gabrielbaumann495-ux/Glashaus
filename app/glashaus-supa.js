/* GLASHAUS: Verbindung zu Supabase.
   Stellt claude.use('db'|'user'|'assets'|'downloads'|'sample') bereit, damit der App-Code
   gleich bleiben kann wie in der Claude-Version. Zeigt Login und Beitritt an. */
(function () {
  const C = window.GLASHAUS_CONFIG || {};
  const sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
  const FOTO = C.SUPABASE_URL + '/storage/v1/object/public/fotos/';
  window.glashausBlob = id => FOTO + encodeURIComponent(id);
  let member = null, session = null;

  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const mapErr = e => {
    if (!e) return err('unavailable');
    if (e.code === '42501' || /row-level security/i.test(e.message || '')) return err('invalid_argument', 'Keine Berechtigung');
    return err('unavailable', e.message);
  };
  const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

  /* ---------- Login-Oberfläche ---------- */
  const css = `.gh-auth{position:fixed;inset:0;z-index:100;background:#07080a;color:#f3f4ee;display:grid;place-items:center;padding:20px;font:16px/1.5 Figtree,system-ui,sans-serif}
  .gh-auth form{width:min(400px,100%);display:grid;gap:12px}
  .gh-auth h1{font:800 26px/1 Unbounded,"Archivo Black",sans-serif;letter-spacing:.12em;margin:0 0 4px;display:flex;align-items:center;gap:10px}
  .gh-auth h1 i{width:14px;height:14px;border-radius:50%;background:#e2ff2e;box-shadow:0 0 16px #e2ff2e}
  .gh-auth p{margin:0;color:#8d929b;font-size:14px}
  .gh-auth label{display:grid;gap:5px;font-size:14px;color:#8d929b}
  .gh-auth input,.gh-auth select{min-height:48px;border-radius:12px;border:0;background:#1a1d23;color:#f3f4ee;padding:10px 12px;font:inherit}
  .gh-auth button{min-height:48px;border-radius:14px;border:0;font:700 16px Figtree,sans-serif;cursor:pointer;background:#e2ff2e;color:#141a00}
  .gh-auth button.link{background:none;color:#8fd3ff;min-height:32px;font-weight:500}
  .gh-auth .msg{min-height:20px;color:#ffb23e;font-size:14px}`;
  let box = null;
  function screen(html, onSubmit) {
    if (!box) {
      const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
      box = document.createElement('div'); box.className = 'gh-auth'; document.body.appendChild(box);
    }
    box.hidden = false;
    box.innerHTML = `<form novalidate><h1><i></i>GLASHAUS</h1>${html}<div class="msg" aria-live="polite"></div></form>`;
    const f = box.querySelector('form');
    f.addEventListener('submit', async e => { e.preventDefault(); const m = f.querySelector('.msg'); m.textContent = '…'; try { await onSubmit(f, m); } catch (x) { m.textContent = x.message || 'Das hat nicht geklappt.'; } });
    return f;
  }
  const val = (f, n) => (f.querySelector(`[name=${n}]`) || {}).value || '';

  function loginScreen(resolve) {
    const f = screen(`<p>Melde dich mit deinem GLASHAUS-Konto an.</p>
      <label>E-Mail<input name="email" type="email" autocomplete="email" required></label>
      <label>Passwort<input name="pw" type="password" autocomplete="current-password" required></label>
      <button>Anmelden</button>
      <button type="button" class="link" data-go="reg">Neu hier? Konto erstellen</button>
      <button type="button" class="link" data-go="reset">Passwort vergessen</button>`,
      async (f, m) => {
        const { error } = await sb.auth.signInWithPassword({ email: val(f, 'email').trim(), password: val(f, 'pw') });
        if (error) throw new Error(/confirm/i.test(error.message) ? 'Bestätige zuerst deine E-Mail-Adresse über den Link in der Mail.' : 'E-Mail oder Passwort stimmt nicht.');
        await afterLogin(resolve);
      });
    f.querySelector('[data-go=reg]').onclick = () => registerScreen(resolve);
    f.querySelector('[data-go=reset]').onclick = () => resetScreen(resolve);
  }
  function registerScreen(resolve) {
    const f = screen(`<p>Erstelle dein Konto. Danach bekommst du eine Mail mit einem Bestätigungs-Link.</p>
      <label>E-Mail<input name="email" type="email" autocomplete="email" required></label>
      <label>Passwort, mindestens 8 Zeichen<input name="pw" type="password" autocomplete="new-password" minlength="8" required></label>
      <button>Konto erstellen</button>
      <button type="button" class="link" data-go="login">Ich habe schon ein Konto</button>`,
      async (f, m) => {
        if (val(f, 'pw').length < 8) throw new Error('Das Passwort braucht mindestens 8 Zeichen.');
        const { data, error } = await sb.auth.signUp({ email: val(f, 'email').trim(), password: val(f, 'pw'), options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw new Error(error.message);
        if (data.session) return afterLogin(resolve);
        m.textContent = 'Fast geschafft. Öffne den Link in der Mail, die wir dir geschickt haben, und melde dich dann an.';
      });
    f.querySelector('[data-go=login]').onclick = () => loginScreen(resolve);
  }
  function resetScreen(resolve) {
    const f = screen(`<p>Wir schicken dir einen Link, mit dem du ein neues Passwort setzt.</p>
      <label>E-Mail<input name="email" type="email" autocomplete="email" required></label>
      <button>Link schicken</button>
      <button type="button" class="link" data-go="login">Zurück zur Anmeldung</button>`,
      async (f, m) => {
        const { error } = await sb.auth.resetPasswordForEmail(val(f, 'email').trim(), { redirectTo: location.origin + location.pathname });
        if (error) throw new Error(error.message);
        m.textContent = 'Mail ist unterwegs. Öffne den Link darin.';
      });
    f.querySelector('[data-go=login]').onclick = () => loginScreen(resolve);
  }
  function newPasswordScreen(resolve) {
    screen(`<p>Setze dein neues Passwort.</p>
      <label>Neues Passwort, mindestens 8 Zeichen<input name="pw" type="password" autocomplete="new-password" minlength="8" required></label>
      <button>Speichern</button>`,
      async (f, m) => {
        if (val(f, 'pw').length < 8) throw new Error('Das Passwort braucht mindestens 8 Zeichen.');
        const { error } = await sb.auth.updateUser({ password: val(f, 'pw') });
        if (error) throw new Error(error.message);
        await afterLogin(resolve);
      });
  }
  async function joinScreen(resolve) {
    let opts = '';
    try { const { data } = await sb.rpc('unclaimed_profiles'); opts = (data || []).map(p => `<option value="${p.id.replace(/"/g, '')}">${(p.nick || 'Ohne Namen').replace(/[<&]/g, '')}</option>`).join(''); } catch (e) {}
    const f = screen(`<p>Willkommen! Gib den Einladungscode ein, den du vom Coach bekommen hast.</p>
      <label>Einladungscode<input name="code" autocomplete="off" required></label>
      ${opts ? `<label>Hattest du schon ein Profil in der alten App?<select name="claim"><option value="">Nein, ich bin neu</option>${opts}</select></label>` : ''}
      <button>Beitreten</button>
      <button type="button" class="link" data-go="out">Mit anderem Konto anmelden</button>`,
      async (f, m) => {
        const args = { code: val(f, 'code').trim(), claim: val(f, 'claim') || null };
        let { data, error } = await sb.rpc('redeem_invite', args);
        if (error && /not_signed_in/.test(error.message)) { await sb.auth.refreshSession(); ({ data, error } = await sb.rpc('redeem_invite', args)); }
        if (error && /not_signed_in/.test(error.message)) { await sb.auth.signOut(); loginScreen(resolve); throw new Error('Deine Anmeldung ist abgelaufen. Melde dich bitte noch einmal an.'); }
        if (error) throw new Error(/invalid_code/.test(error.message) ? 'Der Einladungscode stimmt nicht.' : /claim/.test(error.message) ? 'Dieses Profil gehört schon jemandem. Frag den Coach.' : error.message);
        await afterLogin(resolve);
      });
    f.querySelector('[data-go=out]').onclick = async () => { await sb.auth.signOut(); loginScreen(resolve); };
  }
  async function afterLogin(resolve) {
    const { data: s } = await sb.auth.getSession(); session = s.session;
    if (!session) return loginScreen(resolve);
    const { data, error } = await sb.from('members').select('pid,role').eq('auth_id', session.user.id).maybeSingle();
    if (error) throw new Error('Verbindung zur Datenbank fehlgeschlagen. Versuch es gleich noch einmal.');
    if (!data) return joinScreen(resolve);
    member = data; window.GLASHAUS_ROLE = data.role;
    if (box) box.hidden = true;
    resolve();
  }
  const ready = new Promise(resolve => {
    sb.auth.onAuthStateChange((ev, s) => {
      session = s;
      if (ev === 'PASSWORD_RECOVERY') newPasswordScreen(resolve);
    });
    sb.auth.getSession().then(({ data }) => {
      if (/type=recovery/.test(location.hash)) return;
      if (data.session) afterLogin(resolve).catch(() => loginScreen(resolve)); else loginScreen(resolve);
    });
  });
  window.glashausLogout = async () => { await sb.auth.signOut(); location.reload(); };
  window.glashausSetRole = async (pid, role) => { const { error } = await sb.rpc('set_role', { target_pid: pid, new_role: role }); if (error) throw mapErr(error); };

  /* ---------- Datenbank wie in der Claude-Version ---------- */
  const stores = {};
  function store(coll) {
    if (stores[coll]) return stores[coll];
    const st = stores[coll] = { rows: new Map(), ls: new Set(), loaded: false, error: null };
    st.ch = sb.channel('docs-' + coll + '-' + rid(4))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'coll=eq.' + coll }, p => {
        if (p.eventType === 'DELETE') st.rows.delete(p.old && p.old.id); else st.rows.set(p.new.id, p.new.data);
        emit(st);
      }).subscribe();
    load(st, coll);
    return st;
  }
  function load(st, coll) {
    return sb.from('docs').select('id,data').eq('coll', coll).then(({ data, error }) => {
      if (error) { if (!st.loaded) { st.error = mapErr(error); st.ls.forEach(l => l.err && l.err(st.error)); } return; }
      const sig = JSON.stringify(data || []);
      if (st.loaded && sig === st.sig) return;
      st.sig = sig; st.rows = new Map((data || []).map(r => [r.id, r.data])); st.loaded = true; emit(st);
    });
  }
  // Live-Updates gehen verloren, wenn das Handy die App in den Hintergrund legt oder die Verbindung kurz weg ist.
  // Darum beim Zurückkommen und alle 20 Sekunden neu laden; geändert wird nur, was wirklich anders ist.
  const reloadAll = () => { if (document.visibilityState === 'visible') for (const [c, st] of Object.entries(stores)) load(st, c); };
  document.addEventListener('visibilitychange', reloadAll);
  addEventListener('online', reloadAll);
  setInterval(reloadAll, 20000);
  function emit(st) { if (st.loaded) st.ls.forEach(l => l.fire()); }
  const getPath = (o, f) => f.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
  function snapOf(st, q) {
    let list = [...st.rows.entries()].map(([id, data]) => ({ id, data }));
    if (q.order) { const { f, dir } = q.order; list.sort((a, b) => { const x = getPath(a.data, f), y = getPath(b.data, f); return (x > y ? 1 : x < y ? -1 : 0) * (dir === 'desc' ? -1 : 1); }); }
    if (q.lim) list = list.slice(0, q.lim);
    const docs = list.map(r => ({ id: r.id, exists: true, data: () => clone(r.data) }));
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function merge(a, b) {
    const out = (a && typeof a === 'object' && !Array.isArray(a)) ? { ...a } : {};
    for (const [k, v] of Object.entries(b || {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v;
    return out;
  }
  function docRef(coll, id) {
    const st = () => store(coll);
    return {
      id, path: coll + '/' + id,
      async get() { const { data, error } = await sb.from('docs').select('data').eq('coll', coll).eq('id', id).maybeSingle(); if (error) throw mapErr(error); return { id, exists: !!data, data: () => clone(data && data.data) }; },
      async set(data) {
        const { error } = await sb.from('docs').upsert({ coll, id, data, updated_at: new Date().toISOString() });
        if (error) throw mapErr(error); const s = st(); s.rows.set(id, clone(data)); emit(s);
      },
      async update(data) {
        const s = st(); let cur = s.rows.get(id);
        if (cur === undefined) { const g = await this.get(); if (!g.exists) throw err('invalid_argument', 'Dokument fehlt'); cur = g.data(); }
        await this.set(merge(cur, data));
      },
      async delete() { const { error } = await sb.from('docs').delete().eq('coll', coll).eq('id', id); if (error) throw mapErr(error); const s = st(); s.rows.delete(id); emit(s); },
      onSnapshot(next, onErr) {
        const s = st(); const l = { fire: () => { const d = s.rows.get(id); next({ id, exists: d !== undefined, data: () => clone(d), metadata: { fromCache: false } }); }, err: onErr };
        s.ls.add(l); if (s.loaded) l.fire(); else if (s.error && onErr) onErr(s.error);
        return () => s.ls.delete(l);
      },
      async acquire() { return { acquired: true }; }
    };
  }
  function query(coll, q = {}) {
    return {
      orderBy: (f, dir = 'asc') => query(coll, { ...q, order: { f, dir } }),
      limit: n => query(coll, { ...q, lim: n }),
      where: () => query(coll, q),
      doc: id => docRef(coll, id || rid(20)),
      async add(data) { const r = docRef(coll, rid(20)); await r.set(data); return r; },
      async get() { const s = store(coll); if (!s.loaded) await new Promise(r => { const l = { fire: () => { s.ls.delete(l); r(); } }; s.ls.add(l); }); return snapOf(s, q); },
      onSnapshot(next, onErr) {
        const s = store(coll); const l = { fire: () => next(snapOf(s, q)), err: onErr };
        s.ls.add(l); if (s.loaded) l.fire(); else if (s.error && onErr) onErr(s.error);
        return () => s.ls.delete(l);
      }
    };
  }
  const db = {
    collection: path => query(String(path)),
    doc: path => { const [coll, id] = String(path).split('/'); return docRef(coll, id); }
  };

  const user = {
    id: async () => member && member.pid,
    isOwner: async () => !!member && member.role === 'owner',
    canEdit: async () => !!member && member.role !== 'player',
    can: async () => !!member,
    me: async () => ({ id: member && member.pid, name: '', email: session && session.user.email }),
    profiles: async () => ({}),
    search: async () => []
  };
  const assets = {
    async upload(blob) {
      const id = rid(32);
      const { error } = await sb.storage.from('fotos').upload(id, blob, { contentType: blob.type || 'image/jpeg', upsert: false });
      if (error) throw err('upstream_error', error.message);
      return { id, url: FOTO + id, sizeBytes: blob.size, contentType: blob.type };
    }
  };
  const downloads = {
    async save({ filename, data }) {
      const b = data instanceof Blob ? data : new Blob([data], { type: /\.ics$/.test(filename) ? 'text/calendar' : /\.csv$/.test(filename) ? 'text/csv' : 'application/octet-stream' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); return { saved: true };
    }
  };
  async function ask(prompt) {
    if (!C.WORKER_URL) throw err('not_granted');
    const { data } = await sb.auth.getSession();
    const r = await fetch(C.WORKER_URL.replace(/\/$/, '') + '/summarize', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (data.session && data.session.access_token) }, body: JSON.stringify({ prompt: typeof prompt === 'string' ? prompt : JSON.stringify(prompt) }) });
    if (!r.ok) throw err(r.status === 403 ? 'not_granted' : 'upstream_error');
    return r.json();
  }
  const sample = Object.assign(async p => ({ text: JSON.stringify(await ask(p)), truncated: false }), { json: p => ask(p) });

  const caps = { db, user, assets, downloads, sample };
  window.claude = { use: async name => { await ready; return caps[name] || null; } };
})();
