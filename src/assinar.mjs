import { SignedXml } from "xml-crypto";

/**
 * Assina o DPS em XMLDSig.
 *
 * Os algoritmos não são escolha minha: são os que aparecem nos XMLs que a
 * Receita já devolveu para esta empresa. Vale destacar a canonicalização
 * `exc-c14n#WithComments` — a variante "com comentários", que é incomum; usar
 * a versão sem comentários muda o digest e a assinatura é recusada.
 */
const C14N = "http://www.w3.org/2001/10/xml-exc-c14n#WithComments";
const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
const ENVELOPED = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";

/**
 * @param {string} xml  XML do DPS sem assinatura
 * @param {string} id   valor do atributo Id do infDPS
 * @param {{cert: string, key: string}} credencial  certificado A1 em PEM
 * @returns {string} XML assinado, com o bloco Signature dentro de <DPS>
 */
export function assinarDps(xml, id, credencial) {
  const assinador = new SignedXml({
    privateKey: credencial.key,
    publicCert: credencial.cert,
    signatureAlgorithm: RSA_SHA256,
    canonicalizationAlgorithm: C14N,
  });

  assinador.addReference({
    // local-name() porque o DPS tem namespace padrão, sem prefixo.
    xpath: "//*[local-name(.)='infDPS']",
    uri: `#${id}`,
    transforms: [ENVELOPED, C14N],
    digestAlgorithm: SHA256,
  });

  // A assinatura entra como último filho de <DPS>, depois de <infDPS>.
  assinador.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='DPS']", action: "append" },
  });

  const assinado = assinador.getSignedXml();

  // Falha cedo e com mensagem clara: sem isso o erro só apareceria como uma
  // rejeição genérica da Receita, bem mais difícil de diagnosticar.
  if (!assinado.includes("<SignatureValue>") || !assinado.includes("<X509Certificate>")) {
    throw new Error("Assinatura do DPS não foi gerada corretamente.");
  }
  return assinado;
}
