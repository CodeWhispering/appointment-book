import '@fontsource/work-sans/400.css';
import '@fontsource/work-sans/500.css';
import '@fontsource/work-sans/700.css';
import '@fontsource/dm-serif-display/400.css';
import './style.css';
import { $, $$, h, fill, toast } from './dom.js';
import { api, ApiError, showErrors, setKey } from './api.js';
import { formatMoney, parseMoney } from '../server/shared/money.js';
import { addDays, formatDate } from '../server/shared/dates.js';

let config = null;
let tab = 'agenda';
let date = '';
let span = 1; // 1 = dia, 7 = semana
let selected = null; // id do agendamento aberto ou 'novo' / 'bloqueio'
const PPM = 1.4; // pixels por minuto na grade do dia
const COLORS = ['#0e7490', '#7c3aed', '#c2410c', '#15803d', '#be185d', '#4338ca'];
const colorOf = (proId) => COLORS[config.professionals.findIndex((p) => p.id === proId) % COLORS.length];
const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const weekdayLong = (d) => {
  const s = new Date(`${d}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return s[0].toUpperCase() + s.slice(1);
};
const field = (label, input, cls = '') => h('label', { class: `field ${cls}` }, label, input);
/** "Agora" no fuso da empresa (não no do navegador). */
const nowLocal = () => {
  const d = new Date(Date.now() + config.offsetMinutes * 60_000);
  return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
};

$('#keybar').addEventListener('submit', (e) => {
  e.preventDefault();
  setKey($('#key').value.trim());
  $('#keybar').hidden = true;
  start();
});
function renderTabs() {
  fill($('#tabs'), [['agenda', 'Agenda'], ['relatorio', 'Relatório'], ['config', 'Profissionais e serviços']].map(([id, l]) => h('button', { type: 'button', class: id === tab ? 'is-on' : '', 'aria-current': id === tab ? 'page' : null, onclick: () => ((tab = id), (selected = null), render()) }, l)));
}
async function render() {
  renderTabs();
  try {
    await { agenda: renderAgenda, relatorio: renderReport, config: renderConfig }[tab]();
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) toast(err.message);
  }
}

// ───────────────────────────────────────── agenda
async function renderAgenda() {
  const start = span === 7 ? addDays(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7)) : date;
  const d = await api(`/agenda?data=${start}&dias=${span}`);
  const nav = h(
    'div',
    { class: 'dnav' },
    h('div', { class: 'dnav__arrows' }, h('button', { type: 'button', class: 'round', 'aria-label': span === 7 ? 'Semana anterior' : 'Dia anterior', onclick: () => ((date = addDays(date, -span)), render()) }, '‹'), h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => ((date = config.today), render()) }, 'Hoje'), h('button', { type: 'button', class: 'round', 'aria-label': span === 7 ? 'Próxima semana' : 'Próximo dia', onclick: () => ((date = addDays(date, span)), render()) }, '›')),
    h('h1', { id: 'day-title' }, span === 7 ? `Semana de ${formatDate(d.from).slice(0, 5)} a ${formatDate(d.to)}` : weekdayLong(d.from)),
    h('input', { type: 'date', value: date, 'aria-label': 'Ir para a data', onchange: (e) => e.target.value && ((date = e.target.value), render()) }),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Visão' }, [[1, 'Dia'], [7, 'Semana']].map(([n, l]) => h('button', { type: 'button', class: span === n ? 'is-on' : '', 'aria-pressed': String(span === n), onclick: () => ((span = n), render()) }, l))),
    h('div', { class: 'dnav__actions' }, h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => openSide('bloqueio') }, 'Bloquear horário'), h('button', { type: 'button', class: 'btn', id: 'new', onclick: () => openSide('novo') }, '+ Agendar')),
  );
  const t = d.totals;
  const summary = h('p', { class: 'dsum' }, `${t.count} agendamento(s) · previsto ${formatMoney(t.expectedCents)}`, t.done ? ` · ${t.done} atendido(s)` : '', t.noShow ? ` · ${t.noShow} falta(s)` : '', t.cancelled ? ` · ${t.cancelled} cancelado(s)` : '');
  fill($('#main'), nav, summary, h('div', { class: `agrid${span === 7 ? ' agrid--week' : ''}${selected ? ' has-side' : ''}` }, span === 1 ? dayGrid(d) : weekGrid(d), h('aside', { class: 'side', id: 'side', 'aria-live': 'polite' })));
  if (selected) await renderSide(selected);
  else renderLegend();
}
function renderLegend() {
  fill($('#side'), h('div', { class: 'card' }, h('h2', {}, 'Profissionais'), h('ul', { class: 'legend' }, config.professionals.filter((p) => p.active).map((p) => h('li', {}, h('i', { style: `background:${colorOf(p.id)}` }), p.name, h('a', { href: '#', class: 'small', onclick: (e) => (e.preventDefault(), downloadIcs(p)) }, '.ics')))), h('p', { class: 'hint' }, 'Clique num horário para ver os detalhes. A faixa clara depois do atendimento é o intervalo do serviço (limpeza, preparação).')));
}
async function downloadIcs(p) {
  try {
    const res = await api(`/profissionais/${p.id}/agenda.ics`, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: `agenda-${p.name.split(' ')[0].toLowerCase()}.ics` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (err) {
    toast(err.message);
  }
}
function dayGrid(d) {
  const day = d.days[0];
  const pros = d.professionals;
  const all = pros.flatMap((p) => day.hours[p.id]);
  const from = Math.min(8 * 60, ...all.map(([a]) => a));
  const to = Math.max(19 * 60, ...all.map(([, b]) => b));
  const y = (m) => (m - from) * PPM;
  const height = y(to);
  const hours = [];
  for (let m = Math.ceil(from / 60) * 60; m <= to; m += 60) hours.push(m);
  const now = nowLocal();
  const cols = pros.map((p) => {
    const work = day.hours[p.id];
    const off = [];
    let cur = from;
    for (const [a, b] of work) {
      if (a > cur) off.push([cur, a]);
      cur = Math.max(cur, b);
    }
    if (cur < to) off.push([cur, to]);
    const blocks = d.blocks.filter((b) => b.professionalId === null || b.professionalId === p.id).map((b) => [b.start.slice(0, 10) < day.date ? from : toMin(b.start.slice(11)), b.end.slice(0, 10) > day.date ? to : toMin(b.end.slice(11)), b]);
    const appts = d.appointments.filter((a) => a.professionalId === p.id);
    return h(
      'div',
      { class: 'col', style: `height:${height}px; --c:${colorOf(p.id)}`, role: 'list', 'aria-label': `Agenda de ${p.name}` },
      off.map(([a, b]) => h('div', { class: 'off', style: `top:${y(a)}px;height:${y(b) - y(a)}px` })),
      blocks.map(([a, b, blk]) => h('div', { class: 'blk', style: `top:${y(a)}px;height:${y(b) - y(a)}px`, title: blk.reason }, h('span', {}, `Bloqueado: ${blk.reason}`), h('button', { type: 'button', class: 'linkbtn', onclick: async () => {
            await api(`/bloqueios/${blk.id}`, { method: 'DELETE' }).catch((e) => toast(e.message));
            toast('Bloqueio removido.');
            render();
          } }, 'remover'))),
      appts.map((a) =>
        h(
          'button',
          { type: 'button', role: 'listitem', class: `ap ap--${a.status}${a.endMin - a.startMin <= 35 ? ' ap--short' : ''}${selected === a.id ? ' is-sel' : ''}`, dataset: { id: String(a.id) }, style: `top:${y(a.startMin)}px;height:${Math.max(22, (a.endMin - a.startMin) * PPM)}px;--tail:${(a.busyUntilMin - a.endMin) * PPM}px`, onclick: () => openSide(a.id), 'aria-label': `${a.start} a ${a.end}, ${a.service}, ${a.customerName}, ${a.statusLabel}` },
          h('span', { class: 'ap__t' }, `${a.start}–${a.end}`, a.source === 'online' ? h('i', { class: 'ap__on', title: 'agendado on-line' }, '●') : null),
          h('b', {}, a.customerName),
          h('span', { class: 'ap__s' }, a.service),
          a.status !== 'agendado' ? h('span', { class: 'ap__st' }, a.statusLabel) : null,
        ),
      ),
      day.date === now.date && now.min >= from && now.min <= to ? h('div', { class: 'now', style: `top:${y(now.min)}px` }) : null,
    );
  });
  return h(
    'div',
    { class: 'day', style: `--cols:${pros.length}` },
    h('div', { class: 'day__head' }, h('span', {}), pros.map((p) => h('div', { class: 'day__pro', style: `--c:${colorOf(p.id)}` }, h('i', {}), p.name, h('small', {}, day.hours[p.id].length ? day.hours[p.id].map(([a, b]) => `${hm(a)}–${hm(b)}`).join(' · ') : 'folga')))),
    h('div', { class: 'day__body' }, h('div', { class: 'ruler', style: `height:${height}px` }, hours.map((m) => h('span', { style: `top:${y(m)}px` }, hm(m)))), cols),
  );
}
function weekGrid(d) {
  return h(
    'div',
    { class: 'week' },
    d.days.map((day) => {
      const list = d.appointments.filter((a) => a.date === day.date && a.status !== 'cancelado');
      return h(
        'section',
        { class: `wd${day.date === config.today ? ' is-today' : ''}` },
        h('button', { type: 'button', class: 'wd__head', onclick: () => ((date = day.date), (span = 1), render()) }, h('b', {}, day.weekday), h('span', {}, formatDate(day.date).slice(0, 5)), h('small', {}, `${list.length} horário(s)`)),
        h('ol', {}, list.map((a) => h('li', {}, h('button', { type: 'button', class: `wi ap--${a.status}`, style: `--c:${colorOf(a.professionalId)}`, onclick: () => openSide(a.id) }, h('span', { class: 'mono' }, a.start), h('span', {}, a.customerName, h('small', {}, `${a.service} · ${a.professional.split(' ')[0]}`)))))),
      );
    }),
  );
}

// ───── painel lateral
async function openSide(what) {
  selected = what;
  if (typeof what === 'number') {
    $$('.ap.is-sel').forEach((n) => n.classList.remove('is-sel'));
    $(`.ap[data-id="${what}"]`)?.classList.add('is-sel');
  }
  $('.agrid')?.classList.add('has-side');
  await renderSide(what);
  $('#side')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
}
const closeBtn = () => h('button', { type: 'button', class: 'icon', 'aria-label': 'Fechar', onclick: () => ((selected = null), $('.agrid').classList.remove('has-side'), $$('.ap.is-sel').forEach((n) => n.classList.remove('is-sel')), renderLegend()) }, '×');
async function renderSide(what) {
  if (what === 'novo') return fill($('#side'), bookForm());
  if (what === 'bloqueio') return fill($('#side'), blockForm());
  const a = await api(`/agendamentos/${what}`);
  const digits = a.customerPhone.replace(/\D/g, '');
  const msg = `Olá, ${a.customerName.split(' ')[0]}! Lembrete do seu horário de ${a.service} com ${a.professional} em ${formatDate(a.date)} às ${a.start}. Se não puder vir, avise por aqui. Obrigado!`;
  const actions = h('div', { class: 'acts' });
  if (a.status === 'agendado') {
    if (a.past) actions.append(h('button', { type: 'button', class: 'btn btn--ok', onclick: () => setStatus(a, 'atendido') }, 'Atendido'), h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => setStatus(a, 'faltou') }, 'Faltou'));
    actions.append(h('a', { class: 'btn btn--ghost', href: `https://wa.me/55${digits}?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, 'Lembrete no WhatsApp'), h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => fill(actions, rescheduleForm(a)) }, 'Remarcar'), h('button', { type: 'button', class: 'btn btn--danger', onclick: () => fill(actions, cancelForm(a)) }, 'Cancelar'));
  }
  fill(
    $('#side'),
    h(
      'article',
      { class: 'card detail', style: `--c:${colorOf(a.professionalId)}` },
      h('div', { class: 'detail__head' }, h('span', { class: `pill pill--${a.status}` }, a.statusLabel), closeBtn()),
      h('h2', {}, a.customerName),
      h('p', { class: 'detail__when' }, `${weekdayLong(a.date)} · ${a.start}–${a.end}`),
      h('dl', { class: 'dl' },
        h('dt', {}, 'Serviço'), h('dd', {}, `${a.service} · ${formatMoney(a.priceCents)}`),
        h('dt', {}, 'Profissional'), h('dd', {}, a.professional),
        h('dt', {}, 'Celular'), h('dd', {}, h('a', { href: `tel:+55${digits}` }, a.customerPhone)),
        a.customerEmail ? [h('dt', {}, 'E-mail'), h('dd', {}, a.customerEmail)] : null,
        a.notes ? [h('dt', {}, 'Observações'), h('dd', {}, a.notes)] : null,
        h('dt', {}, 'Origem'), h('dd', {}, a.source === 'online' ? 'agendado on-line pelo cliente' : 'agendado pelo painel'),
        a.rescheduledFrom ? [h('dt', {}, 'Remarcado'), h('dd', {}, `antes: ${formatDate(a.rescheduledFrom.slice(0, 10))} às ${a.rescheduledFrom.slice(11)}`)] : null,
        a.status === 'cancelado' ? [h('dt', {}, 'Cancelado'), h('dd', {}, `pelo ${a.cancelledBy === 'cliente' ? 'cliente' : 'estúdio'}${a.cancelReason ? `: ${a.cancelReason}` : ''}`)] : null,
      ),
      actions,
    ),
  );
}
async function setStatus(a, status, reason) {
  try {
    await api(`/agendamentos/${a.id}/situacao`, { method: 'POST', body: { status, reason } });
    toast(status === 'cancelado' ? 'Agendamento cancelado.' : `Marcado como ${status}.`);
    render();
  } catch (err) {
    toast(err.message);
  }
}
function cancelForm(a) {
  const f = h('form', { class: 'mini', novalidate: true }, field('Motivo do cancelamento', h('input', { name: 'reason', placeholder: 'ex.: profissional doente' })), h('div', { class: 'row' }, h('button', { class: 'btn btn--danger btn--sm' }, 'Confirmar cancelamento'), h('button', { type: 'button', class: 'linkbtn', onclick: () => renderSide(a.id) }, 'voltar')));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/agendamentos/${a.id}/situacao`, { method: 'POST', body: { status: 'cancelado', reason: f.elements.reason.value } });
      toast('Agendamento cancelado. Avise o cliente.');
      render();
    } catch (err) {
      showErrors(f, err);
    }
  });
  setTimeout(() => f.elements.reason.focus());
  return f;
}
/** Seletor de horários livres (data + profissional + serviço), usado em agendar e remarcar. */
function slotPicker(f, { serviceId, professionalId }) {
  const sel = f.elements.time;
  let seq = 0; // ignora respostas antigas que chegam depois da mais nova
  const load = async () => {
    const mine = ++seq;
    const sid = serviceId ?? f.elements.serviceId.value;
    const pid = professionalId ?? f.elements.professionalId.value;
    if (!sid || !f.elements.date.value) return fill(sel, h('option', { value: '' }, 'escolha serviço e data'));
    sel.dataset.loading = 'true';
    try {
      const r = await api(`/horarios?servico=${sid}&de=${f.elements.date.value}${pid ? `&profissional=${pid}` : ''}`);
      if (mine !== seq) return;
      const times = r.days[0].times;
      fill(sel, times.length ? times.map((t) => h('option', { value: t }, t)) : h('option', { value: '' }, 'nenhum horário livre'));
      delete sel.dataset.loading;
    } catch (err) {
      toast(err.message);
    }
  };
  ['date', 'serviceId', 'professionalId'].forEach((n) => f.elements[n]?.addEventListener('change', load));
  load();
}
function rescheduleForm(a) {
  const f = h('form', { class: 'mini', novalidate: true }, h('div', { class: 'grid2' }, field('Nova data', h('input', { name: 'date', type: 'date', value: a.date, min: config.today })), field('Horário', h('select', { name: 'time' }))), h('div', { class: 'row' }, h('button', { class: 'btn btn--sm' }, 'Remarcar'), h('button', { type: 'button', class: 'linkbtn', onclick: () => renderSide(a.id) }, 'voltar')));
  slotPicker(f, { serviceId: a.serviceId, professionalId: a.professionalId });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/agendamentos/${a.id}/remarcar`, { method: 'POST', body: { date: f.elements.date.value, time: f.elements.time.value } });
      toast(`Remarcado para ${formatDate(r.date)} às ${r.start}.`);
      date = r.date;
      render();
    } catch (err) {
      showErrors(f, err);
    }
  });
  return f;
}
function bookForm() {
  const f = h(
    'form',
    { class: 'card mini', novalidate: true },
    h('div', { class: 'detail__head' }, h('h2', {}, 'Novo agendamento'), closeBtn()),
    field('Serviço', h('select', { name: 'serviceId' }, h('option', { value: '' }, 'Escolha…'), config.services.filter((s) => s.active).map((s) => h('option', { value: String(s.id) }, `${s.name} · ${s.durationMin} min · ${formatMoney(s.priceCents)}`)))),
    field('Profissional', h('select', { name: 'professionalId' }, h('option', { value: '' }, 'Qualquer um disponível'), config.professionals.filter((p) => p.active).map((p) => h('option', { value: String(p.id) }, p.name)))),
    h('div', { class: 'grid2' }, field('Data', h('input', { name: 'date', type: 'date', value: date < config.today ? config.today : date, min: config.today })), field('Horário', h('select', { name: 'time' }))),
    field('Nome do cliente', h('input', { name: 'customerName', autocomplete: 'off' })),
    h('div', { class: 'grid2' }, field('Celular', h('input', { name: 'customerPhone', type: 'tel', placeholder: '(19) 99999-0000' })), field('E-mail (opcional)', h('input', { name: 'customerEmail', type: 'email' }))),
    field('Observações', h('input', { name: 'notes' })),
    h('p', { class: 'hint' }, 'Pelo painel não há antecedência mínima: dá para encaixar para daqui a pouco.'),
    h('button', { class: 'btn' }, 'Agendar'),
  );
  slotPicker(f, {});
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(['serviceId', 'professionalId', 'date', 'time', 'customerName', 'customerPhone', 'customerEmail', 'notes'].map((k) => [k, f.elements[k].value]));
    try {
      const a = await api('/agendamentos', { method: 'POST', body: { ...v, serviceId: Number(v.serviceId) || null, professionalId: Number(v.professionalId) || null } });
      toast(`Agendado: ${a.customerName}, ${formatDate(a.date)} às ${a.start} com ${a.professional}.`);
      date = a.date;
      span = 1;
      selected = a.id;
      render();
    } catch (err) {
      if (err.status === 409) f.elements.time.dispatchEvent(new Event('change'));
      showErrors(f, err);
    }
  });
  return f;
}
function blockForm() {
  const d0 = date < config.today ? config.today : date;
  const f = h(
    'form',
    { class: 'card mini', novalidate: true },
    h('div', { class: 'detail__head' }, h('h2', {}, 'Bloquear horário'), closeBtn()),
    field('Quem', h('select', { name: 'professionalId' }, h('option', { value: '' }, 'Todos (estúdio fechado)'), config.professionals.filter((p) => p.active).map((p) => h('option', { value: String(p.id) }, p.name)))),
    h('div', { class: 'grid2' }, field('De', h('input', { name: 'start', type: 'datetime-local', value: `${d0}T12:00` })), field('Até', h('input', { name: 'end', type: 'datetime-local', value: `${d0}T13:00` }))),
    field('Motivo', h('input', { name: 'reason', placeholder: 'folga, curso, consulta médica…' })),
    h('p', { class: 'hint' }, 'Os horários bloqueados somem da página de agendamento. Agendamentos que já existiam no período não são cancelados: o sistema avisa quais são.'),
    h('button', { class: 'btn' }, 'Bloquear'),
  );
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const b = await api('/bloqueios', { method: 'POST', body: { professionalId: Number(f.elements.professionalId.value) || null, start: f.elements.start.value, end: f.elements.end.value, reason: f.elements.reason.value } });
      toast(b.conflicts.length ? `Bloqueado. Atenção: ${b.conflicts.length} agendamento(s) no período: ${b.conflicts.map((c) => `${c.start} ${c.customerName}`).join(', ')}.` : 'Horário bloqueado.');
      date = b.start.slice(0, 10);
      selected = null;
      render();
    } catch (err) {
      showErrors(f, err);
    }
  });
  return f;
}

// ───────────────────────────────────────── relatório
let reportDays = 30;
async function renderReport() {
  const to = config.today;
  const from = addDays(to, -(reportDays - 1));
  const r = await api(`/relatorio?de=${from}&ate=${to}`);
  const tile = (l, v, s, cls = '') => h('div', { class: `tile ${cls}` }, h('span', { class: 'tile__l' }, l), h('strong', {}, v), s ? h('span', { class: 'tile__s' }, s) : null);
  const max = Math.max(1, ...r.byProfessional.map((p) => p.revenueCents));
  fill(
    $('#main'),
    h('div', { class: 'dnav' }, h('h1', {}, `Últimos ${reportDays} dias`), h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, [7, 30, 90].map((n) => h('button', { type: 'button', class: n === reportDays ? 'is-on' : '', 'aria-pressed': String(n === reportDays), onclick: () => ((reportDays = n), renderReport()) }, `${n} dias`)))),
    h('div', { class: 'tiles' },
      tile('Atendimentos', String(r.done), `${r.booked} agendado(s) no período`),
      tile('Faturamento', formatMoney(r.revenueCents), 'só dos atendidos'),
      tile('Faltas', r.noShowPct === null ? '—' : `${r.noShowPct}%`, `${r.noShow} falta(s) entre os horários que já passaram`, r.noShowPct >= 15 ? 'tile--bad' : ''),
      tile('Cancelamentos', String(r.cancelled), `${r.cancelledByCustomer} pelo próprio cliente · ${r.online} agendado(s) on-line`),
    ),
    h('section', { class: 'card' }, h('h2', {}, 'Por profissional'), h('ul', { class: 'hbars' }, r.byProfessional.map((p) => h('li', {}, h('span', {}, p.name), h('span', { class: 'hbars__t' }, h('i', { style: `width:${(p.revenueCents / max) * 100}%` })), h('b', {}, formatMoney(p.revenueCents)), h('small', {}, `${p.done} atend.`))))),
  );
}

// ───────────────────────────────────────── profissionais e serviços
async function renderConfig() {
  config = await api('/config');
  const services = config.services;
  const proCard = (p) => {
    const f = h(
      'form',
      { class: 'card pro', novalidate: true, style: `--c:${p ? colorOf(p.id) : '#94a3b8'}` },
      h('div', { class: 'grid2' }, field('Nome', h('input', { name: 'name', value: p?.name ?? '' })), p ? field('Situação', h('select', { name: 'active' }, h('option', { value: '1', selected: p.active }, 'Atendendo'), h('option', { value: '0', selected: !p.active }, 'Inativo'))) : h('span', {})),
      h('fieldset', { class: 'hours' }, h('legend', {}, 'Horário de trabalho'), config.weekdays.map((w, i) => field(w, h('input', { name: `hours.${i}`, value: p?.hours[i] ?? '', placeholder: 'folga' }), 'hrow'))),
      h('fieldset', { class: 'chips' }, h('legend', {}, 'Serviços que faz'), services.map((s) => h('label', {}, h('input', { type: 'checkbox', name: 'svc', value: String(s.id), checked: p?.serviceIds.includes(s.id) }), s.name))),
      h('button', { class: 'btn btn--sm' }, p ? 'Salvar' : 'Cadastrar profissional'),
    );
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { name: f.elements.name.value, hours: config.weekdays.map((_, i) => f.elements[`hours.${i}`].value), serviceIds: $$('input[name=svc]:checked', f).map((c) => Number(c.value)) };
      if (p) body.active = f.elements.active.value === '1';
      try {
        await api(p ? `/profissionais/${p.id}` : '/profissionais', { method: p ? 'PATCH' : 'POST', body });
        toast('Salvo.');
        renderConfig();
      } catch (err) {
        showErrors(f, err);
      }
    });
    return f;
  };
  const sForm = h('form', { class: 'sform', novalidate: true }, field('Serviço', h('input', { name: 'name' })), field('Duração (min)', h('input', { name: 'durationMin', type: 'number', min: '15', step: '5', value: '30' })), field('Intervalo depois (min)', h('input', { name: 'bufferMin', type: 'number', min: '0', step: '5', value: '0' })), field('Preço (R$)', h('input', { name: 'priceCents', inputmode: 'decimal' })), h('button', { class: 'btn btn--sm' }, 'Adicionar'));
  sForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = sForm.elements;
    try {
      await api('/servicos', { method: 'POST', body: { name: v.name.value, durationMin: Number(v.durationMin.value), bufferMin: Number(v.bufferMin.value), priceCents: parseMoney(v.priceCents.value || '0') ?? -1 } });
      toast('Serviço adicionado. Marque quem faz em cada profissional.');
      renderConfig();
    } catch (err) {
      showErrors(sForm, err);
    }
  });
  fill(
    $('#main'),
    h('h1', {}, 'Profissionais'),
    h('p', { class: 'hint' }, 'Horários no formato 09:00-12:00, 13:00-18:00 (deixe vazio nos dias de folga).'),
    h('div', { class: 'pros' }, config.professionals.map(proCard), proCard(null)),
    h('section', { class: 'card' },
      h('h2', {}, 'Serviços'),
      h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Serviço'), h('th', { class: 'num' }, 'Duração'), h('th', { class: 'num' }, 'Intervalo'), h('th', { class: 'num' }, 'Preço'), h('th', {}))), h('tbody', {}, services.map((s) => h('tr', { class: s.active ? '' : 'off' }, h('td', {}, s.name), h('td', { class: 'num' }, `${s.durationMin} min`), h('td', { class: 'num' }, s.bufferMin ? `${s.bufferMin} min` : '—'), h('td', { class: 'num' }, formatMoney(s.priceCents)), h('td', { class: 'num' }, h('button', { type: 'button', class: 'linkbtn', onclick: async () => {
                  await api(`/servicos/${s.id}`, { method: 'PATCH', body: { active: !s.active } }).catch((x) => toast(x.message));
                  renderConfig();
                } }, s.active ? 'desativar' : 'reativar')))))),
      sForm,
    ),
  );
}

// ───────────────────────────────────────── início
async function start() {
  try {
    config = await api('/config');
    date = config.today;
    $('#biz').textContent = config.businessName;
    document.title = `${config.businessName} · agenda`;
    await render();
    document.body.dataset.state = 'pronto';
  } catch (err) {
    document.body.dataset.state = 'erro';
    if (err.status !== 401) toast(`Servidor indisponível: ${err.message}`);
  }
}
start();
// mantém o "agora" e os dados atualizados se o painel ficar aberto
setInterval(() => tab === 'agenda' && !selected && document.visibilityState === 'visible' && render(), 60_000);
