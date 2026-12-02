/**
 * Documento Auxiliar da NFS-e gerado a partir do XML autorizado.
 *
 * PARA RODAR NO NAVEGADOR. Usa `DOMParser` e precisa de `jspdf` e
 * `jspdf-autotable` instalados no seu projeto (peerDependencies).
 *
 * Importe por subcaminho:  import { gerarDanfse } from "nfse-nacional/danfse-pdf";
 */
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

const soNum = (v, max) => String(v ?? "").replace(/\D/g, "").slice(0, max);

const maskCEP = (v) => soNum(v, 8).replace(/(\d{5})(\d)/, "$1-$2");

const maskPhone = (v) =>
  soNum(v, 11).replace(/(\d{2})(\d)/, "($1) $2").replace(/(\d{5})(\d)/, "$1-$2");

const maskDoc = (v) => {
  const d = soNum(v, 14);
  if (d.length <= 11) {
    return d
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
  }
  return d
    .replace(/(\d{2})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1/$2")
    .replace(/(\d{4})(\d{1,2})$/, "$1-$2");
};

/** Busca um elemento ignorando o namespace (o XML da NFS-e usa default). */
function achar(raiz, nome) {
  return raiz.getElementsByTagNameNS("*", nome)[0] ?? null;
}

function texto(raiz, nome) {
  if (!raiz) return "";
  return achar(raiz, nome)?.textContent?.trim() ?? "";
}

const dinheiro = (v) =>
  v ? Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "—";

/** "2026-05-18T13:45:01-03:00" -> "18/05/2026 13:45" */
function dataHora(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/** "2026-05-12" -> "05/2026" (a competência é mês de referência) */
function competencia(iso) {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `${m[2]}/${m[1]}` : iso || "—";
}

/** A chave tem 50 dígitos; em grupos de 4 dá para conferir e digitar. */
const agruparChave = (c) => c.replace(/(.{4})/g, "$1 ").trim();

const juntar = (partes, sep = " ") =>
  partes.filter((p) => p && p.trim()).join(sep);

/**
 * @param xmlNfse XML da NFS-e autorizada (o que a Receita devolveu)
 * @returns Blob de PDF pronto para download
 */
export function gerarDanfse(xmlNfse) {
  const doc = new DOMParser().parseFromString(xmlNfse, "application/xml");
  if (achar(doc, "parsererror")) throw new Error("O XML desta nota não pôde ser lido.");

  const inf = achar(doc, "infNFSe");
  if (!inf) throw new Error("Este XML não é de uma NFS-e autorizada.");

  const dps = achar(inf, "infDPS");
  const emit = achar(inf, "emit");
  const toma = dps ? achar(dps, "toma") : null;
  const serv = dps ? achar(dps, "serv") : null;
  const enderEmit = emit ? achar(emit, "enderNac") : null;
  const endToma = toma ? achar(toma, "end") : null;
  const endNacToma = toma ? achar(toma, "endNac") : null;

  const chave = (inf.getAttribute("Id") ?? "").replace(/^NFS/, "");
  const cLocPrestacao = texto(serv, "cLocPrestacao");
  const xLocPrestacao = texto(inf, "xLocPrestacao");

  // O XML traz o município do tomador só como código IBGE. Quando ele é o
  // mesmo da prestação, a Receita já nos deu o nome — usa ele em vez de
  // imprimir um número que ninguém reconhece.
  const municipioTomador = (() => {
    const c = texto(endNacToma, "cMun");
    if (!c) return "";
    return c === cLocPrestacao && xLocPrestacao ? xLocPrestacao : `IBGE ${c}`;
  })();

  const endereco = (raiz, cep, municipio) =>
    juntar(
      [
        juntar([texto(raiz, "xLgr"), texto(raiz, "nro")], ", "),
        texto(raiz, "xCpl"),
        texto(raiz, "xBairro"),
        municipio,
        cep ? `CEP ${maskCEP(cep)}` : "",
      ],
      " — ",
    );

  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const L = 14;
  const largura = pdf.internal.pageSize.getWidth() - L * 2;

  // ---- cabeçalho ----------------------------------------------------------
  pdf.setFillColor(23, 37, 84);
  pdf.rect(0, 0, pdf.internal.pageSize.getWidth(), 26, "F");
  pdf.setTextColor(255);
  pdf.setFont("helvetica", "bold").setFontSize(13);
  pdf.text("DANFSe", L, 12);
  pdf.setFont("helvetica", "normal").setFontSize(8);
  pdf.text("Documento Auxiliar da Nota Fiscal de Serviço eletrônica", L, 17.5);
  pdf.text("Padrão Nacional NFS-e", L, 21.5);

  pdf.setFont("helvetica", "bold").setFontSize(16);
  pdf.text(`Nº ${texto(inf, "nNFSe") || "—"}`, L + largura, 13, { align: "right" });
  pdf.setFont("helvetica", "normal").setFontSize(8);
  pdf.text(`Série ${texto(dps, "serie")} · DPS ${texto(dps, "nDPS")}`, L + largura, 19, {
    align: "right",
  });
  pdf.setTextColor(0);

  // ---- chave de acesso ----------------------------------------------------
  let y = 34;
  pdf.setFont("helvetica", "bold").setFontSize(8);
  pdf.text("CHAVE DE ACESSO", L, y);
  pdf.setFont("courier", "normal").setFontSize(9.5);
  pdf.text(agruparChave(chave), L, y + 5.5);
  pdf.setFont("helvetica", "normal").setFontSize(7.5);
  pdf.setTextColor(90);
  pdf.text(
    "Confira a autenticidade desta nota em nfse.gov.br/consultapublica usando a chave acima.",
    L,
    y + 10.5,
  );
  pdf.setTextColor(0);
  y += 16;

  const bloco = (titulo, linhas) => {
    autoTable(pdf, {
      startY: y,
      margin: { left: L, right: L },
      head: [[titulo, ""]],
      body: linhas.map(([k, v]) => [k, v || "—"]),
      theme: "grid",
      styles: { fontSize: 8.5, cellPadding: 1.8, lineColor: [210, 214, 222], textColor: 20 },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [23, 37, 84],
        fontStyle: "bold",
        fontSize: 8.5,
      },
      columnStyles: { 0: { cellWidth: 44, textColor: 90 }, 1: { cellWidth: "auto" } },
    });
    y = pdf.lastAutoTable?.finalY ?? y;
    y += 4;
  };

  bloco("EMISSÃO", [
    ["Emitida em", dataHora(texto(dps, "dhEmi"))],
    ["Processada em", dataHora(texto(inf, "dhProc"))],
    ["Competência", competencia(texto(dps, "dCompet"))],
    ["Município emissor", texto(inf, "xLocEmi")],
  ]);

  bloco("PRESTADOR DO SERVIÇO", [
    ["Nome", texto(emit, "xNome")],
    ["CNPJ", maskDoc(texto(emit, "CNPJ"))],
    [
      "Endereço",
      endereco(
        enderEmit,
        texto(enderEmit, "CEP"),
        juntar([texto(inf, "xLocEmi"), texto(enderEmit, "UF")], "/"),
      ),
    ],
    ["Contato", juntar([maskPhone(texto(emit, "fone")), texto(emit, "email")], " · ")],
    ["Regime", "Simples Nacional"],
  ]);

  bloco("TOMADOR DO SERVIÇO", [
    ["Nome", texto(toma, "xNome")],
    ["CPF/CNPJ", maskDoc(texto(toma, "CNPJ") || texto(toma, "CPF"))],
    ["Endereço", endereco(endToma, texto(endNacToma, "CEP"), municipioTomador)],
  ]);

  bloco("SERVIÇO PRESTADO", [
    ["Descrição", texto(serv, "xDescServ")],
    ["Local da prestação", xLocPrestacao],
    ["Tributação nacional", juntar([texto(serv, "cTribNac"), texto(inf, "xTribNac")], " — ")],
    ["Tributação municipal", juntar([texto(serv, "cTribMun"), texto(inf, "xTribMun")], " — ")],
    ["Incidência do ISSQN", texto(inf, "xLocIncid")],
  ]);

  const vServ = texto(dps, "vServ");
  const vLiq = texto(inf, "vLiq");
  const pTrib = texto(dps, "pTotTribSN");

  bloco("VALORES", [
    ["Valor do serviço", dinheiro(vServ)],
    ["ISSQN", "Recolhido no Simples Nacional (DAS)"],
    ["Retenções", dinheiro(texto(inf, "vTotalRet") || "0")],
    ["Valor líquido da NFS-e", dinheiro(vLiq || vServ)],
  ]);

  if (pTrib && vServ) {
    pdf.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(90);
    const aprox = (Number(vServ) * Number(pTrib)) / 100;
    // O XML traz "6.00"; em documento brasileiro isso se escreve 6,00.
    const percentual = Number(pTrib).toLocaleString("pt-BR", { minimumFractionDigits: 2 });
    pdf.text(
      `Tributos totais aproximados: ${dinheiro(String(aprox))} (${percentual}%) — Lei 12.741/2012.`,
      L,
      y + 1,
    );
  }

  // ---- rodapé: de onde veio este documento --------------------------------
  // Dizer isso é obrigação de honestidade: este PDF é uma representação
  // gerada pelo prestador, não o arquivo que a Receita devolve.
  const rodape = pdf.internal.pageSize.getHeight() - 16;
  pdf.setDrawColor(210, 214, 222);
  pdf.line(L, rodape - 4, L + largura, rodape - 4);
  pdf.setFont("helvetica", "normal").setFontSize(7).setTextColor(110);
  pdf.text(
    [
      "Documento auxiliar gerado pelo sistema do prestador a partir do XML da NFS-e autorizado e assinado pela Receita Federal.",
      `NFS-e nº ${texto(inf, "nNFSe")} · situação ${texto(inf, "cStat")} (autorizada) · ambiente gerador: Sistema Nacional NFS-e.`,
      "O documento com valor fiscal é o XML. Este PDF reproduz seu conteúdo para leitura e arquivo.",
    ],
    L,
    rodape,
  );

  return pdf.output("blob");
}
