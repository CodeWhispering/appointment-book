import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgenda } from '../server/agenda.js';
import { createAgendaServer } from '../server/app.js';

process.emitWarning = () => {};
const KEY = 'chave-de-teste-agenda';
let server, base, a, corte, ana;
const call = async (method, path, { body, key = KEY, raw } = {}) => {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return res;
  return { status: res.status, body: await res.json() };
};
const W = ['', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', ''];
beforeAll(async () => {
  a = createAgenda(':memory:', { now: () => new Date('2026-12-10T11:00:00Z'), businessName: 'Estúdio Teste' });
  corte = a.saveService({ name: 'Corte', durationMin: 45, priceCents: 7000 });
  ana = a.saveProfessional({ name: 'Ana', hours: W, serviceIds: [corte.id] });
  server = createAgendaServer({ agenda: a, apiKey: KEY, rateLimit: { limit: 10_000, windowMs: 60_000 }, bookingLimit: { limit: 2, windowMs: 60_000 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

describe('API', () => {
  let code;
  it('página pública sem chave; painel com chave', async () => {
    const info = (await call('GET', '/api/publico/info', { key: '' })).body;
    expect(info).toMatchObject({ businessName: 'Estúdio Teste', today: '2026-12-10', minNoticeMin: 120 });
    expect(info.professionals[0]).toEqual({ id: ana.id, name: 'Ana', serviceIds: [corte.id] }); // sem horários nem dados internos
    expect((await call('GET', '/api/agenda', { key: '' })).status).toBe(401);
  });
  it('horários livres e agendamento on-line', async () => {
    const r = (await call('GET', `/api/publico/horarios?servico=${corte.id}&de=2026-12-10&dias=2`, { key: '' })).body;
    expect(r.days[0].times[0]).toBe('10:00'); // 08:00 + 2 h de antecedência
    const b = await call('POST', '/api/publico/agendamentos', { key: '', body: { serviceId: corte.id, date: '2026-12-11', time: '09:00', customerName: 'Fernanda', customerPhone: '(19) 99811-2201' } });
    expect(b.status).toBe(201);
    expect(b.body).toMatchObject({ start: '09:00', end: '09:45', professional: 'Ana', canChange: true });
    code = b.body.code;
    const dup = await call('POST', '/api/publico/agendamentos', { key: '', body: { serviceId: corte.id, date: '2026-12-11', time: '09:15', customerName: 'Outra', customerPhone: '(19) 99811-2202' } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('slot_taken');
  });
  it('limite de agendamentos por IP (só os que deram certo contam)', async () => {
    const ok = await call('POST', '/api/publico/agendamentos', { key: '', body: { serviceId: corte.id, date: '2026-12-11', time: '13:00', customerName: 'Rafael', customerPhone: '(19) 99811-2203' } });
    expect(ok.status).toBe(201);
    const r = await call('POST', '/api/publico/agendamentos', { key: '', body: { serviceId: corte.id, date: '2026-12-11', time: '15:00', customerName: 'Rafael', customerPhone: '(19) 99811-2203' } });
    expect(r.status).toBe(429);
    const bot = await call('POST', '/api/publico/agendamentos', { key: '', body: { website: 'x' } });
    expect(bot.body.code).toBeNull();
  });
  it('remarcar e .ics pelo código; painel vê o agendamento', async () => {
    expect((await call('POST', `/api/publico/agendamentos/${code}/remarcar`, { key: '', body: { date: '2026-12-14', time: '10:00' } })).body).toMatchObject({ date: '2026-12-14', start: '10:00', rescheduled: true });
    const ics = await call('GET', `/api/publico/agendamentos/${code}/agenda.ics`, { key: '', raw: true });
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    expect(await ics.text()).toContain('DTSTART:20261214T130000Z');
    const day = (await call('GET', '/api/agenda?data=2026-12-14')).body;
    expect(day.appointments.map((x) => [x.customerName, x.start, x.customerPhone])).toEqual([['Fernanda', '10:00', '(19) 99811-2201']]);
    expect((await call('GET', '/api/publico/agendamentos/codigo-que-nao-existe-123', { key: '' })).status).toBe(404);
  });
  it('painel agenda sem antecedência, bloqueia e cancela', async () => {
    const p = await call('POST', '/api/agendamentos', { body: { serviceId: corte.id, professionalId: ana.id, date: '2026-12-10', time: '09:00', customerName: 'Encaixe', customerPhone: '19998112204' } });
    expect(p.status).toBe(201);
    expect(p.body.source).toBe('painel');
    const blk = (await call('POST', '/api/bloqueios', { body: { professionalId: ana.id, start: '2026-12-10T08:30', end: '2026-12-10T12:00', reason: 'Médico' } })).body;
    expect(blk.conflicts.map((c) => c.customerName)).toEqual(['Encaixe']);
    expect((await call('POST', `/api/agendamentos/${p.body.id}/situacao`, { body: { status: 'cancelado', reason: 'Bloqueio' } })).body.status).toBe('cancelado');
    expect((await call('POST', `/api/publico/agendamentos/${code}/cancelar`, { key: '', body: {} })).body.status).toBe('cancelado');
  });
});
