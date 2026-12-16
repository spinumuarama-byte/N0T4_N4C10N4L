/**
 * Teste de fumaça: monta, assina e valida sem falar com a Receita.
 *
 * Usa um certificado descartável gerado na hora. Isso importa: dá para rodar
 * o teste em qualquer máquina e em CI, sem o A1 de ninguém e sem emitir nada.
 *
 * O que ele prova:
 *   1. O DPS gerado passa no XSD OFICIAL do Padrão Nacional.
 *   2. A assinatura XMLDSig é produzida com os algoritmos certos.
 *   3. O pedido de cancelamento também passa no XSD oficial.
 *   4. As regras de pré-envio pegam os erros que custam um número de DPS.
 *
 * O item 1 é o que mais vale: descobrir erro de esquema por rejeição da
 * Receita queima um número que não pode ser reaproveitado.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { validateXML } from "xmllint-wasm";
import { criarEmissor, conferirRegras, cnpjDoCertificado } from "../src/index.mjs";
import { montarCancelamento, assinarEvento } from "../src/evento.mjs";
import { normalizarConfig } from "../src/config.mjs";
import { dataHoraEmissao } from "../src/dps.mjs";

let falhas = 0;
const ok = (nome) => console.log(`  ok   ${nome}`);
const falhou = (nome, detalhe) => {
  falhas++;
  console.log(`  FALHA ${nome}\n        ${detalhe}`);
};
const conferir = (nome, condicao, detalhe = "") =>
  condicao ? ok(nome) : falhou(nome, detalhe);

// ---- certificado descartável ----------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nfse-teste-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const keyPath = path.join(tmp, "k.pem");
const certPath = path.join(tmp, "c.pem");
execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes",
  "-keyout", keyPath, "-out", certPath, "-days", "1",
  // O CNPJ no CN imita o certificado e-CNPJ real, que é como o diagnóstico
  // confere se o certificado pertence ao emitente.
  "-subj", "/CN=EMPRESA DE TESTE LTDA:11222333000181",
], { stdio: "pipe" });

const certificado = {
  cert: fs.readFileSync(certPath, "utf8"),
  key: fs.readFileSync(keyPath, "utf8"),
};

const base = {
  ambiente: "homologacao",
  emitente: { cnpj: "11222333000181", municipio: "4115200", serie: 1, email: "teste@exemplo.com" },
  servico: { cTribNac: "150307", cTribMun: "001", descricao: "Serviço de teste.", pTotTribSN: "6.00" },
  certificado,
  verAplic: "teste-1.0",
};

const esquemas = fs
  .readdirSync(path.join(import.meta.dirname, "schemas"))
  .filter((f) => f.endsWith(".xsd"))
  .map((fileName) => ({
    fileName,
    contents: fs.readFileSync(path.join(import.meta.dirname, "schemas", fileName), "utf8"),
  }));

async function validarNoXsd(xml, esquemaPrincipal) {
  const r = await validateXML({
    xml: [{ fileName: "doc.xml", contents: xml }],
    schema: esquemas.filter((e) => e.fileName === esquemaPrincipal).map((e) => e.contents),
    preload: esquemas,
  });
  return r.valid ? null : r.errors.map((e) => e.rawMessage ?? e.message).join("; ");
}

// ---- 1. configuração --------------------------------------------------------
console.log("\n[1] configuração");
try {
  normalizarConfig({ ...base, emitente: { ...base.emitente, serie: 70000 } });
  falhou("série 70000 deve ser recusada", "aceitou a faixa do Emissor Web");
} catch (e) {
  conferir("série 70000 recusada (E0010 antes de existir)", /E0010/.test(e.message), e.message);
}
try {
  normalizarConfig({ ...base, emitente: { ...base.emitente, municipio: "4115" } });
  falhou("município curto deve ser recusado", "aceitou código fora do padrão IBGE");
} catch {
  ok("município fora do padrão IBGE recusado");
}

const nfse = criarEmissor(base);
conferir("ambiente padrão é homologação", criarEmissor({ ...base, ambiente: undefined }).config.ambiente === "homologacao");

// ---- 2. DPS para pessoa jurídica -------------------------------------------
console.log("\n[2] DPS — tomador pessoa jurídica");
const pj = {
  numero: 1,
  tomador: {
    documento: "48089450000129",
    nome: "CLIENTE & CIA LTDA",
    cep: "87900000",
    logradouro: "BRASIL",
    numero: "1116",
    complemento: "ANDAR TERREO",
    bairro: "CENTRO",
    municipio: "4113502",
  },
  municipioPrestacao: "4113502",
  valor: 2000,
  competencia: "2026-05-12",
};
const dpsPj = nfse.montar(pj);
conferir("Id tem 45 caracteres", dpsPj.id.length === 45, dpsPj.id);
conferir("razão social com & foi escapada", dpsPj.xml.includes("CLIENTE &amp; CIA"));
conferir("erro de XSD não aparece", (await validarNoXsd(dpsPj.xml, "DPS_v1.01.xsd")) === null,
  await validarNoXsd(dpsPj.xml, "DPS_v1.01.xsd"));

const assinadoPj = nfse.assinar(dpsPj.xml, dpsPj.id);
conferir("assinatura gerada", assinadoPj.includes("<SignatureValue>"));
conferir("certificado embutido", assinadoPj.includes("<X509Certificate>"));
conferir(
  "canonicalização WithComments",
  assinadoPj.includes("xml-exc-c14n#WithComments"),
  "a variante sem comentários muda o digest e a Receita recusa",
);
conferir("XML assinado continua válido no XSD",
  (await validarNoXsd(assinadoPj, "DPS_v1.01.xsd")) === null,
  await validarNoXsd(assinadoPj, "DPS_v1.01.xsd"));

// ---- 3. DPS para pessoa física ---------------------------------------------
console.log("\n[3] DPS — tomador pessoa física");
const dpsPf = nfse.montar({
  ...pj,
  numero: 2,
  tomador: { documento: "11144477735", nome: "FULANO DE TAL" },
});
conferir("usa CPF", dpsPf.xml.includes("<CPF>11144477735</CPF>"));
conferir("não inventa endereço", !dpsPf.xml.includes("<end>"));
conferir("passa no XSD", (await validarNoXsd(dpsPf.xml, "DPS_v1.01.xsd")) === null,
  await validarNoXsd(dpsPf.xml, "DPS_v1.01.xsd"));

// ---- 4. competência no futuro (E0015) ---------------------------------------
console.log("\n[4] competência");
const futuro = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
const dpsFuturo = nfse.montar({ ...pj, numero: 3, competencia: futuro });
conferir(
  "competência futura é puxada para hoje",
  !dpsFuturo.xml.includes(`<dCompet>${futuro}</dCompet>`),
  "sairia E0015: competência posterior à emissão",
);

// ---- 5. regras de pré-envio --------------------------------------------------
console.log("\n[5] regras conferidas antes de enviar");
const cfg = nfse.config;
const pega = (dados, codigo) =>
  conferirRegras(cfg, dados).some((p) => p.codigo === codigo);

conferir("CNPJ inválido vira E0188",
  pega({ ...pj, tomador: { documento: "11111111111111", nome: "X" } }, "E0188"));
conferir("CPF inválido vira E0206",
  pega({ ...pj, tomador: { documento: "12345678900", nome: "X" } }, "E0206"));
conferir("emitir para o próprio CNPJ vira E0202",
  pega({ ...pj, tomador: { documento: cfg.emitente.cnpj, nome: "EU" } }, "E0202"));
conferir("município de prestação ausente vira E0302",
  pega({ ...pj, municipioPrestacao: "" }, "E0302"));
conferir("valor zero é barrado", conferirRegras(cfg, { ...pj, valor: 0 }).length > 0);
conferir("nota correta não acusa nada", conferirRegras(cfg, pj).length === 0,
  JSON.stringify(conferirRegras(cfg, pj)));

// ---- 6. cancelamento ---------------------------------------------------------
console.log("\n[6] pedido de cancelamento");
const chave = "41152002265730965000185000000000003226121873963650";
const canc = montarCancelamento(cfg, {
  chaveAcesso: chave,
  motivo: "Servico nao foi prestado ao cliente.",
});
conferir("Id = PRE + chave + tipo, sem sequência", canc.id === `PRE${chave}101101`, canc.id);
conferir("nPedRegEvento não aparece", !canc.xml.includes("nPedRegEvento"),
  "o campo saiu do leiaute; mantê-lo causa rejeição");
conferir("passa no XSD", (await validarNoXsd(canc.xml, "pedRegEvento_v1.01.xsd")) === null,
  await validarNoXsd(canc.xml, "pedRegEvento_v1.01.xsd"));

const cancAssinado = assinarEvento(canc.xml, canc.id, certificado);
conferir("evento assinado passa no XSD",
  (await validarNoXsd(cancAssinado, "pedRegEvento_v1.01.xsd")) === null,
  await validarNoXsd(cancAssinado, "pedRegEvento_v1.01.xsd"));

try {
  montarCancelamento(cfg, { chaveAcesso: chave, motivo: "curto" });
  falhou("motivo curto deve ser recusado", "aceitou");
} catch {
  ok("motivo curto demais recusado");
}

// A justificativa é texto livre escrito por gente, então chega com acento e
// com "&" (razão social do tipo "HENRIQUES & CIA"). Acento é byte UTF-8 e
// passa direto; "&" precisa virar entidade, senão o XML quebra na cara da
// Receita. Como o cancelamento não tem desfazer, isso se testa aqui e não
// descobrindo na hora.
for (const [nome, texto] of [
  ["acento na justificativa", "Cancelamento por nao prestacao do servico a clinica Sao Jose."],
  ["acento de verdade", "Cancelamento por não prestação do serviço à clínica São José."],
  ["e comercial vira entidade", "A pedido da HENRIQUES & CIA, serviço não prestado."],
]) {
  const ev = montarCancelamento(cfg, { chaveAcesso: chave, motivo: texto });
  const assinado = assinarEvento(ev.xml, ev.id, certificado);
  const erro = await validarNoXsd(assinado, "pedRegEvento_v1.01.xsd");
  const noXml = assinado.match(/<xMotivo>([^<]*)<\/xMotivo>/)?.[1] ?? "(ausente)";
  conferir(`${nome} — passa no XSD`, erro === null, erro);
  conferir(
    `${nome} — texto chega inteiro`,
    noXml === texto.replace(/&/g, "&amp;"),
    `no XML veio "${noXml}"`,
  );
}

// ---- 7. CNPJ do titular no certificado --------------------------------------
// Um e-CNPJ traz mais de um numero de 14 digitos no subject: o da autoridade
// de registro vem ANTES do titular. Pegar o primeiro acusava divergencia num
// certificado correto -- alarme falso bem na hora de emitir.
console.log("");
console.log("[7] CNPJ do titular no certificado");

// Os subjects sao montados por linha porque e assim que o Node os entrega
// (`X509Certificate.subject` separa os campos por quebra de linha).
const subjectDe = (...linhas) => linhas.join(String.fromCharCode(10));

for (const [nome, subject, esperado] of [
  [
    "AR antes do titular (caso real)",
    subjectDe(
      "C=BR",
      "O=ICP-Brasil",
      "OU=Certificado Digital PJ A1",
      "OU=64003507000181",
      "OU=AC SyngularID Multipla",
      "CN=RAZAO SOCIAL TRUNCADA L:65730965000185",
    ),
    "65730965000185",
  ],
  [
    "CN no padrao nome:cnpj",
    subjectDe("C=BR", "CN=EMPRESA EXEMPLO LTDA:11222333000181"),
    "11222333000181",
  ],
  [
    "CN fora do padrao cai no ultimo do subject",
    subjectDe("C=BR", "OU=64003507000181", "OU=12345678000199", "CN=NOME SEM CNPJ"),
    "12345678000199",
  ],
  ["sem CNPJ nenhum devolve null", subjectDe("C=BR", "CN=NOME"), null],
]) {
  const achado = cnpjDoCertificado(subject);
  conferir(nome, achado === esperado, `achou ${achado}, esperava ${esperado}`);
}

// ---- 8. Lucro Presumido e informações complementares -------------------------
// Clínica médica no Lucro Presumido: Não Optante do Simples, ISS com alíquota,
// PIS/COFINS cumulativos com valores, retenções quando o tomador é PJ, e o
// texto que o paciente usa para deduzir no IR.
console.log("\n[8] Lucro Presumido e informações complementares");
const presumido = criarEmissor({
  ...base,
  emitente: { ...base.emitente, regime: "presumido" },
  servico: { cTribNac: "040101", cTribMun: "401", descricao: "Consulta médica.", pAliqISS: "3", pTotTrib: { fed: "13.33", mun: "3.00" } },
});
const descMedica = [
  "Consulta médica em Ginecologia e Obstetrícia realizada em 03/12/2026",
  "por Dra. Carolina Rossato Fernandes – CRM-PR 12345, RQE 6789.",
  "Paciente: MARIA DA SILVA, CPF 111.444.777-35.",
  "Pagamento efetuado por JOÃO DA SILVA, CPF 529.982.247-25 (cônjuge).",
].join("\n");
const infMedica = "Documento válido para dedução no IRPF – Lei 9.250/95, art. 8º, II, “a”.\nServiço prestado sem retenção.";
const dpsPres = presumido.montar({
  ...pj, numero: 10, tomador: { documento: "52998224725", nome: "JOÃO DA SILVA" },
  descricao: descMedica, informacoesComplementares: infMedica,
});
conferir("Não Optante (opSimpNac 1)", dpsPres.xml.includes("<opSimpNac>1</opSimpNac>"));
conferir("sem regApTribSN (proibido fora do Simples)", !dpsPres.xml.includes("regApTribSN"));
conferir("alíquota de ISS informada", dpsPres.xml.includes("<pAliq>3.00</pAliq>"));
conferir("PIS/COFINS cumulativos com valores",
  dpsPres.xml.includes("<CST>01</CST><vBCPisCofins>2000.00</vBCPisCofins><pAliqPis>0.65</pAliqPis><pAliqCofins>3.00</pAliqCofins><vPis>13.00</vPis><vCofins>60.00</vCofins>"),
  dpsPres.xml.match(/<piscofins>.*<\/piscofins>/)?.[0]);
conferir("total aproximado em percentuais", dpsPres.xml.includes("<pTotTrib><pTotTribFed>13.33</pTotTribFed><pTotTribEst>0.00</pTotTribEst><pTotTribMun>3.00</pTotTribMun></pTotTrib>"));
conferir("descrição mantém as quebras de linha", dpsPres.xml.includes("realizada em 03/12/2026\npor Dra."));
const xInf = dpsPres.xml.match(/<xInfComp>([^<]*)<\/xInfComp>/)?.[1] ?? "";
conferir("informações complementares em uma linha, sem travessão nem aspas curvas",
  xInf === 'Documento válido para dedução no IRPF - Lei 9.250/95, art. 8º, II, "a". | Serviço prestado sem retenção.'.replace(/"/g, "&quot;"), xInf);
conferir("passa no XSD", (await validarNoXsd(dpsPres.xml, "DPS_v1.01.xsd")) === null, await validarNoXsd(dpsPres.xml, "DPS_v1.01.xsd"));
const assinPres = presumido.assinar(dpsPres.xml, dpsPres.id);
conferir("assinado passa no XSD", (await validarNoXsd(assinPres, "DPS_v1.01.xsd")) === null, await validarNoXsd(assinPres, "DPS_v1.01.xsd"));

const dpsRet = presumido.montar({ ...pj, numero: 11, tributos: { pAliqISS: "2,5", tpRetISSQN: "2", tpRetPisCofins: "3", vRetIRRF: 30, vRetCSLL: 20 } });
conferir("retenções por nota (ISS retido, IRRF, CSLL)",
  dpsRet.xml.includes("<tpRetISSQN>2</tpRetISSQN><pAliq>2.50</pAliq>") && dpsRet.xml.includes("<vRetIRRF>30.00</vRetIRRF><vRetCSLL>20.00</vRetCSLL>") && dpsRet.xml.includes("<tpRetPisCofins>3</tpRetPisCofins>"));
conferir("com retenções passa no XSD", (await validarNoXsd(dpsRet.xml, "DPS_v1.01.xsd")) === null, await validarNoXsd(dpsRet.xml, "DPS_v1.01.xsd"));

const semTot = criarEmissor({ ...base, emitente: { ...base.emitente, regime: "presumido" } }).montar({ ...pj, numero: 12 });
conferir("sem percentuais, indTotTrib 0", semTot.xml.includes("<totTrib><indTotTrib>0</indTotTrib></totTrib>"));
conferir("presumido mínimo passa no XSD", (await validarNoXsd(semTot.xml, "DPS_v1.01.xsd")) === null, await validarNoXsd(semTot.xml, "DPS_v1.01.xsd"));

const cfgP = presumido.config;
conferir("descrição acima de 2000 é barrada antes de enviar",
  conferirRegras(cfgP, { ...pj, descricao: "x".repeat(2001) }).some((p) => p.codigo === "xDescServ"));
conferir("informação complementar acima de 2000 é barrada",
  conferirRegras(cfgP, { ...pj, informacoesComplementares: "y".repeat(2001) }).some((p) => p.codigo === "xInfComp"));
conferir("retenções maiores que o valor são barradas",
  conferirRegras(cfgP, { ...pj, tributos: { vRetIRRF: 3000 } }).length > 0);
conferir("Simples continua com regApTribSN e pTotTribSN", dpsPj.xml.includes("<regApTribSN>1</regApTribSN>") && dpsPj.xml.includes("<pTotTribSN>6.00</pTotTribSN>"));
try { normalizarConfig({ ...base, emitente: { ...base.emitente, regime: "lucro" } }); falhou("regime desconhecido deve ser recusado", "aceitou"); }
catch { ok("regime desconhecido recusado"); }

// ---- [9] margem de relogio no dhEmi -----------------------------------------
//
// Regressao real: em 16/12/2026 tres emissoes seguidas foram recusadas com
// E0008 ("a data de emissao da DPS nao pode ser posterior a data do seu
// processamento"). O `dhEmi` estava CERTO -- hora de Sao Paulo, offset
// certo -- mas era o instante exato do envio. Com o relogio da Receita
// alguns segundos atras do nosso, "agora" virou futuro.
//
// Tres notas anteriores tinham passado com 0 a 1 segundo de folga: nao
// estavam corretas, estavam com sorte. Este teste existe para que a margem
// nunca volte a zero.
console.log("\n[9] margem de relogio no dhEmi");
{
  const antes = Date.now();
  const emitido = new Date(dataHoraEmissao()).getTime();
  const recuoS = (antes - emitido) / 1000;
  conferir(
    "dhEmi fica no passado, nunca no instante exato",
    recuoS >= 30,
    `recuou so ${recuoS.toFixed(1)}s -- margem pequena demais para absorver desvio de relogio`,
  );
  conferir(
    "a margem nao chega a mudar o dia",
    recuoS < 600,
    `recuou ${recuoS.toFixed(1)}s, exagerado`,
  );
  // O parametro explicito tem que continuar mandando: os outros testes e a
  // reprodutibilidade do XML dependem de poder fixar o instante.
  conferir(
    "instante explicito nao leva margem",
    dataHoraEmissao(new Date("2026-03-10T15:00:00Z")) === "2026-03-10T12:00:00-03:00",
    "passar uma data fixa tem que devolver exatamente ela",
  );
}

// ---- resultado ---------------------------------------------------------------
console.log(falhas === 0 ? "\nTudo certo.\n" : `\n${falhas} falha(s).\n`);
process.exit(falhas === 0 ? 0 : 1);
