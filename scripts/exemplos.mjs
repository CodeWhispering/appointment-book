// Estúdio de exemplo (nome, profissionais e clientes inventados) com agendamentos da semana passada
// até a próxima. Sorteio com semente fixa: a mesma data gera sempre a mesma agenda.
import { addDays, todayAt } from '../server/shared/dates.js';
import { hm } from '../server/agenda.js';

const CLIENTS = [
  ['Fernanda Costa', '(19) 99811-2201'], ['Rogério Pires', '(19) 99822-3302'], ['Luciana Prado', '(19) 99833-4403'], ['Marcos Vieira', '(19) 99844-5504'],
  ['Patrícia Gomes', '(19) 99855-6605'], ['Diego Souza', '(19) 99866-7706'], ['Juliana Alves', '(19) 99877-8807'], ['Rafael Nunes', '(19) 99888-9908'],
  ['Sônia Prado', '(19) 99899-1009'], ['Tiago Martins', '(19) 99800-2110'], ['Mariana Rocha', '(19) 99801-3211'], ['Renato Alves', '(19) 99802-4312'],
];
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `base`: o "agora" da demonstração (os testes passam um instante fixo). */
export function seed(a, clock, base = Date.now()) {
  const r = rng(Number(todayAt(-180, base).replace(/-/g, '')));
  const svc = {};
  for (const [name, durationMin, bufferMin, priceCents] of [
    ['Corte feminino', 60, 0, 9000], ['Corte masculino', 30, 0, 5000], ['Escova', 45, 0, 6000],
    ['Manicure', 45, 0, 4000], ['Massagem relaxante', 60, 15, 14000], ['Limpeza de pele', 75, 15, 16000],
  ]) svc[name] = a.saveService({ name, durationMin, bufferMin, priceCents });
  const H = (wk, sat) => ['', wk, wk, wk, wk, wk, sat];
  const pros = [
    a.saveProfessional({ name: 'Ana Souza', hours: H('09:00-12:00, 13:00-19:00', '09:00-14:00'), serviceIds: [svc['Corte feminino'].id, svc['Corte masculino'].id, svc.Escova.id] }),
    a.saveProfessional({ name: 'Bruno Lima', hours: ['', '', '10:00-13:00, 14:00-20:00', '10:00-13:00, 14:00-20:00', '10:00-13:00, 14:00-20:00', '10:00-13:00, 14:00-20:00', '09:00-15:00'], serviceIds: [svc['Corte masculino'].id, svc.Escova.id] }),
    a.saveProfessional({ name: 'Carla Mendes', hours: H('08:00-12:00, 13:00-17:00', ''), serviceIds: [svc.Manicure.id, svc['Massagem relaxante'].id, svc['Limpeza de pele'].id] }),
  ];
  const today = todayAt(-180, base);
  const at = (date, h = 10) => (clock.now = new Date(`${date}T${String(h + 3).padStart(2, '0')}:00:00Z`));
  // curso da Carla daqui a 3 dias à tarde
  a.addBlock({ professionalId: pros[2].id, start: `${addDays(today, 3)}T13:00`, end: `${addDays(today, 3)}T17:00`, reason: 'Curso de atualização' });
  const made = [];
  for (let i = -7; i <= 7; i += 1) {
    const date = addDays(today, i);
    for (const p of pros) {
      const services = p.serviceIds.map((id) => Object.values(svc).find((s) => s.id === id));
      for (let k = 0; k < 9; k += 1) {
        if (r() < 0.35) continue;
        const s = services[Math.floor(r() * services.length)];
        at(addDays(date, -1));
        const free = a.availability({ serviceId: s.id, professionalId: p.id, from: date, days: 1, staff: true }).days[0].times;
        if (!free.length) continue;
        const time = free[Math.floor(r() * free.length)];
        const [name, phone] = CLIENTS[Math.floor(r() * CLIENTS.length)];
        const appt = a.book({ serviceId: s.id, professionalId: p.id, date, time, customerName: name, customerPhone: phone, notes: r() < 0.1 ? 'Primeira vez no estúdio.' : undefined }, { staff: r() < 0.4 });
        made.push(appt);
      }
    }
  }
  clock.now = new Date(base);
  // passado: atendido (a maioria), alguns faltaram; alguns cancelados pelo cliente
  for (const appt of made) {
    const startsAt = Date.parse(`${appt.date}T${hm(appt.start_min)}:00-03:00`);
    const x = r();
    if (startsAt < base) {
      if (x < 0.08) a.setStatus(appt.id, { status: 'faltou' });
      else if (x < 0.13) a.setStatus(appt.id, { status: 'cancelado', reason: 'Cliente avisou por telefone.' });
      else if (startsAt < base - 3 * 3_600_000) a.setStatus(appt.id, { status: 'atendido' });
    } else if (x < 0.06) {
      a.db.prepare("UPDATE appointments SET status = 'cancelado', cancelled_at = ?, cancelled_by = 'cliente' WHERE id = ?").run(new Date(base).toISOString(), appt.id);
    }
  }
  clock.now = null;
  return { professionals: pros, services: svc, count: made.length, sample: made.find((m) => Date.parse(`${m.date}T${hm(m.start_min)}:00-03:00`) > base + 2 * 86_400_000) };
}
