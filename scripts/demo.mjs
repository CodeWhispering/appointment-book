// Demonstração: banco em memória com um estúdio de exemplo. npm run build && npm run demo
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { createAgenda } = await import('../server/agenda.js');
const { createAgendaServer } = await import('../server/app.js');
const { seed } = await import('./exemplos.mjs');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--porta');
const port = Number(i >= 0 ? process.argv[i + 1] : 3040);
const clock = { now: null };
const agenda = createAgenda(':memory:', { now: () => clock.now ?? new Date(), businessName: 'Estúdio Bem-Estar (exemplo)' });
const s = seed(agenda, clock);
const dist = resolve(root, 'dist');
const server = createAgendaServer({ agenda, staticDir: existsSync(dist) ? dist : null, rateLimit: { limit: 3000, windowMs: 60_000 } });
server.listen(port, '127.0.0.1', () => {
  console.log(`Demonstração em http://127.0.0.1:${port} (painel) — dados de exemplo, apagados ao sair`);
  console.log(`Página do cliente: http://127.0.0.1:${port}/agendar.html · um agendamento: /agendar.html#${s.sample?.code}`);
  process.send?.({ ready: true, port, code: s.sample?.code });
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
