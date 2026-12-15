// Edge Function: Extrair-nota-fiscal
//
// Recebe { notaFiscalId }, marca a extração como "processando" (já feito
// pelo frontend ao criar o rascunho) e devolve a resposta IMEDIATAMENTE — o
// trabalho pesado roda em SEGUNDO PLANO via EdgeRuntime.waitUntil(), mesmo
// padrão de Extrair-itens-edital.
//
// Lê o PDF da nota fiscal (anexado em attached_files, entity_type
// 'nota_fiscal') e extrai número, data de emissão, valor, descrição e nome
// do cliente/tomador do serviço, gravando direto nas colunas da própria
// linha de notas_fiscais_emitidas (criada como rascunho pelo frontend antes
// de chamar esta function) — sem tabela de status separada, já que só existe
// UMA extração por nota.
//
// FALLBACK EM 3 NÍVEIS (mesmo padrão de Extrair-itens-edital): Gemini (1ª
// chave) e Gemini (2ª chave) correm em paralelo via Promise.any; Mistral
// Document AI só entra depois que as duas chaves do Gemini já falharam.
//
// VARIÁVEIS DE AMBIENTE NECESSÁRIAS (Supabase → Edge Functions → Secrets):
// - GEMINI_API_KEY: chave da API do Google AI Studio
// - GEMINI_API_KEY_2: opcional — 2º nível de fallback
// - MISTRAL_API_KEY: opcional — 3º nível de fallback
// - SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já vêm injetadas
//   automaticamente pelo Supabase em toda Edge Function.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY')!
const GEMINI_API_KEY_2 = Deno.env.get('GEMINI_API_KEY_2')
const GOOGLE_CLIENT_ID = Deno.env.get('GOOGLE_DRIVE_CLIENT_ID')
const GOOGLE_CLIENT_SECRET = Deno.env.get('GOOGLE_DRIVE_CLIENT_SECRET')
const GOOGLE_REFRESH_TOKEN = Deno.env.get('GOOGLE_DRIVE_REFRESH_TOKEN')
const DRIVE_PREFIX = 'gdrive:'
const MISTRAL_API_KEY = Deno.env.get('MISTRAL_API_KEY')

// Embutido aqui em vez de importado de ../_shared/googleDrive.ts: essa
// function é colada manualmente no Dashboard do Supabase (um arquivo por
// vez), e o bundler do editor não enxerga pastas irmãs fora da function —
// só o deploy via CLI/git, que envia o repositório inteiro de uma vez, é que
// consegue resolver esse import. Fica autossuficiente de propósito.
async function obterAccessTokenDrive(signal: AbortSignal): Promise<string> {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
    throw new Error('Credenciais do Google Drive não configuradas nesta function (GOOGLE_DRIVE_CLIENT_ID/CLIENT_SECRET/REFRESH_TOKEN).')
  }
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    refresh_token: GOOGLE_REFRESH_TOKEN,
    grant_type: 'refresh_token',
  })
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    signal,
  })
  if (!res.ok) throw new Error(`Falha ao renovar o acesso ao Google Drive: ${await res.text()}`)
  const data = await res.json()
  return data.access_token as string
}

async function baixarAnexo(supabase: ReturnType<typeof createClient>, storagePath: string, signal: AbortSignal): Promise<Response> {
  if (storagePath.startsWith(DRIVE_PREFIX)) {
    const driveFileId = storagePath.slice(DRIVE_PREFIX.length)
    const accessToken = await obterAccessTokenDrive(signal)
    return fetch(`https://www.googleapis.com/drive/v3/files/${driveFileId}?alt=media`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    })
  }
  const { data: signedUrlData, error: signedUrlError } = await supabase.storage
    .from('client-documents')
    .createSignedUrl(storagePath, 300)
  if (signedUrlError || !signedUrlData) throw new Error('Não foi possível gerar a URL do arquivo no Storage')
  return fetch(signedUrlData.signedUrl, { signal })
}

// Fixo em 3.5 (não 'gemini-flash-latest' nem '2.5-flash') — mesmo aviso das
// outras functions de análise: o Google já aposentou o 2.5 Flash sem aviso
// prévio. Se isso voltar a acontecer com o 3.5, troque pro sucessor atual —
// nunca pro alias 'gemini-flash-latest' (cota gratuita de só 20/dia).
const GEMINI_MODEL = 'gemini-3.5-flash'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

type Supa = ReturnType<typeof createClient>
type Anexo = { id: string; name: string; storage_path: string; mime_type: string | null; size_bytes: number | null }

type NotaExtraida = { numero: string; dataEmissao: string; valor: number; descricao: string; clienteNome: string }

const NOTA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    numero: { type: 'STRING' },
    dataEmissao: { type: 'STRING' },
    valor: { type: 'NUMBER' },
    descricao: { type: 'STRING' },
    clienteNome: { type: 'STRING' },
  },
  required: ['numero', 'dataEmissao', 'valor', 'descricao', 'clienteNome'],
}

// Mesmo formato de NOTA_SCHEMA, em JSON Schema padrão — usado no fallback
// via Mistral Document AI (modo "json_schema" estrito).
const NOTA_SCHEMA_MISTRAL = {
  type: 'object',
  properties: {
    numero: { type: 'string' },
    dataEmissao: { type: 'string' },
    valor: { type: 'number' },
    descricao: { type: 'string' },
    clienteNome: { type: 'string' },
  },
  required: ['numero', 'dataEmissao', 'valor', 'descricao', 'clienteNome'],
  additionalProperties: false,
}

const PROMPT = `Você é um assistente que lê notas fiscais de serviço (NFS-e) brasileiras e extrai os dados dela num JSON com o schema fornecido.

Extraia:
- numero: o número da nota fiscal, exatamente como impresso no documento (inclua a série, se houver, separada por espaço ou barra).
- dataEmissao: a data de emissão da nota, no formato AAAA-MM-DD.
- valor: o valor total/líquido da nota, em reais, só o número (sem "R$", sem separador de milhar — use ponto como separador decimal).
- descricao: um resumo curto do serviço prestado, como descrito na discriminação dos serviços da nota.
- clienteNome: o nome (razão social) do TOMADOR do serviço — a empresa ou pessoa que contratou/recebeu o serviço. Nunca o prestador que emitiu a nota.

Se algum campo não estiver legível ou não existir no documento, deixe-o como string vazia (ou 0 pro valor) — nunca invente um dado que não esteja no documento.`

async function uploadParaGemini(fileStream: ReadableStream<Uint8Array>, sizeBytes: number, mimeType: string, displayName: string, apiKey: string, signal: AbortSignal) {
  const startRes = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${apiKey}`, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(sizeBytes),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
    signal,
  })
  if (!startRes.ok) throw new Error(`Falha ao iniciar upload no Gemini: ${await startRes.text()}`)
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  if (!uploadUrl) throw new Error('Gemini não retornou a URL de upload')

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(sizeBytes),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: fileStream,
    signal,
    // @ts-expect-error: 'duplex' é exigido pelo fetch quando o body é uma stream, mas ainda não está no lib.dom.d.ts do TS
    duplex: 'half',
  })
  if (!uploadRes.ok) throw new Error(`Falha ao enviar "${displayName}" pro Gemini: ${await uploadRes.text()}`)
  const uploaded = await uploadRes.json()

  let file = uploaded.file
  let tentativas = 0
  while (file.state === 'PROCESSING' && tentativas < 50 && !signal.aborted) {
    await new Promise((r) => setTimeout(r, 2000))
    const checkRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}?key=${apiKey}`, { signal })
    file = await checkRes.json()
    tentativas++
  }
  if (file.state !== 'ACTIVE') {
    await apagarArquivoGemini(file.name, apiKey)
    throw new Error(`"${displayName}" não ficou pronto no Gemini (estado: ${file.state})`)
  }

  return file as { name: string; uri: string }
}

async function fetchComRetry(url: string, init: RequestInit, signal: AbortSignal, tentativas = 2): Promise<Response> {
  let ultimoErro: unknown
  let ultimaResposta: Response | undefined
  for (let i = 0; i < tentativas; i++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    try {
      const res = await fetch(url, { ...init, signal })
      if (res.ok) return res
      if (res.status < 500 && res.status !== 429) return res
      const corpo = await res.text()
      if (res.status === 429 && corpo.includes('PerDay')) {
        return new Response(corpo, { status: res.status, statusText: res.statusText, headers: res.headers })
      }
      ultimaResposta = new Response(corpo, { status: res.status, statusText: res.statusText, headers: res.headers })
      ultimoErro = new Error(`HTTP ${res.status}: ${corpo}`)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err
      ultimaResposta = undefined
      ultimoErro = err
    }
    if (i < tentativas - 1) {
      console.warn(`[retry] Gemini falhou (tentativa ${i + 1}/${tentativas}), tentando de novo em breve...`, ultimoErro)
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i))
    }
  }
  if (ultimaResposta) return ultimaResposta
  throw ultimoErro instanceof Error ? ultimoErro : new Error(String(ultimoErro))
}

async function apagarArquivoGemini(fileName: string, apiKey: string) {
  try {
    await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${apiKey}`, { method: 'DELETE' })
  } catch {
    // best-effort — o Gemini expira arquivos sozinho depois de um tempo
  }
}

// Mesmo limite de Extrair-itens-edital: documentos de até ~15MB vão inline no
// corpo da requisição (rápido); só os poucos casos maiores passam pelo
// upload assíncrono do Files API. Uma nota fiscal é sempre 1-2 páginas, então
// na prática isso quase nunca é exercitado, mas mantém o mesmo teto por
// segurança.
const LIMITE_INLINE_BYTES = 15 * 1024 * 1024

function bytesParaBase64(bytes: Uint8Array): string {
  let binario = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binario += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binario)
}

async function baixarBytes(supabase: Supa, anexo: Anexo, signal: AbortSignal): Promise<Uint8Array> {
  const downloadRes = await baixarAnexo(supabase, anexo.storage_path, signal)
  if (!downloadRes.ok || !downloadRes.body) throw new Error(`Falha ao baixar "${anexo.name}" do Storage/Drive`)
  return new Uint8Array(await downloadRes.arrayBuffer())
}

async function processarDocumento(supabase: Supa, doc: Anexo, signal: AbortSignal) {
  const downloadRes = await baixarAnexo(supabase, doc.storage_path, signal)
  if (!downloadRes.ok || !downloadRes.body) throw new Error(`Falha ao baixar "${doc.name}" do Storage/Drive`)

  const mimeType = doc.mime_type || 'application/pdf'
  const sizeBytes = doc.size_bytes ?? Number(downloadRes.headers.get('content-length') ?? 0)
  if (!sizeBytes) throw new Error(`Não foi possível determinar o tamanho de "${doc.name}"`)

  if (sizeBytes <= LIMITE_INLINE_BYTES) {
    const bytes = new Uint8Array(await downloadRes.arrayBuffer())
    return { bytes, mimeType }
  }
  return { bytes: null, mimeType, sizeBytes, stream: downloadRes.body }
}

async function tentarExtracaoComGemini(supabase: Supa, doc: Anexo, apiKey: string, signal: AbortSignal): Promise<Response> {
  const processado = await processarDocumento(supabase, doc, signal)
  const arquivosGeminiParaApagar: string[] = []
  let filePart: Record<string, unknown>
  if (processado.bytes) {
    filePart = { inline_data: { mime_type: processado.mimeType, data: bytesParaBase64(processado.bytes) } }
  } else {
    const geminiFile = await uploadParaGemini(processado.stream!, processado.sizeBytes!, processado.mimeType, doc.name, apiKey, signal)
    arquivosGeminiParaApagar.push(geminiFile.name)
    filePart = { file_data: { mime_type: processado.mimeType, file_uri: geminiFile.uri } }
  }

  const genRes = await fetchComRetry(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [filePart, { text: PROMPT }] }],
        generationConfig: {
          response_mime_type: 'application/json',
          response_schema: NOTA_SCHEMA,
          maxOutputTokens: 2048,
        },
      }),
    },
    signal,
  )

  for (const nome of arquivosGeminiParaApagar) apagarArquivoGemini(nome, apiKey) // não precisa esperar terminar

  return genRes
}

async function fetchMistralComRetry(body: unknown, signal: AbortSignal, tentativas = 3): Promise<Response> {
  let res: Response
  for (let i = 0; i < tentativas; i++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    res = await fetch('https://api.mistral.ai/v1/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${MISTRAL_API_KEY}` },
      body: JSON.stringify(body),
      signal,
    })
    if (res.ok || res.status !== 429) return res
    if (i < tentativas - 1) {
      console.warn(`[retry] Mistral em rate limit (tentativa ${i + 1}/${tentativas}), tentando de novo em breve...`)
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i))
    }
  }
  return res!
}

async function tentarFallbackMistral(supabase: Supa, doc: Anexo, signal: AbortSignal): Promise<NotaExtraida> {
  if (!MISTRAL_API_KEY) {
    throw new Error('MISTRAL_API_KEY não configurada nesta function — sem fallback disponível.')
  }
  const bytes = await baixarBytes(supabase, doc, signal)
  const base64 = bytesParaBase64(bytes)
  const res = await fetchMistralComRetry({
    model: 'mistral-ocr-latest',
    document: { type: 'document_url', document_url: `data:application/pdf;base64,${base64}` },
    document_annotation_format: {
      type: 'json_schema',
      json_schema: { name: 'nota_fiscal', schema: NOTA_SCHEMA_MISTRAL, strict: true },
    },
    document_annotation_prompt: PROMPT,
  }, signal)
  if (!res.ok) throw new Error(`Falha ao extrair a nota com Mistral: ${await res.text()}`)
  const data = await res.json()
  if (!data.document_annotation) throw new Error('Mistral não retornou document_annotation')
  return JSON.parse(data.document_annotation) as NotaExtraida
}

// Mesmo teto de Extrair-itens-edital — deixa ~15s de folga antes do teto real
// do plano (~150s no Free/Hobby). Uma nota fiscal (1-2 páginas) deve ser bem
// mais rápida que isso na prática.
const LIMITE_EXECUCAO_MS = 135_000

async function comLimiteDeTempo<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(
        'A leitura da nota fiscal demorou mais do que o tempo de execução disponível no plano atual do Supabase — tente novamente.'
      ))
    }, LIMITE_EXECUCAO_MS)
  })
  try {
    return await Promise.race([fn(controller.signal), timeout])
  } finally {
    clearTimeout(timer!)
  }
}

type TentativaResultado = { nota: NotaExtraida; provedor: 'gemini' | 'gemini-2' | 'mistral' }

async function processarRespostaGemini(genRes: Response, provedor: 'gemini' | 'gemini-2'): Promise<TentativaResultado> {
  if (genRes.status === 429 || genRes.status >= 500) {
    const motivo = genRes.status === 429
      ? 'cota diária esgotada (RESOURCE_EXHAUSTED/PerDay)'
      : `servidor sobrecarregado (HTTP ${genRes.status})`
    throw new Error(`Gemini (${provedor}) indisponível: ${motivo}`)
  }
  if (!genRes.ok) {
    throw new Error(`Falha ao ler a nota com Gemini (${provedor}): ${await genRes.text()}`)
  }
  const genData = await genRes.json()
  const textoResposta = genData.candidates?.[0]?.content?.parts?.[0]?.text
  if (!textoResposta) {
    throw new Error(`Gemini (${provedor}) não retornou conteúdo na leitura`)
  }
  try {
    const nota = JSON.parse(textoResposta) as NotaExtraida
    return { nota, provedor }
  } catch (parseErr) {
    const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr)
    throw new Error(`Gemini (${provedor}) retornou uma resposta em formato inválido: ${parseMsg}`, { cause: parseErr })
  }
}

// Mesma corrida em paralelo de Extrair-itens-edital: Gemini (1 ou 2 chaves)
// via Promise.any primeiro; Mistral só entra DEPOIS que todas as chaves do
// Gemini já falharam.
async function realizarExtracao(supabase: Supa, doc: Anexo, signal: AbortSignal): Promise<{ nota: NotaExtraida; provedor: string }> {
  const pistasGemini: Promise<TentativaResultado>[] = [
    tentarExtracaoComGemini(supabase, doc, GEMINI_API_KEY, signal).then((r) => processarRespostaGemini(r, 'gemini')),
  ]
  if (GEMINI_API_KEY_2) {
    pistasGemini.push(tentarExtracaoComGemini(supabase, doc, GEMINI_API_KEY_2, signal).then((r) => processarRespostaGemini(r, 'gemini-2')))
  }

  try {
    return await Promise.any(pistasGemini)
  } catch (erroGemini) {
    if (!MISTRAL_API_KEY) {
      const erros = erroGemini instanceof AggregateError ? erroGemini.errors : [erroGemini]
      const mensagens = erros.map((e) => (e instanceof Error ? e.message : String(e))).join(' | ')
      throw new Error(`Nenhuma das fontes de IA configuradas conseguiu concluir a leitura: ${mensagens}`, { cause: erroGemini })
    }
    try {
      const nota = await tentarFallbackMistral(supabase, doc, signal)
      return { nota, provedor: 'mistral' }
    } catch (erroMistral) {
      const errosGemini = erroGemini instanceof AggregateError ? erroGemini.errors : [erroGemini]
      const mensagens = [...errosGemini, erroMistral].map((e) => (e instanceof Error ? e.message : String(e))).join(' | ')
      throw new Error(`Nenhuma das fontes de IA configuradas conseguiu concluir a leitura: ${mensagens}`, { cause: erroMistral })
    }
  }
}

// Só grava data_emissao/competencia quando a IA devolveu um AAAA-MM-DD válido
// — senão mantém a data-placeholder (hoje) que o frontend já gravou ao criar
// o rascunho, deixando pro usuário corrigir na revisão em vez de gravar uma
// data quebrada que ele pode nem notar.
const DATA_ISO_REGEX = /^\d{4}-\d{2}-\d{2}$/

// Fragmento curto demais (ex: "Ltda" sozinho, por erro de OCR) não é
// confiável o bastante pra autoatribuir um cliente de qualquer jeito — nem
// como correspondência exata, nem parcial.
const TAMANHO_MINIMO_NOME_CLIENTE = 5

async function buscarClienteCorrespondente(supabase: Supa, ownerId: string, nomeExtraido: string): Promise<string | null> {
  const nome = nomeExtraido.trim()
  if (nome.length < TAMANHO_MINIMO_NOME_CLIENTE) return null

  const normaliza = (s: string) => s.trim().toLowerCase()
  const nomeNorm = normaliza(nome)

  const { data: clientes } = await supabase.from('clients').select('id, name').eq('user_id', ownerId)
  if (!clientes || clientes.length === 0) return null

  const exatos = clientes.filter((c) => normaliza(c.name as string) === nomeNorm)
  if (exatos.length === 1) return exatos[0].id as string

  // Combinação parcial SIMÉTRICA: tanto o nome salvo contido no extraído
  // (ex: PDF trouxe "Prefeitura Municipal de Vacaria - Secretaria de Obras"
  // e o cliente está cadastrado só como "Prefeitura Municipal de Vacaria")
  // quanto o extraído contido no salvo (nome lido do PDF mais curto que o
  // cadastro) — só a 1ª direção era conferida antes, deixando passar
  // exatamente o caso mais comum (PDF mais verboso que o cadastro) ao
  // contrário. TAMANHO_MINIMO_NOME_CLIENTE também filtra o lado do nome
  // cadastrado, pra um cliente com nome curto não "engolir" qualquer PDF
  // cujo nome do tomador o contenha.
  const parciais = clientes.filter((c) => {
    const candidatoNorm = normaliza(c.name as string)
    if (candidatoNorm.length < TAMANHO_MINIMO_NOME_CLIENTE) return false
    return candidatoNorm.includes(nomeNorm) || nomeNorm.includes(candidatoNorm)
  })
  if (parciais.length === 1) return parciais[0].id as string
  return null
}

async function processarExtracao(supabase: Supa, notaFiscalId: string, ownerId: string, doc: Anexo) {
  const tInicio = Date.now()
  try {
    const { nota, provedor } = await comLimiteDeTempo((signal) => realizarExtracao(supabase, doc, signal))

    console.log(`[Extrair-nota-fiscal] Leitura concluída via ${provedor} em ${Date.now() - tInicio}ms.`)

    const clienteId = nota.clienteNome ? await buscarClienteCorrespondente(supabase, ownerId, nota.clienteNome) : null

    const atualizacao: Record<string, unknown> = {
      numero: nota.numero || null,
      valor: typeof nota.valor === 'number' && nota.valor > 0 ? nota.valor : 0,
      descricao: nota.descricao || null,
      cliente_nome_extraido: nota.clienteNome || null,
      client_id: clienteId,
      extracao_status: 'concluido',
      extracao_erro: null,
      updated_at: new Date().toISOString(),
    }
    if (DATA_ISO_REGEX.test(nota.dataEmissao)) {
      atualizacao.data_emissao = nota.dataEmissao
      atualizacao.competencia = nota.dataEmissao.slice(0, 7)
    }

    await supabase.from('notas_fiscais_emitidas').update(atualizacao).eq('id', notaFiscalId)
  } catch (err) {
    const mensagem = err instanceof Error ? err.message : String(err)
    console.error(`Erro ao ler a nota fiscal (segundo plano) após ${Date.now() - tInicio}ms:`, mensagem)
    await supabase.from('notas_fiscais_emitidas').update({ extracao_status: 'erro', extracao_erro: mensagem, updated_at: new Date().toISOString() }).eq('id', notaFiscalId)
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

  try {
    const { notaFiscalId } = await req.json()
    if (!notaFiscalId) return json({ error: 'notaFiscalId é obrigatório' }, 400)

    const authHeader = req.headers.get('Authorization')
    const jwt = authHeader?.replace('Bearer ', '')
    if (!jwt) return json({ error: 'Não autenticado' }, 401)
    const { data: { user }, error: userError } = await supabase.auth.getUser(jwt)
    if (userError || !user) return json({ error: 'Não autenticado' }, 401)

    const { data: ownerId, error: ownerError } = await supabase.rpc('owner_efetivo', { usuario_id: user.id })
    if (ownerError || !ownerId) return json({ error: 'Não foi possível identificar a conta do usuário' }, 500)

    const { data: nota, error: notaError } = await supabase
      .from('notas_fiscais_emitidas')
      .select('id, user_id')
      .eq('id', notaFiscalId)
      .single()
    if (notaError || !nota) return json({ error: 'Nota fiscal não encontrada' }, 404)
    if (nota.user_id !== ownerId) return json({ error: 'Sem permissão para esta nota fiscal' }, 403)

    const { data: anexo, error: anexoError } = await supabase
      .from('attached_files')
      .select('id, name, storage_path, mime_type, size_bytes')
      .eq('entity_type', 'nota_fiscal')
      .eq('entity_id', notaFiscalId)
      .eq('category', 'Nota Fiscal')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (anexoError) throw anexoError
    if (!anexo) return json({ error: 'Nenhum PDF anexado a esta nota fiscal' }, 400)

    await supabase.from('notas_fiscais_emitidas').update({ extracao_status: 'processando', extracao_erro: null, updated_at: new Date().toISOString() }).eq('id', notaFiscalId)

    // @ts-expect-error: EdgeRuntime é global no runtime do Supabase, não existe no lib.dom.d.ts do TypeScript
    EdgeRuntime.waitUntil(processarExtracao(supabase, notaFiscalId, ownerId, anexo as Anexo))

    return json({ started: true })
  } catch (err) {
    const mensagem = err instanceof Error ? err.message : String(err)
    console.error('Erro ao iniciar a leitura da nota fiscal:', mensagem)
    return json({ success: false, error: mensagem }, 500)
  }
})
