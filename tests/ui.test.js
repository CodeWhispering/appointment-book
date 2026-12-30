// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const nodeFetch = globalThis.fetch;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const text = (el) => (typeof el === 'string' ? $(el) : el)?.textContent.replace(/\s+/g, ' ').trim();
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 15));
  }
};
const submit = (form) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
const change = (el, v) => {
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const button = (label, root = document) => $$('button', root).find((b) => text(b) === label);
let server, env;
beforeAll(async () => {
  // o painel usa o relógio do navegador só para a linha do "agora"; o resto vem do servidor (relógio fixo)
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T13:00:00Z') });
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'));
  env = Object.fromEntries(server.output.trim().split(' ').map((kv) => kv.split('=')));
  globalThis.fetch = (u, o) => nodeFetch(server.base + u, o);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
});
afterAll(async () => {
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 300));
  globalThis.fetch = nodeFetch;
  await server?.stop();
});

describe('painel', () => {
  beforeAll(async () => {
    document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    await import('../src/main.js');
    await until(() => document.body.dataset.state === 'pronto');
  });
  it('dia de hoje com uma coluna por profissional e a linha do agora', () => {
    expect(text('#day-title')).toBe('Quinta-feira, 10 de dezembro');
    expect($$('.day__pro').map((p) => p.childNodes[1].textContent)).toEqual(['Ana Souza', 'Bruno Lima', 'Carla Mendes']);
    expect($$('.ap').length).toBeGreaterThan(5);
    expect($('.now')).toBeTruthy();
    expect(text('.dsum')).toMatch(/^\d+ agendamento\(s\) · previsto R\$/);
  });
  it('agenda pelo painel com os horários livres do dia', async () => {
    button('+ Agendar').click();
    const f = await until(() => $('#side form'));
    submit(f);
    await until(() => f.elements.customerName.getAttribute('aria-invalid') === 'true');
    change(f.elements.serviceId, $$('option', f.elements.serviceId).find((o) => text(o).startsWith('Manicure')).value);
    change(f.elements.professionalId, $$('option', f.elements.professionalId).find((o) => text(o) === 'Carla Mendes').value);
    change(f.elements.date, '2026-12-14');
    await until(() => !f.elements.time.dataset.loading && f.elements.time.value);
    const first = f.elements.time.value;
    expect(first).toMatch(/^\d\d:\d\d$/);
    f.elements.customerName.value = 'Paula Ribeiro';
    f.elements.customerPhone.value = '(19) 99700-1122';
    submit(f);
    await until(() => text('#toast') === `Agendado: Paula Ribeiro, 14/12/2026 às ${first} com Carla Mendes.`);
    await until(() => text('#day-title') === 'Segunda-feira, 14 de dezembro' && $('.detail'));
    expect(text('.detail h2')).toBe('Paula Ribeiro');
    expect($('.detail a[href^="https://wa.me/5519997001122"]')).toBeTruthy();
  });
  it('cancela pelo painel com motivo', async () => {
    button('Cancelar', $('.detail')).click();
    const f = await until(() => $('.detail form'));
    submit(f);
    await until(() => f.elements.reason.getAttribute('aria-invalid') === 'true');
    f.elements.reason.value = 'Cliente pediu por telefone';
    submit(f);
    await until(() => text('#toast').startsWith('Agendamento cancelado'));
    await until(() => $$('.ap--cancelado').some((x) => text(x).includes('Paula Ribeiro')));
  });
  it('visão da semana', async () => {
    button('Semana').click();
    await until(() => $$('.wd').length === 7);
    expect(text('#day-title')).toBe('Semana de 14/12 a 20/12/2026');
    expect($$('.wd__head b').map(text)).toEqual(['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo']);
  });
});

describe('página do cliente', () => {
  beforeAll(async () => {
    document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../agendar.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    location.hash = '';
    await import('../src/agendar.js');
    await until(() => document.body.dataset.state === 'pronto');
  });
  it('escolhe serviço, profissional, dia e horário e agenda', async () => {
    expect(text('#biz')).toBe('Estúdio de Teste');
    button('Escova', $('.opts'))?.click() ?? $$('.opt').find((b) => text(b).startsWith('Escova')).click();
    await until(() => $$('.opt').some((b) => text(b).startsWith('Sem preferência')));
    $$('.opt').find((b) => text(b).startsWith('Sem preferência')).click();
    await until(() => $('.dchip'));
    const day = $$('.dchip').find((d) => !d.disabled && text(d).includes('14'));
    day.click();
    await until(() => text('.slots__day') === 'Segunda-feira, 14 de dezembro');
    $$('.time')[0].click();
    const f = await until(() => $('.pform'));
    submit(f);
    await until(() => f.elements.customerPhone.getAttribute('aria-invalid') === 'true');
    f.elements.customerName.value = 'Bruna Lopes';
    f.elements.customerPhone.value = '19 99123-4567';
    submit(f);
    await until(() => $('.ticket'));
    expect(text('.ok')).toBe('✓ Horário agendado!');
    expect(text('.ticket h1')).toBe('Escova');
    expect(location.hash.length).toBeGreaterThan(20);
    expect($('.linkbox input').value).toContain(location.hash);
  });
  it('agendamento existente: remarca e depois cancela', async () => {
    location.hash = env.CODE;
    await until(() => $('.ticket') && !$('.ok'));
    button('Remarcar').click();
    await until(() => $('.times'));
    const t = $$('.time').at(-1);
    const newTime = text(t);
    t.click();
    await until(() => text('#toast').startsWith('Remarcado para') && $('.ticket'));
    expect(text('.ticket__when')).toContain(newTime);
    button('Cancelar').click();
    button('Sim, cancelar').click();
    await until(() => text('.ticket .pill') === 'Cancelado');
  });
});
