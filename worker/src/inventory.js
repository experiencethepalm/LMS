// Inventory: homes, status and prices per project. Managed from the dashboard (super admin edits, staff can view).
// The sales-gallery presenter reads it with an integration key (GET /api/inventory?project=unity).
// Prices and statuses live only in the database, never in this (public) repo.
import { json, bad, now, clean, readJson } from './lib.js';
import { PROJECTS } from './projects.js';

export const INV_STATUSES = ['available', 'hold', 'sold', 'resale', 'lease'];
const num = (v) => (v === '' || v == null || !isFinite(+v) ? null : Math.round(+v * 100) / 100);
const proj = (v) => (PROJECTS[String(v || '').toLowerCase()] ? String(v).toLowerCase() : null);

async function logChange(env, project, unit, field, from, to, by) {
  if (String(from ?? '') === String(to ?? '')) return;
  await env.DB.prepare('INSERT INTO inv_log (project, unit, field, old_value, new_value, ts, by_code) VALUES (?,?,?,?,?,?,?)')
    .bind(project, unit, field, from == null ? null : String(from), to == null ? null : String(to), now(), by).run();
}

async function snapshot(env, project) {
  const units = (await env.DB.prepare('SELECT unit, floor, wing, type, facing, sort, status, price_lakh, rent_month, hold_for, hold_until, note, updated_at, updated_by FROM inv_units WHERE project=? ORDER BY sort, unit').bind(project).all()).results;
  const ch = (await env.DB.prepare('SELECT type, charges, updated_at FROM inv_charges WHERE project=?').bind(project).all()).results;
  const charges = Object.fromEntries(ch.map((r) => [r.type, JSON.parse(r.charges || '[]')]));
  const version = Math.max(0, ...units.map((u) => u.updated_at || 0), ...ch.map((c) => c.updated_at || 0));
  return { project, units, charges, version };
}

// ---------- staff dashboard ----------
export async function inventoryAdmin(request, env, url, p, m, me, log) {
  const isSuper = me.role === 'super_admin';
  if (p === '/api/admin/inventory' && m === 'GET') {
    const project = proj(url.searchParams.get('project')) || 'unity';
    const s = await snapshot(env, project);
    const names = Object.fromEntries((await env.DB.prepare('SELECT code, name FROM salespeople').all()).results.map((r) => [r.code, r.name]));
    s.units.forEach((u) => (u.updated_by_name = names[u.updated_by] || null));
    return json({ ...s, projects: Object.entries(PROJECTS).map(([k, v]) => ({ id: k, name: v.name })), statuses: INV_STATUSES, canEdit: isSuper });
  }
  if (p === '/api/admin/inventory/log' && m === 'GET') {
    const project = proj(url.searchParams.get('project')) || 'unity', unit = url.searchParams.get('unit');
    const rows = (await env.DB.prepare(`SELECT l.*, s.name AS by_name FROM inv_log l LEFT JOIN salespeople s ON s.code=l.by_code WHERE l.project=? ${unit ? 'AND l.unit=?' : ''} ORDER BY l.id DESC LIMIT 200`).bind(...(unit ? [project, unit] : [project])).all()).results;
    return json({ log: rows });
  }
  if (!p.startsWith('/api/admin/inventory/')) return null;
  if (!isSuper) return bad('Only super admins can change inventory.', 403);
  const b = await readJson(request);
  const project = proj(b.project);
  if (!project) return bad('Pick a project.');

  // Change one or several homes: { project, units:[...], patch:{ status, price_lakh, rent_month, hold_for, hold_until, note } }
  if (p === '/api/admin/inventory/units' && m === 'POST') {
    const ids = (Array.isArray(b.units) ? b.units : []).map((x) => clean(x, 20)).filter(Boolean).slice(0, 500);
    const patch = b.patch || {};
    if (!ids.length) return bad('Pick at least one home.');
    if (patch.status != null && !INV_STATUSES.includes(patch.status)) return bad('Unknown status.');
    const fields = { status: patch.status, price_lakh: 'price_lakh' in patch ? num(patch.price_lakh) : undefined, rent_month: 'rent_month' in patch ? num(patch.rent_month) : undefined,
      hold_for: 'hold_for' in patch ? clean(patch.hold_for, 80) || null : undefined, hold_until: 'hold_until' in patch ? (Number(patch.hold_until) || null) : undefined, note: 'note' in patch ? clean(patch.note, 300) || null : undefined };
    const set = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (!set.length) return bad('Nothing to change.');
    let n = 0;
    for (const id of ids) {
      const cur = await env.DB.prepare('SELECT * FROM inv_units WHERE project=? AND unit=?').bind(project, id).first();
      if (!cur) continue;
      await env.DB.prepare(`UPDATE inv_units SET ${set.map(([k]) => `${k}=?`).join(', ')}, updated_at=?, updated_by=? WHERE project=? AND unit=?`)
        .bind(...set.map(([, v]) => v), now(), me.code, project, id).run();
      for (const [k, v] of set) await logChange(env, project, id, k, cur[k], v, me.code);
      n++;
    }
    const what = set.map(([k, v]) => (k === 'status' ? v : k === 'price_lakh' ? `price ₹${v ?? '—'} L` : k === 'rent_month' ? `rent ₹${v ?? '—'}/month` : k.replace('_', ' '))).join(', ');
    await log(env, me, 'inventory', 'inventory', project, `${PROJECTS[project].name}: ${ids.length > 3 ? `${ids.length} homes` : ids.join(', ')} → ${what}`);
    return json({ ok: true, updated: n });
  }
  // Charges per home type: { project, type, charges:[{label, lakh}] }
  if (p === '/api/admin/inventory/charges' && m === 'POST') {
    const type = clean(b.type, 60); if (!type) return bad('Pick a home type.');
    const list = (Array.isArray(b.charges) ? b.charges : []).map((c) => ({ label: clean(c.label, 60), lakh: num(c.lakh) })).filter((c) => c.label && c.lakh != null).slice(0, 12);
    const cur = await env.DB.prepare('SELECT charges FROM inv_charges WHERE project=? AND type=?').bind(project, type).first();
    await env.DB.prepare('INSERT INTO inv_charges (project, type, charges, updated_at, updated_by) VALUES (?,?,?,?,?) ON CONFLICT(project, type) DO UPDATE SET charges=excluded.charges, updated_at=excluded.updated_at, updated_by=excluded.updated_by')
      .bind(project, type, JSON.stringify(list), now(), me.code).run();
    await logChange(env, project, '*', `charges: ${type}`, cur?.charges, JSON.stringify(list), me.code);
    await log(env, me, 'inventory', 'inventory', project, `${PROJECTS[project].name}: charges for ${type} updated`);
    return json({ ok: true });
  }
  // Load homes (and optionally statuses, prices, charges) from a file: { project, units:[{unit, floor, wing, type, facing, status, price_lakh, rent_month}], charges:{type:[...]}, replace }
  if (p === '/api/admin/inventory/import' && m === 'POST') {
    const list = (Array.isArray(b.units) ? b.units : []).slice(0, 2000);
    if (!list.length && !b.charges) return bad('The file has no homes.');
    const t = now(); let added = 0, changed = 0;
    if (b.replace) await env.DB.prepare('DELETE FROM inv_units WHERE project=?').bind(project).run();
    for (const [i, u] of list.entries()) {
      const id = clean(u.unit ?? u.id, 20); if (!id) continue;
      const st = INV_STATUSES.includes(String(u.status || '').toLowerCase()) ? String(u.status).toLowerCase() : null;
      const cur = await env.DB.prepare('SELECT unit FROM inv_units WHERE project=? AND unit=?').bind(project, id).first();
      await env.DB.prepare(`INSERT INTO inv_units (project, unit, floor, wing, type, facing, sort, status, price_lakh, rent_month, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project, unit) DO UPDATE SET floor=excluded.floor, wing=excluded.wing, type=excluded.type, facing=excluded.facing, sort=excluded.sort,
        status=COALESCE(?, inv_units.status), price_lakh=CASE WHEN ? THEN excluded.price_lakh ELSE inv_units.price_lakh END, rent_month=CASE WHEN ? THEN excluded.rent_month ELSE inv_units.rent_month END, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
        .bind(project, id, clean(u.floor, 20) || null, clean(u.wing, 20) || null, clean(u.type, 60) || null, clean(u.facing, 40) || null, Number(u.sort ?? i) || i, st || 'available', num(u.price_lakh), num(u.rent_month), t, me.code,
          st, 'price_lakh' in u ? 1 : 0, 'rent_month' in u ? 1 : 0).run();
      cur ? changed++ : added++;
    }
    for (const [type, cl] of Object.entries(b.charges || {})) {
      const lst = (Array.isArray(cl) ? cl : []).map((c) => ({ label: clean(c.label, 60), lakh: num(c.lakh) })).filter((c) => c.label && c.lakh != null);
      await env.DB.prepare('INSERT INTO inv_charges (project, type, charges, updated_at, updated_by) VALUES (?,?,?,?,?) ON CONFLICT(project, type) DO UPDATE SET charges=excluded.charges, updated_at=excluded.updated_at, updated_by=excluded.updated_by')
        .bind(project, clean(type, 60), JSON.stringify(lst), t, me.code).run();
    }
    await env.DB.prepare('INSERT INTO inv_log (project, unit, field, old_value, new_value, ts, by_code) VALUES (?,?,?,?,?,?,?)').bind(project, '*', 'import', null, `${added} added, ${changed} updated${b.replace ? ' (replaced all)' : ''}`, t, me.code).run();
    await log(env, me, 'inventory', 'inventory', project, `${PROJECTS[project].name}: inventory imported (${added} added, ${changed} updated)`);
    return json({ ok: true, added, changed });
  }
  if (p === '/api/admin/inventory/delete' && m === 'POST') {
    const ids = (Array.isArray(b.units) ? b.units : []).map((x) => clean(x, 20)).filter(Boolean).slice(0, 500);
    for (const id of ids) await env.DB.prepare('DELETE FROM inv_units WHERE project=? AND unit=?').bind(project, id).run();
    await env.DB.prepare('INSERT INTO inv_log (project, unit, field, old_value, new_value, ts, by_code) VALUES (?,?,?,?,?,?,?)').bind(project, '*', 'delete', ids.join(', '), null, now(), me.code).run();
    await log(env, me, 'inventory', 'inventory', project, `${PROJECTS[project].name}: removed ${ids.length} home(s)`);
    return json({ ok: true });
  }
  return bad('Not found', 404);
}

// ---------- presenter (integration key) ----------
export async function inventoryFeed(env, url) {
  const project = proj(url.searchParams.get('project')) || 'unity';
  const s = await snapshot(env, project);
  const t = now();   // a hold that has run out shows as available
  s.units = s.units.map(({ unit, floor, wing, type, facing, status, price_lakh, rent_month, hold_until }) => ({ unit, floor, wing, type, facing, status: status === 'hold' && hold_until && hold_until < t ? 'available' : status, price_lakh, rent_month, hold_until }));
  return json(s, 200, { 'cache-control': 'no-store' });
}
