# AGENTS.md — Contexto Completo do Projeto FOCLIENT

> **Arquivo mestre de contexto para qualquer IA** (Antigravity, OpenAI Codex, Claude Code, Cursor, Copilot, etc.).
> Leia este documento integralmente antes de propor alterações, rodar comandos ou diagnosticar problemas no repositório.

---

## 1. Regras Obrigatórias para Qualquer IA (Leia Primeiro)

1. **Idioma:** Comunique-se e documente sempre em **Português do Brasil (PT-BR)**.
2. **Isolamento Local Obrigatório em WSL (Ubuntu):**
   - Em máquinas Windows, **toda execução e instalação local do projeto DEVE ser feita dentro do WSL (Ubuntu)** para manter o sistema operacional host isolado.
   - Isso inclui: `npm install`, `npx prisma generate`, `npm run prisma:push`, `npm run prisma:seed`, `npm run dev` (back-end e front-end), testes, scripts auxiliares e ferramentas CLI de desenvolvimento (como Node.js, Prisma CLI, OpenAI Codex CLI, etc.).
   - O WSL faz relay automático das portas `3000` (front-end) e `3333` (back-end) para `http://localhost:3000` e `http://localhost:3333` no navegador do Windows.
   - Evite instalar dependências globais ou iniciar servidores de desenvolvimento diretamente no PowerShell/CMD do Windows quando o ambiente WSL estiver disponível.
3. **Hábito de Manutenção Contínua deste Arquivo (`AGENTS.md`):**
   - Sempre que concluir alterações relevantes — como novas rotas/endpoints, mudanças no `backend/prisma/schema.prisma`, novos serviços, novas telas, novas variáveis de ambiente, eventos Socket.io ou mudanças de comportamento na IA/WhatsApp — **atualize este `AGENTS.md`** na seção correspondente e na seção **10. Estado Atual e Changelog Recente**.
   - Mantenha este arquivo **abaixo de 20 KB** (limite de carregamento integral sem truncamento em agentes como Antigravity é 24 KB), priorizando clareza, densidade técnica e fatos verificados no código.
4. **Isolamento Multiempresa & Segurança:**
   - **Nunca** execute consultas ou mutações de domínio sem filtrar por `tenantId` (extraído exclusivamente do JWT autenticado em `request.tenantId`).
   - Apenas `SUPER_ADMIN` pode alternar tenant via header `x-tenant-id`.
   - Nunca comite segredos, arquivos `.env` ou pastas de sessão WhatsApp (`.wa_sessions`).
   - Para qualquer mudança em `backend/prisma/schema.prisma`, lembre-se de rodar (no WSL) `npx prisma generate` e `npm run prisma:push` (ou migration) antes dos testes.

---

## 2. Visão Geral do Produto

O **FOCLIENT** é um **SaaS Multi-tenant de Atendimento Omnichannel, CRM e Automação Comercial com IA**, projetado para clínicas, óticas, imobiliárias, oficinas, salões e operações B2B/B2C.

### Pilares Funcionais
- **WhatsApp Real Multi-Device:** Adapter desacoplado (`IWhatsAppProvider`) com implementação padrão em `@whiskeysockets/baileys` (WebSocket nativo sem Chrome/Puppeteer, ~15 MB/sessão, QR Code em tempo real via Socket.io) e stub pronto para **Meta Cloud API** (`MetaCloudAPIProvider`).
- **Inbox Omnichannel em Tempo Real:** Chat unificado (Bot IA + Atendentes Humanos + Notas Internas), handoff automático ou manual, exclusão de conversas, avaliação de respostas da IA (`GOOD`/`BAD`) e envio de cobranças Pix dentro do chat.
- **Agentes de IA Humanizados + RAG + Multi-LLM:** Motor híbrido combinando memória conversacional estruturada (`conversations.ai_context`), regras determinísticas para agenda/catálogo/convênios, skills modulares por segmento, transcrição de áudio e roteamento Multi-LLM (**Google Gemini** + **OpenRouter** com fallback automático e telemetria de uso).
- **Agenda Inteligente Compartilhada:** Gestão de unidades, profissionais, serviços, bloqueios, horários de funcionamento, reservas pela IA ou painel, auditoria completa, lembretes automáticos/manuais via WhatsApp (em minutos/horas/dias) e **Fila de Encaixes (Waitlist)** com recuperação automática de vagas canceladas.
- **Módulo de Óticas (Fase 2):** Cadastro de fornecedores, esteira de pedidos ópticos (`OpticalOrder`) e central de aprovação humana antes do disparo de pedidos via WhatsApp ao fornecedor (`SupplierOrderApproval`).
- **CRM Kanban, Contatos (LGPD) & Cobrança Pix:** Funil de negócios (`Deal`), gestão de contatos com consentimento/opt-out/anonimização/exportação LGPD, geração e confirmação de Pix e faturamento SaaS por planos (`STARTER`, `GROWTH`, `SCALE`).

---

## 3. Stack Tecnológica & Portas

| Camada | Tecnologias | Porta Local (via WSL) |
| :--- | :--- | :--- |
| **Back-end** (`/backend`) | Node.js, TypeScript, Fastify 4, Prisma ORM 6, Neon PostgreSQL, Socket.io 4, `@whiskeysockets/baileys`, `@google/genai`, Zod, JWT, bcryptjs, Swagger (`/docs`) | `http://localhost:3333` (`GET /api/health`, `GET /docs`) |
| **Front-end** (`/frontend`) | React 19, TypeScript, Vite 8, Tailwind CSS v4, Socket.io Client 4, Recharts, Motion, Lucide React | `http://localhost:3000` |
| **Banco de Dados** | PostgreSQL gerenciado na nuvem (**Neon**, conexão pooled `DATABASE_URL` + direta `DIRECT_URL`) | Cloud (Neon) |

---

## 4. Setup e Execução Local (Sempre no WSL / Ubuntu)

> Abra o terminal **WSL (Ubuntu)** no diretório do projeto (ex.: `/mnt/c/Users/.../foclient` ou clone nativo no filesystem Linux do WSL para melhor performance de I/O).

### Instalação e Preparação
```bash
# 1. Instalar dependências (back e front)
cd backend && npm install
cd ../frontend && npm install

# 2. Configurar variáveis de ambiente (copiar de .env.example se ainda não existir)
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env

# 3. Gerar Prisma Client e sincronizar schema no Neon (quando houver mudanças no schema)
cd backend
npx prisma generate
npm run prisma:push
# Opcional — popular dados iniciais de demonstração:
# npm run prisma:seed
```

### Rodar em Desenvolvimento (WSL)
```bash
# Terminal 1 (WSL) — Back-end (http://localhost:3333 | Swagger: http://localhost:3333/docs)
cd backend && npm run dev

# Terminal 2 (WSL) — Front-end (http://localhost:3000)
cd frontend && npm run dev

# Ou na raiz do monorepo (ambos simultâneos via concurrently):
npm run dev
```

### Verificação, Build e Testes (WSL)
```bash
# Typecheck / lint em ambos
npm run lint
# Build de produção em ambos
npm run build
# Testes de lógica do front-end
cd frontend && npx tsx --test src/utils/foclientLogic.test.ts
```

### Variáveis de Ambiente Principais
- **`backend/.env`:** `PORT` (`3333`), `NODE_ENV`, `FRONTEND_URL` (`http://localhost:3000`), `DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `ENCRYPTION_KEY` (64 chars hex para AES-256-GCM), `WHATSAPP_DEFAULT_PROVIDER` (`BAILEYS` | `META_CLOUD_API`), `WHATSAPP_SESSIONS_DIR` (`.wa_sessions`), `GEMINI_API_KEY`, `GEMINI_MODEL`, `META_API_VERSION`, `META_WEBHOOK_VERIFY_TOKEN`.
- **`frontend/.env`:** `VITE_API_URL` (`http://localhost:3333/api`), `VITE_SOCKET_URL` (`http://localhost:3333`).

### Credenciais de Seed (Ambiente de Desenvolvimento)
| Perfil RBAC | E-mail | Senha | Empresa |
| :--- | :--- | :--- | :--- |
| `SUPER_ADMIN` | `superadmin@foclient.com.br` | `123456` | Acesso global a todos os tenants |
| `TENANT_ADMIN` | `admin@sorrisoprime.com.br` | `123456` | Clínica Sorriso Prime |
| `AGENT` | `atendente@sorrisoprime.com.br` | `123456` | Clínica Sorriso Prime |
| `TENANT_ADMIN` | `admin@imobiliariahorizonte.com.br` | `123456` | Imobiliária Horizonte |

---

## 5. Estrutura do Repositório

```text
foclient/
├── AGENTS.md                        # Este arquivo — contexto mestre + regras para qualquer IA
├── README.md                        # Resumo inicial de onboarding
├── package.json                     # Scripts do monorepo (dev, build, lint, db:setup)
├── .agents/
│   └── skills/
│       └── focli-humanized-attendant/SKILL.md  # Skill de humanização dos agentes FOCLIENT
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma            # 23 models PostgreSQL/Neon multi-tenant
│   │   ├── seed.ts                  # Seed inicial de tenants, usuários e dados demo
│   │   └── enrich-sorriso-prime.ts  # Enriquecimento de catálogo/convênios da Sorriso Prime
│   └── src/
│       ├── server.ts                # Bootstrap Fastify, Swagger, Socket.io, cron lembretes, auto-restore WA
│       ├── config/env.ts            # Validação de env vars
│       ├── lib/                     # prisma.ts, jwt.ts, crypto.ts (AES-256-GCM), socket.ts, audit.ts
│       ├── middlewares/auth.ts      # JWT + isolamento tenantId + requireRoles(...)
│       ├── providers/whatsapp/      # IWhatsAppProvider, BaileysProvider, MetaCloudAPIProvider, WhatsAppManager
│       ├── routes/                  # 10 módulos REST (auth, dashboard, conversations, whatsapp, deals, contacts, ai-agents, billing, schedule, optical)
│       ├── services/
│       │   ├── ai.service.ts                     # Motor principal de atendimento IA + RAG + catálogo + handoff
│       │   ├── conversation-context.service.ts   # Memória estruturada em conversations.ai_context
│       │   ├── llm-provider.service.ts           # Multi-LLM (Gemini + OpenRouter), catálogo dinâmico, fallback e logs
│       │   ├── audio-transcription.service.ts    # Transcrição de áudios recebidos no WhatsApp
│       │   ├── skill-loader.service.ts           # Carregador das skills markdown por tenant/segmento
│       │   ├── schedule.service.ts               # Regras da agenda, slots disponíveis, bloqueios e CRUD
│       │   ├── schedule-ai-tools.service.ts      # Ferramentas determinísticas da IA para agendar/reagendar/cancelar/listar
│       │   ├── schedule-notifications.service.ts # Confirmações e lembretes WhatsApp (cron 60s + disparo manual)
│       │   ├── waitlist.service.ts               # Fila de encaixes e ofertas automáticas em cancelamentos
│       │   ├── optical.service.ts                # Fornecedores, pedidos ópticos e aprovações WhatsApp
│       │   ├── pix.service.ts                    # Geração e conciliação de cobranças Pix
│       │   └── serializer.service.ts             # Serialização consistente para o front-end
│       └── skills/                  # FOCLI_SKILL.md, AGENDAMENTO.md, CLINICA.md, OPTICA.md
└── frontend/
    └── src/
        ├── App.tsx                  # Roteador por activeScreen + AuthenticatedAppGate
        ├── context/FoclientContext.tsx  # Estado global, auth, troca de tenant e listeners Socket.io
        ├── services/                # api.ts (cliente REST), socket.ts (Socket.io client)
        ├── types/foclient.ts        # Contratos TypeScript compartilhados com a API
        ├── utils/                   # foclientLogic.ts + foclientLogic.test.ts
        └── components/
            ├── AppShell.tsx, GlobalSearchModal.tsx, ChatModelSelector.tsx
            └── screens/             # Login, Dashboard, Inbox, Schedule (+ WaitlistPanel), Optics, Kanban, Contacts, AIAgentStudio (+ AIPhase2Panels), Channels, Billing, SuperAdmin
```

---

## 6. Modelo de Dados (Prisma / Neon PostgreSQL)

Todos os modelos de negócio possuem `tenantId` indexado com `onDelete: Cascade`:

- **Core & Acesso:** `Tenant`, `User` (`Role`: `SUPER_ADMIN | TENANT_ADMIN | MANAGER | AGENT`), `AuditLog`.
- **WhatsApp & Inbox:** `WhatsAppInstance` (`BAILEYS | OPENWA | META_CLOUD_API`), `Contact` (com `phoneNormalized`, `stage`, `lgpdConsent`, `lgpdStatus`), `Conversation` (`BOT | OPEN | PENDING | CLOSED`, `aiSummary`, `aiContext` JSON), `Message` (`CONTACT | AGENT | AI | INTERNAL_NOTE`, `aiRating`, `aiFeedbackNote`).
- **CRM & Financeiro:** `Deal` (`novo_lead | qualificado_ia | proposta_enviada | aguardando_pagamento | ganho`), `PixCharge` (`PENDING | PAID | EXPIRED`), `BillingInvoice`.
- **IA, RAG & Telemetria:** `AIAgent` (prompt, tom, `knowledgeDocuments` JSON, `businessProfile` JSON, `llmProvider`, `llmModel`, fallback, chaves criptografadas, `skillVersion`), `AIUnansweredQuestion` (fila de enriquecimento `PENDING | APPROVED | IGNORED`), `HealthInsurance` (convênios aceitos/cobertura/restrições), `LLMUsageLog`.
- **Agenda Inteligente:** `ScheduleConfig` (`businessHours`, `reminderHoursBefore`, `reminderMinutesBefore`, flags de permissão IA e WhatsApp), `Unit`, `Professional`, `ScheduleService`, `ScheduleBlock`, `Appointment` (`SCHEDULED | CONFIRMED | IN_PROGRESS | COMPLETED | CANCELLED | NO_SHOW`, soft delete via `deletedAt`), `AppointmentAudit`, `AppointmentNotification` (`CONFIRMATION | REMINDER | RESCHEDULE | CANCELLATION | UPDATE`, `reminderOffsetHours`, `reminderOffsetMinutes`, `dedupeKey`).
- **Fila de Encaixes & Óticas (Fase 2):** `WaitlistEntry`, `WaitlistOffer`, `Supplier`, `OpticalOrder` (com `stageHistory`), `SupplierOrderApproval` (`PENDING | APPROVED_SENT | FAILED_SEND | REJECTED`).

---

## 7. API REST & Eventos em Tempo Real (Socket.io)

Documentação interativa completa em `http://localhost:3333/docs` (Swagger/OpenAPI).

### Principais Grupos de Endpoints (`/api/...`)
- **System:** `GET /api/health`
- **Auth & Tenants (`auth.routes.ts`):** `POST /api/auth/login`, `/register`, `/refresh`, `GET /api/auth/me`, `GET /api/tenants`, `POST /api/tenants/switch`
- **Dashboard (`dashboard.routes.ts`):** `GET /api/dashboard/metrics`
- **Conversas (`conversations.routes.ts`):** `GET /api/conversations`, `POST /open`, `GET|POST /:id/messages`, `POST /:id/handoff`, `PATCH /:id/messages/:messageId/feedback`, `DELETE /:id`
- **WhatsApp (`whatsapp.routes.ts`):** `GET /api/whatsapp/status`, `POST /connect`, `/disconnect`, `/send`, `PATCH /provider`
- **CRM & Contatos (`deals.routes.ts`, `contacts.routes.ts`):** CRUD de `/api/deals` + `PATCH /:id/stage`; CRUD de `/api/contacts` + `/import`, `/:id/anonymize`, `/export`
- **Agentes de IA & LLM (`ai-agents.routes.ts`):** `GET|PUT /api/ai-agents`, `/knowledge`, `/simulate`, `/enrichment` (`approve`/`ignore`), CRUD `/insurances`, `GET /llm/models`, `PUT /llm/config`, `GET /llm/usage`, `GET|PUT /skills`
- **Agenda & Fila de Encaixes (`schedule.routes.ts`):** `/bootstrap`, `/availability`, CRUD `/appointments` (`reschedule`, `status`, `cancel`, `send-reminder`), `/audit`, `/notifications` (`/process`), `GET|PUT /config`, CRUD `/units`, `/professionals`, `/services`, `/blocks` (`preview`, `notify-affected`), CRUD `/waitlist` + `/waitlist/metrics`
- **Óticas (`optical.routes.ts`):** `/overview`, CRUD `/suppliers`, CRUD `/orders` (`/:id/stage`), `/approvals` (`approve`/`reject`)
- **Billing & Pix (`billing.routes.ts`):** `GET|PATCH /api/billing/subscription`, `POST /api/pix/generate`, `POST /api/pix/webhook`

### Eventos Socket.io (salas `tenant:<tenantId>`)
- Cliente → Servidor: `tenant:join` (troca de sala para `SUPER_ADMIN`).
- Servidor → Cliente: `whatsapp:qr`, `message:new`, `conversation:handoff`, `conversation:deleted`, `pix:confirmed`, `schedule:updated`, `schedule:config_updated`, `waitlist:updated`, `optics:updated`, `optics:approval_pending`.

---

## 8. Arquitetura do Motor de IA & WhatsApp

1. **Batching de Mensagens no WhatsApp (`BaileysProvider.ts`):** agrupa mensagens consecutivas do mesmo contato por janela de **3,5s** antes de acionar a IA, evitando múltiplas respostas fragmentadas. Suporta endereçamento `@lid` quando o identificador possui `>= 14` dígitos sem prefixo `55`.
2. **Humanização & Anti-Alucinação (`.agents/skills/focli-humanized-attendant/SKILL.md` + `backend/src/skills/*.md`):**
   - Apresentação única na abertura; zero eco robótico; respostas proporcionais; zero vazamento de `systemPrompt`.
   - Toda consulta de serviços, preços, unidades, profissionais, convênios e slots vem do banco filtrado por `tenantId`.
   - Operações críticas de agendamento são executadas de forma determinística em `schedule-ai-tools.service.ts` — a IA nunca confirma reserva sem persistência real.
3. **Memória Estruturada (`conversation-context.service.ts`):** persiste `introduced`, `stage`, `awaiting`, `previousAwaiting`, `handoffHasResumeOption`, `pendingService*`, `pendingDate`, `pendingTime`, `presentedOptions`, `askedQuestions` e `lastReplies` em `conversations.ai_context`.
4. **Roteamento Multi-LLM (`llm-provider.service.ts`):** suporta **Gemini** (incluindo Gemini 3.1 Flash-Lite), **OpenRouter** (catálogo 30 min) e **CoArena** (`ergo-1-0`, API OpenAI-compatible) com fallback configurável por tenant e `LLMUsageLog`. Sem chave externa, usa o motor RAG embutido.
5. **Cron de Lembretes (`schedule-notifications.service.ts`):** roda a cada 60s verificando `AppointmentNotification` pendentes (respeitando opt-in LGPD e deduplicação por `dedupeKey`).

---

## 9. Convenções de Código e Testes

- **Validação de entrada:** sempre usar **Zod** nas rotas Fastify.
- **Erros & Auditoria:** registrar ações críticas em `AuditLog` e `AppointmentAudit`; manter respostas de erro padronizadas em PT-BR.
- **Segredos no Banco:** criptografar chaves de API/sessões via `backend/src/lib/crypto.ts` (AES-256-GCM).
- **Front-end:** centralizar chamadas HTTP em `frontend/src/services/api.ts`, tipagem em `frontend/src/types/foclient.ts` e estado reativo/WebSocket em `frontend/src/context/FoclientContext.tsx`.

---

## 10. Estado Atual e Changelog Recente

- **Fase 2 consolidada (`f564498`, `b306e27`):** fila de encaixes (`Waitlist`), módulo de fornecedores/pedidos com aprovação humana WhatsApp, Multi-LLM (Gemini + OpenRouter + seletor no chat), skills modulares, transcrição de áudio, exclusão de conversas, lembrete manual, batching de 3,5s no WhatsApp e Gemini 3.1 Flash-Lite.
- **Agenda & IA (2026-12-04 / 2026-12-05):**
  - Matching de convênios e serviços por score, desambiguação de opção numérica vs. dia do mês (`resolvePresentedSlotOption`), checagem real de disponibilidade por data, listagem/cancelamento natural de agendamentos e lembretes em minutos (`reminderMinutesBefore`).
  - Correção de JID `@lid` no `BaileysProvider.ts` (14+ dígitos fora do DDI `55`) e confirmação visual de presença na Agenda (`ScheduleScreen.tsx` + `handleReminderConfirmationReply`).
  - Auditoria da conversa real de agendamento (`ai.service.ts` + `schedule-ai-tools.service.ts`): pergunta obrigatória de serviço antes de oferecer horários, redirecionamento transparente para *Consulta / Avaliação Clínica Geral* (triagem) em pedidos vagos/dor, bloqueio de match acidental por palavras genéricas na descrição (`"clínica"`), validação de profissional inexistente ou incompatível, reagendamento em frases combinadas (*"desmarcar... marcar..."*), tratamento determinístico de áudio sem transcrição antes do LLM, lista de profissionais no prompt do LLM e handoff real (`triggeredHandoff: true`) para `"falar com o mano"` ou transferência prometida pelo LLM.
  - **Central de Ações da IA na Agenda (`ScheduleScreen.tsx` + `ScheduleConfig`):** aba `Ações da IA` com toggles proativos (`aiProactive*`) e disparos WhatsApp (`FEEDBACK`, `NO_SHOW_RECOVERY`).
- **Multi-LLM CoArena, Triagem & Menu Fornecedores (2026-12-07):**
  - Provedor **CoArena** (`COARENA` / `ergo-1-0`, `COARENA_API_KEY`, `COARENA_BASE_URL`, `encryptedCoArenaKey` AES-256) adicionado sem remover Gemini/OpenRouter (`llm-provider.service.ts`, `ai-agents.routes.ts`, `ChatModelSelector.tsx`, `AIPhase2Panels.tsx`) com `max_tokens: 2048` para modelos de raciocínio.
  - `isScheduleIntentMessage` (`schedule-ai-tools.service.ts`) ampliado para capturar pedidos de triagem/dor/consulta inicial; menu lateral e tela padronizados para **Fornecedores** com ícone `Truck` (`AppShell.tsx`, `OpticsScreen.tsx`).
- **Agenda & Fila de Encaixes (2026-12-11):**
  - Preservação e validação do profissional escolhido (`pendingProfessionalId` + word boundaries em `schedule-ai-tools.service.ts` e `ai.service.ts`, sem troca silenciosa entre médicos e com opção numerada de troca explícita); estado dedicado `confirm_waitlist` em `conversation-context.service.ts` com opções numeradas (`1` fila de encaixe / `2` outros horários ou outra data) para que responder `1` ou `Sim` cadastre direto na fila; e helper `registerWaitlistFromContext()` em `ai.service.ts` preservando o serviço e profissional reais sem cair no fallback `services[0]`.
- **Lembretes 24h/2h & Encaixe Inteligente (2026-12-15):**
  - Lembretes diferenciados em `schedule-notifications.service.ts` + `waitlist.service.ts`: disparo **24h antes** (`> 6h`) mantém 3 opções (`1` confirmar, `2` cancelar, `3` reagendar); disparo **2h antes** (`<= 6h`) envia aviso informativo com 2 opções (`1` cancelar, `2` reagendar) e mapeamento seguro no `handleReminderConfirmationReply`.
  - Fila de encaixes inteligente (`WaitlistEntry.notifyUntilTime`, `waitlist.service.ts`, `ai.service.ts`, `conversation-context.service.ts`, `WaitlistPanel.tsx`): pergunta guiada (`select_waitlist_notify_limit`) para horário limite de aviso do cliente, filtragem em 2 camadas (ordem de chegada + pula quem já passou do limite), bloqueio noturno (22h–07h), validade da oferta de **1 hora** e cron `processExpiredWaitlistOffers()` (60s) repassando automaticamente vagas expiradas ao próximo elegível.
- **Auditoria Agendamento, Troca de Unidade & Confirmação de Lembrete (2026-12-16):**
  - `ai.service.ts`: parser `parseOptionNumber` reconhece opções numéricas por extenso vindas de áudio transcrito (ex.: *"opção cinco"*); prioridade de resposta a lembretes/ofertas de encaixe após pausa ou estado `confirm_handoff`.
  - `waitlist.service.ts`: `handleReminderConfirmationReply` corrigido para filtrar e ordenar por `sentAt` (em vez de `createdAt`), garantindo confirmação (`1`), cancelamento (`2`) e reagendamento (`3`) mesmo em agendamentos criados dias antes.
  - `schedule-ai-tools.service.ts`: validação obrigatória de horário específico sempre que `dateStr && timeStr` são informados (com feedback explícito quando o horário pedido está indisponível), suporte a *"outra unidade"* trocando de unidade e profissional compatível preservando data/horário (e avisando claramente se o serviço não existe ou também não há vaga na outra unidade), e alinhamento estrito entre profissional e sua unidade real.
- **Lembretes Múltiplos, Mensagem Citada & Prioridade de Estados (2026-12-17):**
  - `schema.prisma` + `schedule-notifications.service.ts` + `BaileysProvider.ts`: campo `externalMessageId` em `AppointmentNotification` e extração de `quotedMessageId` (`contextInfo.stanzaId`) no WhatsApp para identificar exatamente qual lembrete o cliente respondeu ao citar a mensagem.
  - `waitlist.service.ts` + `ai.service.ts` + `conversation-context.service.ts`: lembretes/ofertas de encaixe enviados após a última interação da IA (ou respondidos via citação) agora têm prioridade **antes** de menus antigos (`confirm_waitlist`, `confirm_handoff`, `select_service`); quando há 2+ lembretes ativos sem citação, a IA entra em `select_reminder_disambiguation` listando as opções numeradas (incluindo *"Confirmar presença em todos"*).
