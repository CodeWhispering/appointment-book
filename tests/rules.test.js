import { beforeEach, describe, expect, it } from 'vitest';
import { createAgenda, freeStarts, normalizePhone, parseIntervals } from '../server/agenda.js';
import { toIcs } from '../server/ics.js';

process.emitWarning = () => {};
// relógio: quinta-feira, 10/12/2026, horário de Brasília
let clock, a, corte, massagem, ana, bia;
const set = (local) => (clock.now = new Date(`${local}-03:00`));
const err = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('não falhou');
};
const W = ['', '09:00-12:00, 13:00-18:00', '09:00-12:00, 13:00-18:00', '09:00-12:00, 13:00-18:00', '09:00-12:00, 13:00-18:00', '09:00-12:00, 13:00-18:00', '09:00-13:00'];
const client = { customerName: 'Fernanda Costa', customerPhone: '19 99811-2201' };
const times = (svc, pro, date, staff) => a.availability({ serviceId: svc.id, professionalId: pro?.id, from: date, days: 1, staff }).days[0].times;
beforeEach(() => {
  clock = { now: null };
  set('2026-12-10T08:00');
  a = createAgenda(':memory:', { now: () => clock.now, minNoticeMin: 120, maxDaysAhead: 30, cancelUntilMin: 120 });
  corte = a.saveService({ name: 'Corte', durationMin: 60, priceCents: 9000 });
  massagem = a.saveService({ name: 'Massagem', durationMin: 60, bufferMin: 15, priceCents: 14000 });
  ana = a.saveProfessional({ name: 'Ana', hours: W, serviceIds: [corte.id, massagem.id] });
  bia = a.saveProfessional({ name: 'Bia', hours: W, serviceIds: [corte.id] });
});

describe('funções puras', () => {
  it('intervalos de trabalho', () => {
    expect(parseIntervals('13:00-18:00, 09:00-12:00')).toEqual([[540, 720], [780, 1080]]);
    expect(parseIntervals('')).toEqual([]);
    expect(parseIntervals('22:00-24:00')).toEqual([[1320, 1440]]);
    expect(parseIntervals('09:00-12:00, 11:00-13:00')).toBeNull();
    expect(parseIntervals('9h às 12h')).toBeNull();
    expect(parseIntervals('12:00-09:00')).toBeNull();
  });
  it('celular brasileiro', () => {
    expect(normalizePhone('+55 (19) 99811-2201')).toBe('(19) 99811-2201');
    expect(normalizePhone('1934001000')).toBe('(19) 3400-1000');
    expect([normalizePhone('99811-2201'), normalizePhone('(09) 99811-2201'), normalizePhone('abc')]).toEqual([null, null, null]);
  });
  it('começos livres respeitam ocupação, intervalo depois e antecedência', () => {
    const intervals = [[540, 720]];
    expect(freeStarts({ intervals, busy: [], duration: 60 })).toEqual([540, 555, 570, 585, 600, 615, 630, 645, 660]);
    expect(freeStarts({ intervals, busy: [[600, 660]], duration: 60 })).toEqual([540, 660]);
    expect(freeStarts({ intervals, busy: [[600, 660]], duration: 30, buffer: 15 })).toEqual([540, 555, 660, 675, 690]);
    expect(freeStarts({ intervals, busy: [], duration: 60, notBefore: 601 })).toEqual([615, 630, 645, 660]);
  });
});

describe('horários livres', () => {
  it('antecedência mínima hoje, folga no domingo e limite de dias', () => {
    expect(times(corte, ana, '2026-12-10')[0]).toBe('10:00'); // 08:00 + 2 h
    expect(times(corte, ana, '2026-12-10', true)[0]).toBe('09:00'); // painel não tem antecedência
    expect(times(corte, ana, '2026-12-13')).toEqual([]); // domingo
    expect(times(corte, ana, '2026-12-12').at(-1)).toBe('12:00'); // sábado até 13h
    expect(times(corte, ana, '2027-01-12')).toEqual([]); // além de 30 dias
    expect(a.availability({ serviceId: corte.id, from: '2026-12-09', days: 1 }).days[0].date).toBe('2026-12-10'); // passado vira hoje
  });
  it('agendamento ocupa o horário mais o intervalo do serviço; bloqueio tira horários', () => {
    a.book({ serviceId: massagem.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client });
    expect(times(corte, ana, '2026-12-11').slice(0, 3)).toEqual(['10:15', '10:30', '10:45']);
    a.addBlock({ professionalId: ana.id, start: '2026-12-11T13:00', end: '2026-12-11T15:00', reason: 'Consulta' });
    expect(times(corte, ana, '2026-12-11').filter((t) => t >= '13:00').slice(0, 2)).toEqual(['15:00', '15:15']);
    a.addBlock({ start: '2026-12-14T00:00', end: '2026-12-15T00:00', reason: 'Feriado municipal' });
    expect(times(corte, bia, '2026-12-14')).toEqual([]);
  });
  it('profissional só oferece os serviços que faz; "qualquer um" junta os horários', () => {
    expect(times(massagem, bia, '2026-12-11')).toEqual([]);
    a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client });
    expect(times(corte, ana, '2026-12-11')).not.toContain('09:00');
    expect(times(corte, null, '2026-12-11')).toContain('09:00'); // a Bia está livre
  });
});

describe('agendar', () => {
  it('valida dados e recusa horário ocupado (409)', () => {
    const e = err(() => a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', customerName: 'x', customerPhone: '123', customerEmail: 'x@' }));
    expect(Object.keys(e.details).sort()).toEqual(['customerEmail', 'customerName', 'customerPhone']);
    a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client });
    expect(err(() => a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:30', ...client })).code).toBe('slot_taken');
    expect(err(() => a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:10', ...client })).code).toBe('slot_taken'); // fora da grade de 15 min
    expect(err(() => a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-10', time: '08:30', ...client })).code).toBe('slot_taken'); // antecedência
  });
  it('"qualquer profissional" escolhe quem tem menos atendimentos no dia', () => {
    a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '13:00', ...client });
    const r = a.book({ serviceId: corte.id, date: '2026-12-11', time: '09:00', ...client });
    expect(r.professional_id).toBe(bia.id);
  });
  it('dados do agendamento: preço do momento, telefone formatado, código longo', () => {
    const r = a.book({ serviceId: massagem.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client });
    a.saveService({ priceCents: 20000 }, massagem.id);
    const v = a.publicView(r.code);
    expect(v).toMatchObject({ start: '09:00', end: '10:00', priceCents: 14000, professional: 'Ana', status: 'agendado', canChange: true });
    expect(v).not.toHaveProperty('customerPhone');
    expect(r.code.length).toBeGreaterThanOrEqual(24);
    expect(a.appointment(r.id).customerPhone).toBe('(19) 99811-2201');
  });
});

describe('cancelar, remarcar e situação', () => {
  it('cliente cancela até 2 h antes; depois só pelo painel, com motivo', () => {
    const r = a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-10', time: '11:00', ...client });
    set('2026-12-10T09:01');
    expect(a.publicView(r.code).canChange).toBe(false);
    expect(err(() => a.cancelByCustomer(r.code)).code).toBe('too_late');
    expect(err(() => a.setStatus(r.id, { status: 'cancelado' })).details.reason).toBeTruthy();
    expect(a.setStatus(r.id, { status: 'cancelado', reason: 'Profissional doente' })).toMatchObject({ status: 'cancelado', cancelledBy: 'empresa' });
    expect(times(corte, ana, '2026-12-10', true)).toContain('11:00'); // horário liberado (pelo painel)
  });
  it('remarcar mantém o código, libera o horário antigo e registra de onde veio', () => {
    const r = a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client });
    const v = a.reschedule(r.code, { date: '2026-12-11', time: '09:30' }); // sobrepõe o próprio horário antigo: pode
    expect(v).toMatchObject({ code: r.code, start: '09:30', rescheduled: true });
    expect(a.appointment(r.id).rescheduledFrom).toBe('2026-12-11T09:00');
    expect(times(corte, ana, '2026-12-11')).not.toContain('09:00'); // 09:00–10:00 cruza 09:30–10:30
    expect(times(corte, ana, '2026-12-11')).toContain('10:30');
  });
  it('atendido ou faltou só depois do horário; cancelado não muda mais', () => {
    const r = a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-10', time: '10:00', ...client });
    expect(err(() => a.setStatus(r.id, { status: 'atendido' })).code).toBe('not_yet');
    set('2026-12-10T10:05');
    expect(a.setStatus(r.id, { status: 'faltou' }).status).toBe('faltou');
    expect(a.setStatus(r.id, { status: 'atendido' }).status).toBe('atendido');
    a.setStatus(r.id, { status: 'cancelado', reason: 'teste' });
    expect(err(() => a.setStatus(r.id, { status: 'atendido' })).code).toBe('cancelled');
  });
  it('bloqueio avisa os agendamentos que já existiam no período', () => {
    const r = a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '14:00', ...client });
    const b = a.addBlock({ professionalId: ana.id, start: '2026-12-11T13:00', end: '2026-12-11T18:00', reason: 'Curso' });
    expect(b.conflicts.map((c) => c.id)).toEqual([r.id]);
    expect(err(() => a.addBlock({ start: '2026-12-11T13:00', end: '2026-12-11T12:00', reason: '' })).details).toMatchObject({ end: expect.any(String), reason: expect.any(String) });
  });
});

describe('cadastros, relatório e calendário', () => {
  it('serviço e profissional validados', () => {
    expect(Object.keys(err(() => a.saveService({ name: 'x', durationMin: 7, bufferMin: -1, priceCents: -1 })).details).sort()).toEqual(['bufferMin', 'durationMin', 'name', 'priceCents']);
    const e = err(() => a.saveProfessional({ name: 'Ana', hours: ['', 'xx', '', '', '', '', ''], serviceIds: [999] }));
    expect(Object.keys(e.details).sort()).toEqual(['hours.1', 'name', 'serviceIds']);
    expect(a.professionals()[0].hours[6]).toBe('09:00-13:00');
  });
  it('relatório do período', () => {
    const x = a.book({ serviceId: massagem.id, professionalId: ana.id, date: '2026-12-10', time: '10:00', ...client });
    const y = a.book({ serviceId: corte.id, professionalId: bia.id, date: '2026-12-10', time: '10:00', ...client });
    a.book({ serviceId: corte.id, professionalId: bia.id, date: '2026-12-11', time: '10:00', ...client }, { staff: true });
    set('2026-12-10T12:00');
    a.setStatus(x.id, { status: 'atendido' });
    a.setStatus(y.id, { status: 'faltou' });
    expect(a.report({ from: '2026-12-10', to: '2026-12-11' })).toMatchObject({ booked: 3, done: 1, noShow: 1, noShowPct: 50, online: 2, revenueCents: 14000 });
  });
  it('.ics com horário em UTC, texto escapado e linhas dobradas', () => {
    const r = a.book({ serviceId: corte.id, professionalId: ana.id, date: '2026-12-11', time: '09:00', ...client, notes: 'cabelo; curto, com franja' });
    const cli = a.icsEvents({ code: r.code });
    expect(cli[0].start.toISOString()).toBe('2026-12-11T12:00:00.000Z');
    const pro = toIcs(a.icsEvents({ professionalId: ana.id, from: '2026-12-10' }), { name: 'Estúdio', stamp: new Date('2026-12-10T11:00:00Z') });
    expect(pro).toContain('DTSTART:20261211T120000Z');
    expect(pro.replace(/\r\n /g, '')).toContain('cabelo\\; curto\\, com franja');
    expect(pro.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  });
});
