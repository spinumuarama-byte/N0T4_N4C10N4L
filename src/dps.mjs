/**
 * Monta o XML do DPS (Declaração de Prestação de Serviços).
 *
 * A ordem dos elementos é obrigatória — o XSD define `sequence`, não `choice`.
 * A ordem aqui reproduz a dos XMLs que a Receita já aceitou em produção.
 * Mexer nela quebra a validação mesmo com todos os campos corretos.
 */

/** Escapa texto para XML. Razão social com "&" é comum: "HENRIQUES & CIA". */
function esc(valor) {
  return String(valor ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const tag = (nome, valor) => `<${nome}>${esc(valor)}</${nome}>`;

/** Só emite a tag quando há conteúdo: campo opcional vazio não deve ir no XML. */
const tagOpc = (nome, valor) =>
  valor === null || valor === undefined || String(valor).trim() === ""
    ? ""
    : tag(nome, String(valor).trim());

const soDigitos = (v) => String(v ?? "").replace(/\D/g, "");

/**
 * Id do infDPS: `DPS` + município(7) + tipo de inscrição(1) + inscrição(14) +
 * série(5) + número(15). Tipo 1 = CPF, 2 = CNPJ.
 */
export function montarIdDps({ municipio, cnpj, serie, numero }) {
  const mun = soDigitos(municipio).padStart(7, "0");
  const doc = soDigitos(cnpj).padStart(14, "0");
  const ser = String(serie).padStart(5, "0");
  const num = String(numero).padStart(15, "0");
  return `DPS${mun}2${doc}${ser}${num}`;
}

/** Data de hoje (AAAA-MM-DD) no fuso de São Paulo. */
export function hojeSP(agora = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
}

/**
 * Competência da nota: a data em que o serviço é reconhecido.
 *
 * Nunca pode ser posterior à emissão — a Receita recusa com E0015. Isso
 * acontece de verdade: serviço agendado para daqui a duas semanas, faturado
 * hoje. Nesse caso a competência é hoje, não o dia do serviço.
 */
export function competenciaValida(dataServico, agora = new Date()) {
  const hoje = hojeSP(agora);
  const servico = String(dataServico ?? "").slice(0, 10);
  if (!servico) return hoje;
  return servico > hoje ? hoje : servico;
}

/**
 * Data/hora com o fuso de São Paulo e o offset real daquele instante
 * (-03:00, ou -02:00 em horário de verão, se voltar a existir).
 */
export function dataHoraEmissao(agora = new Date()) {
  const partes = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(agora);
  const p = Object.fromEntries(partes.map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const minutos = Math.round((local - agora.getTime()) / 60000);
  const sinal = minutos >= 0 ? "+" : "-";
  const abs = Math.abs(minutos);
  const offset =
    `${sinal}${String(Math.floor(abs / 60)).padStart(2, "0")}:` +
    `${String(abs % 60).padStart(2, "0")}`;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
}

/**
 * Bloco do tomador.
 *
 * Pessoa física vai só com CPF e nome: o leiaute não exige endereço, e pedir
 * endereço de PF só para emitir nota é atrito desnecessário no cadastro.
 */
function blocoTomador(tomador) {
  const doc = soDigitos(tomador.documento ?? tomador.doc_fiscal);
  const inscricao = doc.length === 11 ? tag("CPF", doc) : tag("CNPJ", doc);
  const nome = tag("xNome", tomador.nome ?? tomador.razao_social);

  const temEndereco = doc.length === 14 && (tomador.logradouro || tomador.cep || tomador.municipio);
  if (!temEndereco) return `<toma>${inscricao}${nome}</toma>`;

  // Ordem do XSD: endNac (cMun, CEP), xLgr, nro, xCpl, xBairro.
  const endereco =
    `<end>` +
    `<endNac>${tag("cMun", soDigitos(tomador.municipio))}${tag("CEP", soDigitos(tomador.cep))}</endNac>` +
    tag("xLgr", tomador.logradouro) +
    tag("nro", tomador.numero) +
    tagOpc("xCpl", tomador.complemento) +
    tag("xBairro", tomador.bairro) +
    `</end>`;

  return `<toma>${inscricao}${nome}${endereco}</toma>`;
}

/**
 * Gera o XML do DPS, ainda sem assinatura.
 *
 * @param {import("./config.mjs").Configuracao} cfg  config normalizada
 * @param {object} p
 * @param {number} p.numero              número sequencial do DPS (nDPS)
 * @param {object} p.tomador             { documento, nome, cep, logradouro, numero, complemento, bairro, municipio }
 * @param {string} p.municipioPrestacao  código IBGE onde o serviço foi prestado
 * @param {number} p.valor               valor do serviço
 * @param {string} p.competencia         AAAA-MM-DD
 * @param {string} [p.descricao]         sobrescreve servico.descricao nesta nota
 */
export function montarDps(cfg, { numero, tomador, municipioPrestacao, valor, competencia, descricao }) {
  const { emitente, servico } = cfg;

  const id = montarIdDps({
    municipio: emitente.municipio,
    cnpj: emitente.cnpj,
    serie: emitente.serie,
    numero,
  });

  const prestador =
    `<prest>` +
    tag("CNPJ", emitente.cnpj) +
    tagOpc("fone", emitente.telefone) +
    tagOpc("email", emitente.email) +
    `<regTrib>` +
    tag("opSimpNac", emitente.regime.opSimpNac) +
    tag("regApTribSN", emitente.regime.regApTribSN) +
    tag("regEspTrib", emitente.regime.regEspTrib) +
    `</regTrib>` +
    `</prest>`;

  const blocoServico =
    `<serv>` +
    `<locPrest>${tag("cLocPrestacao", soDigitos(municipioPrestacao))}</locPrest>` +
    `<cServ>` +
    tag("cTribNac", servico.cTribNac) +
    tag("cTribMun", servico.cTribMun) +
    tag("xDescServ", descricao ?? servico.descricao) +
    tagOpc("cNBS", servico.cNBS) +
    `</cServ>` +
    `</serv>`;

  const valores =
    `<valores>` +
    `<vServPrest>${tag("vServ", Number(valor).toFixed(2))}</vServPrest>` +
    `<trib>` +
    `<tribMun>${tag("tribISSQN", servico.tribISSQN)}${tag("tpRetISSQN", servico.tpRetISSQN)}</tribMun>` +
    `<tribFed><piscofins>${tag("CST", servico.cstPisCofins)}${tag("tpRetPisCofins", servico.tpRetPisCofins)}</piscofins></tribFed>` +
    `<totTrib>${tag("pTotTribSN", servico.pTotTribSN)}</totTrib>` +
    `</trib>` +
    `</valores>`;

  const infDps =
    `<infDPS Id="${id}">` +
    tag("tpAmb", String(cfg.tpAmb)) +
    tag("dhEmi", dataHoraEmissao()) +
    tag("verAplic", cfg.verAplic) +
    tag("serie", String(emitente.serie)) +
    tag("nDPS", String(numero)) +
    tag("dCompet", competenciaValida(competencia)) +
    tag("tpEmit", "1") +
    (cfg.leiauteNT009 ? tag("finNFSe", cfg.finNFSe) : "") +
    tag("cLocEmi", emitente.municipio) +
    prestador +
    blocoTomador(tomador) +
    blocoServico +
    valores +
    `</infDPS>`;

  // A declaração de encoding é obrigatória: sem ela a Receita devolve E1229
  // "Xml não está utilizando codificação UTF-8".
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<DPS versao="1.01" xmlns="http://www.sped.fazenda.gov.br/nfse">${infDps}</DPS>`;

  return { xml, id };
}
