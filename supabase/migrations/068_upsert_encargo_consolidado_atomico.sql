-- ============================================================================
-- ConectaGov — Migração 068: upsert atômico da guia consolidada de encargos
-- ============================================================================
-- Cole este script no SQL Editor do Supabase e clique em Run.
--
-- ACHADO DA AUDITORIA: upsertEncargoConsolidado (FuncionariosPage.tsx) soma
-- o valor do encargo (INSS/IRRF/FGTS) à guia consolidada da competência
-- fazendo, do lado do cliente, um SELECT pra ver se a guia já existe,
-- seguido de um INSERT (se não existe) ou UPDATE (se existe) — dois comandos
-- separados, sem nenhum lock. Fechar a folha de dois colaboradores em
-- sequência MUITO rápida (ex: dois sócios fechados um atrás do outro) pode
-- fazer os dois SELECTs rodarem antes de qualquer um dos dois INSERTs
-- terminar — cada um não vê a guia do outro ainda sendo criada, e os dois
-- criam uma guia própria em vez de somar na mesma. O próprio código já
-- documentava essa janela como um risco conhecido, sem lock no banco.
--
-- CORREÇÃO: move o upsert pra dentro do banco, numa function que serializa
-- chamadas concorrentes pra MESMA guia (mesma categoria + mesmo vencimento +
-- mesmo usuário) com um advisory lock — a segunda chamada só prossegue
-- depois que a primeira já commitou, e aí enxerga a guia recém-criada pra
-- somar nela, em vez de criar uma segunda.
create or replace function public.upsert_encargo_consolidado(
  p_category text,
  p_due_date date,
  p_valor numeric,
  p_description text
)
returns transactions
language plpgsql
security invoker
as $$
declare
  resultado transactions;
begin
  -- Advisory lock escopado por categoria+vencimento+usuário — só serializa
  -- quem está mexendo na MESMA guia; fechar folhas de competências ou
  -- encargos diferentes continua concorrente normalmente. Liberado sozinho
  -- ao fim da transação desta chamada (padrão pg_advisory_XACT_lock).
  perform pg_advisory_xact_lock(hashtext(p_category || p_due_date::text || coalesce(auth.uid()::text, '')));

  select t.* into resultado
  from transactions t
  where t.category = p_category
    and t.due_date = p_due_date
    and t.status <> 'Pago'
  for update;

  if found then
    update transactions
    set value = resultado.value + p_valor,
        description = p_description
    where id = resultado.id
    returning * into resultado;
  else
    insert into transactions (user_id, type, category, description, value, due_date, payment_method, status)
    values (auth.uid(), 'Pagar', p_category, p_description, p_valor, p_due_date, 'Boleto', 'Pendente')
    returning * into resultado;
  end if;

  return resultado;
end;
$$;

grant execute on function public.upsert_encargo_consolidado(text, date, numeric, text) to authenticated;
