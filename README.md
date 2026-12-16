# NOVARE COLLECTION · loja de drop

Site de drop com sistema próprio de pedidos. Não usa nenhuma integração nem
dependência: só Node.js 22.13 ou mais novo, que já vem com o SQLite embutido.

- **Loja** (`/`): contagem regressiva, vitrine de bolsas com estoque ao vivo, página de cada
  bolsa (`/#produto-ID`) com fotos, vídeos, descrição e variações, carrinho e
  checkout. O pedido gera um código e mostra a chave PIX ou o WhatsApp da loja. Não há frete
  no checkout.
- **Painel** (`/painel`): pedidos com busca, filtro e troca de status, produtos, categorias
  (você cria, renomeia e remove; a loja ganha filtros por categoria), configurações e
  exportação em CSV. É protegido por senha.
- **Cadastro de produto** (`/painel/produto`): fotos (até 8, reduzidas no navegador antes do
  envio) e vídeos (até 2, de até 60 MB) com ordem definida arrastando, descrição, categoria, preço de venda e de custo (com lucro e margem; o custo nunca vai para a loja) e
  variações com estoque próprio ou ilimitado. O painel mostra o lucro confirmado.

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

## Backup

Todos os dados ficam na pasta de dados: o banco `loja.db` e as fotos e vídeos em `uploads/`. Para fazer backup, basta copiar essa
pasta, de preferência com o servidor parado ou usando `sqlite3 loja.db ".backup copia.db"`.

## O que o servidor garante

- O preço vem sempre do banco. O valor que o navegador manda é ignorado.
- O estoque é conferido e baixado numa transação: duas pessoas não compram a mesma última peça.
- Ninguém compra antes do horário de abertura do drop.
- Cancelar um pedido devolve as peças ao estoque, e reabrir um pedido cancelado tira de novo.
- Depois de 5 senhas erradas no painel, aquele IP fica bloqueado por 15 minutos.
  O login dura 7 dias.
