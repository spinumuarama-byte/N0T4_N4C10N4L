/**
 * Configuração do emissor: validada uma vez, na criação, e congelada.
 *
 * Nada aqui lê `process.env`. Quem usa a biblioteca decide de onde vêm os
 * valores — variável de ambiente, cofre de segredos, banco. Essa inversão é o
 * que permite o mesmo código servir vários CNPJs no mesmo processo.
 */

/**
 * Faixas de série por canal de emissão, do leiaute oficial (campo `serie`).
 *
 * Isto NÃO é sobre a empresa, é sobre por onde a nota sai. Emitir por API com
 * série da faixa do Emissor Web devolve E0010 — e queima o número, que não
 * pode ser reaproveitado.
 */
export const FAIXAS_SERIE = {
  aplicativoProprio: [1, 49999],
  emissorMovel: [50000, 69999],
  emissorWeb: [70000, 79999],
  transcricaoManual: [80000, 89999],
};

const ENDPOINTS = {
  producao: { sefin: "sefin.nfse.gov.br", adn: "adn.nfse.gov.br" },
  homologacao: {
    sefin: "sefin.producaorestrita.nfse.gov.br",
    adn: "adn.producaorestrita.nfse.gov.br",
  },
};

const exigir = (valor, nome) => {
  const v = String(valor ?? "").trim();
  if (!v) throw new Error(`nfse-nacional: configuração obrigatória ausente: ${nome}`);
  return v;
};

const digitos = (v) => String(v ?? "").replace(/\D/g, "");

/**
 * @typedef {object} Configuracao
 * @property {"producao"|"homologacao"} [ambiente]
 *   `homologacao` é o padrão de propósito: emitir de verdade tem que ser uma
 *   decisão explícita, não o que acontece por esquecimento.
 * @property {object} emitente
 * @property {string} emitente.cnpj
 * @property {string} emitente.municipio  código IBGE de 7 dígitos
 * @property {number} [emitente.serie]    padrão 1 (faixa de aplicativo próprio)
 * @property {string} [emitente.telefone]
 * @property {string} [emitente.email]
 * @property {string|object} [emitente.regime] "simples" (padrão), "mei", "presumido", "real" ou { opSimpNac, regApTribSN, regEspTrib }
 * @property {object} servico
 * @property {string} servico.cTribNac    código de tributação nacional
 * @property {string} [servico.cTribMun]  código do serviço no município (opcional: há municípios, como Maringá, que não usam)
 * @property {string} servico.descricao
 * @property {string} [servico.cNBS]
 * @property {string} [servico.pTotTribSN] percentual total de tributos do SN
 * @property {string} [servico.pAliqISS]  alíquota de ISS em % (fora do Simples)
 * @property {string} [servico.pAliqPis]  padrão 0.65 fora do Simples
 * @property {string} [servico.pAliqCofins] padrão 3.00 fora do Simples
 * @property {{fed: string, est?: string, mun: string}} [servico.pTotTrib] % aproximado de tributos (fora do Simples)
 * @property {object} certificado
 * @property {string} certificado.cert    certificado A1 em PEM
 * @property {string} certificado.key     chave privada em PEM
 * @property {string} [verAplic]          identifica seu sistema nos XMLs
 * @property {boolean} [leiauteNT009]     ver aviso no README
 */

/**
 * Regime do emitente. Aceita o objeto do leiaute ({ opSimpNac, regApTribSN,
 * regEspTrib }) ou um atalho: "simples" (padrão), "mei", "presumido", "real".
 *
 * Lucro Presumido e Lucro Real são "Não Optante" do Simples (opSimpNac 1): o
 * leiaute proíbe regApTribSN nesse caso, e o total de tributos deixa de ser o
 * pTotTribSN do Simples.
 */
const ATALHOS_REGIME = { simples: "3", mei: "2", presumido: "1", real: "1" };
function normalizarRegime(r) {
  const objeto = r && typeof r === "object" ? r : {};
  const atalho = typeof r === "string" ? ATALHOS_REGIME[r.toLowerCase()] ?? "?" : undefined;
  const opSimpNac = String(objeto.opSimpNac ?? atalho ?? "3");
  if (!["1", "2", "3"].includes(opSimpNac)) {
    throw new Error(`nfse-nacional: emitente.regime inválido (${JSON.stringify(r)}). Use "simples", "mei", "presumido", "real" ou { opSimpNac }.`);
  }
  return Object.freeze({
    opSimpNac,
    // Só existe para optantes do Simples (2 e 3); para Não Optante o leiaute não aceita a tag.
    regApTribSN: opSimpNac === "1" ? "" : String(objeto.regApTribSN ?? "1"),
    regEspTrib: String(objeto.regEspTrib ?? "0"),
  });
}

/** Percentual no formato do leiaute ("2.00"), ou "" quando ausente. */
const pct = (v) => (v === null || v === undefined || String(v).trim() === "" ? "" : Number(String(v).replace(",", ".")).toFixed(2));

export function normalizarConfig(entrada = {}) {
  const ambiente = entrada.ambiente === "producao" ? "producao" : "homologacao";
  const e = entrada.emitente ?? {};
  const s = entrada.servico ?? {};
  const c = entrada.certificado ?? {};

  const cert = exigir(c.cert, "certificado.cert");
  const key = exigir(c.key, "certificado.key");
  if (!cert.includes("-----BEGIN")) {
    throw new Error("nfse-nacional: certificado.cert não parece um PEM.");
  }
  if (!key.includes("-----BEGIN")) {
    throw new Error("nfse-nacional: certificado.key não parece um PEM.");
  }

  const cnpj = digitos(exigir(e.cnpj, "emitente.cnpj"));
  if (cnpj.length !== 14) {
    throw new Error("nfse-nacional: emitente.cnpj precisa ter 14 dígitos.");
  }
  const municipio = digitos(exigir(e.municipio, "emitente.municipio"));
  if (municipio.length !== 7) {
    throw new Error("nfse-nacional: emitente.municipio precisa ser o código IBGE de 7 dígitos.");
  }

  const serie = Number(e.serie ?? 1);
  const [min, max] = FAIXAS_SERIE.aplicativoProprio;
  if (!Number.isInteger(serie) || serie < min || serie > max) {
    throw new Error(
      `nfse-nacional: emitente.serie deve estar entre ${min} e ${max} ` +
        `(faixa de emissão por aplicativo próprio). A faixa 70000-79999 é ` +
        `exclusiva do Emissor Web e devolve E0010 por esta via.`,
    );
  }

  const regime = normalizarRegime(e.regime);
  const naoOptante = regime.opSimpNac === "1";
  const pTotTrib = s.pTotTrib
    ? Object.freeze({ fed: pct(s.pTotTrib.fed ?? s.pTotTrib.federal), est: pct(s.pTotTrib.est ?? s.pTotTrib.estadual ?? 0), mun: pct(s.pTotTrib.mun ?? s.pTotTrib.municipal) })
    : null;

  return Object.freeze({
    ambiente,
    /** tpAmb do XML: 1 = produção, 2 = produção restrita. */
    tpAmb: ambiente === "producao" ? 1 : 2,
    endpoint: ENDPOINTS[ambiente],
    emitente: Object.freeze({
      cnpj,
      municipio,
      serie,
      telefone: digitos(e.telefone ?? ""),
      email: String(e.email ?? "").trim(),
      regime,
    }),
    servico: Object.freeze({
      cTribNac: exigir(s.cTribNac, "servico.cTribNac"),
      // Opcional no leiaute (minOccurs=0): vários municípios não têm código próprio e a nota sai só com o nacional.
      cTribMun: String(s.cTribMun ?? "").trim(),
      descricao: exigir(s.descricao, "servico.descricao"),
      cNBS: String(s.cNBS ?? "").trim(),
      pTotTribSN: String(s.pTotTribSN ?? "0.00"),
      tribISSQN: String(s.tribISSQN ?? "1"),
      tpRetISSQN: String(s.tpRetISSQN ?? "1"),
      // Alíquota de ISS (%). Opcional: muitos municípios aplicam a cadastrada na Sefin.
      pAliqISS: pct(s.pAliqISS),
      // PIS/COFINS: no Simples vai CST 00 sem valores (como sempre foi). Fora do
      // Simples o padrão é o regime cumulativo do Lucro Presumido: CST 01,
      // PIS 0,65% e COFINS 3,00% sobre o valor do serviço.
      cstPisCofins: String(s.cstPisCofins ?? (naoOptante ? "01" : "00")),
      pAliqPis: naoOptante ? pct(s.pAliqPis ?? "0.65") : "",
      pAliqCofins: naoOptante ? pct(s.pAliqCofins ?? "3.00") : "",
      tpRetPisCofins: String(s.tpRetPisCofins ?? "0"),
      // Total aproximado de tributos (Lei 12.741). Fora do Simples: percentuais
      // federal/estadual/municipal, ou nada (indTotTrib 0) quando não informado.
      pTotTrib,
    }),
    certificado: Object.freeze({ cert, key }),
    verAplic: String(entrada.verAplic ?? "nfse-nacional").slice(0, 20),
    leiauteNT009: entrada.leiauteNT009 === true,
    finNFSe: String(entrada.finNFSe ?? "0"),
    /** Tempo limite das chamadas à Receita, em milissegundos. */
    timeoutMs: Number(entrada.timeoutMs ?? 60_000),
  });
}
