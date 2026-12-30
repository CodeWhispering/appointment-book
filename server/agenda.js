/**
 * Regras da agenda: profissionais com horário de trabalho por dia da semana, serviços com
 * duração e intervalo depois, bloqueios (folga, curso, almoço estendido), horários livres
 * calculados sem sobreposição, agendamento pelo cliente com código para cancelar ou remarcar,
 * situações (atendido, faltou, cancelado) e calendário .ics.
 *
 * Horários ficam em hora local da empresa ("2026-12-10T14:30"), no fuso configurado.
 */
import { randomBytes } from 'node:crypto';
import { openDatabase, transaction } from './db.js';
import { HttpError } from './http.js';
import { addDays, isDate, todayAt } from './shared/dates.js';

const MIGRATIONS = [
  `CREATE TABLE professionals (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     active INTEGER NOT NULL DEFAULT 1
   );
   CREATE TABLE hours (
     professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
     weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
     start_min INTEGER NOT NULL,
     end_min INTEGER NOT NULL,
     CHECK (end_min > start_min)
   );
   CREATE TABLE services (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     duration_min INTEGER NOT NULL,
     buffer_min INTEGER NOT NULL DEFAULT 0,
     price_cents INTEGER NOT NULL DEFAULT 0,
     active INTEGER NOT NULL DEFAULT 1
   );
   CREATE TABLE professional_services (
     professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
     service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
     PRIMARY KEY (professional_id, service_id)
   );
   CREATE TABLE blocks (
     id INTEGER PRIMARY KEY,
     professional_id INTEGER REFERENCES professionals(id) ON DELETE CASCADE,
     start TEXT NOT NULL,
     end TEXT NOT NULL,
     reason TEXT NOT NULL
   );
   CREATE TABLE appointments (
     id INTEGER PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     professional_id INTEGER NOT NULL REFERENCES professionals(id),
     service_id INTEGER NOT NULL REFERENCES services(id),
     date TEXT NOT NULL,
     start_min INTEGER NOT NULL,
     end_min INTEGER NOT NULL,
     busy_until_min INTEGER NOT NULL,
     price_cents INTEGER NOT NULL,
     customer_name TEXT NOT NULL,
     customer_phone TEXT NOT NULL,
     customer_email TEXT,
     notes TEXT,
     status TEXT NOT NULL DEFAULT 'agendado',
     source TEXT NOT NULL,
     created_at TEXT NOT NULL,
     cancelled_at TEXT,
     cancel_reason TEXT,
     cancelled_by TEXT,
     rescheduled_from TEXT
   );
   CREATE INDEX appointments_day ON appointments (professional_id, date, status);`,
];

export const STATUS = { agendado: 'Agendado', atendido: 'Atendido', faltou: 'Faltou', cancelado: 'Cancelado' };
export const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
export const STEP = 15;
const ACTIVE = "status IN ('agendado', 'atendido', 'faltou')";

const fail = (details, message = 'Confira os campos destacados.') => {
  throw new HttpError(422, 'validation_failed', message, details);
};
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
export const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const parseHm = (s) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
/** Telefone brasileiro com DDD: 10 ou 11 dígitos (com ou sem +55). */
export function normalizePhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  if (!/^[1-9]{2}9?\d{8}$/.test(d)) return null;
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
}
/** "09:00-12:00, 13:00-18:00" → [[540, 720], [780, 1080]] (null se inválido). */
export function parseIntervals(textValue) {
  const parts = String(textValue ?? '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const m = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(p);
    if (!m) return null;
    const a = parseHm(m[1]);
    const b = m[2] === '24:00' ? 1440 : parseHm(m[2]);
    if (a === null || b === null || b <= a) return null;
    out.push([a, b]);
  }
  out.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < out.length; i += 1) if (out[i][0] < out[i - 1][1]) return null;
  return out;
}

/**
 * Começos livres num dia: dentro dos intervalos de trabalho, sem cruzar ocupações. O atendimento
 * precisa caber no expediente; o intervalo depois dele (limpeza, preparação) não pode cruzar o
 * próximo compromisso, mas pode passar do fim do expediente.
 */
export function freeStarts({ intervals, busy, duration, buffer = 0, notBefore = 0, step = STEP }) {
  const out = [];
  for (const [a, b] of intervals) {
    for (let s = Math.ceil(Math.max(a, notBefore) / step) * step; s + duration <= b; s += step) {
      if (!busy.some(([x, y]) => overlaps(s, s + duration + buffer, x, y))) out.push(s);
    }
  }
  return out;
}

export function createAgenda(file, { now = () => new Date(), utcOffsetMinutes = -180, minNoticeMin = 120, maxDaysAhead = 45, cancelUntilMin = 120, businessName = 'Agenda' } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const today = () => todayAt(utcOffsetMinutes, now().getTime());
  const nowMin = () => {
    const local = new Date(now().getTime() + utcOffsetMinutes * 60_000);
    return local.getUTCHours() * 60 + local.getUTCMinutes();
  };
  const stamp = () => now().toISOString();
  /** Minutos desde agora até a data/hora local informada (negativo se já passou). */
  const minutesUntil = (date, min) => {
    const target = Date.parse(`${date}T${hm(min)}:00Z`) - utcOffsetMinutes * 60_000;
    return Math.round((target - now().getTime()) / 60_000);
  };

  const proRow = (id) => {
    const r = db.prepare('SELECT * FROM professionals WHERE id = ?').get(Number(id));
    if (!r) throw new HttpError(404, 'not_found', 'Profissional não encontrado.');
    return r;
  };
  const serviceRow = (id) => {
    const r = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(id));
    if (!r) throw new HttpError(404, 'not_found', 'Serviço não encontrado.');
    return r;
  };
  const hoursOf = (proId) => {
    const rows = db.prepare('SELECT weekday, start_min, end_min FROM hours WHERE professional_id = ? ORDER BY weekday, start_min').all(proId);
    return WEEKDAYS.map((_, d) => rows.filter((r) => r.weekday === d).map((r) => [r.start_min, r.end_min]));
  };
  const toPro = (r) => ({
    id: r.id,
    name: r.name,
    active: Boolean(r.active),
    hours: hoursOf(r.id).map((list) => list.map(([a, b]) => `${hm(a)}-${b === 1440 ? '24:00' : hm(b)}`).join(', ')),
    serviceIds: db.prepare('SELECT service_id FROM professional_services WHERE professional_id = ? ORDER BY service_id').all(r.id).map((x) => x.service_id),
  });
  const toService = (r) => ({ id: r.id, name: r.name, durationMin: r.duration_min, bufferMin: r.buffer_min, priceCents: r.price_cents, active: Boolean(r.active) });

  /** Ocupações de um profissional num dia: agendamentos (com o intervalo depois) e bloqueios. */
  function busyOf(proId, date, exceptId = null) {
    const appts = db.prepare(`SELECT start_min, busy_until_min FROM appointments WHERE professional_id = ? AND date = ? AND ${ACTIVE} AND id IS NOT ?`).all(proId, date, exceptId).map((a) => [a.start_min, a.busy_until_min]);
    const blocks = db.prepare("SELECT start, end FROM blocks WHERE (professional_id = ? OR professional_id IS NULL) AND start < ? AND end > ?").all(proId, `${addDays(date, 1)}T00:00`, `${date}T00:00`).map((b) => [b.start <= `${date}T00:00` ? 0 : parseHm(b.start.slice(11)), b.end >= `${addDays(date, 1)}T00:00` ? 1440 : parseHm(b.end.slice(11))]);
    return [...appts, ...blocks];
  }
  /** Horários livres de um serviço com um profissional num dia. `staff` ignora a antecedência mínima. */
  function slotsFor(pro, service, date, { staff = false, exceptId = null } = {}) {
    if (!pro.active || !service.active) return [];
    if (!db.prepare('SELECT 1 FROM professional_services WHERE professional_id = ? AND service_id = ?').get(pro.id, service.id)) return [];
    const t = today();
    if (date < t) return [];
    if (!staff && date > addDays(t, maxDaysAhead)) return [];
    const notBefore = date === t ? nowMin() + (staff ? 0 : minNoticeMin) : 0;
    return freeStarts({ intervals: hoursOf(pro.id)[weekday(date)], busy: busyOf(pro.id, date, exceptId), duration: service.duration_min, buffer: service.buffer_min, notBefore });
  }
  const toAppt = (r, { publicView = false } = {}) => {
    const pro = db.prepare('SELECT name FROM professionals WHERE id = ?').get(r.professional_id);
    const svc = db.prepare('SELECT name, duration_min FROM services WHERE id = ?').get(r.service_id);
    const a = { date: r.date, start: hm(r.start_min), end: hm(r.end_min), professional: pro.name, service: svc.name, priceCents: r.price_cents, status: r.status, statusLabel: STATUS[r.status], customerName: r.customer_name };
    const left = minutesUntil(r.date, r.start_min);
    if (publicView) return { ...a, code: r.code, businessName, canChange: r.status === 'agendado' && left >= cancelUntilMin, cancelUntilMin, rescheduled: Boolean(r.rescheduled_from), professionalId: r.professional_id, serviceId: r.service_id };
    return { ...a, id: r.id, code: r.code, professionalId: r.professional_id, serviceId: r.service_id, startMin: r.start_min, endMin: r.end_min, busyUntilMin: r.busy_until_min, customerPhone: r.customer_phone, customerEmail: r.customer_email, notes: r.notes, source: r.source, createdAt: r.created_at, cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason, cancelledBy: r.cancelled_by, rescheduledFrom: r.rescheduled_from, past: left < 0 };
  };
  const apptByCode = (code) => {
    const r = typeof code === 'string' && code.length >= 16 ? db.prepare('SELECT * FROM appointments WHERE code = ?').get(code) : null;
    if (!r) throw new HttpError(404, 'not_found', 'Agendamento não encontrado. Confira o link recebido.');
    return r;
  };

  /** Escolhe o horário: confere tudo de novo dentro da transação (dois clientes no mesmo horário). */
  function reserve({ professionalId, serviceId, date, time, staff, exceptId = null }) {
    const d = {};
    if (!isDate(date)) d.date = 'Data inválida.';
    const start = parseHm(time);
    if (start === null) d.time = 'Horário inválido.';
    const service = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(serviceId));
    if (!service || !service.active) d.serviceId = 'Escolha o serviço.';
    if (Object.keys(d).length) fail(d);
    let candidates = professionalId ? [db.prepare('SELECT * FROM professionals WHERE id = ?').get(Number(professionalId))].filter(Boolean) : db.prepare('SELECT * FROM professionals WHERE active = 1').all();
    if (!candidates.length) fail({ professionalId: 'Escolha o profissional.' });
    // "qualquer profissional": quem tiver o horário e menos atendimentos no dia
    candidates = candidates
      .filter((p) => slotsFor(p, service, date, { staff, exceptId }).includes(start))
      .sort((a, b) => db.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE professional_id = ? AND date = ? AND ${ACTIVE}`).get(a.id, date).n - db.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE professional_id = ? AND date = ? AND ${ACTIVE}`).get(b.id, date).n || a.id - b.id);
    if (!candidates.length) throw new HttpError(409, 'slot_taken', 'Esse horário não está mais livre. Escolha outro.');
    return { pro: candidates[0], service, start };
  }

  const api = {
    db,
    today,
    minNoticeMin,
    maxDaysAhead,
    cancelUntilMin,
    businessName,
    utcOffsetMinutes,
    close: () => db.close(),

    // ───── cadastros
    professionals: ({ all = false } = {}) => db.prepare(`SELECT * FROM professionals${all ? '' : ' WHERE active = 1'} ORDER BY name`).all().map(toPro),
    services: ({ all = false } = {}) => db.prepare(`SELECT * FROM services${all ? '' : ' WHERE active = 1'} ORDER BY name`).all().map(toService),
    saveService(input, id = null) {
      const cur = id ? serviceRow(id) : null;
      const v = { name: cur?.name, durationMin: cur?.duration_min, bufferMin: cur?.buffer_min ?? 0, priceCents: cur?.price_cents ?? 0, active: cur ? Boolean(cur.active) : true, ...input };
      const d = {};
      const name = text(v.name, 80);
      if (name.length < 2) d.name = 'Informe o nome do serviço.';
      else if (db.prepare('SELECT 1 FROM services WHERE name = ? AND id IS NOT ?').get(name, cur?.id ?? null)) d.name = 'Já existe um serviço com esse nome.';
      if (!Number.isInteger(v.durationMin) || v.durationMin < STEP || v.durationMin > 600 || v.durationMin % 5) d.durationMin = `Duração de ${STEP} a 600 minutos, de 5 em 5.`;
      if (!Number.isInteger(v.bufferMin) || v.bufferMin < 0 || v.bufferMin > 120) d.bufferMin = 'Intervalo de 0 a 120 minutos.';
      if (!Number.isSafeInteger(v.priceCents) || v.priceCents < 0) d.priceCents = 'Preço inválido.';
      if (Object.keys(d).length) fail(d);
      if (cur) db.prepare('UPDATE services SET name=?, duration_min=?, buffer_min=?, price_cents=?, active=? WHERE id=?').run(name, v.durationMin, v.bufferMin, v.priceCents, v.active ? 1 : 0, cur.id);
      const sid = cur?.id ?? Number(db.prepare('INSERT INTO services (name, duration_min, buffer_min, price_cents) VALUES (?,?,?,?)').run(name, v.durationMin, v.bufferMin, v.priceCents).lastInsertRowid);
      return toService(serviceRow(sid));
    },
    /** Profissional com horários ("09:00-12:00, 13:00-18:00" por dia da semana) e serviços que faz. */
    saveProfessional(input, id = null) {
      const cur = id ? proRow(id) : null;
      const d = {};
      const name = text(input.name ?? cur?.name, 80);
      if (name.length < 2) d.name = 'Informe o nome.';
      else if (db.prepare('SELECT 1 FROM professionals WHERE name = ? AND id IS NOT ?').get(name, cur?.id ?? null)) d.name = 'Já existe um profissional com esse nome.';
      let hours = null;
      if (input.hours !== undefined) {
        if (!Array.isArray(input.hours) || input.hours.length !== 7) d.hours = 'Informe os horários dos 7 dias.';
        else {
          hours = input.hours.map(parseIntervals);
          hours.forEach((h, i) => {
            if (h === null) d[`hours.${i}`] = `${WEEKDAYS[i]}: use "09:00-12:00, 13:00-18:00" (sem sobrepor).`;
          });
        }
      }
      let serviceIds = null;
      if (input.serviceIds !== undefined) {
        serviceIds = Array.isArray(input.serviceIds) ? [...new Set(input.serviceIds.map(Number))] : null;
        if (!serviceIds || serviceIds.some((s) => !db.prepare('SELECT 1 FROM services WHERE id = ?').get(s))) d.serviceIds = 'Serviço inválido.';
      }
      if (Object.keys(d).length) fail(d);
      return transaction(db, () => {
        const pid = cur?.id ?? Number(db.prepare('INSERT INTO professionals (name) VALUES (?)').run(name).lastInsertRowid);
        if (cur) db.prepare('UPDATE professionals SET name = ?, active = ? WHERE id = ?').run(name, input.active === undefined ? cur.active : input.active ? 1 : 0, pid);
        if (hours) {
          db.prepare('DELETE FROM hours WHERE professional_id = ?').run(pid);
          hours.forEach((list, wd) => list.forEach(([a, b]) => db.prepare('INSERT INTO hours (professional_id, weekday, start_min, end_min) VALUES (?,?,?,?)').run(pid, wd, a, b)));
        }
        if (serviceIds) {
          db.prepare('DELETE FROM professional_services WHERE professional_id = ?').run(pid);
          for (const s of serviceIds) db.prepare('INSERT INTO professional_services (professional_id, service_id) VALUES (?,?)').run(pid, s);
        }
        return toPro(proRow(pid));
      });
    },

    // ───── bloqueios
    addBlock({ professionalId, start, end, reason }) {
      const d = {};
      const ok = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && isDate(s.slice(0, 10)) && (parseHm(s.slice(11)) !== null || s.slice(11) === '24:00');
      if (!ok(start)) d.start = 'Início inválido.';
      if (!ok(end)) d.end = 'Fim inválido.';
      else if (ok(start) && end <= start) d.end = 'O fim precisa ser depois do início.';
      const why = text(reason, 120);
      if (!why) d.reason = 'Diga o motivo (folga, curso, consulta…).';
      if (professionalId) proRow(professionalId);
      if (Object.keys(d).length) fail(d);
      const pid = professionalId ? Number(professionalId) : null;
      // avisa quais agendamentos ficaram dentro do bloqueio (não cancela sozinho)
      const conflicts = db.prepare(`SELECT * FROM appointments WHERE ${ACTIVE} AND status = 'agendado' AND date BETWEEN ? AND ?${pid ? ' AND professional_id = ?' : ''}`).all(start.slice(0, 10), end.slice(0, 10), ...(pid ? [pid] : [])).filter((a) => overlaps(`${a.date}T${hm(a.start_min)}`, `${a.date}T${hm(a.end_min)}`, start, end));
      const r = db.prepare('INSERT INTO blocks (professional_id, start, end, reason) VALUES (?,?,?,?)').run(pid, start, end, why);
      return { id: Number(r.lastInsertRowid), professionalId: pid, start, end, reason: why, conflicts: conflicts.map((a) => toAppt(a)) };
    },
    removeBlock(id) {
      if (!db.prepare('DELETE FROM blocks WHERE id = ?').run(Number(id)).changes) throw new HttpError(404, 'not_found', 'Bloqueio não encontrado.');
      return { removed: Number(id) };
    },

    // ───── horários livres
    /** Dias com horário livre num intervalo (para o calendário do cliente). */
    availability({ serviceId, professionalId, from, days = 14, staff = false }) {
      const service = serviceRow(serviceId);
      const pros = professionalId ? [proRow(professionalId)] : db.prepare('SELECT * FROM professionals WHERE active = 1').all();
      const start = from && isDate(from) && from >= today() ? from : today();
      const out = [];
      for (let i = 0; i < Math.min(62, days); i += 1) {
        const date = addDays(start, i);
        const set = new Set();
        for (const p of pros) for (const s of slotsFor(p, service, date, { staff })) set.add(s);
        out.push({ date, weekday: WEEKDAYS[weekday(date)], times: [...set].sort((a, b) => a - b).map(hm) });
      }
      return { service: toService(service), days: out };
    },

    // ───── agendamentos
    book(input, { staff = false } = {}) {
      const d = {};
      const name = text(input.customerName, 120);
      if (name.length < 2) d.customerName = 'Informe seu nome.';
      const phone = normalizePhone(input.customerPhone);
      if (!phone) d.customerPhone = 'Celular com DDD, ex.: (19) 99800-1234.';
      const email = text(input.customerEmail, 160).toLowerCase() || null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) d.customerEmail = 'E-mail inválido.';
      if (Object.keys(d).length) fail(d);
      return transaction(db, () => {
        const { pro, service, start } = reserve({ ...input, staff });
        const r = db.prepare('INSERT INTO appointments (code, professional_id, service_id, date, start_min, end_min, busy_until_min, price_cents, customer_name, customer_phone, customer_email, notes, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
          randomBytes(18).toString('base64url'), pro.id, service.id, input.date, start, start + service.duration_min, start + service.duration_min + service.buffer_min, service.price_cents, name, phone, email, typeof input.notes === 'string' ? input.notes.trim().slice(0, 500) || null : null, staff ? 'painel' : 'online', stamp(),
        );
        return db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(r.lastInsertRowid));
      });
    },
    appointment: (id) => {
      const r = db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(id));
      if (!r) throw new HttpError(404, 'not_found', 'Agendamento não encontrado.');
      return toAppt(r);
    },
    publicView: (code) => toAppt(apptByCode(code), { publicView: true }),
    /** Agenda do painel: um dia ou uma semana, com os bloqueios. */
    day(date, days = 1) {
      if (!isDate(date)) throw new HttpError(400, 'invalid_parameter', 'Data no formato AAAA-MM-DD.');
      const n = Math.min(7, Math.max(1, Number(days) || 1));
      const end = addDays(date, n - 1);
      const appts = db.prepare('SELECT * FROM appointments WHERE date BETWEEN ? AND ? ORDER BY date, start_min').all(date, end).map((r) => toAppt(r));
      const blocks = db.prepare('SELECT * FROM blocks WHERE start < ? AND end > ? ORDER BY start').all(`${addDays(end, 1)}T00:00`, `${date}T00:00`).map((b) => ({ id: b.id, professionalId: b.professional_id, start: b.start, end: b.end, reason: b.reason }));
      const pros = api.professionals();
      const dayList = Array.from({ length: n }, (_, i) => addDays(date, i)).map((d) => ({ date: d, weekday: WEEKDAYS[weekday(d)], hours: Object.fromEntries(pros.map((p) => [p.id, hoursOf(p.id)[weekday(d)].map(([a, b]) => [a, b])])) }));
      const active = appts.filter((a) => a.status !== 'cancelado');
      return {
        from: date,
        to: end,
        professionals: pros,
        days: dayList,
        appointments: appts,
        blocks,
        totals: { count: active.length, expectedCents: active.filter((a) => a.status !== 'faltou').reduce((s, a) => s + a.priceCents, 0), done: appts.filter((a) => a.status === 'atendido').length, noShow: appts.filter((a) => a.status === 'faltou').length, cancelled: appts.filter((a) => a.status === 'cancelado').length },
      };
    },
    /** Atendido ou faltou (só depois do horário de início); cancelar pelo painel pede motivo. */
    setStatus(id, { status, reason }) {
      const r = db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(id));
      if (!r) throw new HttpError(404, 'not_found', 'Agendamento não encontrado.');
      if (!(status in STATUS) || status === 'agendado') fail({ status: 'Situação inválida.' });
      if (r.status === 'cancelado') throw new HttpError(409, 'cancelled', 'Agendamento cancelado não muda mais.');
      if (['atendido', 'faltou'].includes(status) && minutesUntil(r.date, r.start_min) > 0) throw new HttpError(409, 'not_yet', 'Só dá para marcar atendido ou falta depois do horário marcado.');
      if (status === 'cancelado') {
        const why = text(reason, 200);
        if (!why) fail({ reason: 'Diga o motivo do cancelamento.' });
        db.prepare("UPDATE appointments SET status = 'cancelado', cancelled_at = ?, cancel_reason = ?, cancelled_by = 'empresa' WHERE id = ?").run(stamp(), why, r.id);
      } else db.prepare('UPDATE appointments SET status = ? WHERE id = ?').run(status, r.id);
      return api.appointment(r.id);
    },
    /** Cliente cancela pelo link, até `cancelUntilMin` minutos antes. */
    cancelByCustomer(code, { reason } = {}) {
      const r = apptByCode(code);
      if (r.status !== 'agendado') throw new HttpError(409, 'not_active', 'Este agendamento não está mais ativo.');
      if (minutesUntil(r.date, r.start_min) < cancelUntilMin) throw new HttpError(409, 'too_late', `Cancelamentos pelo link só até ${Math.round(cancelUntilMin / 60)} h antes. Fale com a gente pelo telefone.`);
      db.prepare("UPDATE appointments SET status = 'cancelado', cancelled_at = ?, cancel_reason = ?, cancelled_by = 'cliente' WHERE id = ?").run(stamp(), text(reason, 200) || null, r.id);
      return api.publicView(code);
    },
    /** Remarca (pelo link ou pelo painel): mesmo código, novo horário; o antigo fica registrado. */
    reschedule(codeOrId, { date, time, professionalId }, { staff = false } = {}) {
      const r = staff ? db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(codeOrId)) : apptByCode(codeOrId);
      if (!r) throw new HttpError(404, 'not_found', 'Agendamento não encontrado.');
      if (r.status !== 'agendado') throw new HttpError(409, 'not_active', 'Este agendamento não está mais ativo.');
      if (!staff && minutesUntil(r.date, r.start_min) < cancelUntilMin) throw new HttpError(409, 'too_late', `Remarcação pelo link só até ${Math.round(cancelUntilMin / 60)} h antes. Fale com a gente pelo telefone.`);
      return transaction(db, () => {
        const { pro, service, start } = reserve({ professionalId: professionalId === undefined ? r.professional_id : professionalId, serviceId: r.service_id, date, time, staff, exceptId: r.id });
        db.prepare('UPDATE appointments SET professional_id = ?, date = ?, start_min = ?, end_min = ?, busy_until_min = ?, rescheduled_from = ? WHERE id = ?').run(pro.id, date, start, start + service.duration_min, start + service.duration_min + service.buffer_min, `${r.date}T${hm(r.start_min)}`, r.id);
        return staff ? api.appointment(r.id) : api.publicView(r.code);
      });
    },
    /** Resumo de um período: atendimentos, faltas, cancelamentos e faturamento dos atendidos. */
    report({ from, to }) {
      if (!isDate(from) || !isDate(to) || from > to) fail({ period: 'Período inválido.' });
      const rows = db.prepare('SELECT * FROM appointments WHERE date BETWEEN ? AND ?').all(from, to);
      const by = (k) => rows.filter((r) => r.status === k);
      const decided = by('atendido').length + by('faltou').length;
      return {
        from,
        to,
        booked: rows.length,
        done: by('atendido').length,
        noShow: by('faltou').length,
        noShowPct: decided ? Math.round((by('faltou').length / decided) * 100) : null,
        cancelled: by('cancelado').length,
        cancelledByCustomer: by('cancelado').filter((r) => r.cancelled_by === 'cliente').length,
        online: rows.filter((r) => r.source === 'online').length,
        revenueCents: by('atendido').reduce((s, r) => s + r.price_cents, 0),
        byProfessional: api.professionals({ all: true }).map((p) => ({ name: p.name, done: by('atendido').filter((r) => r.professional_id === p.id).length, revenueCents: by('atendido').filter((r) => r.professional_id === p.id).reduce((s, r) => s + r.price_cents, 0) })),
      };
    },
    /** Linhas iCalendar de um agendamento (para o cliente) ou da agenda de um profissional. */
    icsEvents({ code, professionalId, from, days = 30 } = {}) {
      const rows = code ? [apptByCode(code)] : db.prepare("SELECT * FROM appointments WHERE professional_id = ? AND status = 'agendado' AND date BETWEEN ? AND ?").all(Number(professionalId), from ?? today(), addDays(from ?? today(), days));
      return rows.filter((r) => r.status === 'agendado').map((r) => {
        const toUtc = (min) => new Date(Date.parse(`${r.date}T${hm(min)}:00Z`) - utcOffsetMinutes * 60_000);
        const a = toAppt(r);
        return { uid: `${r.code}@agenda`, start: toUtc(r.start_min), end: toUtc(r.end_min), summary: code ? `${a.service} — ${businessName}` : `${a.service}: ${a.customerName}`, description: code ? `Com ${a.professional}. Para cancelar ou remarcar, use o link do agendamento.` : `Cliente: ${a.customerName} · ${a.customerPhone}${a.notes ? ` · ${a.notes}` : ''}` };
      });
    },
  };
  return api;
}
