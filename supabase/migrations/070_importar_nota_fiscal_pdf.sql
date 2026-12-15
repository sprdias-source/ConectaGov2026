-- ============================================================================
-- ConectaGov — Migração 070: importar nota fiscal por PDF (leitura com IA)
-- ============================================================================
-- Cole este script no SQL Editor do Supabase e clique em Run.
-- Roda DEPOIS do script 069.
--
-- Dá suporte ao botão "Importar PDF" em Notas Fiscais Emitidas: o usuário
-- sobe o PDF da nota, uma Edge Function (Extrair-nota-fiscal) lê o
-- documento com IA e pré-preenche o lançamento pra revisão antes de
-- confirmar.
--
-- 1) Reaproveita a tabela de anexos genérica (attached_files) pra guardar o
--    PDF da nota — precisa liberar um novo entity_type ('nota_fiscal') e
--    uma nova category ('Nota Fiscal') nas restrições de CHECK. Mesma
--    técnica das migrações 013 (entity_type) e 015/060 (category): acha o
--    nome real da constraint em vez de assumir um nome fixo.
do $$
declare
  nome_constraint text;
begin
  select con.conname into nome_constraint
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_attribute att on att.attrelid = rel.oid and att.attnum = any(con.conkey)
  where rel.relname = 'attached_files' and con.contype = 'c' and att.attname = 'entity_type';
  if nome_constraint is not null then
    execute format('alter table attached_files drop constraint %I', nome_constraint);
  end if;
end $$;

alter table attached_files add constraint attached_files_entity_type_check
  check (entity_type in ('licitacao', 'contrato', 'recibo', 'cliente', 'funcionario', 'empenho', 'oportunidade', 'nota_fiscal'));

do $$
declare
  nome_constraint text;
begin
  select con.conname into nome_constraint
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_attribute att on att.attrelid = rel.oid and att.attnum = any(con.conkey)
  where rel.relname = 'attached_files' and con.contype = 'c' and att.attname = 'category';
  if nome_constraint is not null then
    execute format('alter table attached_files drop constraint %I', nome_constraint);
  end if;
end $$;

alter table attached_files add constraint attached_files_category_check
  check (category in (
    'Edital', 'Termo de Referência', 'Contrato', 'Recibo', 'Certidão', 'Outro',
    'Checklist', 'Proposta', 'Proposta Readequada', 'Declaração',
    'Modelo Portal Compras', 'Empenho', 'Ata de Sessão',
    'Proposta Readequada (versão anterior)', 'Nota Fiscal'
  ));

-- 2) Novas colunas em notas_fiscais_emitidas pra acompanhar a leitura por
--    IA — guardadas na própria linha (criada como rascunho assim que o PDF
--    é enviado) em vez de uma tabela de status separada, já que só existe
--    UMA extração por nota.
alter table notas_fiscais_emitidas add column if not exists extracao_status text check (extracao_status in ('processando', 'concluido', 'erro'));
alter table notas_fiscais_emitidas add column if not exists extracao_erro text;
-- Nome do cliente tal como a IA leu no PDF — mostrado na revisão quando não
-- bate com nenhum cliente cadastrado (client_id fica null), pra o usuário
-- escolher o cliente certo manualmente em vez de só ver "sem cliente".
alter table notas_fiscais_emitidas add column if not exists cliente_nome_extraido text;
