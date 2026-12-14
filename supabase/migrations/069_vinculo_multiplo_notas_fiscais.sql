-- ----------------------------------------------------------------------------
-- Vínculo múltiplo entre Nota Fiscal e Contas a Receber
-- ----------------------------------------------------------------------------
-- Até aqui, cada nota fiscal só vinculava a UM lançamento de Contas a
-- Receber (coluna transaction_id em notas_fiscais_emitidas). Caso real do
-- usuário: 6 mensalidades pagas mês a mês, mas uma única nota emitida só no
-- fim do contrato cobrindo o período inteiro — precisa vincular os 6
-- lançamentos a essa mesma nota pra conferência de pagamento.
--
-- O vínculo aqui é só rastreamento/conferência: o RBT12/DAS
-- (useSimplesNacional.ts) continua usando o valor e a competência da PRÓPRIA
-- nota fiscal, sem nenhuma relação com os lançamentos vinculados — é assim
-- que a Receita Federal também vê (a nota emitida define a competência da
-- base de cálculo, não os meses de serviço que ela consolida).
-- ----------------------------------------------------------------------------

create table if not exists notas_fiscais_vinculos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  nota_fiscal_id uuid not null references notas_fiscais_emitidas(id) on delete cascade,
  transaction_id uuid not null references transactions(id) on delete cascade,
  created_at timestamptz not null default now(),
  -- Mesma trava que já existia na coluna única: um lançamento não pode ficar
  -- vinculado a duas notas ao mesmo tempo (dobraria a receita na conferência
  -- de divergência).
  unique (transaction_id)
);

create index if not exists idx_notas_fiscais_vinculos_nota on notas_fiscais_vinculos(nota_fiscal_id);
create index if not exists idx_notas_fiscais_vinculos_transaction on notas_fiscais_vinculos(transaction_id);

-- Migra o vínculo único já existente pra tabela nova antes de remover a
-- coluna — sem isso, todo vínculo já feito pelo usuário se perderia.
insert into notas_fiscais_vinculos (user_id, nota_fiscal_id, transaction_id)
select user_id, id, transaction_id
from notas_fiscais_emitidas
where transaction_id is not null;

drop index if exists idx_notas_fiscais_emitidas_transaction;
alter table notas_fiscais_emitidas drop column if exists transaction_id;

-- Dono efetivo (acesso de equipe) e RLS — mesmo padrão das demais tabelas do
-- módulo Contábil (migration 051, ferramenta 'financeiro'). Sem trigger/
-- policy de update: a tabela só é criada (vincular) e apagada (desvincular),
-- nunca atualizada.
drop trigger if exists trg_notas_fiscais_vinculos_owner_efetivo_insert on notas_fiscais_vinculos;
create trigger trg_notas_fiscais_vinculos_owner_efetivo_insert
before insert on notas_fiscais_vinculos
for each row execute function set_owner_efetivo_on_insert();

alter table notas_fiscais_vinculos enable row level security;

drop policy if exists "select_team_notas_fiscais_vinculos" on notas_fiscais_vinculos;
create policy "select_team_notas_fiscais_vinculos" on notas_fiscais_vinculos for select
using (
  (user_id = owner_efetivo(auth.uid()))
  and (auth.uid() = user_id or tem_acesso(auth.uid(), 'financeiro', 'visualizacao'))
);

drop policy if exists "insert_team_notas_fiscais_vinculos" on notas_fiscais_vinculos;
create policy "insert_team_notas_fiscais_vinculos" on notas_fiscais_vinculos for insert
with check (
  (user_id = owner_efetivo(auth.uid()))
  and (auth.uid() = user_id or tem_acesso(auth.uid(), 'financeiro', 'edicao'))
);

drop policy if exists "delete_team_notas_fiscais_vinculos" on notas_fiscais_vinculos;
create policy "delete_team_notas_fiscais_vinculos" on notas_fiscais_vinculos for delete
using (
  (user_id = owner_efetivo(auth.uid()))
  and (auth.uid() = user_id or tem_acesso(auth.uid(), 'financeiro', 'edicao'))
);
