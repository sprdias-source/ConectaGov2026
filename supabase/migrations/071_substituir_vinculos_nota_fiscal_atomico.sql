-- ============================================================================
-- ConectaGov — Migração 071: substituição atômica dos vínculos de nota fiscal
-- ============================================================================
-- Cole este script no SQL Editor do Supabase e clique em Run.
--
-- ACHADO DA AUDITORIA: vincularTransacoes (useNotasFiscais.ts) troca o
-- conjunto de vínculos de uma nota fiscal fazendo, do lado do cliente, um
-- DELETE de todos os vínculos antigos seguido de um INSERT dos novos — dois
-- comandos separados, sem transação nem lock. Duas abas vinculando a MESMA
-- nota fiscal quase ao mesmo tempo podem intercalar: aba A apaga os
-- vínculos, aba B apaga (não encontra nada), aba A insere os dela, aba B
-- insere os dela — e, se os dois INSERTs colidirem na constraint unique de
-- transaction_id (um lançamento não pode estar vinculado a duas notas), o
-- segundo falha e a nota fica com ZERO vínculos, sem nenhum erro visível
-- (a function nem tinha onError/toast de falha).
--
-- CORREÇÃO: move a troca pra dentro do banco, numa function que faz o
-- DELETE+INSERT como uma única chamada — executando dentro da transação
-- implícita da própria function, elimina a janela em que um estado
-- intermediário (sem nenhum vínculo) fica visível pra outra sessão.
create or replace function public.substituir_vinculos_nota_fiscal(
  p_nota_fiscal_id uuid,
  p_transaction_ids uuid[]
)
returns void
language plpgsql
security invoker
as $$
begin
  delete from notas_fiscais_vinculos where nota_fiscal_id = p_nota_fiscal_id;

  if p_transaction_ids is not null and array_length(p_transaction_ids, 1) > 0 then
    -- user_id vai como auth.uid() e é normalizado pro dono efetivo pelo
    -- trigger trg_notas_fiscais_vinculos_owner_efetivo_insert (migration
    -- 069/041) — mesmo padrão que o INSERT feito direto do cliente já usava.
    insert into notas_fiscais_vinculos (user_id, nota_fiscal_id, transaction_id)
    select auth.uid(), p_nota_fiscal_id, t
    from unnest(p_transaction_ids) as t;
  end if;
end;
$$;

grant execute on function public.substituir_vinculos_nota_fiscal(uuid, uuid[]) to authenticated;
