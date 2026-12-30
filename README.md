![Agenda de compromissos](.github/banner.png)

# Agenda de compromissos

[![Testes](https://github.com/CodeWhispering/appointment-book/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/appointment-book/actions/workflows/testes.yml)

Agenda para quem atende com hora marcada: salão, estúdio, clínica, oficina. Cada profissional tem seu **horário de trabalho**, cada serviço tem **duração** e um **intervalo depois** (limpeza, preparação). O sistema calcula os **horários livres sem sobreposição**. O cliente **agenda sozinho** numa página pública e recebe um link para **remarcar ou cancelar**. A equipe vê o **dia** em colunas por profissional, ou a **semana**.

![Agenda do dia](screenshots/desktop.png)

## O que faz

- **Horários livres** calculados a cada consulta:
  - dentro do expediente de cada dia da semana, que pode ter intervalo de almoço: `09:00-12:00, 13:00-18:00`;
  - sem cruzar outros agendamentos nem o **intervalo depois** deles. O intervalo de uma massagem de 60 min + 15 min bloqueia 75 min;
  - sem cruzar **bloqueios** de um profissional ou do estúdio inteiro (folga, curso, feriado);
  - em passos de 15 minutos, com **antecedência mínima** (padrão 2 h) e **limite de dias à frente** (padrão 45) para o agendamento on-line;
  - o profissional só aparece nos serviços que faz. Com **"sem preferência"**, a página junta os horários de todos e escolhe quem tem menos atendimentos no dia.
- **Página do cliente** (`/agendar.html`):
  - serviço → profissional → dia e horário → nome e celular → confirmado;
  - o link do agendamento leva um código depois do `#`, que não vai para logs nem para o `Referer`;
  - pelo link: **remarcar** (mesmo código, horário antigo liberado), **cancelar** e **adicionar ao calendário** (`.ics` com lembrete 1 h antes);
  - remarcação e cancelamento pelo link valem até 2 h antes. Depois disso, só pelo estúdio.
  - Proteção contra reservas falsas: campo invisível para robôs e limite de agendamentos por IP. Erro de digitação não gasta a cota.
- **Concorrência**: o horário é conferido de novo na hora de gravar, dentro de uma transação. Se dois clientes escolherem o mesmo horário, o segundo recebe "esse horário não está mais livre" e volta para a escolha.
- **Painel**
  - **dia** em colunas por profissional, com os horários fora do expediente hachurados, os bloqueios, a faixa do intervalo depois de cada atendimento e a linha do "agora";
  - **semana** com os 7 dias;
  - agendar pelo painel, sem antecedência mínima (encaixe), com os horários livres do dia;
  - **atendido / faltou**, que só pode ser marcado depois do horário;
  - **cancelar** com motivo e **remarcar**;
  - **lembrete pelo WhatsApp**: um link que abre a conversa com a mensagem pronta;
  - **bloquear horário**: avisa quais agendamentos já existiam no período, sem cancelá-los sozinho;
  - agenda de cada profissional em `.ics`.
- **Relatório** de 7, 30 ou 90 dias: atendimentos, faturamento dos atendidos, **% de faltas**, cancelamentos (quantos pelo cliente), agendamentos on-line e faturamento por profissional.
- **Profissionais e serviços**: horários por dia da semana validados (sem sobrepor), serviços que cada um faz, duração, intervalo e preço. Um serviço inativo sai da página do cliente.

| Semana | Detalhe e ações | Agendamento do cliente | Cliente no celular |
|---|---|---|---|
| ![Semana](screenshots/semana.png) | ![Detalhe](screenshots/detalhe.png) | ![Cliente](screenshots/cliente.png) | ![Celular](screenshots/mobile.png) |

## Como rodar

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto com os dados de demonstração.

Requer **Node.js 22.13 ou mais novo**. O banco é o SQLite embutido no Node, e não há dependências de produção além das fontes.

```bash
npm install
npm run build && npm start      # painel: http://127.0.0.1:3040 · clientes: /agendar.html
# desenvolvimento: npm run dev  (API + Vite em http://localhost:5173)
```

Na primeira vez, cadastre os serviços e os profissionais na aba **Profissionais e serviços**.

| `.env` | Padrão | |
|---|---|---|
| `NOME_NEGOCIO` | `Agenda` | aparece para os clientes |
| `HOST` / `PORT` | `127.0.0.1` / `3040` | fora do localhost exige `API_KEY` |
| `API_KEY` | — | 16+ caracteres; protege o painel (a página do cliente continua pública) |
| `ANTECEDENCIA_MIN` / `DIAS_A_FRENTE` / `CANCELAR_ATE_MIN` | `120` / `45` / `120` | regras do agendamento on-line |
| `FUSO` | `-03:00` | os horários são guardados na hora local da empresa |
| `DATABASE_FILE` | `data/agenda.db` | |

### Demonstração

```bash
npm run build && npm run demo   # http://127.0.0.1:3040
```

Traz um estúdio inventado com 3 profissionais e 6 serviços. A agenda vai da semana passada até a próxima, com atendidos, faltas, cancelamentos e um bloqueio de curso. O terminal mostra o link de um agendamento para testar o lado do cliente.

## API

| Método | Rota | |
|---|---|---|
| GET | `/api/publico/info` · `/api/publico/horarios?servico=&profissional=&de=&dias=` | **públicas** |
| POST | `/api/publico/agendamentos` | **pública**: `{ serviceId, professionalId?, date, time, customerName, customerPhone, customerEmail?, notes? }` |
| GET | `/api/publico/agendamentos/:codigo` · `/horarios` · `/agenda.ics` | **públicas**, pelo código |
| POST | `/api/publico/agendamentos/:codigo/remarcar` · `/cancelar` | **públicas** |
| GET | `/api/agenda?data=&dias=1\|7` · `/api/horarios` · `/api/relatorio?de=&ate=` | painel |
| POST | `/api/agendamentos` · `/api/agendamentos/:id/situacao` · `/remarcar` | painel |
| POST/DELETE | `/api/bloqueios[/:id]` | painel |
| POST/PATCH | `/api/profissionais[/:id]` · `/api/servicos[/:id]` | painel |
| GET | `/api/profissionais/:id/agenda.ics` | painel |

## Testes

```bash
npm test
```

São 27 testes:

- intervalos de trabalho, celular brasileiro e cálculo de horários livres (ocupação, intervalo depois, antecedência);
- antecedência, folga, limite de dias, bloqueios, serviços por profissional e "sem preferência";
- horário ocupado, fora da grade e corrida entre dois clientes;
- preço do momento;
- prazo para o cliente cancelar e remarcar mantendo o código;
- atendido e falta só depois do horário;
- conflitos ao bloquear;
- validação de cadastros, relatório e `.ics` (UTC, texto escapado, linhas de até 75 octetos);
- a API: página pública sem dados internos, limite por IP;
- o painel e a página do cliente em jsdom contra o servidor real, com o relógio fixo: dia, encaixe, cancelamento, semana, o agendamento completo do cliente, remarcar e cancelar.

## Estrutura

```
server/agenda.js   regras: horários livres, agendamentos, bloqueios, situação, relatório
server/ics.js      calendário iCalendar     server/app.js   API (pública + painel)
src/main.js        painel (dia, semana, relatório, cadastros)
src/agendar.js     página do cliente        src/api.js      chamadas
scripts/exemplos.mjs  estúdio de exemplo    scripts/demo.mjs
```

## Limitações

- **Não envia SMS nem e-mail**: o lembrete é um link do WhatsApp que o estúdio abre, e o cliente guarda o link do agendamento.
- Um fuso por empresa. O horário de verão, se voltar, precisa de ajuste no `FUSO`.
- Não há login por profissional: o painel é protegido pela chave de acesso.

## Licença

MIT
