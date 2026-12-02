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
 * @property {object} [emitente.regime]   padrão: Simples Nacional ME/EPP
 * @property {object} servico
 * @property {string} servico.cTribNac    código de tributação nacional
 * @property {string} servico.cTribMun    código do serviço no município
 * @property {string} servico.descricao
 * @property {string} [servico.cNBS]
 * @property {string} [servico.pTotTribSN] percentual total de tributos do SN
 * @property {object} certificado
 * @property {string} certificado.cert    certificado A1 em PEM
 * @property {string} certificado.key     chave privada em PEM
 * @property {string} [verAplic]          identifica seu sistema nos XMLs
 * @property {boolean} [leiauteNT009]     ver aviso no README
 */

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
      regime: Object.freeze({
        // 3 = Simples Nacional ME/EPP. Ver a limitação de regime no README.
        opSimpNac: String(e.regime?.opSimpNac ?? "3"),
        regApTribSN: String(e.regime?.regApTribSN ?? "1"),
        regEspTrib: String(e.regime?.regEspTrib ?? "0"),
      }),
    }),
    servico: Object.freeze({
      cTribNac: exigir(s.cTribNac, "servico.cTribNac"),
      cTribMun: exigir(s.cTribMun, "servico.cTribMun"),
      descricao: exigir(s.descricao, "servico.descricao"),
      cNBS: String(s.cNBS ?? "").trim(),
      pTotTribSN: String(s.pTotTribSN ?? "0.00"),
      tribISSQN: String(s.tribISSQN ?? "1"),
      tpRetISSQN: String(s.tpRetISSQN ?? "1"),
      cstPisCofins: String(s.cstPisCofins ?? "00"),
      tpRetPisCofins: String(s.tpRetPisCofins ?? "0"),
    }),
    certificado: Object.freeze({ cert, key }),
    verAplic: String(entrada.verAplic ?? "nfse-nacional").slice(0, 20),
    leiauteNT009: entrada.leiauteNT009 === true,
    finNFSe: String(entrada.finNFSe ?? "0"),
    /** Tempo limite das chamadas à Receita, em milissegundos. */
    timeoutMs: Number(entrada.timeoutMs ?? 60_000),
  });
}
