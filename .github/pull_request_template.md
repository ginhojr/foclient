## Resumo da alteração
- O que foi feito e por quê?

## Fluxo obrigatório (FOCLIENT)
> **`deploy/production`** tem `autoDeploy: true` no Render. Nunca dê `push` direto em produção.
> Fluxo padrão: `feat/...` ou `fix/...` → **`main` (homologação)** → **PR para `deploy/production`**.

## Checklist antes do merge
- [ ] Testes e build rodados no WSL (`npm run build` + testes unitários)
- [ ] Checks do GitHub Actions (CI) verdes neste PR
- [ ] `AGENTS.md` atualizado (se houve mudança relevante de rota, schema, serviço ou regra)
- [ ] Validado em homologação (`main`) antes de promover para `deploy/production`
