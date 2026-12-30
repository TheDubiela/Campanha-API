# Como publicar

Tudo cabe nos planos gratuitos: **Neon** (banco), **Render** (API) e **Vercel** (site). Nenhum segredo vai para o código. Eles ficam só nas variáveis de ambiente desses serviços.

## 1. Banco no Neon

1. Crie uma conta em neon.tech e um projeto (região mais perto, por exemplo São Paulo, se houver, ou US East).
2. Copie a **connection string** (começa com `postgres://` e termina com `?sslmode=require`).

## 2. API no Render

1. Em render.com, entre com o GitHub e escolha **New → Blueprint**, apontando para `campanha-api`.
2. O Render lê o `render.yaml` e gera sozinho `JWT_SECRET`, `DATA_KEY`, `ADMIN_TOKEN` e `SITE_PROXY_SECRET`.
3. Ele vai pedir dois valores:
   - `DATABASE_URL`: a string do Neon.
   - `SITE_URL`: por enquanto `https://example.com`. Você troca no passo 4.
4. Quando terminar, anote o endereço da API (algo como `https://campanha-api.onrender.com`) e abra `/health` para conferir.

No plano grátis a API dorme depois de 15 minutos parada. A primeira visita depois disso leva uns 50 segundos.

> Guarde uma cópia da `DATA_KEY`. Sem ela o conteúdo restrito no banco fica ilegível. Como tudo vem do Foundry, o pior caso é gerar outra chave e exportar de novo.

## 3. Site na Vercel

1. Em vercel.com, entre com o GitHub e importe `campanha-web`.
2. Em **Environment Variables**, coloque:
   - `API_URL`: o endereço da API do passo 2.
   - `SITE_PROXY_SECRET`: o mesmo valor que o Render gerou (copie em Render → Environment).
3. Publique e anote o endereço do site.

## 4. Ligar os dois

No Render, troque `SITE_URL` pelo endereço do site. Os links de convite usam esse endereço.

## 5. Primeira exportação

1. No Foundry, crie uma macro do tipo **Script** com o conteúdo de `foundry/exportar-campanha.js`.
2. Execute a macro como mestre. Preencha o endereço da API e o `ADMIN_TOKEN` (Render → Environment) e clique em **Enviar**.
   Os dois ficam guardados só no navegador desse computador.
3. Rode a macro de novo e escolha **Convite da minha conta de mestre**. Abra o link no celular e crie sua conta.
4. No site, o menu **Mestre** gera o convite de cada jogador. Mande cada link só para a pessoa certa.

Sempre que mudar algo no Foundry, rode a macro e clique em **Enviar**. O site atualiza na hora.

### Enviar só algumas pastas

Desmarque tudo com **Nada** e marque só as pastas que mudaram, por exemplo **Players**. A escolha fica lembrada.

- O conteúdo das outras pastas fica como está no site.
- Permissões e itens apagados são atualizados em tudo, mesmo fora das pastas marcadas. Assim, esconder algo no Foundry sempre vale na exportação seguinte.
- Um item que mudou de pasta só muda no site quando a pasta nova dele for enviada.

## O que fica público

- **Visitantes:** veem só o que está como **Observador** em "Todos os jogadores" no Foundry.
- **Jogadores:** veem também o que o Foundry dá a eles (Observador ou Dono).
- **Mestre:** vê tudo.
- **Conteúdo de livros pagos:** para deixar um livro só para jogadores logados, ponha o nome do diário ou da pasta em `SOMENTE_JOGADORES`, no topo da macro (o Heliana's Guide já está lá).
- **Nunca enviar:** o que não deve sair do Foundry vai em `NUNCA_ENVIAR`.
