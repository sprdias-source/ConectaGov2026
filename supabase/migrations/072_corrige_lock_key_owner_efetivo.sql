-- ============================================================================
-- ConectaGov — Migração 072: corrige a chave do advisory lock do fechamento
-- de folha pra usar owner_efetivo, não auth.uid()
-- ============================================================================
-- Cole este script no SQL Editor do Supabase e clique em Run.
--
-- ACHADO DA AUDITORIA: upsert_encargo_consolidado (migration 068) usa um
-- advisory lock pra serializar chamadas concorrentes pra MESMA guia
-- (categoria + vencimento + usuário), evitando que fechar a folha de dois
-- colaboradores ao mesmo tempo crie duas guias em vez de somar numa só. Mas
-- a chave do lock usa `auth.uid()` diretamente — o uid de QUEM ESTÁ LOGADO.
-- O trigger da migration 041 (set_owner_efetivo_on_insert) normaliza
-- `user_id` na LINHA gravada pra owner_efetivo(auth.uid()), mas não mexe na
-- chave do lock em si: o dono da conta e um membro de equipe fechando a
-- MESMA guia ao mesmo tempo (cada um com seu próprio auth.uid()) obtêm
-- locks DIFERENTES, mesmo as duas chamadas acabando gravando na mesma linha
-- lógica (mesmo owner_efetivo) — reabrindo exatamente a corrida que a
-- migration 068 foi feita pra eliminar.
--
-- CORREÇÃO: usa owner_efetivo(auth.uid()) na chave do lock, igual ao que já
-- é gravado na linha — dono e membro de equipe fechando a mesma guia agora
-- sempre disputam o mesmo lock, não importa qual dos dois está logado.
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
  perform pg_advisory_xact_lock(hashtext(p_category || p_due_date::text || coalesce(owner_efetivo(auth.uid())::text, '')));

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
