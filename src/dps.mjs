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
 * Texto para campos do tipo TSString do leiaute (ex.: xInfComp).
 *
 * O padrão do XSD só aceita UMA linha e caracteres até U+00FF (Latin-1):
 * quebra de linha, travessão "–", aspas curvas e emoji reprovam a DPS — e
 * cada reprovação queima um número. Aqui: quebras viram " | ", pontuação
 * tipográfica vira a equivalente ASCII e o resto fora do Latin-1 cai.
 * Acentos do português (á, ç, õ…) estão no Latin-1 e passam intactos.
 */
export function textoLinhaUnica(valor, limite = 2000) {
  const t = String(valor ?? "")
    .normalize("NFC")
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/[\u2022\u25CF\u25AA]/g, "-")
    .replace(/\s*\r?\n\s*/g, " | ")
    .replace(/[\t\u00A0]+/g, " ")
    .replace(/[^\x20-\x7E\u00A1-\u00FF]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
  return t.slice(0, limite).trim();
}

/** Valor monetário do leiaute ("123.45"). */
const dinheiro = (v) => Number(v).toFixed(2);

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

/** Quanto recuar o `dhEmi` para nunca cair no futuro do servidor da Receita. */
const MARGEM_RELOGIO_MS = 90_000;

/**
 * Data/hora com o fuso de São Paulo e o offset real daquele instante
 * (-03:00, ou -02:00 em horário de verão, se voltar a existir).
 *
 * RECUA UMA MARGEM. A regra E0008 da Receita diz que `dhEmi` não pode ser
 * POSTERIOR à hora em que o servidor dela processa o documento -- ser
 * anterior é normal, é o caso esperado. Sem margem, mandar "agora" faz o
 * resultado depender de qual relógio está na frente: o nosso ou o da
 * Receita. Com os dois a segundos de distância, a emissão vira cara ou
 * coroa -- e quando perde, o número do DPS já foi consumido.
 *
 * 90 segundos absorvem desvio de relógio e a latência de assinar e enviar,
 * e não custam nada: a nota continua sendo do mesmo minuto para qualquer
 * efeito, e a competência (o mês) não se mexe.
 *
 * Passar um instante explícito desliga a margem -- os testes dependem de
 * poder fixar a hora e obter sempre o mesmo XML.
 */
export function dataHoraEmissao(agora = new Date(Date.now() - MARGEM_RELOGIO_MS)) {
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
 * @param {string} [p.descricao]         sobrescreve servico.descricao nesta nota (até 2000, aceita várias linhas)
 * @param {string} [p.informacoesComplementares] vai em infoCompl/xInfComp (uma linha, até 2000; ajustado por textoLinhaUnica)
 * @param {object} [p.tributos]           por nota: { pAliqISS, tpRetISSQN, tpRetPisCofins, vRetIRRF, vRetCSLL, vRetCP }
 */
export function montarDps(cfg, { numero, tomador, municipioPrestacao, valor, competencia, descricao, informacoesComplementares, tributos }) {
  const { emitente, servico } = cfg;
  const t = tributos ?? {};
  const naoOptante = emitente.regime.opSimpNac === "1";
  const infCompl = textoLinhaUnica(informacoesComplementares);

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
    tagOpc("regApTribSN", emitente.regime.regApTribSN) +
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
    // Ordem do XSD em TCServ: locPrest, cServ, comExt, obra, atvEvento, infoCompl.
    (infCompl ? `<infoCompl>${tag("xInfComp", infCompl)}</infoCompl>` : "") +
    `</serv>`;

  // ISS: ordem do XSD em TCTribMunicipal — tribISSQN, ..., tpRetISSQN, pAliq.
  const pAliqISS = t.pAliqISS != null && String(t.pAliqISS).trim() !== "" ? Number(String(t.pAliqISS).replace(",", ".")).toFixed(2) : servico.pAliqISS;
  const tribMun =
    `<tribMun>${tag("tribISSQN", servico.tribISSQN)}${tag("tpRetISSQN", String(t.tpRetISSQN ?? servico.tpRetISSQN))}` +
    `${naoOptante ? tagOpc("pAliq", pAliqISS) : ""}</tribMun>`;

  // PIS/COFINS e retenções federais. No Simples, o bloco de sempre (CST sem valores).
  const tpRetPisCofins = String(t.tpRetPisCofins ?? servico.tpRetPisCofins);
  let piscofins;
  if (naoOptante && servico.pAliqPis !== "" && servico.cstPisCofins !== "00") {
    const base = Number(valor);
    piscofins =
      `<piscofins>${tag("CST", servico.cstPisCofins)}${tag("vBCPisCofins", dinheiro(base))}` +
      `${tag("pAliqPis", servico.pAliqPis)}${tag("pAliqCofins", servico.pAliqCofins)}` +
      `${tag("vPis", dinheiro((base * Number(servico.pAliqPis)) / 100))}${tag("vCofins", dinheiro((base * Number(servico.pAliqCofins)) / 100))}` +
      `${tag("tpRetPisCofins", tpRetPisCofins)}</piscofins>`;
  } else {
    piscofins = `<piscofins>${tag("CST", servico.cstPisCofins)}${tag("tpRetPisCofins", tpRetPisCofins)}</piscofins>`;
  }
  const retencao = (nome, v) => (Number(v) > 0 ? tag(nome, dinheiro(v)) : "");
  const tribFed = `<tribFed>${piscofins}${retencao("vRetCP", t.vRetCP)}${retencao("vRetIRRF", t.vRetIRRF)}${retencao("vRetCSLL", t.vRetCSLL)}</tribFed>`;

  // Total aproximado de tributos: pTotTribSN no Simples; fora dele, percentuais ou indTotTrib 0.
  const totTrib = !naoOptante
    ? tag("pTotTribSN", servico.pTotTribSN)
    : servico.pTotTrib
      ? `<pTotTrib>${tag("pTotTribFed", servico.pTotTrib.fed)}${tag("pTotTribEst", servico.pTotTrib.est)}${tag("pTotTribMun", servico.pTotTrib.mun)}</pTotTrib>`
      : tag("indTotTrib", "0");

  const valores =
    `<valores>` +
    `<vServPrest>${tag("vServ", Number(valor).toFixed(2))}</vServPrest>` +
    `<trib>${tribMun}${tribFed}<totTrib>${totTrib}</totTrib></trib>` +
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
