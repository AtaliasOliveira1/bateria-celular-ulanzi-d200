// =====================================================================
//  Bateria do Celular - plugin para Ulanzi Studio
//
//  Como funciona (o caminho que a informação percorre):
//
//     Celular (MacroDroid)  ──envia──►  servidor ntfy  ──►  ESTE PLUGIN  ──►  botão
//
//  1) O MacroDroid, no celular, manda a % da bateria para um "tópico"
//     do ntfy (um serviço gratuito que funciona como uma caixa de correio).
//  2) Este plugin fica "escutando" esse tópico por WebSocket - exatamente
//     a mesma técnica que o plugin do Rocket League usa para ouvir o jogo.
//  3) Quando chega uma mensagem, guardamos o valor e desenhamos o botão.
//
//  Este arquivo faz 4 coisas:
//    PARTE 1) Conecta no ntfy (e reconecta sozinho se cair)
//    PARTE 2) Interpreta as mensagens ("87", "carregando", "descarregando")
//    PARTE 3) Desenha o botão (porcentagem, bateria, raio, "há X min")
//    PARTE 4) Conversa com o Ulanzi Studio (botão adicionado, configurações)
// =====================================================================

// ---------------------------------------------------------------------
// CONFIGURAÇÕES TÉCNICAS (normalmente não precisa mexer)
// ---------------------------------------------------------------------
const SERVIDOR_PADRAO = 'ntfy.sh';   // servidor gratuito do ntfy
const TEMPO_RECONEXAO_MS = 3000;     // se cair, tenta de novo a cada 3s
const SEM_QUADROS_MS = 150000;       // 150s sem NADA do servidor (nem "keepalive") = reconecta
const SEM_SINAL_PADRAO_MIN = 45;     // sem mensagem do celular por 45 min = "SEM SINAL"
const TAMANHO = 144;                 // tamanho do ícone do botão (144x144 pixels)
const BATERIA_BAIXA = 20;            // até 20% o botão fica vermelho
const BATERIA_CRITICA = 10;          // até 10% (sem carregar) o botão pisca

// ---------------------------------------------------------------------
// CORES E FONTE
// ---------------------------------------------------------------------
const COR = {
  fundo: '#070b14',
  verde: '#34d399',
  ambar: '#fbbf24',
  vermelho: '#f43f5e',
  azul: '#38bdf8',
  cinza: '#94a3b8',
  cinzaEscuro: '#64748b',
  cinzaClaro: '#cbd5e1',
  branco: '#f8fafc',
};
const FONTE = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

// ---------------------------------------------------------------------
// DADOS (a "memória" do plugin)
// Toda vez que chega uma mensagem do celular, atualizamos este objeto.
// ---------------------------------------------------------------------
const dados = {
  conectado: false,    // estamos ligados no servidor ntfy?
  nivel: null,         // % da bateria (0 a 100). null = ainda não recebemos nada
  carregando: false,   // o carregador está ligado?
  ultimaMsgEm: 0,      // horário (em ms) da última mensagem vinda do celular
  ultimoTempo: 0,      // horário (em ms) da última mensagem vista, usado para "retomar" depois de uma queda
  ultimoQuadroEm: 0,   // última vez que o servidor falou conosco (inclui keepalive)
  abertoEm: 0,         // quando a conexão atual abriu
  erro: '',            // último erro de programa (aparece no log)
};

// Configurações preenchidas pelo usuário na tela do botão (pasta "pi")
const config = {
  topico: '',                        // nome do tópico no ntfy (obrigatório)
  servidor: SERVIDOR_PADRAO,         // servidor ntfy (opcional)
  nome: '',                          // texto no topo do botão (ex.: "MOTO G")
  semSinalMin: SEM_SINAL_PADRAO_MIN, // minutos sem notícias para considerar "sem sinal"
};

function logar(texto) {
  console.log('[BAT] ' + texto);
  try { $UD.logMessage('[BAT] ' + texto, 'info'); } catch (e) { /* ignora */ }
}

function registrarErro(erro) {
  dados.erro = String((erro && erro.message) || erro).slice(0, 80);
  logar('ERRO: ' + ((erro && erro.stack) || erro));
}
window.addEventListener('error', (e) => registrarErro(e.error || e.message));

// ---------------------------------------------------------------------
// PARTE 1: CONEXÃO COM O NTFY
// ---------------------------------------------------------------------
let socket = null;
let timerReconexao = null;

// Monta o endereço do WebSocket a partir da configuração.
// Exemplo: wss://ntfy.sh/bateria-xyz123/ws?since=all
function montarUrl() {
  let host = String(config.servidor || SERVIDOR_PADRAO).trim();
  let protocolo = 'wss://';
  if (/^(http|ws):\/\//i.test(host)) protocolo = 'ws://'; // servidor sem HTTPS (rede local)
  host = host.replace(/^(https?|wss?):\/\//i, '').replace(/\/+$/, '');

  const topico = encodeURIComponent(String(config.topico).trim());

  // "since" diz ao ntfy a partir de quando queremos mensagens:
  //  - primeira vez: "all" = tudo que ele guardou (assim já aparece a bateria atual);
  //  - depois de uma queda: só o que veio depois da última mensagem que vimos.
  const desde = dados.ultimoTempo ? Math.floor(dados.ultimoTempo / 1000) : 'all';

  return protocolo + host + '/' + topico + '/ws?since=' + desde;
}

function conectar() {
  if (!config.topico) return; // sem tópico configurado não há o que ouvir
  // Já existe uma conexão aberta ou em andamento? Então não faz nada.
  if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;

  const url = montarUrl();
  let s;
  try {
    s = new WebSocket(url);
  } catch (erro) {
    registrarErro(erro);
    agendarReconexao();
    return;
  }
  socket = s;

  s.onopen = () => {
    if (s !== socket) return; // evento de uma conexão antiga: ignora
    logar('Conectado em ' + url);
    dados.conectado = true;
    dados.abertoEm = Date.now();
    dados.ultimoQuadroEm = Date.now();
    pedirRedesenho();
  };

  s.onmessage = (mensagem) => {
    if (s !== socket) return;
    dados.ultimoQuadroEm = Date.now();
    if (typeof mensagem.data === 'string') receberQuadro(mensagem.data);
    pedirRedesenho();
  };

  s.onclose = () => {
    if (s !== socket) return;
    // Mantemos o último valor na tela; só a bolinha do canto fica vermelha.
    dados.conectado = false;
    pedirRedesenho();
    agendarReconexao();
  };

  s.onerror = () => { /* o onclose roda logo em seguida e cuida de tudo */ };
}

function agendarReconexao() {
  clearTimeout(timerReconexao);
  timerReconexao = setTimeout(conectar, TEMPO_RECONEXAO_MS);
}

// Fecha a conexão atual e abre outra na hora.
// Usado quando você muda a configuração ou aperta o botão.
function reconectarAgora() {
  clearTimeout(timerReconexao);
  const antigo = socket;
  socket = null; // os eventos do socket antigo passam a ser ignorados
  dados.conectado = false;
  if (antigo) {
    try { antigo.close(); } catch (e) { /* ignora */ }
  }
  conectar();
  pedirRedesenho();
}

// ---------------------------------------------------------------------
// PARTE 2: INTERPRETAR AS MENSAGENS
// O ntfy entrega cada mensagem como um JSON, por exemplo:
//   {"event":"message","time":1766200000,"message":"87"}
// Também chegam quadros "open" e "keepalive" (só avisos de que está vivo).
// ---------------------------------------------------------------------
function receberQuadro(texto) {
  let quadro;
  try {
    quadro = JSON.parse(texto);
  } catch (e) {
    return; // não era JSON: ignora
  }
  if (!quadro || quadro.event !== 'message') return;

  const quando = (Number(quadro.time) || Math.floor(Date.now() / 1000)) * 1000;
  const conteudo = String(quadro.title || '') + ' ' + String(quadro.message || '');
  interpretarTexto(conteudo, quando);
}

// Entende o texto que o MacroDroid mandou. Aceita, por exemplo:
//   "87"                  -> nível 87%
//   "87%"                 -> nível 87%
//   "carregando"          -> carregador ligado
//   "descarregando"       -> carregador desligado
//   "87 carregando"       -> os dois de uma vez
function interpretarTexto(textoOriginal, quando) {
  const t = textoOriginal.toLowerCase();
  let entendeu = false;

  // 1) Procura um número entre 0 e 100
  const numero = t.match(/\d{1,3}/);
  if (numero) {
    const valor = parseInt(numero[0], 10);
    if (valor >= 0 && valor <= 100) {
      dados.nivel = valor;
      entendeu = true;
    }
  }

  // 2) Procura palavras sobre o carregador.
  //    A ordem importa: "descarregando" contém "carregando", então testamos primeiro.
  if (/descarreg|desconect|unplug|discharg|not charging/.test(t)) {
    dados.carregando = false;
    entendeu = true;
  } else if (/carreg|charg|conect|plug/.test(t)) {
    dados.carregando = true;
    entendeu = true;
  }

  if (entendeu) {
    dados.ultimaMsgEm = Math.max(dados.ultimaMsgEm, quando);
    dados.ultimoTempo = Math.max(dados.ultimoTempo, quando);
  }
}

// ---------------------------------------------------------------------
// PARTE 3: DESENHAR O BOTÃO
// ---------------------------------------------------------------------

// Retângulo com cantos arredondados (só cria o "caminho"; quem chama pinta)
function caminhoArredondado(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Escreve texto; diminui a fonte sozinho se não couber na largura
function texto(ctx, str, x, y, op = {}) {
  str = String(str);
  const peso = op.peso || 600;
  const largura = op.largura || TAMANHO - 16;
  let t = op.tamanho || 14;

  ctx.save();
  ctx.font = peso + ' ' + t + 'px ' + FONTE;
  while (t > 7 && ctx.measureText(str).width > largura) {
    t--;
    ctx.font = peso + ' ' + t + 'px ' + FONTE;
  }
  ctx.fillStyle = op.cor || COR.branco;
  ctx.textAlign = op.alinhar || 'center';
  ctx.textBaseline = 'middle';
  if (op.brilho) {
    ctx.shadowColor = op.brilho;
    ctx.shadowBlur = op.blur || 12;
  }
  ctx.fillText(str, x, y);
  ctx.restore();
}

function cortar(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Transforma milissegundos em "agora", "há 5 min", "há 2 h"...
function formatarIdade(ms) {
  const seg = Math.max(0, Math.floor(ms / 1000));
  if (seg < 60) return 'agora';
  const min = Math.floor(seg / 60);
  if (min < 60) return 'há ' + min + ' min';
  const h = Math.floor(min / 60);
  if (h < 24) return 'há ' + h + ' h';
  return 'há ' + Math.floor(h / 24) + ' d';
}

// Escolhe a cor conforme o nível da bateria
function corDoNivel(nivel) {
  if (nivel <= BATERIA_BAIXA) return COR.vermelho;
  if (nivel <= 50) return COR.ambar;
  return COR.verde;
}

// Descobre em que situação estamos. Isso decide o que desenhar.
function calcularSituacao() {
  if (!config.topico) return 'semConfig';
  if (dados.nivel === null) return dados.conectado ? 'aguardando' : 'semConexao';
  const idade = Date.now() - dados.ultimaMsgEm;
  if (idade > config.semSinalMin * 60000) return 'semSinal';
  return 'normal';
}

// Fundo escuro com um brilho suave da cor do estado
function fundoBase(ctx, cor) {
  ctx.fillStyle = COR.fundo;
  ctx.fillRect(0, 0, TAMANHO, TAMANHO);
  if (cor) {
    const g = ctx.createRadialGradient(72, 50, 0, 72, 50, 100);
    g.addColorStop(0, cor + '40'); // "40" = transparência (cerca de 25%)
    g.addColorStop(1, cor + '00'); // "00" = totalmente transparente
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, TAMANHO, TAMANHO);
  }
}

// Topo do botão: nome do aparelho + bolinha de conexão
//   verde = conectado ao servidor | vermelha = desconectado
function cabecalho(ctx) {
  const nome = (config.nome || 'CELULAR').toUpperCase();
  texto(ctx, cortar(nome, 14), 10, 14, { peso: 700, tamanho: 11, cor: COR.cinza, alinhar: 'left', largura: 108 });

  const cor = dados.conectado ? COR.verde : COR.vermelho;
  ctx.save();
  ctx.shadowColor = cor;
  ctx.shadowBlur = 8;
  ctx.fillStyle = cor;
  ctx.beginPath();
  ctx.arc(TAMANHO - 13, 14, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// Raio (símbolo de "carregando"), desenhado ponto a ponto
function desenharRaio(ctx, cx, cy, altura, cor) {
  const k = altura / 20; // fator de escala (o desenho base tem 20 de altura)
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(k, k);
  ctx.beginPath();
  ctx.moveTo(2, -10);
  ctx.lineTo(-6, 2);
  ctx.lineTo(-1, 2);
  ctx.lineTo(-3, 10);
  ctx.lineTo(6, -3);
  ctx.lineTo(1, -3);
  ctx.closePath();
  ctx.fillStyle = cor;
  ctx.fill();
  ctx.restore();
}

// Desenho da bateria (corpo + pontinha + enchimento proporcional)
function desenharBateria(ctx, nivel, cor, carregando, apagada) {
  const x = 20, y = 76, w = 98, h = 26;

  // Pontinha da direita
  caminhoArredondado(ctx, x + w + 1, y + 8, 6, h - 16, 2);
  ctx.fillStyle = apagada ? COR.cinzaEscuro : COR.cinzaClaro;
  ctx.fill();

  // Corpo (só o contorno)
  caminhoArredondado(ctx, x, y, w, h, 7);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = apagada ? COR.cinzaEscuro : COR.cinzaClaro;
  ctx.stroke();

  // Enchimento: largura proporcional ao nível
  const miolo = w - 8;
  const largura = Math.max(nivel > 0 ? 5 : 0, Math.round(miolo * nivel / 100));
  if (largura > 0) {
    ctx.save();
    if (!apagada) {
      ctx.shadowColor = cor;
      ctx.shadowBlur = 8;
    }
    caminhoArredondado(ctx, x + 4, y + 4, largura, h - 8, 4);
    ctx.fillStyle = apagada ? COR.cinzaEscuro : cor;
    ctx.fill();
    ctx.restore();
  }

  // Raio por cima quando está carregando (com contorno escuro para destacar)
  if (carregando) {
    ctx.save();
    ctx.shadowColor = COR.fundo;
    ctx.shadowBlur = 6;
    desenharRaio(ctx, x + w / 2, y + h / 2, 24, COR.branco);
    ctx.restore();
  }
}

// ----- Telas de aviso (quando ainda não há bateria para mostrar) -----
function desenharAviso(ctx, titulo, corTitulo, linhas) {
  fundoBase(ctx);
  cabecalho(ctx);
  texto(ctx, titulo, 72, 46, { peso: 700, tamanho: 18, cor: corTitulo, largura: 128 });
  linhas.forEach((l, i) => {
    texto(ctx, l, 72, 76 + i * 16, { tamanho: 11, cor: COR.cinzaClaro, peso: 500, largura: 128 });
  });
}

// ----- A tela principal -----
function desenharBotao(ctx) {
  const situacao = calcularSituacao();

  if (situacao === 'semConfig') {
    return desenharAviso(ctx, 'CONFIGURE', COR.ambar,
      ['Digite o tópico na', 'config do botão no', 'Ulanzi Studio']);
  }
  if (situacao === 'semConexao') {
    return desenharAviso(ctx, 'SEM CONEXÃO', COR.vermelho,
      ['Não consegui falar com', cortar(String(config.servidor || SERVIDOR_PADRAO).replace(/^\w+:\/\//, ''), 22), 'Tentando de novo...']);
  }
  if (situacao === 'aguardando') {
    return desenharAviso(ctx, 'AGUARDANDO', COR.ambar,
      ['Esperando o celular', 'mandar a bateria', '(MacroDroid)']);
  }

  // A partir daqui temos um nível para mostrar
  const nivel = dados.nivel;
  const semSinal = situacao === 'semSinal';
  const idade = Date.now() - dados.ultimaMsgEm;
  const cor = semSinal ? COR.cinzaEscuro : corDoNivel(nivel);

  // Pisca quando está crítico, fora do carregador e com sinal
  const critico = !semSinal && !dados.carregando && nivel <= BATERIA_CRITICA;
  const fase = Math.floor(Date.now() / 1000) % 2 === 0; // alterna a cada segundo

  fundoBase(ctx, cor);
  if (critico && fase) {
    ctx.fillStyle = 'rgba(244, 63, 94, 0.30)';
    ctx.fillRect(0, 0, TAMANHO, TAMANHO);
  }
  cabecalho(ctx);

  // Número grande
  texto(ctx, nivel + '%', 72, 50, {
    peso: 700, tamanho: 46, cor: semSinal ? COR.cinza : COR.branco,
    brilho: semSinal ? null : cor, blur: 14, largura: 124,
  });

  desenharBateria(ctx, nivel, cor, dados.carregando && !semSinal, semSinal);

  // Rodapé: situação + "há quanto tempo"
  let situacaoTexto = 'NA BATERIA';
  let corSituacao = COR.cinza;
  if (semSinal) { situacaoTexto = 'SEM SINAL'; corSituacao = COR.ambar; }
  else if (dados.carregando) { situacaoTexto = 'CARREGANDO'; corSituacao = COR.verde; }
  else if (nivel <= BATERIA_BAIXA) { situacaoTexto = 'BATERIA BAIXA'; corSituacao = COR.vermelho; }

  texto(ctx, situacaoTexto, 72, 120, { peso: 700, tamanho: 12, cor: corSituacao, largura: 128 });
  texto(ctx, formatarIdade(idade), 72, 134, { peso: 500, tamanho: 10, cor: COR.cinzaEscuro, largura: 128 });
}

// ---------------------------------------------------------------------
// PARTE 4: BOTÕES E LIGAÇÃO COM O ULANZI STUDIO
// ---------------------------------------------------------------------

// Cada botão colocado no deck vira um destes objetos
const ACTIONS = {};

class BotaoBateria {
  constructor(context) {
    this.context = context;
    this.ultimaImagem = ''; // para não reenviar a mesma imagem à toa
  }

  draw() {
    const canvas = document.createElement('canvas');
    canvas.width = TAMANHO;
    canvas.height = TAMANHO;
    const ctx = canvas.getContext('2d');

    try {
      desenharBotao(ctx);
    } catch (erro) {
      // Se o desenho falhar, mostramos o erro escrito no próprio botão
      registrarErro(erro);
      ctx.fillStyle = COR.fundo;
      ctx.fillRect(0, 0, TAMANHO, TAMANHO);
      texto(ctx, 'ERRO', 72, 44, { peso: 700, tamanho: 20, cor: COR.vermelho });
      texto(ctx, dados.erro.slice(0, 22), 72, 76, { tamanho: 10, cor: COR.cinzaClaro });
      texto(ctx, dados.erro.slice(22, 44), 72, 90, { tamanho: 10, cor: COR.cinzaClaro });
    }

    const base64 = canvas.toDataURL('image/png').split(',')[1];
    if (base64 === this.ultimaImagem) return; // nada mudou, não precisa enviar
    this.ultimaImagem = base64;
    $UD.setBaseDataIcon(this.context, base64);
  }
}

function redesenharTudo() {
  for (const contexto in ACTIONS) {
    try {
      ACTIONS[contexto].draw();
    } catch (erro) {
      registrarErro(erro); // um botão com problema não trava os outros
    }
  }
}

// Várias mensagens podem chegar de uma vez (ex.: ao reconectar). Para não
// redesenhar a cada uma, agrupamos os pedidos e desenhamos no máximo 5x/s.
let desenhoAgendado = false;
function pedirRedesenho() {
  if (desenhoAgendado) return;
  desenhoAgendado = true;
  setTimeout(() => {
    desenhoAgendado = false;
    redesenharTudo();
  }, 200);
}

// Relógio de 1 segundo. Serve para:
//  - atualizar o "há 5 min" e a piscada do modo crítico;
//  - vigiar se a conexão ficou muda (e reconectar).
setInterval(() => {
  if (socket && socket.readyState === 1 && Date.now() - dados.ultimoQuadroEm > SEM_QUADROS_MS) {
    logar('Conexão muda há muito tempo, reconectando');
    reconectarAgora();
  }
  redesenharTudo(); // só envia ao deck se a imagem realmente mudou
}, 1000);

// ---------------------------------------------------------------------
// Configurações do botão (preenchidas em pi/index.html)
// ---------------------------------------------------------------------
function aplicarParametros(param) {
  if (!param || typeof param !== 'object') return;

  const novoTopico = String(param.topico || '').trim();
  const novoServidor = String(param.servidor || '').trim() || SERVIDOR_PADRAO;
  const mudouConexao = novoTopico !== config.topico || novoServidor !== config.servidor;

  config.topico = novoTopico;
  config.servidor = novoServidor;
  config.nome = String(param.nome || '').trim();
  const min = parseInt(param.semSinalMin, 10);
  config.semSinalMin = min > 0 ? min : SEM_SINAL_PADRAO_MIN;

  if (mudouConexao) {
    // Outro tópico = outro celular: esquecemos o que sabíamos e reconectamos
    dados.nivel = null;
    dados.carregando = false;
    dados.ultimaMsgEm = 0;
    dados.ultimoTempo = 0;
    reconectarAgora();
  }
  pedirRedesenho();
}

// ---------------------------------------------------------------------
// Ligação com o Ulanzi Studio
// ---------------------------------------------------------------------
$UD.connect('com.ataliasoliveira1.phonebattery');

$UD.onConnected(() => {
  console.log('[BAT] Connected to Ulanzi Studio');
});

// Chamado quando você arrasta o botão para o deck (e quando o Studio abre)
$UD.onAdd((evt) => {
  const context = evt.context;
  if (!ACTIONS[context]) ACTIONS[context] = new BotaoBateria(context);
  // Só aplica se o botão já tem um tópico salvo. Assim, arrastar um 2º botão
  // (ainda vazio) não apaga a configuração que já existe.
  if (evt.param && evt.param.topico) aplicarParametros(evt.param);
  ACTIONS[context].draw();
});

// Chamado quando você muda algo na tela de configuração do botão
$UD.onParamFromApp((evt) => aplicarParametros(evt.param));
$UD.onParamFromPlugin((evt) => aplicarParametros(evt.param));

// Chamado quando você APERTA o botão no deck: reconecta e busca o valor de novo
$UD.onRun((evt) => {
  if (evt.context && !ACTIONS[evt.context]) ACTIONS[evt.context] = new BotaoBateria(evt.context);
  dados.ultimoTempo = 0; // pede tudo de novo ao servidor
  reconectarAgora();
});

// A tela de configuração pede o status (caixa "Status" lá)
$UD.onSendToPlugin((evt) => {
  if (evt.payload && evt.payload.pedir === 'status') {
    $UD.sendToPropertyInspector({
      status: {
        conectado: dados.conectado,
        nivel: dados.nivel,
        carregando: dados.carregando,
        ultimaMensagem: dados.ultimaMsgEm ? new Date(dados.ultimaMsgEm).toLocaleString() : '(nenhuma ainda)',
        endereco: config.topico ? montarUrl() : '(tópico não configurado)',
        erro: dados.erro,
      },
    }, evt.context);
  }
});

// Chamado quando você remove o botão do deck
$UD.onClear((evt) => {
  if (evt.param) {
    for (let i = 0; i < evt.param.length; i++) {
      delete ACTIONS[evt.param[i].context];
    }
  }
});
