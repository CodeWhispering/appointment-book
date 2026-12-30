/**
 * Inicia a agenda. Variáveis em .env (veja .env.example).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// node:sqlite ainda é marcado como experimental no Node 22: esconde só esse aviso.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));

const { loadEnvFile } = await import('./http.js');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await loadEnvFile(resolve(root, '.env'));
const { createAgenda } = await import('./agenda.js');
const { createAgendaServer } = await import('./app.js');

const env = process.env;
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
const int = (name, def, min, max) => {
  const v = Number(env[name] ?? def);
  if (!Number.isInteger(v) || v < min || v > max) fail(`${name} deve ser um número inteiro de ${min} a ${max}.`);
  return v;
};
const port = int('PORT', 3040, 1, 65535);
const host = env.HOST || '127.0.0.1';
const apiKey = (env.API_KEY ?? '').trim();
if (apiKey && apiKey.length < 16) fail('API_KEY precisa ter pelo menos 16 caracteres.');
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !apiKey) fail('HOST não é local: defina API_KEY (16+ caracteres) para proteger o painel.');
const offset = /^([+-])(\d{2}):(\d{2})$/.exec(env.FUSO || '-03:00');
if (!offset) fail('FUSO deve ter o formato -03:00.');
const utcOffsetMinutes = (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3]));

const agenda = createAgenda(resolve(root, env.DATABASE_FILE || 'data/agenda.db'), {
  utcOffsetMinutes,
  businessName: (env.NOME_NEGOCIO || 'Agenda').slice(0, 80),
  minNoticeMin: int('ANTECEDENCIA_MIN', 120, 0, 10_080),
  maxDaysAhead: int('DIAS_A_FRENTE', 45, 1, 365),
  cancelUntilMin: int('CANCELAR_ATE_MIN', 120, 0, 10_080),
});
const dist = resolve(root, 'dist');
const staticDir = env.SERVE_STATIC === 'false' ? null : existsSync(dist) ? dist : null;
const server = createAgendaServer({ agenda, apiKey, staticDir, corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean) });
server.listen(port, host, () => {
  console.log(`Agenda em http://${host}:${port} (painel) e http://${host}:${port}/agendar.html (clientes)${staticDir ? '' : ' — só a API; o painel roda com npm run dev'}`);
  process.send?.({ ready: true, port });
});
const stop = () => server.close(() => (agenda.close(), process.exit(0)));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
