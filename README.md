# campanha-api

API da minha campanha de D&D 5e numa Grécia mítica. Ela recebe um retrato do mundo do Foundry VTT e serve esse conteúdo para o site [campanha-web](https://github.com/TheDubiela/campanha-web) com três níveis de acesso:

| Quem | Vê |
| --- | --- |
| Visitante | Só o que está como **Observador para todos** no Foundry |
| Jogador logado | O público, mais o que o Foundry libera para ele (a própria ficha, diários compartilhados) |
| Mestre logado | Tudo, inclusive as notas que só o mestre vê |

As permissões vêm do próprio Foundry. Ninguém precisa configurar acesso duas vezes.

## Arquitetura

```mermaid
flowchart LR
  F[Foundry VTT<br/>macro Exportar campanha] -- retrato gzip + token de admin --> A[API Fastify]
  A <--> P[(Postgres)]
  S[Site Next.js<br/>servidor] -- JWT do cookie --> A
  N[Navegador] -- cookie httpOnly --> S
```

- **Exportação sob demanda:** a macro `foundry/exportar-campanha.js` lê diários, páginas, fichas e permissões. Ela reduz as imagens para webp (até 1600 px), identifica cada uma pelo SHA-256, compacta e envia. A API aplica o envio numa única transação. Dá para enviar o mundo todo ou só algumas pastas; no envio parcial, a lista de permissões vai completa, então esconder algo no Foundry vale mesmo sem reenviar a pasta.
- **O navegador nunca fala com a API:** o site chama a API pelo servidor, então o endereço dela e o token de sessão nunca chegam ao JavaScript da página.

## Segurança

- **Cifrado em repouso:** tudo o que não é público, nome e imagens incluídos, fica no banco com AES-256-GCM. O id do documento entra como dado autenticado, então um registro cifrado não pode ser trocado de lugar com outro. Quem tiver uma cópia do banco sem a `DATA_KEY` não lê nada.
- **Decifra só depois de checar o acesso:** o conteúdo é decifrado apenas depois da verificação de permissão. Um documento restrito e um inexistente respondem o mesmo 404, então não dá para descobrir o que existe.
- **Senhas:** guardadas com argon2id. O login leva o mesmo tempo para usuário inexistente, para não revelar quem tem conta.
- **Sessão:** JWT HS256 de 7 dias com versão do token. Trocar a senha ou revogar a conta derruba todos os aparelhos.
- **Convites:** valem uma vez, expiram e ficam guardados só como hash. O token vai depois do `#` no link, então não aparece em logs de servidor. O papel de mestre vem do Foundry, e não de um campo do pedido.
- **HTML do Foundry:** passa por uma lista fechada de tags e atributos. A sintaxe do Foundry (`@UUID`, `@Check`, `[[/r]]`) vira texto ou links internos. Imagens só podem vir do próprio sistema.
- **Limite de tentativas:** o login aceita 10 por minuto por visitante. O site informa o IP real do visitante com um segredo compartilhado, e a API ignora IP informado sem esse segredo.
- **Comentários e anotações nas fichas:** cifrados no banco como o conteúdo restrito. Cada leitura, edição ou exclusão confere de novo se a conta pode ler a página ou a ficha; quem não pode recebe 404. O autor edita e apaga o que é seu, e o mestre pode apagar qualquer um.
- **Envio de retratos:** só o token de administrador envia retratos. A conta de mestre do site gerencia convites, mas não troca o conteúdo da campanha.

Os testes (`test/api.test.ts`) cobrem esses pontos com um Postgres em memória (PGlite): conteúdo cifrado no banco, HTML perigoso removido, cada jogador vendo só o que é dele, token adulterado, convite reaproveitado e limite de tentativas.

## Rodando

```bash
npm install
npm test                 # testes com Postgres em memória
npm run keys             # gera JWT_SECRET, DATA_KEY, ADMIN_TOKEN e SITE_PROXY_SECRET
cp .env.example .env     # preencha e rode com: npm run dev
```

Para testar com um retrato real sem banco: `npm run local -- caminho/retrato.json`. A API sobe em memória na porta 4000, com contas de teste.

## Rotas

| Rota | Acesso |
| --- | --- |
| `GET /v1/tree`, `GET /v1/docs/:id`, `GET /v1/search?q=`, `GET /v1/images/:sha` | visitante ou logado |
| `POST /v1/auth/login`, `/v1/auth/invite/inspect`, `/v1/auth/invite/accept` | público, com limite de tentativas |
| `GET` e `POST /v1/docs/:id/comments`, `PATCH` e `DELETE /v1/comments/:id`, `GET /v1/comments/recent` | logado, e só nas páginas que pode ler |
| `GET /v1/me`, `POST /v1/me/password` | logado |
| `GET /v1/admin/players`, `POST /v1/admin/invites`, `POST /v1/admin/accounts/:id/revoke`, `DELETE /v1/admin/accounts/:id` | token de admin ou conta de mestre |
| `POST /v1/admin/snapshot` | só token de admin |

Como publicar: [docs/PUBLICAR.md](docs/PUBLICAR.md).

Licença MIT.
