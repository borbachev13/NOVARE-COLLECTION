# NOVARE COLLECTION · loja de drop

Site de drop com sistema próprio de pedidos. Não usa nenhuma integração nem
dependência: só Node.js 22.13 ou mais novo, que já vem com o SQLite embutido.

- **Loja** (`/`): contagem regressiva, vitrine de bolsas com busca, ordenação e filtro por
  categoria (`/categoria/ID`), página de cada bolsa (`/bolsa/ID`) com galeria, zoom nas fotos,
  vídeos, variações (cada uma pode ter a própria foto), escolha de quantidade e carrinho.
  **Entrega**: retirada (local e horário configurados no painel) ou **envio com a etiqueta do
  cliente**: ele anexa o PDF da etiqueta (Correios, Shopee etc.) no checkout e paga uma taxa por bolsa
  (Configurações, padrão R$ 0,50). O painel baixa a etiqueta para imprimir, e o aviso
  "foi enviado" marca o pedido como Enviado. Etiquetas ficam em `etiquetas/` na pasta de dados.
  **Pagamento**: PIX para todos. **Fiado** só para os clientes que você liberar na aba Clientes
  (o servidor confere). No fiado, o pagamento é marcado à parte: o cliente pode retirar antes de
  pagar, e o painel mostra o "Fiado a receber" e quanto cada cliente deve.
- **Cobrança semanal do fiado**: a semana vai de sábado a sexta. Toda quarta às 8h (Brasília) o
  servidor manda por e-mail, para cada revendedor com fiado, o extrato da semana fechada e das
  anteriores, com o PIX copia e cola já com o valor. Vence na segunda (5 dias depois). Quem passa
  do vencimento fica com o fiado bloqueado (só compra no PIX) até pagar; ao registrar o pagamento,
  libera sozinho. A aba **Cobrança** do painel mostra vencido, cobrado a vencer e ainda não cobrado,
  com "Cobrar no WhatsApp" (mensagem com o PIX) e "Reenviar e-mail". Para o PIX copia e cola,
  preencha em Configurações a chave PIX, o nome do recebedor e a cidade.
  Cada revendedor pode ter fechamento **semanal** (padrão) ou **mensal** (aba Clientes). No mensal,
  o mês fecha no último dia e a cobrança sai na primeira quarta depois, às 8h; vence 5 dias depois.
  Mudar o fechamento recalcula as datas dos pedidos de fiado em aberto daquele cliente.
- **Clientes** (`/cadastro`, `/entrar`, `/conta`): o preço só aparece para quem tem conta, e só
  quem tem conta compra (nome, WhatsApp, e-mail e senha; sem endereço). Em "Minha conta" o
  cliente vê os pedidos, o status (aguardando pagamento, pago, pronto para retirada, retirado),
  o local de retirada e a chave PIX, e muda os dados e a senha.
- **Painel** (`/painel`): pedidos, produtos (arraste para ordenar a vitrine), categorias,
  clientes (com senha provisória para quem esqueceu a senha), configurações e CSV.
- **Revenda (dropshipping)**: o checkout já vem com *envio com etiqueta*; pedidos até o horário de
  corte (Configurações, padrão 13:15, segunda a sexta, horário de Brasília) são postados no mesmo
  dia, e cada pedido mostra a *postagem prevista*. No painel, *Para postar hoje* lista os pedidos
  com etiqueta a postar (e os atrasados). Na página da bolsa, quem tem conta tem o *kit para
  anunciar*: baixar as fotos em JPG (ZIP), salvar no celular, copiar título, descrição e SKU.
- **Cupons** (aba Cupons do painel): porcentagem ou valor fixo, pedido mínimo, limite de usos,
  uma vez por cliente e validade. O cliente aplica no checkout e vê o desconto; o servidor confere
  de novo na hora do pedido. Pedidos cancelados não contam como uso, e o desconto sai do lucro.
- **Nova venda** (`/painel/venda`): venda de balcão ou WhatsApp. Escolhe ou cadastra o cliente
  (e-mail opcional), as bolsas (preço ajustável) e PIX ou fiado (com entrada). Cliente sem e-mail
  entra no site com o WhatsApp e uma senha provisória; se ele se cadastrar com o mesmo WhatsApp,
  a conta é juntada à que a loja criou.
- **Pedido** (`/painel/pedido?code=...`): itens com lucro, local de retirada e mensagens prontas
  que abrem o WhatsApp do cliente (inclusive "pronto para retirada").
- **Cadastro de produto** (`/painel/produto`): fotos (até 8) e vídeos (até 2) com ordem definida
  arrastando, descrição, categoria, preço de venda e de custo (o custo nunca vai para a loja),
  variações com estoque próprio ou ilimitado e foto por variação.
- **Prévia do link**: ao compartilhar `/bolsa/ID` no WhatsApp ou no Instagram, aparecem foto, nome
  e descrição da bolsa (o preço não aparece, porque é só para clientes).
- **Leve no 4G**: a vitrine usa miniaturas de 600 px geradas no envio da foto, o site é enviado
  compactado (gzip) e o celular não baixa de novo o que não mudou.

## Rodar

```bash
ADMIN_PASSWORD='troque-esta-senha' npm start
```

Abre em http://localhost:3000, e o painel fica em http://localhost:3000/painel.

| Variável | Para que serve | Padrão |
|---|---|---|
| `ADMIN_PASSWORD` | Senha do painel (obrigatória) | — |
| `PORT` | Porta do servidor | `3000` |
| `DATA_DIR` | Pasta do banco `loja.db` | `./data` |
| `SECURE_COOKIE` | Use `1` quando o site estiver em HTTPS | desligado |
| `RESEND_API_KEY` | Chave do Resend, para mandar o link de nova senha por e-mail. Sem ela, o pedido vai para o painel e a loja manda pelo WhatsApp | desligado |
| `MAIL_FROM` | Remetente dos e-mails, ex.: `NOVARE COLLECTION <nao-responda@novarecollection.com.br>` (domínio verificado no Resend) | — |
| `CANONICAL_HOST` | Domínio próprio, ex.: `www.novarecollection.com.br`. Quem abrir outro endereço (como o do Railway) é levado para ele | desligado |
| `PAINEL_URL` | Endereço do painel NOVARE (ex.: `https://dashboard-novare-production.up.railway.app`), para o backup automático | desligado |
| `PAINEL_TOKEN` | Senha longa (20+ caracteres) para o backup; a mesma vai como `SITE_TOKEN` no painel | desligado |

Na primeira vez que roda, o banco vem com 4 produtos de exemplo. Edite ou tire esses
produtos da loja pelo painel, na aba Produtos.

## Colocar no ar

**Com Docker (numa VPS, no Railway, no Render, no Fly…)**

```bash
docker build -t loja-drop .
docker run -d -p 3000:3000 -v loja-dados:/data -e ADMIN_PASSWORD='sua-senha' -e SECURE_COOKIE=1 loja-drop
```

O volume `/data` guarda o banco. **Sem volume persistente você perde os pedidos a
cada deploy.** No Railway, anexe um volume ao serviço: o servidor usa o volume sozinho, seja qual for o caminho dele, e o painel mostra um alerta vermelho se estiver sem volume. No Render, crie um disco montado em `/data`.

**Numa VPS sem Docker**: instale o Node 22, rode `npm start` com `pm2` ou `systemd`
e coloque um Nginx ou Caddy na frente para ter HTTPS.

## Chat do site

Revendedor logado tem o botão **Chat** na loja: manda mensagem, foto ou PDF (ex.: comprovante do PIX) para a loja, sem
sair do site. "Enviar pedido para a loja", "Falar com a loja sobre este pedido/fiado" e "Enviar comprovante" abrem o chat
(o "esqueci minha senha" continua no WhatsApp, porque a pessoa ainda não entrou). No painel, a aba **Chat** lista as
conversas com o número de não lidas; cada mensagem nova vira notificação no sininho e aviso no celular. Ao mudar o
status de um pedido, o painel oferece "Mandar no chat do site" além do WhatsApp. Marcas de lida (✓✓) dos dois lados.
Os arquivos ficam em `chat/` na pasta de dados (vão no backup .zip); cada um só abre para a loja e para o dono da conversa.
O revendedor pode ativar **aviso no celular** (convite dentro do chat e quadro em Minha conta): quando a loja responde,
chega uma notificação e o ícone da loja instalada mostra as mensagens não lidas; tocar abre o site com o chat aberto
(`/?chat=1`). A loja também é instalável (`loja.webmanifest`, `loja-sw.js`); no iPhone é preciso instalar pelo Safari.
Os aparelhos ficam em `push_subs` com `customer_id` (0 = loja), então os avisos da loja e os do revendedor não se misturam.

## App do painel e avisos no celular

O painel pode ser instalado como app (`painel.webmanifest`, ícones `icone-*.png`). Em Configurações > Avisos no celular
(ou no convite da tela de início, no celular), **Ativar avisos** liga notificações de venda, cadastro e pedido de nova senha,
com o número de não lidas no ícone do app, como no WhatsApp, mesmo com o app fechado.

- Sem serviço de fora: o servidor manda Web Push direto para o serviço de push do aparelho (Apple, Google ou Mozilla),
  com a mensagem criptografada (RFC 8291) e assinada com as chaves VAPID da loja, criadas sozinhas e guardadas no banco
  (`webpush.js`, sem dependências). Aparelhos que desativam somem sozinhos da lista.
- iPhone: precisa do iOS 16.4 ou mais novo e de instalar pelo Safari (Compartilhar > Adicionar à Tela de Início);
  depois abrir pelo ícone, entrar com a senha do painel e tocar em Ativar avisos.
- O número no ícone é o total de notificações não lidas; abrir o painel e ler as notificações atualiza o número.

## Backup

Tudo fica na pasta de dados: o banco `loja.db`, as fotos e vídeos em `uploads/` e as etiquetas em `etiquetas/`.
No painel, em **Configurações > Backup**:

- **Baixar backup completo (.zip)**: banco, fotos, vídeos e etiquetas. **Só os dados (.db)**: só o banco.
  A cópia do banco é feita na hora com `VACUUM INTO`, consistente mesmo com a loja recebendo pedidos.
- **Cópias no servidor**: todo dia, ao virar o dia (horário de Brasília), uma cópia do banco em `backups/loja-AAAA-MM-DD.db`;
  guarda as 14 últimas. Protegem contra erro (apagou algo sem querer), não contra perder o volume.
- **Painel NOVARE**: com `PAINEL_URL` e `PAINEL_TOKEN`, toda noite às 3h (Brasília) o site manda uma cópia do banco
  (`.db.gz`) para o painel NOVARE, que guarda as últimas 30. Dá para enviar na hora pelo botão.
- **Backup por e-mail**: com um e-mail cadastrado (e o Resend ligado), todo dia às 23h chega o banco compactado (`.db.gz`) em anexo.
- **Restaurar**: envie o `.zip` (como foi baixado, ou refeito no computador), um `.db` ou um `.db.gz`. O servidor confere o arquivo,
  guarda o banco atual em `backups/antes-da-restauracao-<data>/`, deixa o backup em `.restore/` e encerra com código 1;
  o Railway (política de reinício "On Failure", a padrão) sobe de novo e, antes de abrir o banco, troca pelo do backup.
  Se o serviço não voltar sozinho, clique em Restart no Railway.

## O que o servidor garante

- O preço vem sempre do banco. O valor que o navegador manda é ignorado.
- O estoque é conferido e baixado numa transação: duas pessoas não compram a mesma última peça.
- Ninguém compra antes do horário de abertura do drop.
- Cancelar um pedido devolve as peças ao estoque, e reabrir um pedido cancelado tira de novo.
- Depois de 5 senhas erradas no painel, aquele IP fica bloqueado por 15 minutos.
  O login dura 7 dias.
