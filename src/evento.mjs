import { SignedXml } from "xml-crypto";
import { dataHoraEmissao } from "./dps.mjs";

/**
 * Pedido de registro de evento — hoje só o cancelamento (101101).
 *
 * Duas armadilhas deste leiaute, descobertas comparando com o XSD oficial
 * depois de a homologação recusar as primeiras tentativas:
 *
 *  1. O Id é `PRE` + chave(50) + tipoEvento(6) e mais nada. Acrescentar um
 *     número de sequência (como pedia o leiaute antigo) quebra o padrão
 *     TSIdPedRegEvt, e o pedido é recusado antes de qualquer validação de regra.
 *  2. `nPedRegEvento` saiu do leiaute no Anexo II mais recente. Manter o
 *     elemento causa rejeição — é um campo que "existe" na documentação velha
 *     e não pode mais ser enviado.
 */

const NS = "http://www.sped.fazenda.gov.br/nfse";
const VERSAO_EVENTO = "1.01";
export const TIPO_CANCELAMENTO = "101101";

/** Códigos aceitos em cMotivo (TSCodJustCanc). */
export const MOTIVO = {
  ERRO_EMISSAO: "1",
  SERVICO_NAO_PRESTADO: "2",
  OUTROS: "9",
};

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const tag = (nome, valor) => `<${nome}>${esc(valor)}</${nome}>`;

export function montarCancelamento(
  cfg,
  { chaveAcesso, motivo, codigoMotivo = MOTIVO.ERRO_EMISSAO },
) {
  const chave = String(chaveAcesso ?? "").replace(/\s/g, "");
  if (chave.length !== 50) {
    throw new Error("Chave de acesso inválida: precisa ter 50 caracteres.");
  }
  const texto = String(motivo ?? "").trim();
  if (texto.length < 15) {
    throw new Error("Descreva o motivo do cancelamento com pelo menos 15 caracteres.");
  }

  const id = `PRE${chave}${TIPO_CANCELAMENTO}`;

  // Ordem do TCInfPedReg: tpAmb, verAplic, dhEvento, autor, chNFSe, detalhe.
  const infPedReg =
    `<infPedReg Id="${id}">` +
    tag("tpAmb", String(cfg.tpAmb)) +
    tag("verAplic", cfg.verAplic) +
    tag("dhEvento", dataHoraEmissao()) +
    tag("CNPJAutor", cfg.emitente.cnpj) +
    tag("chNFSe", chave) +
    `<e101101>` +
    tag("xDesc", "Cancelamento de NFS-e") +
    tag("cMotivo", codigoMotivo) +
    tag("xMotivo", texto.slice(0, 255)) +
    `</e101101>` +
    `</infPedReg>`;

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<pedRegEvento xmlns="${NS}" versao="${VERSAO_EVENTO}">${infPedReg}</pedRegEvento>`;

  return { xml, id };
}

/** Assina o pedido de evento com os mesmos algoritmos do DPS. */
export function assinarEvento(xml, id, credencial) {
  const C14N = "http://www.w3.org/2001/10/xml-exc-c14n#WithComments";
  const assinador = new SignedXml({
    privateKey: credencial.key,
    publicCert: credencial.cert,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: C14N,
  });
  assinador.addReference({
    xpath: "//*[local-name(.)='infPedReg']",
    uri: `#${id}`,
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", C14N],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  assinador.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='pedRegEvento']", action: "append" },
  });
  return assinador.getSignedXml();
}
