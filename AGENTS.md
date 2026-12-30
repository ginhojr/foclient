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
5. **Fluxo de Branches & Proteção de Produção (GitHub):**
   - **Nunca dê `git push` direto na `deploy/production`** (ela possui `autoDeploy: true` no Render e publica imediatamente em produção).
   - Trabalhe sempre em branch curta (`feat/...`, `fix/...`), integre em **`main` (homologação)** para validar e só promova para `deploy/production` via **Pull Request** com o CI (`.github/workflows/ci.yml`) verde.

---

## 2. Visão Geral do Produto

O **FOCLIENT** é um **SaaS Multi-tenant de Atendimento Omnichannel, CRM e Automação Comercial com IA**, projetado para clínicas, óticas, imobiliárias, oficinas, salões e operações B2B/B2C.

### Pilares Funcionais
- **WhatsApp Real Multi-Device:** Adapter desacoplado (`IWhatsAppProvider`) com `@whiskeysockets/baileys` (WebSocket nativo sem Chrome/Puppeteer, sessões AES-256-GCM no Neon, `SIGTERM` graceful shutdown, auto-recuperação de QR Code e QR via Socket.io + polling) e **Meta Cloud API** (`MetaCloudAPIProvider`).
- **Inbox Omnichannel:** Chat unificado (IA + Humanos + Notas Internas), handoff Round Robin, exclusão de conversas, avaliação da IA (`GOOD`/`BAD`) e cobranças Pix no chat.
- **Agentes de IA Humanizados + RAG + Multi-LLM:** Memória estruturada (`conversations.ai_context`), regras determinísticas (agenda/catálogo/convênios), skills por segmento, transcrição de áudio e Multi-LLM (**Gemini** + **OpenRouter** + **CoArena**) com fallback e telemetria.
- **Agenda Inteligente & Óticas:** Unidades (CEP/feriados), profissionais multi-unidade, bloqueios, lembretes WhatsApp, **Fila de Encaixes (Waitlist)**, fornecedores e aprovação humana (`OpticalOrder`/`SupplierOrderApproval`).
- **CRM, Protocolos, Campanhas & Pix:** Funil (`Deal`), contatos (LGPD/opt-in), `ServiceProtocol`, campanhas/automações (WhatsApp + E-mail), cobrança Pix e planos SaaS (`STARTER`, `GROWTH`, `SCALE`) com 30 dias grátis.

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
│       └── skills/                  # 8 skills v2.1.0: FOCLI_SKILL, AGENDAMENTO, CLINICA, OPTICA, MECANICA, ESTETICA, IMOBILIARIA, SERVICOS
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

- **Core & Acesso:** `Tenant` (nicho, onboarding, trial 30d, cartão tokenizado, `roundRobinCursor`), `User` (`Role`, `emailVerified`, `isAvailableForQueue`, `isOnVacation`, `permissions`, convite seguro), `AuditLog`.
- **WhatsApp & Inbox:** `WhatsAppInstance`, `WhatsAppAuthKey` (AES-256-GCM), `Contact` (LGPD), `Conversation` (`assignedUserId`, `aiContext` JSON), `Message` (`aiRating`).
- **CRM, Protocolos & Financeiro:** `Deal`, `ServiceProtocol` (protocolo único `PROT-YYYY-NNNN` vinculando cliente/serviço/agendamento/profissional, orçamento presencial vs. venda vs. recebido), `PixCharge`, `BillingInvoice`.
- **IA, RAG & Telemetria:** `AIAgent`, `AIUnansweredQuestion`, `HealthInsurance`, `LLMUsageLog`.
- **Agenda & Fila de Encaixes:** `ScheduleConfig`, `Unit` (CEP estruturado, `businessHours`, `holidays` JSON), `Professional` (`userId` opcional), `ProfessionalUnitSchedule`, `ScheduleService` (`requiresInPersonQuote`), `ScheduleBlock`, `Appointment`, `AppointmentAudit`, `AppointmentNotification`, `WaitlistEntry`, `WaitlistOffer`.
- **Óticas & Campanhas:** `Supplier`, `OpticalOrder`, `SupplierOrderApproval`, `Campaign`, `AutomationFlow/Run/RunLog`, `MediaTemplateAsset`, `AIPolicyConfig`, `BenefitCoupon`, `ReferralProgramEvent`, `AgentTask`.

---

## 7. API REST & Eventos em Tempo Real (Socket.io)

Documentação interativa completa em `http://localhost:3333/docs` (Swagger/OpenAPI).

### Principais Grupos de Endpoints (`/api/...`)
- **System:** `GET /api/live` (zero-DB liveness para Render), `GET /api/health` (leve; `?db=1` checa Neon em 4s)
- **Auth & Tenants (`auth.routes.ts`):** `POST /api/auth/login`, `/register` (30 dias grátis + código 6 dígitos), `/verify-email`, `/resend-verification`, `/accept-invite`, `/refresh`, `GET /api/auth/me`, `GET /api/tenants`, `POST /api/tenants/switch`
- **Configurações da Empresa & CEP (`onboarding.routes.ts`):** `GET /api/utils/cep/:cep`, `GET /api/onboarding/catalog`, `GET /api/onboarding/state`, `PUT /api/onboarding/draft`, `POST /api/onboarding/complete`
- **Equipe, Permissões & Fila (`team.routes.ts`):** `GET|POST /api/team/members`, `PUT /api/team/members/:id`, `POST /api/team/members/:id/invite`, `PATCH /api/team/me/availability`, `POST /api/team/members/:id/reassign`
- **Protocolos & Financeiro de Serviços (`protocols.routes.ts`):** `GET|POST /api/protocols`, `PUT /api/protocols/:id`, `GET /api/protocols/financial-summary`
- **Dashboard (`dashboard.routes.ts`):** `GET /api/dashboard/metrics`
- **Conversas (`conversations.routes.ts`):** `GET /api/conversations` (filtrado para `AGENT`), `POST /open`, `GET|POST /:id/messages`, `POST /:id/handoff`, `POST /:id/transfer`, `PATCH /:id/messages/:messageId/feedback`, `DELETE /:id`
- **WhatsApp (`whatsapp.routes.ts`):** `GET /api/whatsapp/status`, `POST /connect` (Admin/Manager), `/disconnect` (Admin/Manager), `/send`, `PATCH /provider` (Admin/Manager)
- **CRM & Contatos (`deals.routes.ts`, `contacts.routes.ts`):** CRUD `/api/deals` + `PATCH /:id/stage` (escopo `AGENT` + gatilhos de automação); CRUD `/api/contacts` (anti-duplicidade 409, `marketingOptIn`, escopo `AGENT`) + `/import`, `/:id/anonymize`, `/export`
- **Campanhas & Automações (`campaigns.routes.ts`):** `/overview`, `/templates`, CRUD `/api/campaigns`, `/:id/status`, `/simulate`, `/audience-preview`, `/:id/execute` (WhatsApp + E-mail controlado + anti-duplicidade), `/:id/runs/:runId/retry`, `/runs`, `/assets`, `/ai-policy`, `/referrals`, `/coupons`
- **Agentes de IA & LLM (`ai-agents.routes.ts`):** `GET|PUT /api/ai-agents`, `/knowledge`, `/simulate`, `/enrichment` (`approve`/`ignore`), CRUD `/insurances`, `GET /llm/models`, `PUT /llm/config`, `GET /llm/usage`, `GET|PUT /skills`
- **Agenda & Fila de Encaixes (`schedule.routes.ts`):** `/bootstrap`, `/availability`, CRUD `/appointments` (`reschedule`, `status`, `cancel`, `send-reminder`), `/audit`, `/notifications` (`/process`), `GET|PUT /config`, CRUD `/units`, `/professionals`, `/services`, `/blocks` (`preview`, `notify-affected`), CRUD `/waitlist` + `/waitlist/metrics`
- **Óticas (`optical.routes.ts`):** `/overview`, CRUD `/suppliers`, CRUD `/orders` (`/:id/stage`), `/approvals` (`approve`/`reject`)
- **Billing & Pix (`billing.routes.ts`):** `GET /api/public/plans` (público), `GET|PATCH /api/billing/subscription`, `POST /api/billing/subscription/payment-method`, `POST /api/billing/subscription/cancel-trial`, `POST /api/pix/generate`, `POST /api/pix/webhook`

### Eventos Socket.io (salas `tenant:<tenantId>`)
- Cliente → Servidor: `tenant:join` (troca de sala para `SUPER_ADMIN`).
- Servidor → Cliente: `whatsapp:qr`, `message:new`, `conversation:handoff`, `conversation:deleted`, `pix:confirmed`, `schedule:updated`, `schedule:config_updated`, `waitlist:updated`, `optics:updated`, `optics:approval_pending`.

---

## 8. Arquitetura do Motor de IA & WhatsApp

1. **WhatsApp Resiliente & Batching (`BaileysProvider.ts`, `server.ts`):**
   - `SIGTERM`/`SIGINT` fecha sockets Baileys graciosamente sem revogar credenciais no Neon; em produção, `restorePersistedSessions` aguarda `12s` (`WA_AUTORECONNECT_DELAY_MS`) e trata `440 connectionReplaced` com backoff escalonado para evitar colisões em rolling deploys do Render.
   - `GET /api/whatsapp/status` não entra em loop infinito após falha de auto-restore (`autoRestoreFailed`); `POST /api/whatsapp/connect` aceita `{ fresh?: boolean }` e faz auto-recuperação (limpa credenciais expiradas e gera novo QR Code) se o handshake travar por `8,5s`.
   - Batching de **3,5s** para mensagens consecutivas; suporte a JID `@lid` (`>= 14` dígitos sem `55`).
2. **Humanização, Multi-Nicho & Anti-Alucinação (`backend/src/skills/*.md` v2.1.0 + `ai.service.ts` + `schedule-ai-tools.service.ts`):** apresentação única, formatação WhatsApp (`*negrito*`), zero vazamento de `systemPrompt`, filtro por `tenantId`, checagem profissional×unidade/serviço, auto-captura de lacunas em `AIUnansweredQuestion`, agenda determinística em lote (`findNextAvailableDates` em 2 roundtrips + suporte a `periodFilter` e faixas naturais como *"1ª semana de janeiro"* / *"mais pra frente"*), resolução inteligente de 2 mensagens seguidas com autocorreção + memória de lista anterior (`previousPresentedOptions`: *"lista de cima"* vs. *"de baixo"*), e pré-cadastro obrigatório antes de confirmar (captura/confirmação de nome ou apelido no WhatsApp + marca/modelo/ano sem placa + relato do problema em oficinas mecânicas).
3. **Memória (`conversation-context.service.ts`):** persiste `introduced`, `stage`, `awaiting` (incl. `collect_client_profile`), `pendingService*`, `pendingDate/Time`, `presentedOptions`, `previousPresentedOptions`, `confirmedClientName`, `vehicleInfo`, `problemDescription` e `lastReplies` em `conversations.ai_context`.
4. **Multi-LLM Resiliente (`llm-provider.service.ts`):** **Gemini**, **OpenRouter** e **CoArena** com cascata automática, circuit breaker (5min 503 / 90s 429), hard timeouts (`10s`/`14s`/`12s`) e `LLMUsageLog`; sem chave externa, usa motor 0-token multi-nicho.
5. **Schedulers Adaptativos (`schedule-notifications.service.ts`, `automation-engine.service.ts`):** polling adaptativo (15 min ocioso em produção + `nudge*` imediato quando há lembrete/campanha próxima + backoff 15 min em queda de DB) para permitir *auto-suspend* do Neon e economizar Compute Hours; handler global Fastify retorna HTTP `503` em falha de DB e `frontend/src/services/api.ts` usa `fetchWithTimeout` (20s/45s).

---

## 9. Convenções de Código e Testes

- **Zod** em todas as rotas Fastify; auditoria em `AuditLog`/`AppointmentAudit`; mensagens em PT-BR; segredos AES-256-GCM (`backend/src/lib/crypto.ts`).
- **Front-end:** HTTP em `frontend/src/services/api.ts`, contratos em `frontend/src/types/foclient.ts`, estado/Socket.io em `frontend/src/context/FoclientContext.tsx`.

---

## 10. Estado Atual e Changelog Recente

- **Fase 2 & Produção (2026-12-04 a 12-26):** `Waitlist` inteligente (`notifyUntilTime`, bloqueio noturno 22h–07h, expiração 1h), lembretes 24h/2h com citação (`quotedMessageId`/`externalMessageId`) e troca de unidade, Óticas, Multi-LLM (Gemini/OpenRouter/CoArena), skills `v2.1.0`, áudio, batching 3,5s, `@lid`, Campanhas, Onboarding multi-nicho, Baileys `7.3.0` + AES-256 no Neon, deploy `foclient.com`/`api.foclient.com`, trial 30d, CEP+feriados, Round Robin, `ServiceProtocol`, QA-V3 (17 fixes + DEF-17) e calibração IA (255 + 20/20 cenários conversacionais).
- **Resiliência Neon/Render & Timeout Front (2026-12-28):** `GET /api/live` (zero-DB) no `render.yaml`, `GET /api/health` leve (`?db=1` com timeout 4s), schedulers adaptativos (15 min ocioso em prod para auto-suspend do Neon), handler HTTP `503` em falha de DB e `fetchWithTimeout` (20s/45s) em `frontend/src/services/api.ts`.
- **Validadores & Governança CI/CD (2026-12-29):** validadores offline de CPF/CNPJ/RG/CRM-CRO-CRBM/e-mail/senha (`document-validators.ts`, `documentValidators.ts` + 8 testes), CI (`.github/workflows/ci.yml`), template de PR e regra de branches (`feat/*` → `main` → PR `deploy/production`).
- **CPF, CNPJ, Razão Social & RG nos Cadastros (2026-12-30):** colunas opcionais `cpf`, `cnpj`, `legalName` (`legal_name`) e `rg` em `Tenant` e `Contact` (e `cpf`/`cnpj`/`legalName` em `Supplier`), validadas via `document-validators.ts` nas rotas de Onboarding, Contatos e Fornecedores e com máscaras + validação `onBlur` em `OnboardingWizardScreen.tsx`, `ContactsScreen.tsx` e `OpticsScreen.tsx`.
