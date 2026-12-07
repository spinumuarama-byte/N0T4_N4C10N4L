# nfse-nacional

Emissão de NFS-e pelo **Padrão Nacional** brasileiro, direto na API da Receita
(Sefin Nacional + ADN). Monta a DPS, assina em XMLDSig, envia por mTLS, cancela
e busca o DANFSe.

Sem estado, sem banco, sem framework: recebe dados, devolve dados.

```bash
npm install github:spinumuarama-byte/nfse-nacional
```

---

## Antes de tudo: onde isto pode rodar

**Só em Node.** Não é preferência, é restrição técnica.

O servidor da Receita não pede o certificado no handshake inicial: aceita a
conexão e só pede depois, por **renegociação TLS**. Renegociação só existe até
o TLS 1.2 — o 1.3 a eliminou — e exige uma pilha TLS que a implemente.

Medido, não suposto:

| Ambiente | Pilha TLS | Resultado |
|---|---|---|
| Node 20+ | OpenSSL | funciona |
| Deno / Supabase Edge Functions | rustls | **conexão cai, sem resposta** |
| Cloudflare Workers | BoringSSL (sem mTLS cliente) | não serve |
| curl com OpenSSL 3 | OpenSSL | falha por padrão; precisa de `--tls-max 1.2` |

Não há configuração que resolva no Deno — é ausência de recurso no rustls.
Isso decide a hospedagem: Netlify Functions, Vercel, Railway, Fly, VPS. Não
Supabase Edge Functions.

---

## Uso

```js
import { criarEmissor } from "nfse-nacional";

const nfse = criarEmissor({
  ambiente: "producao",              // padrão: "homologacao"
  emitente: {
    cnpj: "65730965000185",
    municipio: "4115200",            // código IBGE, 7 dígitos
    serie: 1,                        // ver "Série" abaixo
    telefone: "44991629494",
    email: "contato@exemplo.com",
  },
  servico: {
    cTribNac: "150307",              // código de tributação nacional
    cTribMun: "001",                 // código do serviço no seu município
    descricao: "Locação de equipamento, sem operador.",
    cNBS: "111019000",               // opcional
    pTotTribSN: "6.00",              // % total de tributos do Simples
  },
  certificado: {                     // A1 em PEM
    cert: process.env.NFSE_CERT_PEM,
    key: process.env.NFSE_KEY_PEM,
  },
  verAplic: "MeuSistema_1.0",        // aparece nos XMLs
});
```

### Lucro Presumido (fora do Simples)

```js
const nfse = criarEmissor({
  emitente: { cnpj, municipio, serie: 1, regime: "presumido" }, // ou "real"
  servico: {
    cTribNac: "040101", cTribMun: "401", descricao: "Consulta médica.",
    pAliqISS: "3",                     // % de ISS (opcional: o município pode aplicar a dele)
    // PIS 0,65% e COFINS 3,00% (CST 01) são o padrão; mude com pAliqPis/pAliqCofins/cstPisCofins
    pTotTrib: { fed: "13.33", mun: "3.00" }, // Lei 12.741; sem isso vai indTotTrib 0
  },
  certificado, verAplic,
});

// Retenções por nota (tomador pessoa jurídica que retém):
await nfse.emitir({ ...dados, tributos: { tpRetISSQN: "2", tpRetPisCofins: "3", vRetIRRF: 30, vRetCSLL: 20 } });
```

No Simples o XML continua exatamente o mesmo de antes.

### Descrição e informações complementares

Dois campos de texto, com regras diferentes no leiaute:

| Campo | Opção | Limite | Quebra de linha | Caracteres |
|---|---|---|---|---|
| `xDescServ` | `descricao` | 2000 | **aceita** | qualquer |
| `xInfComp` | `informacoesComplementares` | 2000 | **não aceita** | só até U+00FF (Latin-1) |

`informacoesComplementares` passa por `textoLinhaUnica`: quebras viram ` | `,
travessão e aspas curvas viram `-` e `"`, e o que estiver fora do Latin-1 cai —
porque cada um desses reprova a DPS e queima um número. Acentos do português
passam intactos. Texto acima de 2000 é barrado antes do envio (`conferirRegras`).

Uso típico em saúde: a descrição, em várias linhas, diz o serviço, a data, o
profissional (CRM) e o paciente; as informações complementares levam a frase
de dedução do IRPF.

### Antes da primeira emissão

```js
console.log(await nfse.diagnostico());
// { ambiente, serie, certificado: { titular, validoAte, diasRestantes,
//   expirado, cnpjConfere }, conexao: { alcancou, status }, prontoParaEmitir }
```

Vale rodar periodicamente: **certificado A1 vence em um ano** e a emissão
simplesmente para no dia seguinte.

### Emitir

```js
const r = await nfse.emitir({
  numero: 42,                        // a numeração é sua — veja abaixo
  tomador: {
    documento: "48089450000129",     // CPF (11) ou CNPJ (14)
    nome: "CLIENTE LTDA",
    cep: "87900000",
    logradouro: "BRASIL",
    numero: "1116",
    complemento: "ANDAR TERREO",
    bairro: "CENTRO",
    municipio: "4113502",            // IBGE
  },
  municipioPrestacao: "4113502",
  valor: 2000,
  competencia: "2026-05-12",         // AAAA-MM-DD

  // Grave aqui, antes do envio: se a resposta se perder (timeout, cold
  // start), você ainda tem o número e o XML para consultar depois.
  async antesDeEnviar({ xml, id, numero }) {
    await db.salvarDpsPendente({ numero, dpsId: id, xml });
  },
});

if (r.ok) {
  r.chaveAcesso;   // 50 caracteres
  r.numeroNfse;    // numeração da Receita, diferente do seu nDPS
  r.xmlNfse;       // NFS-e autorizada e assinada pela Receita — guarde esta
} else if (r.etapa === "regras") {
  r.problemas;     // [{ codigo: "E0188", mensagem: "..." }]
} else {
  r.mensagem;      // recusa da Receita, já legível
  r.erros;         // [{ codigo, descricao, complemento }]
}
```

Tomador pessoa física vai só com `documento` e `nome` — o leiaute não exige
endereço, e pedir endereço de PF só para emitir nota é atrito à toa.

### Cancelar

```js
const c = await nfse.cancelar({
  chaveAcesso: "4115200...",
  motivo: "Servico nao foi prestado ao cliente.", // mínimo 15 caracteres
  codigoMotivo: MOTIVO.SERVICO_NAO_PRESTADO,      // 1 erro, 2 não prestado, 9 outros
});
```

O **prazo é definido por cada município**. Fora dele a Receita recusa, e o
caminho passa a ser substituição, não cancelamento.

**Não deixe o `codigoMotivo` fixo.** Ele parece burocracia e é a única coisa
que separa *"refaça a nota"* (1) de *"não havia o que faturar"* (2). Como
cobrança sem nota válida costuma voltar para a fila de faturamento, mandar
sempre `1` faz o sistema refaturar serviço que não aconteceu. Pergunte ao
usuário e guarde o código junto da nota.

A nota **não some** quando é cancelada: ela continua existindo, e o que muda é
a lista de eventos dela. Perguntar "a nota existe?" responde "sim" nos dois
casos — por isso a conferência tem de olhar os eventos, não a nota.

```js
const c = await nfse.cancelamentoRegistrado(chaveAcesso);
c.registrado;   // true | false | null
c.ondeConferir; // presente quando registrado === null
```

`registrado` tem três estados porque a conferência pode simplesmente não
acontecer:

| Valor | Quer dizer |
|---|---|
| `true` | o evento 101101 apareceu na resposta |
| `false` | a rota respondeu (2xx) e não lista o evento |
| `null` | **não deu para conferir** — rota fora do ar, 404, conexão derrubada |

⚠️ **Hoje `null` é o caso comum.** A rota de eventos do ADN está documentada,
mas não foi possível fazê-la responder com certificado de contribuinte contra
a produção (medido em dez/2026; a tabela de respostas está no comentário de
`consultarEventos`, em `src/sefin.mjs`). No mesmo período o DANFSe do ADN
estava em 503 e o feed de DFe derrubava a conexão — é a distribuição do ADN,
não o seu caminho.

Enquanto for assim, a conferência autoritativa é a **consulta pública** do
portal (<https://www.nfse.gov.br/consultapublica>), que tem captcha e portanto
é tarefa de gente. O cancelamento aparece lá num bloco *"Evento de
Cancelamento de NFS-e"*, com autor e data. Repare: o campo **"Situação da
NFS-e" continua `100 - NFS-e Gerada`** mesmo em nota cancelada — ele descreve
a geração, não a validade. Quem conta o cancelamento é o bloco de evento.

O que **você controla** é guardar o XML do evento que a Receita devolve no
cancelamento (`eventoXmlGZipB64` na resposta). Ele é o comprovante, do mesmo
jeito que o XML da nota: assinado, com a data de registro. Sem ele sobra o
status no seu banco, que é palavra sua.

### DANFSe (o PDF)

```js
const d = await nfse.danfse(chaveAcesso);
if (d.ok) salvar(d.pdf);                 // Buffer
else if (d.servicoForaDoAr) { /* plano B */ }
```

⚠️ **Este serviço da Receita cai com frequência**, às vezes por semanas
(jan/2026 ~15 dias, out/2026, dez/2026). O sintoma é
`503 "No server is available to handle this request"`, que vem do balanceador
quando não há servidor atrás da rota. Não existe alternativa oficial: a
consulta pública do portal usa o mesmo serviço, atrás de captcha.

Por isso existe o plano B:

```js
// No navegador. Requer jspdf e jspdf-autotable no seu projeto.
import { gerarDanfse } from "nfse-nacional/danfse-pdf";

const blob = gerarDanfse(xmlNfse);  // o XML autorizado que você guardou
```

Gera o Documento Auxiliar a partir do XML assinado pela Receita, com a chave
de acesso impressa e o rodapé dizendo que o documento foi gerado pelo sistema
do prestador. O DANFSe **não é a nota** — é a representação impressa dela;
quem tem valor fiscal é o XML. Gerar o auxiliar a partir do XML é o que todo
ERP faz.

---

## A numeração é sua

A biblioteca **não guarda estado** e não sabe qual foi o último número. Quem
sabe é o seu banco.

```sql
-- Aloque de forma atômica.
update nfse_series set ultimo_numero = ultimo_numero + 1
 where serie = 1 and ativa
 returning ultimo_numero;
```

E **nunca reaproveite um número**, nem depois de uma recusa: a Receita trata
número repetido como duplicidade (E0014). Um furo na sequência é preferível a
uma colisão — e não aparece na nota, porque o número que o cliente vê é o
`nNFSe`, que a Receita atribui e mantém contínuo por CNPJ.

---

## Série: a armadilha que custa um número

A série **pertence ao canal de emissão, não à empresa**:

| Faixa | Canal |
|---|---|
| **1 – 49999** | **emissão por aplicativo próprio — é o seu caso aqui** |
| 50000 – 69999 | Emissor Móvel |
| 70000 – 79999 | Emissor Web do Portal |
| 80000 – 89999 | Transcrição manual |

Copiar a série das notas antigas da empresa é o erro natural — e devolve
**E0010**, queimando um número. Se a empresa já emitia pelo Emissor Web, as
notas dela estão na faixa 70000; as suas, por API, não podem estar.

A configuração recusa série fora da faixa antes de qualquer envio.

---

## O que é conferido antes de enviar

Cada DPS recusada queima um número. Estas regras do Anexo I oficial são
verificadas localmente, antes de sair da máquina:

| Código | O quê |
|---|---|
| E0010 | série fora da faixa do canal |
| E0015 | competência posterior à emissão |
| E0188 | CNPJ do tomador inválido (dígito verificador) |
| E0206 | CPF do tomador inválido |
| E0202 | prestador e tomador com o mesmo CNPJ |
| E0302 | município de prestação ausente ou fora do padrão IBGE |
| E0315 | código de serviço municipal "000" |

A competência posterior à emissão é corrigida sozinha: serviço agendado para
o mês que vem e faturado hoje tem competência **hoje**.

---

## Limitações conhecidas

- **Lucro Presumido / Real: validado só contra os XSDs.** O construtor emite
  Não Optante (`regime: "presumido"`), alíquota de ISS, PIS/COFINS cumulativos
  e retenções, e tudo passa nos esquemas oficiais — mas ainda não foi
  autorizado pela Receita em produção. Regras de negócio (por exemplo, se o seu
  município aceita `pAliq` informado) só a Receita confere.
- **Um serviço por nota.** O leiaute aceita só um `cServ` por DPS mesmo, mas
  a descrição é a mesma para todas as notas (dá para sobrescrever por nota com
  `descricao`).
- **Leiaute NT-009 (Reforma Tributária) incompleto.** `leiauteNT009: true`
  hoje gera documento inválido. Ver abaixo.
- **Produção restrita diverge da produção.** O ambiente de homologação já
  valida o esquema da Reforma Tributária (exige `finNFSe`, `indDest`, grupo
  IBS/CBS); a produção segue no leiaute anterior. Consequência prática:
  **a homologação não serve para validar o leiaute que a produção aceita.**
  Use o teste local contra os XSDs para isso.

### Reforma Tributária

Quando a produção migrar, serão necessários `finNFSe`, `indDest` e o grupo
IBS/CBS, nessa ordem. Medido contra a produção restrita, um erro por vez:

```
sem finNFSe   -> E1235 "expected: 'cMotivoEmisTI, finNFSe'"
finNFSe = 1   -> E1235 "TSRTCFinNFSe - Enumeration constraint failed"
finNFSe = 0   -> E1235 "invalid child element 'serv' ... expected: 'indDest'"
```

É o motivo principal para usar biblioteca em vez de copiar código: quando
isso virar obrigatório, é um `npm update` em vez de editar cada projeto.

---

## Certificado A1 em PEM

O `.pfx` precisa virar dois PEMs. Rode você mesmo — a senha não deve passar
por script de terceiros:

```bash
openssl pkcs12 -in certificado.pfx -nodes -out full.pem      # pede a senha
openssl x509 -in full.pem -out cert.pem
openssl pkey  -in full.pem -out key.pem
```

Guarde em variável de ambiente ou cofre de segredos, nunca no repositório.
Se o destino não aceita quebra de linha, use base64 e decodifique na carga.

---

## Testes

```bash
npm test
```

Gera um certificado descartável na hora e valida os XMLs contra os **XSDs
oficiais** do Padrão Nacional. Não fala com a Receita e não emite nada — roda
em CI sem segredo nenhum.

---

## Documentação oficial

<https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual>

Vale saber onde cada coisa está, porque não é óbvio:

| Documento | O que só está nele |
|---|---|
| Anexo I | leiaute da DPS/NFS-e e as 429 regras com código de erro |
| Anexo II | leiaute do pedido de evento e dos eventos |
| Manual Contribuintes — API Sefin | `POST /nfse`, `GET /nfse/{chave}`, `/dps/{id}`, eventos |
| Manual Contribuintes — API ADN | `GET /DFe/{NSU}`, `GET /NFSe/{chave}/Eventos` |
| **Manual Municípios — API ADN** | **`GET /danfse/{chave}`** — não aparece nos manuais de contribuinte |
| Esquemas XSD | o pacote de `.xsd`, que é a única fonte confiável de ordem de campos |

O corpo das requisições (`dpsXmlGZipB64`, `pedidoRegistroEventoXmlGZipB64`,
gzip + base64) **não está documentado em lugar nenhum** — foi descoberto
contra a homologação.

---

## Licença

MIT.
