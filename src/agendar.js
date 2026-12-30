import '@fontsource/work-sans/400.css';
import '@fontsource/work-sans/500.css';
import '@fontsource/work-sans/700.css';
import '@fontsource/dm-serif-display/400.css';
import './style.css';
import { $, h, fill, toast } from './dom.js';
import { api, showErrors } from './api.js';
import { formatMoney } from '../server/shared/money.js';
import { addDays } from '../server/shared/dates.js';

let info = null;
const pick = { service: null, professional: null, date: null, time: null };
const code = () => decodeURIComponent(location.hash.slice(1));
const longDate = (d) => {
  const s = new Date(`${d}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return s[0].toUpperCase() + s.slice(1);
};
const P = (path, opts = {}) => api(`/publico${path}`, { ...opts, publicRoute: true });

function steps(n) {
  return h('ol', { class: 'steps', 'aria-label': 'Etapas' }, ['Serviço', 'Profissional', 'Dia e horário', 'Seus dados'].map((l, i) => h('li', { class: i < n ? 'is-done' : i === n ? 'is-now' : '', 'aria-current': i === n ? 'step' : null }, h('span', {}, String(i + 1)), l)));
}
const back = (fn) => h('button', { type: 'button', class: 'linkbtn back', onclick: fn }, '← voltar');
const chosen = () => h('p', { class: 'chosen' }, [pick.service ? `${pick.service.name} (${pick.service.durationMin} min · ${formatMoney(pick.service.priceCents)})` : null, pick.professional === null ? null : pick.professional === 0 ? 'qualquer profissional' : `com ${pick.professional.name}`, pick.date ? `${longDate(pick.date)}${pick.time ? ` às ${pick.time}` : ''}` : null].filter(Boolean).join(' · '));

// ───────────────────────────────────────── 1. serviço
function stepService() {
  Object.assign(pick, { service: null, professional: null, date: null, time: null });
  const offered = info.services.filter((s) => info.professionals.some((p) => p.serviceIds.includes(s.id)));
  fill($('#pmain'), steps(0), h('h1', {}, 'Qual serviço?'), h('ul', { class: 'opts' }, offered.map((s) => h('li', {}, h('button', { type: 'button', class: 'opt', onclick: () => ((pick.service = s), stepProfessional()) }, h('b', {}, s.name), h('span', {}, `${s.durationMin} min`), h('strong', {}, formatMoney(s.priceCents)))))));
}
// ───────────────────────────────────────── 2. profissional
function stepProfessional() {
  const list = info.professionals.filter((p) => p.serviceIds.includes(pick.service.id));
  if (list.length === 1) {
    pick.professional = list[0];
    return stepDate();
  }
  fill(
    $('#pmain'),
    steps(1),
    back(stepService),
    h('h1', {}, 'Com quem?'),
    chosen(),
    h('ul', { class: 'opts' }, h('li', {}, h('button', { type: 'button', class: 'opt opt--any', onclick: () => ((pick.professional = 0), stepDate()) }, h('b', {}, 'Sem preferência'), h('span', {}, 'mostra todos os horários'))), list.map((p) => h('li', {}, h('button', { type: 'button', class: 'opt', onclick: () => ((pick.professional = p), stepDate()) }, h('b', {}, p.name))))),
  );
}
// ───────────────────────────────────────── 3. dia e horário
async function slotsView({ load, onPick, title }) {
  const box = h('div', { class: 'slots' });
  let from = info.today;
  const draw = async () => {
    const r = await load(from);
    const firstFree = r.days.find((d) => d.times.length);
    if (!pick.date || !r.days.some((d) => d.date === pick.date)) pick.date = firstFree?.date ?? r.days[0].date;
    const day = r.days.find((d) => d.date === pick.date);
    fill(
      box,
      h('div', { class: 'days', role: 'listbox', 'aria-label': 'Dias' },
        h('button', { type: 'button', class: 'round', 'aria-label': 'Dias anteriores', disabled: from <= info.today, onclick: () => ((from = addDays(from, -7) < info.today ? info.today : addDays(from, -7)), (pick.date = null), draw()) }, '‹'),
        r.days.slice(0, 7).map((d) => h('button', { type: 'button', role: 'option', class: `dchip${d.date === pick.date ? ' is-on' : ''}`, 'aria-selected': String(d.date === pick.date), disabled: !d.times.length, onclick: () => ((pick.date = d.date), draw()) }, h('small', {}, d.weekday.slice(0, 3)), h('b', {}, d.date.slice(8)), h('small', {}, d.times.length ? `${d.times.length} hor.` : '—'))),
        h('button', { type: 'button', class: 'round', 'aria-label': 'Próximos dias', disabled: addDays(from, 7) > addDays(info.today, info.maxDaysAhead), onclick: () => ((from = addDays(from, 7)), (pick.date = null), draw()) }, '›'),
      ),
      h('h2', { class: 'slots__day' }, longDate(pick.date)),
      day.times.length ? h('div', { class: 'times' }, day.times.map((t) => h('button', { type: 'button', class: 'time', onclick: () => onPick(pick.date, t) }, t))) : h('p', { class: 'muted' }, 'Nenhum horário livre neste dia.'),
    );
  };
  await draw();
  return [title, box];
}
async function stepDate() {
  const view = await slotsView({
    load: (from) => P(`/horarios?servico=${pick.service.id}&de=${from}&dias=7${pick.professional ? `&profissional=${pick.professional.id}` : ''}`),
    onPick: (d, t) => ((pick.date = d), (pick.time = t), stepData()),
    title: h('h1', {}, 'Escolha o dia e o horário'),
  });
  fill($('#pmain'), steps(2), back(() => (info.professionals.filter((p) => p.serviceIds.includes(pick.service.id)).length > 1 ? stepProfessional() : stepService())), view[0], chosen(), view[1], h('p', { class: 'hint' }, `Agendamentos com pelo menos ${Math.round(info.minNoticeMin / 60)} h de antecedência e até ${info.maxDaysAhead} dias à frente.`));
}
// ───────────────────────────────────────── 4. dados
function stepData() {
  const f = h(
    'form',
    { class: 'pform', novalidate: true },
    h('label', { class: 'field' }, 'Seu nome', h('input', { name: 'customerName', autocomplete: 'name' })),
    h('label', { class: 'field' }, 'Celular com DDD', h('input', { name: 'customerPhone', type: 'tel', autocomplete: 'tel', placeholder: '(19) 99999-0000' })),
    h('label', { class: 'field' }, 'E-mail (opcional)', h('input', { name: 'customerEmail', type: 'email', autocomplete: 'email' })),
    h('label', { class: 'field' }, 'Observação (opcional)', h('input', { name: 'notes', maxlength: '500' })),
    h('label', { class: 'hp', 'aria-hidden': 'true' }, 'Não preencha', h('input', { name: 'website', tabindex: '-1', autocomplete: 'off' })),
    h('button', { class: 'btn btn--big' }, 'Confirmar agendamento'),
  );
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = f.elements;
    try {
      const a = await P('/agendamentos', { method: 'POST', body: { serviceId: pick.service.id, professionalId: pick.professional ? pick.professional.id : null, date: pick.date, time: pick.time, customerName: v.customerName.value, customerPhone: v.customerPhone.value, customerEmail: v.customerEmail.value, notes: v.notes.value, website: v.website.value } });
      if (!a.code) return;
      history.replaceState(null, '', `#${a.code}`);
      renderManage(a, true);
    } catch (err) {
      if (err.code === 'slot_taken') {
        toast(err.message);
        pick.time = null;
        return stepDate();
      }
      showErrors(f, err);
    }
  });
  fill($('#pmain'), steps(3), back(stepDate), h('h1', {}, 'Seus dados'), chosen(), f);
  f.elements.customerName.focus();
}

// ───────────────────────────────────────── agendamento (pelo link)
async function renderManage(a, justBooked = false) {
  const link = `${location.origin}${location.pathname}#${a.code}`;
  const actions = h('div', { class: 'acts' });
  if (a.status === 'agendado') {
    actions.append(h('a', { class: 'btn btn--ghost', href: `/api/publico/agendamentos/${encodeURIComponent(a.code)}/agenda.ics`, download: 'agendamento.ics' }, 'Adicionar ao calendário'));
    if (a.canChange) {
      actions.append(
        h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => renderReschedule(a) }, 'Remarcar'),
        h('button', { type: 'button', class: 'btn btn--danger', onclick: () => {
            fill(actions, h('p', {}, 'Cancelar este horário?'), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn--danger', onclick: async () => {
                  try {
                    renderManage(await P(`/agendamentos/${encodeURIComponent(a.code)}/cancelar`, { method: 'POST', body: {} }));
                    toast('Agendamento cancelado.');
                  } catch (err) {
                    toast(err.message);
                  }
                } }, 'Sim, cancelar'), h('button', { type: 'button', class: 'linkbtn', onclick: () => renderManage(a) }, 'não')));
          } }, 'Cancelar'),
      );
    } else actions.append(h('p', { class: 'hint' }, `Remarcação e cancelamento pelo link só até ${Math.round(a.cancelUntilMin / 60)} h antes. Para mudar agora, fale com a gente.`));
  }
  fill(
    $('#pmain'),
    h(
      'article',
      { class: `ticket ticket--${a.status}` },
      justBooked ? h('p', { class: 'ok' }, '✓ Horário agendado!') : h('span', { class: `pill pill--${a.status}` }, a.statusLabel),
      h('h1', {}, a.service),
      h('p', { class: 'ticket__when' }, h('b', {}, longDate(a.date)), h('span', {}, `${a.start} às ${a.end}`)),
      h('p', {}, `Com ${a.professional} · ${formatMoney(a.priceCents)}`),
      a.rescheduled && a.status === 'agendado' ? h('p', { class: 'small muted' }, 'Este horário foi remarcado.') : null,
      a.status === 'agendado' ? h('div', { class: 'keep' }, h('p', {}, 'Guarde este link: é por ele que você remarca ou cancela.'), h('div', { class: 'linkbox' }, h('input', { readonly: true, value: link, 'aria-label': 'Link do agendamento', onfocus: (e) => e.target.select() }), h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => navigator.clipboard?.writeText(link).then(() => toast('Link copiado.'), () => toast('Copie o link do campo.')) }, 'Copiar'))) : null,
      actions,
      a.status !== 'agendado' ? h('a', { href: location.pathname, class: 'btn', onclick: () => setTimeout(route) }, 'Agendar outro horário') : null,
    ),
  );
}
async function renderReschedule(a) {
  pick.date = null;
  const view = await slotsView({
    load: (from) => P(`/agendamentos/${encodeURIComponent(a.code)}/horarios?de=${from}`),
    onPick: async (d, t) => {
      try {
        const r = await P(`/agendamentos/${encodeURIComponent(a.code)}/remarcar`, { method: 'POST', body: { date: d, time: t } });
        toast(`Remarcado para ${longDate(r.date)} às ${r.start}.`);
        renderManage(r);
      } catch (err) {
        toast(err.message);
      }
    },
    title: h('h1', {}, 'Escolha o novo horário'),
  });
  fill($('#pmain'), back(() => renderManage(a)), view[0], h('p', { class: 'chosen' }, `${a.service} com ${a.professional} · antes: ${longDate(a.date)} às ${a.start}`), view[1]);
}

async function route() {
  try {
    info ??= await P('/info');
    $('#biz').textContent = info.businessName;
    document.title = `Agendar · ${info.businessName}`;
    if (location.hash.length > 1) {
      try {
        renderManage(await P(`/agendamentos/${encodeURIComponent(code())}`));
      } catch (err) {
        fill($('#pmain'), h('div', { class: 'ticket' }, h('h1', {}, 'Agendamento não encontrado'), h('p', {}, err.message), h('a', { href: location.pathname, class: 'btn', onclick: () => setTimeout(route) }, 'Agendar um horário')));
      }
    } else stepService();
    document.body.dataset.state = 'pronto';
  } catch (err) {
    document.body.dataset.state = 'erro';
    toast(`Servidor indisponível: ${err.message}`);
  }
}
window.addEventListener('hashchange', route);
route();
