import https from "node:https";

/**
 * Baixa o DANFSe oficial (o PDF da nota) do Ambiente de Dados Nacional.
 *
 * O caminho oficial é `GET /danfse/{chaveAcesso}` no host do ADN. Ele só está
 * documentado no "Manual dos Municípios Conveniados — APIs do ADN" (v2.0);
 * os manuais de contribuinte não o citam. O mesmo manual (item 1.5.1) garante
 * que um certificado cujo CNPJ seja o do prestador, tomador ou intermediário
 * pode emitir o DANFSe — então contribuinte pode chamar.
 *
 * AVISO IMPORTANTE: esse serviço tem histórico de ficar fora do ar por dias.
 * Quando o grupo de servidores atrás do balanceador está vazio, a resposta é
 * `503 "No server is available to handle this request"` — e não há caminho
 * oficial alternativo, porque a consulta pública do portal usa o mesmo
 * serviço, atrás de captcha. Quedas registradas: jan/2026 (~15 dias),
 * out/2026 e dez/2026.
 *
 * Por isso existe `gerarDanfsePdf` (subcaminho `/danfse-pdf`): um plano B que
 * monta o Documento Auxiliar a partir do XML autorizado que você já guardou.
 */

/** TSChaveNFSe: 6 dígitos, 14 alfanuméricos, 30 dígitos. */
export const CHAVE_VALIDA = /^[0-9]{6}[0-9A-Z]{14}[0-9]{30}$/;

const rotulo = (r) => `${r.host}${r.prefixo}`;

function rotas(cfg) {
  // A primeira é a correta, medida em produção. As outras devolvem 404 (não
  // existem) ou 501 (a API foi movida de lá para o ADN) e ficam como rede de
  // segurança para o dia em que o caminho mudar de novo — custam três
  // requisições só quando a principal já falhou.
  return [
    { host: cfg.endpoint.adn, prefixo: "/danfse" },
    { host: cfg.endpoint.adn, prefixo: "/municipios/danfse" },
    { host: cfg.endpoint.adn, prefixo: "/contribuintes/danfse" },
    { host: cfg.endpoint.sefin, prefixo: "/sefinnacional/danfse" },
  ];
}

function buscar(cfg, host, caminho) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        port: 443,
        path: caminho,
        method: "GET",
        servername: host,
        cert: cfg.certificado.cert,
        key: cfg.certificado.key,
        rejectUnauthorized: true,
        timeout: Math.min(cfg.timeoutMs, 30_000),
        headers: {
          Accept: "application/pdf, application/json",
          "User-Agent": cfg.verAplic,
        },
      },
      (r) => {
        const pedacos = [];
        r.on("data", (d) => pedacos.push(d));
        r.on("end", () =>
          resolve({
            status: r.statusCode ?? 0,
            tipo: r.headers["content-type"] ?? "",
            corpo: Buffer.concat(pedacos),
          }),
        );
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("sem resposta em 30s"));
    });
    req.on("error", (e) => reject(new Error(e.code ?? e.message)));
    req.end();
  });
}

/** HTTP 200 não garante PDF. Um PDF de verdade começa com %PDF. */
const ehPdf = (corpo) => corpo.length > 4 && corpo.subarray(0, 4).toString("latin1") === "%PDF";

function resumir(r) {
  const texto = r.corpo.toString("utf8").replace(/\s+/g, " ").trim();
  if (!texto) return `HTTP ${r.status}`;
  try {
    const j = JSON.parse(texto);
    const erros = j.Erros ?? j.erros ?? j.erro;
    if (Array.isArray(erros) && erros.length) {
      const e = erros[0];
      return `HTTP ${r.status} — ${e.Codigo ?? e.codigo ?? ""} ${e.Descricao ?? e.descricao ?? ""}`.trim();
    }
    if (j.message) return `HTTP ${r.status} — ${j.message}`;
  } catch {
    // Não é JSON: página de erro da plataforma.
  }
  return `HTTP ${r.status} — ${texto.slice(0, 120)}`;
}

/**
 * @param {import("./config.mjs").Configuracao} cfg
 * @param {string} chaveAcesso
 * @param {{rotaPreferida?: string}} [opcoes] rótulo devolvido por uma chamada
 *   anterior bem-sucedida; guardá-lo evita repetir as rotas que não servem.
 * @returns {Promise<{ok: true, pdf: Buffer, rota: string}
 *                 | {ok: false, servicoForaDoAr: boolean, tentativas: string[]}>}
 */
export async function baixarDanfse(cfg, chaveAcesso, opcoes = {}) {
  const chave = String(chaveAcesso ?? "").replace(/\s/g, "");
  if (!CHAVE_VALIDA.test(chave)) {
    throw new Error("Chave de acesso fora do formato esperado.");
  }

  const ordem = [...rotas(cfg)].sort((a, b) =>
    rotulo(a) === opcoes.rotaPreferida ? -1 : rotulo(b) === opcoes.rotaPreferida ? 1 : 0,
  );
  const oficial = `${cfg.endpoint.adn}/danfse`;
  const tentativas = [];

  for (const rota of ordem) {
    let r;
    try {
      r = await buscar(cfg, rota.host, `${rota.prefixo}/${chave}`);
    } catch (e) {
      tentativas.push(`${rotulo(rota)} — ${e.message}`);
      continue;
    }
    if (r.status >= 200 && r.status < 300 && ehPdf(r.corpo)) {
      return { ok: true, pdf: r.corpo, rota: rotulo(rota) };
    }
    tentativas.push(`${rotulo(rota)} — ${resumir(r)}`);
  }

  return {
    ok: false,
    // Quando a rota oficial responde 5xx, o problema é da Receita, não seu.
    servicoForaDoAr: tentativas.some((t) => t.startsWith(oficial) && /HTTP 5\d\d/.test(t)),
    tentativas,
  };
}
