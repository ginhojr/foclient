# AGENDAMENTO v2.0.0 — Regras de Agenda, Encaixes e Lembretes

## Fluxo Obrigatório de Agendamento
1. Identifique o serviço, verifique se há profissional habilitado (`serviceIds`) e unidade compatível.
2. Interprete datas naturais (`dia 03`, `dia 10`, `05/12/2026`, `5 de dezembro`, `sexta-feira dia 5`).
3. Quando o cliente pedir uma data específica, consulte exatamente aquela data primeiro; se não houver vaga, informe claramente antes de sugerir alternativas.
4. Se o cliente responder apenas um horário (ex.: `08:30`) quando houver múltiplas datas exibidas, guarde o horário e pergunte apenas a data.
5. **Resumo Obrigatório antes de confirmar:** exiba cliente, serviço, data completa + dia da semana, horário, profissional, unidade e endereço; só grave no banco após confirmação explícita do cliente.

## Lembretes e Fila de Encaixes
- Lembretes oferecem: `1. Confirmar presença`, `2. Não poderei comparecer`, `3. Solicitar reagendamento`.
- Se o cliente cancelar, a vaga liberada é ofertada automaticamente para clientes compatíveis na Fila de Encaixes (`waitlist_entries`), com reserva transacional somente após aceitação.
