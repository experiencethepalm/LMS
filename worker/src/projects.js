// Projects served by this one backend. Each site sends its project in the X-Project header.
import unity from '../content/unity.json';
import altezza from '../content/altezza.json';

export const PROJECTS = {
  unity: { name: 'The Palm Unity', crmName: 'Unity', site: 'https://unity.thepalm.in/', content: unity },
  altezza: { name: 'The Palm ALTEZZA', crmName: 'Altezza', site: 'https://altezza.thepalm.in/', content: altezza },
};
export const DEFAULT_PROJECT = 'unity';

export function projectOf(request) {
  const v = String(request.headers.get('x-project') || new URL(request.url).searchParams.get('project') || '').toLowerCase().trim();
  return PROJECTS[v] ? v : DEFAULT_PROJECT;
}

// Records that this client is interested in / active on a project. Returns true the first time.
export async function touchProject(env, leadId, project, ref = null, t = Math.floor(Date.now() / 1000)) {
  const r = await env.DB.prepare(
    `INSERT INTO lead_projects (lead_id, project, first_at, last_at, first_ref) VALUES (?,?,?,?,?)
     ON CONFLICT(lead_id, project) DO UPDATE SET last_at=excluded.last_at, first_ref=COALESCE(lead_projects.first_ref, excluded.first_ref)
     RETURNING first_at`).bind(leadId, project, t, t, ref).first();
  return r?.first_at === t;
}
