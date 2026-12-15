// Data de hoje no fuso de Brasília, não em UTC — os robôs de certidão rodam
// sob demanda, a qualquer hora do dia. new Date().toISOString() reflete o
// calendário UTC: perto da meia-noite em Brasília (21h BRT = 00h UTC do dia
// seguinte) "hoje" virava amanhã, fazendo a certidão sair com data de
// emissão (e, por tabela, de validade) um dia à frente do real. Mesmo ajuste
// já usado em resumo-diario-vencimentos/index.ts.
export function hojeBrasil(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
}

// dataEmissao = hoje no fuso de Brasília; dataValidade = dataEmissao +
// diasValidade. A validade é uma estimativa por prazo fixo típico do órgão
// (não é lida da data real impressa no documento emitido — os robôs não
// extraem texto do PDF/página de resultado hoje, só capturam o arquivo
// final) — caso o órgão emita com prazo diferente do padrão, a validade
// aqui pode não bater com a do documento.
export function calcularEmissaoEValidade(diasValidade: number): { dataEmissao: string; dataValidade: string } {
  const dataEmissao = hojeBrasil()
  const [y, m, d] = dataEmissao.split('-').map(Number)
  const validade = new Date(y, m - 1, d + diasValidade)
  const dataValidade = `${validade.getFullYear()}-${String(validade.getMonth() + 1).padStart(2, '0')}-${String(validade.getDate()).padStart(2, '0')}`
  return { dataEmissao, dataValidade }
}
