/**
 * API da agenda.
 * - /api/publico/... é pública: serviços, horários livres, agendar e, com o código do link,
 *   ver, cancelar, remarcar e baixar o .ics.
 * - O resto é do painel e, com API_KEY definida, exige o cabeçalho X-Api-Key.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, createHttpServer, createRouter, readJson, sendJson, sendText } from './http.js';
import { STATUS, WEEKDAYS } from './agenda.js';
import { toIcs } from './ics.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();

export function createAgendaServer({ agenda, apiKey = '', staticDir = null, corsOrigins = [], rateLimit = { limit: 300, windowMs: 60_000 }, bookingLimit = { limit: 6, windowMs: 60 * 60_000 }, now = () => new Date() }) {
  const expected = apiKey ? digest(apiKey) : null;
  const guard = (handler) => async (ctx) => {
    if (expected) {
      const given = ctx.req.headers['x-api-key'];
      if (!given) throw new HttpError(401, 'missing_key', 'Informe a chave de acesso (cabeçalho X-Api-Key).');
      if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave de acesso inválida.');
    }
    return handler(ctx);
  };
  // agendamentos on-line: poucos por IP por hora (evita lotar a agenda com reservas falsas)
  const booked = new Map();
  const bookingGuard = (req) => {
    const ip = req.socket.remoteAddress ?? '?';
    const t = now().getTime();
    const list = (booked.get(ip) ?? []).filter((x) => t - x < bookingLimit.windowMs);
    if (list.length >= bookingLimit.limit) throw new HttpError(429, 'too_many_bookings', 'Muitos agendamentos daqui em pouco tempo. Se precisar de mais horários, ligue para a gente.');
    return () => {
      booked.set(ip, [...list, t]);
      if (booked.size > 5000) booked.delete(booked.keys().next().value);
    };
  };
  const ics = (res, events, filename) => sendText(res, 200, toIcs(events, { name: agenda.businessName, stamp: now() }), 'text/calendar; charset=utf-8', { 'Content-Disposition': `attachment; filename="${filename}"` });
  const publicInfo = () => ({ businessName: agenda.businessName, services: agenda.services(), professionals: agenda.professionals().map((p) => ({ id: p.id, name: p.name, serviceIds: p.serviceIds })), minNoticeMin: agenda.minNoticeMin, maxDaysAhead: agenda.maxDaysAhead, cancelUntilMin: agenda.cancelUntilMin, today: agenda.today(), offsetMinutes: agenda.utcOffsetMinutes });
  const router = createRouter()
    // ───── público
    .get('/api/publico/info', ({ res }) => sendJson(res, 200, publicInfo()))
    .get('/api/publico/horarios', ({ res, query }) => sendJson(res, 200, agenda.availability({ serviceId: query.get('servico'), professionalId: query.get('profissional') || undefined, from: query.get('de') || undefined, days: Number(query.get('dias')) || 14 })))
    .post('/api/publico/agendamentos', async ({ req, res }) => {
      const body = await readJson(req);
      if (body.website) return sendJson(res, 201, { code: null });
      const count = bookingGuard(req);
      const r = agenda.book(body);
      count();
      sendJson(res, 201, agenda.publicView(r.code));
    })
    .get('/api/publico/agendamentos/:code', ({ res, params }) => sendJson(res, 200, agenda.publicView(params.code)))
    .get('/api/publico/agendamentos/:code/horarios', ({ res, params, query }) => {
      const a = agenda.publicView(params.code);
      sendJson(res, 200, agenda.availability({ serviceId: a.serviceId, professionalId: query.get('profissional') || a.professionalId, from: query.get('de') || undefined, days: 14 }));
    })
    .post('/api/publico/agendamentos/:code/cancelar', async ({ req, res, params }) => sendJson(res, 200, agenda.cancelByCustomer(params.code, await readJson(req))))
    .post('/api/publico/agendamentos/:code/remarcar', async ({ req, res, params }) => {
      const b = await readJson(req);
      sendJson(res, 200, agenda.reschedule(params.code, { date: b.date, time: b.time }));
    })
    .get('/api/publico/agendamentos/:code/agenda.ics', ({ res, params }) => ics(res, agenda.icsEvents({ code: params.code }), 'agendamento.ics'))
    // ───── painel
    .get('/api/config', guard(({ res }) => sendJson(res, 200, { ...publicInfo(), statuses: STATUS, weekdays: WEEKDAYS, professionals: agenda.professionals({ all: true }), services: agenda.services({ all: true }) })))
    .get('/api/agenda', guard(({ res, query }) => sendJson(res, 200, agenda.day(query.get('data') || agenda.today(), query.get('dias') || 1))))
    .get('/api/horarios', guard(({ res, query }) => sendJson(res, 200, agenda.availability({ serviceId: query.get('servico'), professionalId: query.get('profissional') || undefined, from: query.get('de') || undefined, days: 1, staff: true }))))
    .get('/api/relatorio', guard(({ res, query }) => sendJson(res, 200, agenda.report({ from: query.get('de'), to: query.get('ate') }))))
    .post('/api/agendamentos', guard(async ({ req, res }) => sendJson(res, 201, agenda.appointment(agenda.book(await readJson(req), { staff: true }).id))))
    .get('/api/agendamentos/:id', guard(({ res, params }) => sendJson(res, 200, agenda.appointment(params.id))))
    .post('/api/agendamentos/:id/situacao', guard(async ({ req, res, params }) => sendJson(res, 200, agenda.setStatus(params.id, await readJson(req)))))
    .post('/api/agendamentos/:id/remarcar', guard(async ({ req, res, params }) => sendJson(res, 200, agenda.reschedule(params.id, await readJson(req), { staff: true }))))
    .post('/api/bloqueios', guard(async ({ req, res }) => sendJson(res, 201, agenda.addBlock(await readJson(req)))))
    .delete('/api/bloqueios/:id', guard(({ res, params }) => sendJson(res, 200, agenda.removeBlock(params.id))))
    .post('/api/profissionais', guard(async ({ req, res }) => sendJson(res, 201, agenda.saveProfessional(await readJson(req)))))
    .patch('/api/profissionais/:id', guard(async ({ req, res, params }) => sendJson(res, 200, agenda.saveProfessional(await readJson(req), params.id))))
    .get('/api/profissionais/:id/agenda.ics', guard(({ res, params }) => ics(res, agenda.icsEvents({ professionalId: params.id }), 'agenda-profissional.ics')))
    .post('/api/servicos', guard(async ({ req, res }) => sendJson(res, 201, agenda.saveService(await readJson(req)))))
    .patch('/api/servicos/:id', guard(async ({ req, res, params }) => sendJson(res, 200, agenda.saveService(await readJson(req), params.id))));
  return createHttpServer({ router, staticDir, corsOrigins, rateLimit, now });
}
