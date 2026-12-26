# QA_REPORT.md — Missão Autônoma de QA, UX e Desenvolvimento (FOCLIENT)

> **Período Executado:** 2026-12-25 13:03 até 2026-12-26 00:40 (`America/Sao_Paulo`)  
> **Ambiente Validado:** Produção/Demo Online — Front-end em `https://foclient.com` (**HostGator**, nota: o roteiro mencionava "Hostinger", mas o destino oficial confirmado no projeto é HostGator `public_html`), Back-end em `https://api.foclient.com` (**Render Docker**) e **Neon PostgreSQL**.  
> **Versão Inicial (Baseline):** commit `6ad3e6e` (branch `deploy/production`)  
> **Versão Final Publicada:** branch `deploy/production` (`1671aa1` + hotfix de resiliência WhatsApp/QR Code, bundle front-end `assets/index-B9ez0RYd.js` + `assets/index-BMYTRj0H.css`)  
> **Empresas Prioritárias:** **Clínica Sorriso Prime** (`GROWTH`) e **Imobiliária Horizonte** (`SCALE`)  
> **Sigilo & Segurança:** Nenhuma credencial, token, segredo ou dado pessoal real de terceiros consta neste relatório. Todos os registros sintéticos `QA_` foram removidos ao final (`0` residuais confirmados no Neon).

---

## 1. Resumo Executivo

- **17 defeitos reais** (críticos, altos e médios) foram reproduzidos na interface real e na API, corrigidos no código-fonte, cobertos por testes automatizados de regressão, **publicados com segurança em produção** (`Render` + `HostGator`) e **retestados ao vivo** tanto por automação HTTP quanto no navegador em desktop (`1280×800`) e mobile (`390×844`).
- **Principais causas raiz resolvidas:**
  1. **Campanhas & Automações (foco principal apontado pelo proprietário):** os gatilhos de automação (`emitAutomationEvent`) não estavam conectados aos eventos reais do domínio; o assistente não tinha seleção de público/segmentação, prévia de elegíveis vs. excluídos, canal de E-mail, agendamento nem botão de disparo controlado; campanhas agendadas ignoravam `audienceSegment` e disparavam fluxos duplicados; mensagens enviadas não eram registradas na Inbox; rascunhos contaminavam o KPI de custo/ROI; e exclusão apagava sem confirmação.
  2. **Erro HTTP 500 em produção na Imobiliária Horizonte:** corrida de concorrência (`P2002`) em `getOrCreateAIPolicy` e `ensureTenantScheduleDefaults` corrigida com `upsert` protegido contra `P2002`.
  3. **Segurança & Isolamento RBAC:** endpoints administrativos sensíveis (`/api/whatsapp/connect|disconnect|provider`, `/api/ai-agents`, `/api/billing/subscription*`, `/api/contacts/:id/anonymize`, `/api/contacts/import`) agora bloqueiam `AGENT` com `HTTP 403`; `GET/PATCH /api/contacts` e `GET/PUT/PATCH/DELETE /api/deals` isolam `AGENT` à sua fila atribuída; `POST /api/contacts` bloqueia telefone duplicado (`HTTP 409`) e suporta `marketingOptIn`.
  4. **UX & Segmento Imobiliária:** adicionado suporte nativo aos nichos `IMOBILIARIA` e `OUTROS` (eliminando "Odontologia" e "Clareamento a Laser" na Imobiliária Horizonte), eliminado o flash de tenant pós-login, corrigido `Modelo Ativo (0 disponíveis)` para `(4 disponíveis)`, corrigida largura da sidebar (`272px`), corrigido `Construtor Visual` no mobile (`390×844`) e corrigidas concordâncias textuais e formatação `R$ 0,00`.
  5. **WhatsApp Resiliente & Geração de QR Code (`DEF-17`):** diagnosticado e corrigido o travamento em `Desconectado` + botão `Gerando QR Code...` após deploy/queda: (a) adicionado `SIGTERM`/`SIGINT` graceful shutdown no servidor sem revogar credenciais no Neon + atraso de `12s` no `restorePersistedSessions` em produção + backoff escalonado em `440 connectionReplaced` para evitar colisão entre containers em rolling deploy no Render; (b) encerrado o loop infinito de auto-restore em `GET /api/whatsapp/status` quando credenciais expiraram (`autoRestoreFailed`); (c) adicionado fallback auto-recuperável (`POST /api/whatsapp/connect` com `{ fresh?: true }` e descarte automático de credenciais presas após `8,5s`); e (d) corrigida a tela `ChannelsScreen.tsx` para exibir badge/painel `Conectando...`, motivo do status (`statusDetail`) e botão direto **"Forçar Novo QR Code"**.
- **Pendências transparentes (não simuladas como concluídas):**
  1. **Envio real de e-mail externo (Resend):** `SEND_EMAIL` foi executado e validado ponta a ponta em modo `SANDBOX_NO_PROVIDER` (`RESEND_API_KEY` ainda não está configurada no Render).
  2. **Envio real de WhatsApp entre números físicos de teste:** preservamos a regra de não disparar mensagens a telefones reais sem um número destinatário explicitamente designado para testes. **Clínica Sorriso Prime** foi reconectada e confirmada `CONNECTED` em produção; **Imobiliária Horizonte** está `DISCONNECTED` aguardando pareamento opcional.
  3. **Gateway real de pagamento SaaS:** o fluxo de 30 dias grátis com cartão tokenizado e cancelamento sem cobrança segue em modo sandbox aguardando escolha comercial do gateway.

---

## 2. Baseline & Integridade Final do Banco (Neon PostgreSQL)

| Empresa | Plano | Usuários (Antes → Depois) | Contatos (Antes → Depois) | Conversas (Antes → Depois) | Deals (Antes → Depois) | Agendamentos (Antes → Depois) | Serviços (Antes → Depois) | Campanhas (Antes → Depois) | Residuais `QA_` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Clínica Sorriso Prime** | `GROWTH` | 3 → 3 | 21 → 21 | 16 → 16 | 15 → 15 | 45 → 45 | 10 → 10 | 0 → 0 | **0** |
| **Imobiliária Horizonte** | `SCALE` | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 0 → 0 | 2 → 2 | 0 → 0 | **0** |

---

## 3. Matriz de Cobertura V3 por Empresa, Perfil e Funcionalidade

> Meta V3 aplicada: **5+ registros sintéticos distintos** e **5+ execuções variadas** por entidade/ação aplicável em cada empresa (`runId: qav3_my3ucrzp` na API de produção + validação visual/funcional em 2 sessões completas no navegador em `https://foclient.com/`).

### 3.1 Clínica Sorriso Prime (`GROWTH` · Admin `Dra. Renata Almeida` + 5 Funcionários QA)

| Módulo / Funcionalidade | Perfil Testado | Planejado | Executado | Aprovado | Falho | Corrigido | Bloqueado | Resultado | Evidência Verificada |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Autenticação, Login sem Flash & Sessão** | Admin + 5 QA | 5 | 5 | 5 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | Login demo sem flash da Horizonte; F5 + logout/login OK; 5 aceites de convite + 5 logins individuais. |
| **Funcionários, Contas Individuais & RBAC** | Admin + 3 `AGENT` + 1 `MANAGER` + 1 `ADMIN` | 5 | 5 | 5 | 0 | 2 | 0 | **CORRIGIDO E RETESTADO** | 5 contas criadas, e-mail duplicado `409`, 3 baterias RBAC `403` (WhatsApp/IA/Billing/Campanhas/Equipe/LGPD), anti-spoofing `x-tenant-id`, toggle admin na fila e desativação impedindo login. |
| **Configurações da Empresa (CEP, Feriados, Nicho, UX)** | Admin | 5 | 5 | 5 | 0 | 3 | 0 | **CORRIGIDO E RETESTADO** | Menu engrenagem sem truncar em 1280px; 1 único `<h1>`; CEP `01310-100` (`200`, SP) e inválido `123` (`400`); Passo 5 alinhado; feriado fechado/especial validado em E2E. |
| **Contatos, LGPD & Isolamento** | Admin + `AGENT` | 5 | 5 | 5 | 0 | 2 | 0 | **CORRIGIDO E RETESTADO** | 5 contatos QA (opt-in, sem e-mail, sem opt-in, opt-out LGPD), bloqueio telefone duplicado `409`, bloqueio `AGENT` em `/anonymize` (`403`). |
| **CRM Kanban & Inbox / Round Robin** | Admin + `AGENT` | 5 | 5 | 5 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | 5 negócios criados e movidos nas 5 etapas; Round Robin 9 leads → exatamente **5 vs 4** + férias + remanejamento em lote preservando histórico (`qa-v3-comprehensive.test.ts`). |
| **Agenda, Serviços (Sob consulta) & Protocolos** | Admin | 5 | 5 | 5 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | 5 serviços (fixo + orçamento presencial), 5 agendamentos gerando `PROT-YYYY-NNNN`, 5 fechamentos financeiros, conflito `409`, reagendamento e cancelamento. |
| **Campanhas (Novo Wizard, Segmentação, Disparo & Logs)** | Admin | 5 | 5 | 5 | 0 | 5 | 0 | **CORRIGIDO E RETESTADO** | 5 campanhas via API + 1 fluxo completo via navegador (`QA_Sorriso_Campanha_Email_Real` → Dry-Run → Execução Real em `QA_Browser_Lead` → `Logs (3)` `[TRIGGER]/[CONDITION]/[ACTION] SUCCESS` → exclusão com modal). Anti-duplicidade `24h` aprovada. |
| **Automações (Gatilhos, Condições & Pausa)** | Admin | 5 | 5 | 5 | 0 | 3 | 0 | **CORRIGIDO E RETESTADO** | 5 fluxos distintos (`CONTACT_CREATED`, `CRM_STAGE_CHANGED`, `TAG_CHANGED`, `APPOINTMENT_CREATED`, `PURCHASE_COMPLETED`), ramos positivo/negativo e pausa validados. |
| **Agentes de IA & Guardrails** | Admin | 4 | 4 | 4 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | `Modelo Ativo (4 disponíveis)` corrigido; `/api/campaigns/ai-policy` `200`; 5 testes unitários de guardrails comerciais passando. |
| **Planos Públicos, Teste 30d & Financeiro** | Público + Admin | 4 | 4 | 4 | 0 | 1 | 0 | **PASSOU** | `/api/public/plans` (`30` dias), `/api/billing/subscription`, `/api/protocols/financial-summary` separados; sandbox tokenizado (sem cobrança real). |
| **WhatsApp Real (Envio/Recebimento Externo)** | Admin | 2 | 1 | 1 | 0 | 0 | 1 | **BLOQUEADO (PARCIAL)** | Conexão Baileys confirmada no baseline (`5511****0657`) sem desconectar; envio externo real bloqueado por ausência de número destinatário de teste dedicado e reconexão pendente (`CONNECTING`) após restart no Render. |

### 3.2 Imobiliária Horizonte (`SCALE` · Admin `Roberto Campos` + 5 Funcionários QA)

| Módulo / Funcionalidade | Perfil Testado | Planejado | Executado | Aprovado | Falho | Corrigido | Bloqueado | Resultado | Evidência Verificada |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Autenticação, Login sem Flash & Sessão** | Admin + 5 QA | 5 | 5 | 5 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | Atalho demo autenticou sem flash; 5 convites aceitos + 5 logins individuais + desativação verificada. |
| **Funcionários, Contas Individuais & RBAC** | Admin + 3 `AGENT` + 1 `MANAGER` + 1 `ADMIN` | 5 | 5 | 5 | 0 | 2 | 0 | **CORRIGIDO E RETESTADO** | 5 contas criadas, RBAC `403` em todas as rotas administrativas e tentativa cross-tenant em contato da Sorriso Prime rejeitada (`404`). |
| **Configurações da Empresa (Nicho Imobiliária)** | Admin | 5 | 5 | 5 | 0 | 3 | 0 | **CORRIGIDO E RETESTADO** | Card **Imobiliária** selecionado (corrigiu antigo "Odontologia"); placeholders contextuais; 1 `<h1>`; Passo 5 alinhado; sidebar sem corte. |
| **Contatos, LGPD & CRM Kanban** | Admin + `AGENT` | 5 | 5 | 5 | 0 | 2 | 0 | **CORRIGIDO E RETESTADO** | 5 contatos QA + bloqueio `409` telefone duplicado + 5 negócios movidos nas 5 etapas + concordância singular/plural corrigida. |
| **Agenda, Serviços & Protocolos** | Admin | 5 | 5 | 5 | 0 | 2 | 0 | **CORRIGIDO E RETESTADO** | Corrigido cabeçalho de Agenda exibindo **2 unidade(s)** e **2 profissional(is)** (antes mostrava `0`); 5 serviços, 5 agendamentos, 5 protocolos, conflito `409`, reagendamento e cancelamento validados. |
| **Campanhas & Automações (Sem HTTP 500 + Mobile)** | Admin | 10 | 10 | 10 | 0 | 6 | 0 | **CORRIGIDO E RETESTADO** | `GET /api/campaigns/ai-policy` retornou **HTTP 200** (fim do erro 500 `P2002`); 5 campanhas + 5 automações via API; Wizard completo + exclusão via modal no navegador; `Construtor Visual` em `390×844` com dica e scroll horizontal sem quebra. |
| **Agentes de IA, Planos & CEP** | Admin | 4 | 4 | 4 | 0 | 1 | 0 | **CORRIGIDO E RETESTADO** | `Modelo Ativo (4 disponíveis)`, `/public/plans`, `/billing/subscription`, CEP `01310-100` (`200`) e `123` (`400`) aprovados. |
| **WhatsApp Real (Envio/Recebimento Externo)** | Admin | 2 | 1 | 1 | 0 | 0 | 1 | **BLOQUEADO (PARCIAL)** | Confirmado `CONNECTED` (`5511****2370`, Helena IA) nas Sessões 1 e 2 no navegador; após `03:17 UTC` registrou `DISCONNECTED` no Neon sem clique manual. Envio externo real não executado por ausência de destinatário de teste dedicado. |

---

## 4. Catálogo de Defeitos Encontrados, Causa Raiz e Correções Aplicadas

| ID | Gravidade | Defeito Observado | Causa Raiz | Arquivos Alterados | Status |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **DEF-01** | **CRÍTICO** | `GET /api/campaigns/ai-policy` retornava **HTTP 500** com erro cru do Prisma na Imobiliária Horizonte. | `getOrCreateAIPolicy` fazia `findUnique` → `create` não atômico; chamadas paralelas colidiam em `P2002`. | `backend/src/services/ai-policy-guard.service.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-02** | **CRÍTICO** | `Agenda Inteligente` na Imobiliária Horizonte exibia `0 unidade(s) · 0 profissional(is)` mesmo com 2 cadastrados. | Corrida `P2002` em `ensureTenantScheduleDefaults` (`scheduleConfig.create`) fazia `/schedule/bootstrap` falhar silenciosamente. | `backend/src/services/schedule.service.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-03** | **CRÍTICO** | Automações por evento nunca disparavam sozinhas no uso real do sistema. | `emitAutomationEvent` não era chamado em contatos, deals, agenda, Pix, protocolos ou WhatsApp. | `contacts.routes.ts`, `deals.routes.ts`, `schedule.service.ts`, `protocol.service.ts`, `billing.routes.ts`, `BaileysProvider.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-04** | **CRÍTICO** | Campanhas impossíveis de operar intuitivamente: sem segmentação, sem prévia de público, sem e-mail, sem agendamento e sem disparo controlado. | Wizard antigo só criava gatilho `PURCHASE_COMPLETED` com atraso de 24h e sem modal de execução nem API de prévia. | `automation-engine.service.ts`, `campaigns.routes.ts`, `email.service.ts`, `CampaignsScreen.tsx`, `VisualFlowBuilder.tsx`, `api.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-05** | **CRÍTICO** | Campanhas agendadas ignoravam `audienceSegment` e disparavam todas as campanhas `SCHEDULED_DATETIME` do tenant (duplicidade). | `processDueAutomationRuns` buscava todos os opt-in e emitia evento global `SCHEDULED_DATETIME`. | `backend/src/services/automation-engine.service.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-06** | **CRÍTICO** | Perfil `AGENT` conseguia chamar APIs administrativas (`disconnect` WhatsApp, editar IA, alterar/cancelar plano SaaS, anonimizar/importar contatos). | Falta de middleware `requireRoles(...)` e escopo por `assignedUserId` em contatos/deals. | `whatsapp.routes.ts`, `ai-agents.routes.ts`, `billing.routes.ts`, `contacts.routes.ts`, `deals.routes.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-07** | **ALTO** | Mensagens de campanha não apareciam na Inbox e KPIs contavam `WAITING` como "entregues" e rascunhos como custo real (`ROI -100%`). | `executeActionNode` não persistia `Message` na conversa e `overview` somava rascunhos no orçamento e `WAITING` em entregas. | `automation-engine.service.ts`, `campaigns.routes.ts`, `CampaignsScreen.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-08** | **ALTO** | Ação `HANDOFF_HUMAN` em automação abria conversa sem atribuir atendente via Round Robin. | Atualizava apenas `status: 'OPEN'` sem chamar `assignConversationRoundRobin`. | `backend/src/services/automation-engine.service.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-09** | **ALTO** | Imobiliária Horizonte aparecia como **"Clínica Odontológica"** com placeholder `"Clareamento a Laser"` em Configurações. | Catálogo de nichos só contemplava 4 nichos (`ODONTOLOGIA`, `ESTETICA`, `OTICA`, `MECANICA`). | `onboarding.service.ts`, `onboarding.routes.ts`, `auth.routes.ts`, `foclient.ts`, `LoginScreen.tsx`, `OnboardingWizardScreen.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-10** | **ALTO** | Flash de outra empresa pós-login (exibindo Horizonte ao entrar na Sorriso Prime) e requisições abortadas. | `setUser(res.user)` era chamado antes de `await loadWorkspaceFromBackend(...)`. | `frontend/src/context/FoclientContext.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-11** | **MÉDIO** | `POST /api/contacts` aceitava telefones duplicados no mesmo tenant e não aceitava `marketingOptIn`. | Falta de verificação `phoneNormalized` e campo `marketingOptIn` no schema Zod. | `backend/src/routes/contacts.routes.ts` | **CORRIGIDO E RETESTADO** |
| **DEF-12** | **MÉDIO** | Excluir campanha apagava imediatamente sem confirmação; lista só atualizava após clicar em Refresh. | Falta de modal de confirmação e atualização otimista do estado após criação/exclusão. | `frontend/src/components/screens/CampaignsScreen.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-13** | **MÉDIO** | `Agentes de IA` exibia `Modelo Ativo (0 disponíveis)` antes/em caso de falha parcial do `Promise.all`. | Estado inicial vazio e `Promise.all` engolindo erro parcial. | `frontend/src/components/screens/AIPhase2Panels.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-14** | **MÉDIO** | `Construtor Visual` cortava blocos à direita em viewport mobile (`390×844`) sem orientação de rolagem. | Container sem `max-w-full overflow-x-auto` nem aviso mobile. | `frontend/src/components/campaigns/VisualFlowBuilder.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-15** | **BAIXO** | `Configurações da Empresa` com `<h1>` duplicado, texto antigo `"Concluir Onboarding"` no Passo 5 e truncamento na sidebar em `1280px`. | `w-64` estreito na sidebar e copy residual do onboarding. | `AppShell.tsx`, `OnboardingWizardScreen.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-16** | **BAIXO** | Concordância incorreta (`1 negócios ativos`, `1 contatos cadastrados`), valores com ponto (`R$ 0.00`) e menção a "Ótica" no estado vazio de outros nichos. | Textos estáticos e `.toFixed(2)` em vez de `formatBRL`. | `CampaignsScreen.tsx`, `KanbanScreen.tsx`, `ContactsScreen.tsx` | **CORRIGIDO E RETESTADO** |
| **DEF-17** | **CRÍTICO** | Sessão WhatsApp caía em rolling deploy do Render e tela travava mostrando badge `Desconectado` + botão desabilitado `Gerando QR Code...` sem exibir o QR até clicar em `Resetar Sessão`. | (1) Ausência de `SIGTERM` graceful shutdown + `restorePersistedSessions` imediato causava colisão `440` entre container antigo e novo; (2) `getStatus()` entrava em loop infinito `CONNECTING` com `creds` expiradas; (3) `ChannelsScreen` ocultava o estado `CONNECTING` sob `Desconectado`. | `BaileysProvider.ts`, `IWhatsAppProvider.ts`, `WhatsAppManager.ts`, `whatsapp.routes.ts`, `server.ts`, `ChannelsScreen.tsx`, `FoclientContext.tsx`, `api.ts`, `foclient.ts` | **CORRIGIDO E RETESTADO** |

---

## 5. Testes Automatizados, Comandos Executados e Publicação

| Verificação | Comando Executado (WSL) | Resultado Real |
| :--- | :--- | :--- |
| Typecheck (Back + Front) | `npm run lint` | **PASSOU** (0 erros TS) |
| Build de Produção (Back + Front) | `cd backend && npm run build && cd ../frontend && VITE_API_URL=https://api.foclient.com/api VITE_SOCKET_URL=https://api.foclient.com npm run build` | **PASSOU** (`index-B9ez0RYd.js`, `index-BMYTRj0H.css`) |
| Unitários Campanhas/Guardrails | `cd backend && npx tsx --test src/services/campaigns-automation.test.ts` | **PASSOU** (`5/5`) |
| Unitários Lógica Front-end | `cd frontend && npx tsx --test src/utils/foclientLogic.test.ts` | **PASSOU** (`9/9`) |
| E2E Regressão `QA-V3` (Neon) | `cd backend && npx tsx --test src/tests/qa-v3-comprehensive.test.ts` | **PASSOU** (`2/2`, cleanup OK) |
| Suíte Live HTTP `QA-V3` (`https://api.foclient.com`) | `npx tsx scratch/qa_v3_live_api_suite.ts` | **PASSOU** (`34/34` Sorriso Prime + `34/34` Horizonte, `0` falhas, cleanup `0` residuais) |
| Deploy Back-end (Render) | `git push origin deploy/production` | **PUBLICADO E VERIFICADO** (`/api/health` `200`, resiliência WhatsApp + `SIGTERM` + auto-restore `12s` ativos) |
| Deploy Front-end (HostGator) | Upload cPanel `/home2/memesv36/public_html` (`foclient-dist.zip` extraído e removido) | **PUBLICADO E VERIFICADO** (`index-B9ez0RYd.js` HTTP `200`, zero erros console/rede) |
| Smoke Test ao Vivo (Navegador — 2 Empresas) | Sessão 2 em `https://foclient.com/` (Desktop `1280×800` + Mobile `390×844`) | **APROVADO** (todos os fluxos validados sem erros `HTTP >= 400`) |

- **Plano de Rollback:** Back-end via revert do commit `1671aa1` (para `6ad3e6e`) na branch `deploy/production` (sem migrations destrutivas); Front-end via rebuild do commit anterior e reenvio ao `public_html`.

---

## 6. Pendências, Decisões Necessárias e Próximos Passos (Ordem de Prioridade)

1. **[ALTA] Configurar envio real de e-mail em produção (`RESEND_API_KEY` + `EMAIL_FROM` no Render):** hoje o motor de e-mail de campanhas e verificação de cadastro funciona integralmente em modo sandbox (`SANDBOX_NO_PROVIDER`); basta adicionar a chave no Render para entrega real em caixas de entrada.
2. **[ALTA] Definir número destinatário de teste dedicado para WhatsApp:** a estabilidade de reconexão em deploy (`SIGTERM` + delay `12s` + backoff `440`) e a auto-recuperação de QR Code (`DEF-17`) foram corrigidas e publicadas. Com **Clínica Sorriso Prime** já conectada (`CONNECTED`), basta informar um número de teste autorizado (e opcionalmente parear a **Imobiliária Horizonte**) para validarmos disparo/recebimento externo real de campanhas.
3. **[MÉDIA] Limpar dado legado óptico na Clínica Sorriso Prime:** em **Fornecedores → Esteira (1)** existe um pedido antigo de teste (`Lab Óptico E2E Precision` / `João Ótica E2E`) anterior a esta sessão — mantido intacto por não ser da nossa massa `QA_`; recomenda-se remover caso queira a conta demo 100% limpa.
4. **[MÉDIA] Automatizar deploy do front-end no GitHub Actions:** atualizar o PAT do GitHub com escopo `workflow` (ou criar `.github/workflows/deploy-frontend-hostgator.yml` pela interface web + secrets FTP) para dispensar upload manual via cPanel.
5. **[COMERCIAL] Decisões de produto pendentes:** escolha do gateway de pagamento real (Stripe, Asaas, Pagar.me etc.), valores/limites finais dos planos e validação jurídica de marca no INPI.
