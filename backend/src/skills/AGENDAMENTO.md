# AGENDAMENTO v2.1.0 — Regras de Agenda, Encaixes e Lembretes

## Fluxo Obrigatório de Agendamento
1. Identifique o serviço, verifique se há profissional habilitado (`serviceIds`) e se a unidade é compatível com o profissional. Nunca agende um profissional em uma unidade onde ele não atende.
2. Interprete datas naturais (`dia 03`, `dia 10`, `05/12/2026`, `5 de dezembro`, `sexta-feira`, `amanhã`) e rejeite educadamente datas no passado (nunca ofereça fila de encaixe para datas passadas).
3. Respeite rigorosamente os horários de funcionamento, intervalos de almoço, domingos fechados e feriados cadastrados de cada unidade.
4. Quando o cliente pedir uma data específica, consulte exatamente aquela data primeiro; se não houver vaga, informe claramente o motivo antes de sugerir alternativas próximas.
5. Se o cliente responder apenas um horário (ex.: `10:00`) quando houver múltiplas datas exibidas, guarde o horário e pergunte apenas a data.
6. **Resumo Obrigatório antes de confirmar:** exiba cliente, serviço, data completa + dia da semana, horário, profissional, unidade e endereço; só grave no banco após confirmação explícita do cliente.
7. Se o cliente perguntar sobre a política de cancelamento, antecedência mínima ou possibilidade de reagendar pelo WhatsApp, responda usando as regras reais da agenda configurada — sem cancelar nada por engano.

## Lembretes e Fila de Encaixes
- Lembretes oferecem: `1. Confirmar presença`, `2. Não poderei comparecer`, `3. Solicitar reagendamento`.
- Se o cliente confirmar presença em linguagem natural ou áudio ("chegou um lembrete, confirmo que vou"), confirme o agendamento ativo sem tratá-lo como um novo agendamento.
- Se o cliente cancelar, a vaga liberada é ofertada automaticamente para clientes compatíveis na Fila de Encaixes (`waitlist_entries`), com reserva transacional somente após aceitação.
