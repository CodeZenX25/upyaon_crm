// A small stand-in for Meta's Graph API, for the e2e run only.
// Usage: node fake-graph.mjs <port>. Tests add leads with POST /_leads.
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
const leads = new Map();

const formOf = (lead) => ({
  id: lead.form_id,
  name: lead.form_name,
  questions: lead.field_data.map((f) => ({ key: f.name, label: f.name })),
});

createServer(async (req, res) => {
  const send = (body, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/_health') return send({ ok: true });
  if (url.pathname === '/_leads') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const lead = JSON.parse(raw);
    leads.set(lead.id, lead);
    return send({ ok: true });
  }

  const [, id, edge] = url.pathname.replace(/^\/v[\d.]+/, '').split('/');
  const all = [...leads.values()];
  if (id === 'debug_token')
    return send({ data: { is_valid: true, app_id: '8001', expires_at: 0, scopes: [] } });
  if (!req.headers.authorization) return send({ error: { code: 190 } }, 400);
  if (edge === 'subscribed_apps') return send({ success: true });
  if (edge === 'leadgen_forms') {
    const forms = all.filter((l) => l.page_id === id).map((l) => [l.form_id, formOf(l)]);
    return send({ data: [...new Map(forms).values()] });
  }
  if (edge === 'leads') return send({ data: all.filter((l) => l.form_id === id) });
  if (leads.has(id)) return send(leads.get(id));
  const ofForm = all.find((l) => l.form_id === id);
  return send(ofForm ? formOf(ofForm) : { id, name: `Page ${id}` });
}).listen(port, '127.0.0.1');
