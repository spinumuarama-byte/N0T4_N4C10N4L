import { FAIXAS_SERIE } from "./config.mjs";
import { competenciaValida, hojeSP, textoLinhaUnica } from "./dps.mjs";

/**
 * Regras de negócio da Receita conferidas ANTES de enviar.
 *
 * POR QUE ISSO EXISTE: cada DPS recusada queima um número que não pode ser
 * reaproveitado — a Receita trata número repetido como duplicidade (E0014).
 * Descobrir regra por rejeição custa um furo na numeração por erro.
 *
 * As regras vêm do Anexo I oficial (aba "RN DPS_NFS-e", 429 regras com código
 * de erro) e do leiaute. Só entram aqui as que dá para conferir sem consultar
 * a Receita; o resto continua sendo validado por ela.
 */

function digitosValidosCpf(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const dv = (ate) => {
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += Number(cpf[i]) * (ate + 1 - i);
    const r = 11 - (soma % 11);
    return r >= 10 ? 0 : r;
  };
  return dv(9) === Number(cpf[9]) && dv(10) === Number(cpf[10]);
}

function digitosValidosCnpj(cnpj) {
  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const dv = (base) => {
    let soma = 0;
    let peso = 2;
    for (let i = base.length - 1; i >= 0; i--) {
      soma += Number(base[i]) * peso;
      peso = peso === 9 ? 2 : peso + 1;
    }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(cnpj.slice(0, 12)) === Number(cnpj[12]) && dv(cnpj.slice(0, 13)) === Number(cnpj[13]);
}

/**
 * @returns {{codigo: string, mensagem: string}[]} vazio quando está tudo certo
 */
export function conferirRegras(cfg, { tomador, municipioPrestacao, valor, competencia, descricao, informacoesComplementares, tributos }) {
  const problemas = [];
  const acusar = (codigo, mensagem) => problemas.push({ codigo, mensagem });

  // E0010 — a série pertence ao CANAL de emissão, não à empresa.
  const [min, max] = FAIXAS_SERIE.aplicativoProprio;
  if (!(cfg.emitente.serie >= min && cfg.emitente.serie <= max)) {
    acusar(
      "E0010",
      `Série ${cfg.emitente.serie} fora da faixa de emissão por aplicativo ` +
        `próprio (${min} a ${max}). A faixa 70000-79999 é exclusiva do Emissor Web.`,
    );
  }

  // E0015 — competência não pode ser posterior à emissão.
  if (competenciaValida(competencia) > hojeSP()) {
    acusar("E0015", "A competência não pode ser posterior à data de emissão.");
  }

  const doc = String(tomador?.documento ?? tomador?.doc_fiscal ?? "").replace(/\D/g, "");

  // E0188 / E0206 — documento do tomador precisa ser válido.
  if (doc.length === 14) {
    if (!digitosValidosCnpj(doc)) acusar("E0188", "CNPJ do tomador inválido.");
  } else if (doc.length === 11) {
    if (!digitosValidosCpf(doc)) acusar("E0206", "CPF do tomador inválido.");
  } else {
    acusar("E0188", "Tomador precisa de CPF (11 dígitos) ou CNPJ (14 dígitos).");
  }

  // E0202 — prestador não pode ser o próprio tomador. A regra oficial compara
  // o CNPJ completo, então tomador pessoa física com CPF não é atingido.
  if (doc.length === 14 && doc === cfg.emitente.cnpj) {
    acusar(
      "E0202",
      "O tomador não pode ser o mesmo CNPJ do prestador. Para emitir para si, use o CPF.",
    );
  }

  // E0315 — o código de serviço municipal "000" não é aceito.
  if (cfg.servico.cTribMun && /^0+$/.test(String(cfg.servico.cTribMun))) {
    acusar("E0315", 'O código de serviço municipal não pode ser "000".');
  }

  // E0302 — município da prestação precisa existir (7 dígitos do IBGE).
  if (!/^\d{7}$/.test(String(municipioPrestacao ?? ""))) {
    acusar("E0302", "Município da prestação do serviço ausente ou fora do formato IBGE.");
  }

  // Limites do XSD: passar disso reprova a DPS inteira (e queima o número).
  const desc = String(descricao ?? cfg.servico.descricao ?? "");
  if (desc.trim().length > 2000) {
    acusar("xDescServ", `A descrição do serviço tem ${desc.trim().length} caracteres; o máximo é 2000.`);
  }
  if (informacoesComplementares != null && String(informacoesComplementares).trim() !== "") {
    const inf = textoLinhaUnica(informacoesComplementares, Infinity);
    if (inf.length > 2000) acusar("xInfComp", `As informações complementares têm ${inf.length} caracteres; o máximo é 2000.`);
    if (!inf) acusar("xInfComp", "As informações complementares ficaram vazias depois de ajustadas ao padrão do leiaute.");
  }

  // Retenções federais não podem passar do valor do serviço.
  const t = tributos ?? {};
  const retido = ["vRetIRRF", "vRetCSLL", "vRetCP"].reduce((a, k) => a + (Number(t[k]) || 0), 0);
  if (retido > Number(valor)) acusar("—", "A soma das retenções federais é maior que o valor do serviço.");
  // O Anexo I não define valor mínimo, mas zero ou negativo não faz sentido.
  if (!(Number(valor) > 0)) {
    acusar("—", "O valor do serviço precisa ser maior que zero.");
  }

  return problemas;
}
