import { X509Certificate } from "node:crypto";
import { normalizarConfig, FAIXAS_SERIE } from "./config.mjs";
import { montarDps, montarIdDps, competenciaValida, hojeSP, dataHoraEmissao, textoLinhaUnica } from "./dps.mjs";
import { assinarDps } from "./assinar.mjs";
import { montarCancelamento, assinarEvento, MOTIVO, TIPO_CANCELAMENTO } from "./evento.mjs";
import { conferirRegras } from "./regras.mjs";
import { baixarDanfse, CHAVE_VALIDA } from "./danfse.mjs";
import {
  enviarDps,
  enviarEvento,
  consultarNfse,
  consultarPorDps,
  consultarEventos,
  descompactar,
  descreverErro,
  listarErros,
} from "./sefin.mjs";

export { FAIXAS_SERIE, MOTIVO, TIPO_CANCELAMENTO, CHAVE_VALIDA };
export { montarDps, montarIdDps, competenciaValida, hojeSP, dataHoraEmissao, textoLinhaUnica };
export { assinarDps, conferirRegras, descreverErro, listarErros, descompactar };
export { consultarEventos };

/**
 * Consulta pública do portal. É a conferência autoritativa quando a API não
 * responde — tem captcha, então é para mostrar ao usuário, não para chamar.
 */
export const CONSULTA_PUBLICA = "https://www.nfse.gov.br/consultapublica";

/**
 * O CNPJ do TITULAR do certificado ICP-Brasil.
 *
 * Parece coisa de uma linha e não é: o subject de um e-CNPJ costuma trazer
 * mais de um número de 14 dígitos. Um certificado real da ICP-Brasil:
 *
 *   C=BR
 *   O=ICP-Brasil
 *   OU=Certificado Digital PJ A1
 *   OU=64003507000181          <- CNPJ da autoridade de registro
 *   OU=AC SyngularID Multipla
 *   CN=RAZAO SOCIAL DA EMPRESA L:65730965000185   <- CNPJ do titular
 *
 * Pegar "o primeiro número de 14 dígitos" devolve o da AR, e a conferência
 * acusa divergência num certificado perfeitamente correto — alarme falso
 * logo antes de emitir, que é a pior hora para duvidar da ferramenta.
 *
 * A regra do titular é o CN: `RAZÃO SOCIAL:CNPJ`. A razão social é truncada
 * para o CN caber em 64 caracteres (daí o "L" solto de "LTDA" no exemplo),
 * mas o CNPJ fica sempre no fim, depois dos dois-pontos.
 *
 * Se o CN não seguir o padrão, a última tentativa é o último número de 14
 * dígitos do subject — vem depois da AR na ordem dos campos.
 */
export function cnpjDoCertificado(subject) {
  const cn = String(subject ?? "")
    .split(/\r?\n/)
    .find((linha) => linha.startsWith("CN="));
  const doCn = cn?.match(/[:=](\d{14})\s*$/)?.[1];
  if (doCn) return doCn;
  const todos = String(subject ?? "").match(/\b\d{14}\b/g);
  return todos?.[todos.length - 1] ?? null;
}

const extrairChave = (j) => j?.chaveAcesso ?? j?.ChaveAcesso ?? j?.chave ?? null;
const extrairTag = (xml, t) => xml?.match(new RegExp(`<${t}>([^<]+)</${t}>`))?.[1] ?? null;

/**
 * Cria um emissor ligado a um CNPJ e um certificado.
 *
 * @param {import("./config.mjs").Configuracao} configEntrada
 */
export function criarEmissor(configEntrada) {
  const cfg = normalizarConfig(configEntrada);

  return {
    config: cfg,

    /** As regras que dá para conferir sem falar com a Receita. */
    conferir: (dados) => conferirRegras(cfg, dados),

    /** Monta o DPS sem assinar nem enviar. Útil para inspeção e testes. */
    montar: (dados) => montarDps(cfg, dados),

    /** Assina um DPS já montado. */
    assinar: (xml, id) => assinarDps(xml, id, cfg.certificado),

    /**
     * Emite a NFS-e.
     *
     * A NUMERAÇÃO É SUA, de propósito. A biblioteca não guarda estado e não
     * sabe qual foi o último número — quem sabe é o seu banco. Aloque o
     * número de forma atômica (um `UPDATE ... RETURNING` serve) e NUNCA
     * reaproveite: a Receita trata número repetido como duplicidade, então um
     * furo na sequência é preferível a uma colisão.
     *
     * @param {object} dados
     * @param {number} dados.numero             nDPS, único e crescente
     * @param {object} dados.tomador            { documento, nome, cep, logradouro, numero, complemento, bairro, municipio }
     * @param {string} dados.municipioPrestacao código IBGE
     * @param {number} dados.valor
     * @param {string} dados.competencia        AAAA-MM-DD
     * @param {string} [dados.descricao]        sobrescreve a descrição padrão (até 2000, aceita várias linhas)
     * @param {string} [dados.informacoesComplementares] infoCompl/xInfComp: uma linha, até 2000 (quebras e
     *   caracteres fora do Latin-1 são ajustados por textoLinhaUnica)
     * @param {object} [dados.tributos]         por nota: { pAliqISS, tpRetISSQN, tpRetPisCofins, vRetIRRF, vRetCSLL, vRetCP }
     * @param {(p: {xml: string, id: string, numero: number}) => Promise<void>} [dados.antesDeEnviar]
     *   Chamado com o DPS já assinado, antes do envio. Grave aqui: se a
     *   resposta se perder (timeout, cold start), o número e o XML ficam
     *   registrados e dá para consultar depois com `consultarPorDps` em vez
     *   de ficar sem saber se a nota saiu.
     */
    async emitir(dados) {
      const problemas = conferirRegras(cfg, dados);
      if (problemas.length > 0) {
        // Antes de montar e numerar, de propósito: não faz sentido queimar um
        // número por uma regra que já se sabia que ia falhar.
        return { ok: false, etapa: "regras", problemas };
      }

      const { xml, id } = montarDps(cfg, dados);
      const assinado = assinarDps(xml, id, cfg.certificado);

      if (dados.antesDeEnviar) await dados.antesDeEnviar({ xml: assinado, id, numero: dados.numero });

      const resposta = await enviarDps(cfg, assinado);
      const xmlNfse = descompactar(resposta.json?.nfseXmlGZipB64 ?? resposta.json?.NfseXmlGZipB64);
      const chaveAcesso = extrairChave(resposta.json);

      if (resposta.status >= 200 && resposta.status < 300 && chaveAcesso) {
        return {
          ok: true,
          chaveAcesso,
          numeroNfse: extrairTag(xmlNfse, "nNFSe"),
          xmlNfse,
          xmlDps: assinado,
          dpsId: id,
        };
      }

      return {
        ok: false,
        etapa: "receita",
        status: resposta.status,
        mensagem: descreverErro(resposta),
        erros: listarErros(resposta),
        xmlDps: assinado,
        dpsId: id,
      };
    },

    /**
     * Cancela uma NFS-e. O prazo é definido por cada município — fora dele a
     * Receita recusa, e o caminho passa a ser a substituição.
     */
    async cancelar({ chaveAcesso, motivo, codigoMotivo }) {
      const { xml, id } = montarCancelamento(cfg, { chaveAcesso, motivo, codigoMotivo });
      const assinado = assinarEvento(xml, id, cfg.certificado);
      const resposta = await enviarEvento(cfg, chaveAcesso, assinado);

      if (resposta.status >= 200 && resposta.status < 300) {
        return {
          ok: true,
          xmlEvento: descompactar(
            resposta.json?.eventoXmlGZipB64 ?? resposta.json?.EventoXmlGZipB64,
          ),
          pedidoId: id,
        };
      }
      return {
        ok: false,
        status: resposta.status,
        mensagem: descreverErro(resposta),
        erros: listarErros(resposta),
      };
    },

    consultar: (chaveAcesso) => consultarNfse(cfg, chaveAcesso),
    consultarPorDps: (idDps) => consultarPorDps(cfg, idDps),
    consultarEventos: (chaveAcesso) => consultarEventos(cfg, chaveAcesso),

    /**
     * Tenta conferir NA RECEITA se o cancelamento ficou registrado.
     *
     * Vale rodar depois de cancelar: o `ok: true` de `cancelar` diz que a
     * Receita aceitou o pedido, não que o evento entrou na nota.
     *
     * `registrado` tem TRÊS estados de propósito:
     *
     *   - `true`  — o evento 101101 apareceu na resposta;
     *   - `false` — a rota respondeu e não lista o evento;
     *   - `null`  — **não deu para conferir** (rota fora do ar, 404, conexão
     *     derrubada). Este é hoje o caso comum: ver o aviso em
     *     `consultarEventos`, em `sefin.mjs`.
     *
     * A diferença entre `false` e `null` é a parte que importa. Um booleano
     * transformaria "o ADN não respondeu" em "a nota não foi cancelada", que
     * é afirmar o que não se mediu — e é o tipo de engano que faz alguém
     * cancelar duas vezes ou refaturar um serviço.
     *
     * Quando vier `null`, a conferência autoritativa é a consulta pública do
     * portal (tem captcha, então é tarefa de gente): o cancelamento aparece
     * num bloco "Evento de Cancelamento de NFS-e". Repare que o campo
     * "Situação da NFS-e" continua `100 - NFS-e Gerada` mesmo em nota
     * cancelada — ele descreve a GERAÇÃO, não a validade.
     */
    async cancelamentoRegistrado(chaveAcesso) {
      let r;
      try {
        r = await consultarEventos(cfg, chaveAcesso);
      } catch (e) {
        return {
          registrado: null,
          conferido: false,
          status: null,
          erro: e instanceof Error ? e.message : String(e),
          xml: null,
          bruto: "",
          ondeConferir: CONSULTA_PUBLICA,
        };
      }

      const xml = descompactar(
        r.json?.eventosXmlGZipB64 ?? r.json?.EventosXmlGZipB64 ?? r.json?.eventoXmlGZipB64,
      );
      const corpo = `${xml ?? ""} ${r.texto ?? ""}`;
      const achou = corpo.includes(TIPO_CANCELAMENTO);
      // 2xx é o que separa "a rota respondeu e não tem o evento" de "não deu
      // para perguntar". Sem isso, todo 404 viraria um "não cancelada".
      const conferido = achou || (r.status >= 200 && r.status < 300);

      return {
        registrado: achou ? true : conferido ? false : null,
        conferido,
        status: r.status,
        xml,
        bruto: (r.texto ?? "").slice(0, 2000),
        ...(conferido ? {} : { ondeConferir: CONSULTA_PUBLICA }),
      };
    },

    /** Busca o PDF oficial no ADN. Leia o aviso em `danfse.mjs`. */
    danfse: (chaveAcesso, opcoes) => baixarDanfse(cfg, chaveAcesso, opcoes),

    /**
     * Confere o que precisa estar certo ANTES da primeira emissão:
     * certificado válido, CNPJ do certificado igual ao do emitente, e a
     * conexão com a Receita de pé.
     *
     * Vale rodar antes de emitir pela primeira vez em cada ambiente — e
     * periodicamente, porque certificado A1 vence em um ano.
     */
    async diagnostico() {
      const x = new X509Certificate(cfg.certificado.cert);
      const vence = new Date(x.validTo);
      const diasRestantes = Math.floor((vence - Date.now()) / 86400000);
      const cnpjDoCert = cnpjDoCertificado(x.subject);

      let conexao;
      try {
        // Qualquer rota protegida serve: o que se testa é o handshake com
        // renegociação, não a consulta em si.
        const r = await consultarNfse(cfg, "0".repeat(50));
        conexao = { alcancou: true, status: r.status };
      } catch (e) {
        conexao = { alcancou: false, erro: e.message };
      }

      return {
        ambiente: cfg.ambiente,
        serie: cfg.emitente.serie,
        certificado: {
          titular: x.subject.replace(/\n/g, " "),
          validoAte: x.validTo,
          diasRestantes,
          expirado: diasRestantes < 0,
          // Os dois lados viajam junto com o veredito: quando não batem, a
          // tela mostra QUAIS não batem, em vez de só um "false" sem saída.
          cnpj: cnpjDoCert,
          cnpjEmitente: cfg.emitente.cnpj,
          cnpjConfere: cnpjDoCert === cfg.emitente.cnpj,
        },
        conexao,
        prontoParaEmitir: diasRestantes > 0 && cnpjDoCert === cfg.emitente.cnpj && conexao.alcancou,
      };
    },
  };
}
