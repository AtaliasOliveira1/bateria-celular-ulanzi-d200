# 🔋 Bateria do Celular - Plugin Ulanzi

Mostra a bateria do seu celular Android no Ulanzi Deck: porcentagem, barra, raio quando está
carregando, aviso de bateria baixa (pisca abaixo de 10%) e "SEM SINAL" se o celular parar de avisar.

## Como funciona

```
Celular (MacroDroid) ──► servidor ntfy (caixa de correio) ──► plugin no PC ──► botão do deck
```

O plugin roda dentro do Ulanzi Studio no PC e não consegue "perguntar" nada ao celular.
Por isso o celular **empurra** a informação para um tópico do [ntfy](https://ntfy.sh) (gratuito),
e o plugin fica escutando esse tópico por WebSocket. Funciona mesmo com o celular no 4G.

## Instalação do plugin

1. Copie a pasta `com.ataliasoliveira1.phonebattery.ulanziPlugin` para a mesma pasta de plugins
   onde está o plugin do Rocket League.
2. Reinicie o Ulanzi Studio.
3. Arraste **Bateria do Celular** para um botão.
4. Na configuração do botão, clique em **Gerar tópico aleatório** (anote o nome gerado).

## Configuração do MacroDroid

Use o **mesmo tópico** nos três macros. Em todos, a ação é **HTTP Request**:
método **POST**, URL `https://ntfy.sh/SEU-TOPICO`, e o corpo (body) indicado abaixo.

**Macro 1 - Nível da bateria**
- Gatilhos: *Intervalo regular* (15 minutos) e, se quiser, *Nível de bateria* (ex.: ao chegar em 20%, 10%).
- Corpo: o nível da bateria. Toque no botão **"..."** ao lado do campo e escolha *Battery level*
  (o texto mágico costuma ser `[battery]`). Mande só isso, sem outro texto.

**Macro 2 - Carregador ligado**
- Gatilho: *Power Connected* (carregador conectado).
- Corpo: `carregando`

**Macro 3 - Carregador desligado**
- Gatilho: *Power Disconnected*.
- Corpo: `descarregando`

Dicas: nas configurações do Android, deixe o MacroDroid **sem restrição de bateria**, senão o
sistema pode atrasar os gatilhos. Para testar sem o celular, abra `https://ntfy.sh/SEU-TOPICO`
no navegador do PC e envie uma mensagem `63`: o botão deve mostrar 63%.

## O que o plugin entende

| Mensagem | Efeito |
|---|---|
| `87` ou `87%` | nível 87% |
| `carregando` | mostra o raio / "CARREGANDO" |
| `descarregando` | "NA BATERIA" |
| `87 carregando` | os dois de uma vez |

## Cores e estados

| Visual | Significado |
|---|---|
| Verde / âmbar / vermelho | acima de 50% / 21 a 50% / até 20% |
| Fundo piscando | até 10% e fora do carregador |
| Cinza + "SEM SINAL" | nenhuma mensagem do celular há mais tempo que o limite configurado |
| Bolinha verde / vermelha | conectado / desconectado do servidor ntfy |

Apertar o botão no deck força uma reconexão.

## Privacidade

Quem souber o nome do seu tópico pode ler e escrever nele, então use o gerado aleatoriamente
(não compartilhe). Se quiser algo totalmente seu, dá para hospedar o próprio ntfy e informar o
endereço no campo "Servidor".

## Arquivos

- `manifest.json`: identidade do plugin e lista de botões
- `plugin/app.js`: toda a lógica (conexão, interpretação, desenho)
- `pi/index.html`: tela de configuração do botão
- `libs/js/`: biblioteca oficial do Ulanzi (Apache 2.0, ver `LICENSE-ulanzi-sdk`)
