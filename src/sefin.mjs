import https from "node:https";
import zlib from "node:zlib";

/**
 * Cliente HTTP da API do Sefin Nacional NFS-e.
 *
 * USA `node:https` DE PROPÓSITO, e isso não é detalhe de gosto.
 *
 * O servidor da Receita não pede o certificado no handshake inicial: aceita a
 * conexão e só pede depois, por **renegociação TLS**, quando a rota é
 * protegida. Renegociação só existe até o TLS 1.2 — o 1.3 a eliminou — e
 * exige uma pilha TLS que a implemente.
 *
 * Consequências medidas, não supostas:
 *   - Node (OpenSSL): funciona.
 *   - Deno / Supabase Edge Functions (rustls): a conexão cai sem resposta.
 *     Não há configuração que resolva; é ausência de recurso no rustls.
 *   - curl com OpenSSL 3: falha por padrão (renegociação bloqueada).
 *     Precisa de `--tls-max 1.2`.
 *
 * Ou seja: as funções que falam com a Receita têm de rodar em Node. Isso
 * decide onde o sistema pode ser hospedado.
 *
 * A verificação do certificado do SERVIDOR fica ligada. Os hosts do governo
 * usam CA pública e passam na validação padrão.
 */

function requisicao(cfg, { host, caminho, metodo, corpo }) {
  const dados = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo), "utf8");

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        port: 443,
        path: caminho,
        method: metodo,
        servername: host,
        cert: cfg.certificado.cert,
        key: cfg.certificado.key,
        rejectUnauthorized: true,
        timeout: cfg.timeoutMs,
        headers: {
          Accept: "application/json",
          "User-Agent": `${cfg.verAplic}`,
          ...(dados
            ? { "Content-Type": "application/json", "Content-Length": dados.length }
            : {}),
        },
      },
      (resp) => {
        const pedacos = [];
        resp.on("data", (d) => pedacos.push(d));
        resp.on("end", () => {
          const texto = Buffer.concat(pedacos).toString("utf8");
          let json = null;
          try {
            json = texto ? JSON.parse(texto) : null;
          } catch {
            // Resposta não-JSON: página de erro da plataforma, por exemplo.
          }
          resolve({ status: resp.statusCode ?? 0, json, texto });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy();
      reject(new Error("A Receita não respondeu a tempo."));
    });
    req.on("error", (e) =>
      reject(new Error(`Falha de conexão com a Receita: ${e.code ?? e.message}`)),
    );
    if (dados) req.write(dados);
    req.end();
  });
}

/**
 * Envia o DPS assinado. A emissão é síncrona: ou volta a NFS-e gerada, ou
 * voltam os erros de validação.
 *
 * O corpo é o XML comprimido em gzip e codificado em base64 — não está na
 * documentação pública; foi confirmado contra a homologação (corpo cru
 * devolve E1226).
 */
export function enviarDps(cfg, xmlAssinado) {
  const dpsXmlGZipB64 = zlib.gzipSync(Buffer.from(xmlAssinado, "utf8")).toString("base64");
  return requisicao(cfg, {
    host: cfg.endpoint.sefin,
    caminho: "/sefinnacional/nfse",
    metodo: "POST",
    corpo: { dpsXmlGZipB64 },
  });
}

/** Consulta uma NFS-e pela chave de acesso. */
export function consultarNfse(cfg, chaveAcesso) {
  return requisicao(cfg, {
    host: cfg.endpoint.sefin,
    caminho: `/sefinnacional/nfse/${encodeURIComponent(chaveAcesso)}`,
    metodo: "GET",
  });
}

/** Recupera a chave de acesso a partir do Id do DPS (útil após timeout). */
export function consultarPorDps(cfg, idDps) {
  return requisicao(cfg, {
    host: cfg.endpoint.sefin,
    caminho: `/sefinnacional/dps/${encodeURIComponent(idDps)}`,
    metodo: "GET",
  });
}

/**
 * Lista os eventos registrados numa nota. Fica no ADN, não no Sefin.
 *
 * É o que confirma um cancelamento de verdade: o 2xx do envio prova que a
 * Receita aceitou o pedido naquele instante; quem prova que o evento ficou
 * registrado é esta lista — e é ela que um fiscal consulta. A nota continua
 * existindo depois de cancelada; o que muda é esta lista.
 */
export function consultarEventos(cfg, chaveAcesso) {
  return requisicao(cfg, {
    host: cfg.endpoint.adn,
    caminho: `/NFSe/${encodeURIComponent(chaveAcesso)}/Eventos`,
    metodo: "GET",
  });
}

/** Registra um evento na nota. Cancelamento é um evento. */
export function enviarEvento(cfg, chaveAcesso, xmlEventoAssinado) {
  const pedidoRegistroEventoXmlGZipB64 = zlib
    .gzipSync(Buffer.from(xmlEventoAssinado, "utf8"))
    .toString("base64");
  return requisicao(cfg, {
    host: cfg.endpoint.sefin,
    caminho: `/sefinnacional/nfse/${encodeURIComponent(chaveAcesso)}/eventos`,
    metodo: "POST",
    corpo: { pedidoRegistroEventoXmlGZipB64 },
  });
}

/** Descompacta um campo gzip+base64 devolvido pela Receita. */
export function descompactar(b64) {
  if (!b64) return null;
  try {
    return zlib.gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Transforma a resposta da Receita numa frase legível.
 *
 * O formato não é um só: a emissão devolve `erros` com chaves maiúsculas
 * (`Codigo`, `Descricao`) e os eventos devolvem `erro`, no singular e em
 * minúsculas. Tratar os dois evita engolir justamente a mensagem que explica
 * a recusa.
 */
export function descreverErro(resposta) {
  const erros = resposta?.json?.erros ?? resposta?.json?.erro;
  if (Array.isArray(erros) && erros.length > 0) {
    return erros
      .map((e) =>
        [
          e.Codigo ?? e.codigo ?? "",
          e.Descricao ?? e.descricao ?? "",
          e.Complemento ?? e.complemento ?? "",
        ]
          .filter(Boolean)
          .join(" — "),
      )
      .join(" | ");
  }
  if (resposta?.json?.message) return String(resposta.json.message);
  if (resposta?.texto) return resposta.texto.slice(0, 300);
  return `Resposta inesperada da Receita (HTTP ${resposta?.status ?? "?"}).`;
}

/** Lista estruturada dos erros, quando você quer tratar código por código. */
export function listarErros(resposta) {
  const erros = resposta?.json?.erros ?? resposta?.json?.erro;
  if (!Array.isArray(erros)) return [];
  return erros.map((e) => ({
    codigo: e.Codigo ?? e.codigo ?? "",
    descricao: e.Descricao ?? e.descricao ?? "",
    complemento: e.Complemento ?? e.complemento ?? "",
  }));
}
