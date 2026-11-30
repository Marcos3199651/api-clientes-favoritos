# API de Cadastro de Clientes e Produtos Favoritos

API REST para cadastrar clientes, consultar produtos da [Fake Store API](https://fakestoreapi.com/docs) e gerenciar a lista de produtos favoritos de cada cliente.

- **Hospedagem:** Cloudflare Workers
- **Banco de dados:** Cloudflare D1 (SQLite)
- **Framework:** [Hono](https://hono.dev) (TypeScript)
- **Senhas:** hash PBKDF2-SHA256 com salt aleatório (Web Crypto), nunca em texto puro
- **API publicada:** `https://api-clientes-favoritos.marcosviniciusoliveira2006.workers.dev` *(substitua pela sua URL)*

## Arquitetura

```
Cliente HTTP (Postman/navegador) ⇄ Cloudflare Worker (Hono) ⇄ Cloudflare D1 (clients, favorites)
                                              ⇣
                                     Fake Store API (fetch)
```

## Modelo de dados

| Tabela      | Colunas                                                                 |
|-------------|-------------------------------------------------------------------------|
| `clients`   | `id` (PK), `name`, `email` (único), `password_hash`, `created_at`       |
| `favorites` | `id` (PK), `client_id` (FK → `clients.id`), `product_id`, `created_at`  |

A combinação `client_id + product_id` é **única** (`UNIQUE (client_id, product_id)`), impedindo favoritar o mesmo produto duas vezes. Veja [`schema.sql`](./schema.sql).

## Como configurar e executar

Pré-requisitos: Node.js 18+ e uma conta gratuita na Cloudflare.

```bash
# 1. Instalar dependências
npm install

# 2. Autenticar o Wrangler na sua conta Cloudflare
npx wrangler login

# 3. Criar o banco D1
npx wrangler d1 create clientes-favoritos-db
#    Copie o "database_id" exibido e cole em wrangler.jsonc (campo database_id)

# 4. Criar as tabelas
npm run db:local     # banco local (para desenvolvimento)
npm run db:remote    # banco na Cloudflare (para produção)

# 5. Rodar localmente (http://localhost:8787)
npm run dev

# 6. Publicar
npm run deploy
```

Ao final do deploy, o Wrangler mostra a URL pública no formato `https://api-clientes-favoritos.<seu-subdomínio>.workers.dev`.

## Documentação dos endpoints

Todas as respostas são JSON. Erros seguem o formato `{ "error": "mensagem", "details": ["..."] }`.

### Clientes

| Método | Endpoint        | Descrição             | Sucesso |
|--------|-----------------|-----------------------|---------|
| POST   | `/clients`      | Cadastrar cliente     | 201     |
| GET    | `/clients`      | Listar clientes       | 200     |
| GET    | `/clients/:id`  | Consultar por ID      | 200     |
| PUT    | `/clients/:id`  | Atualizar cadastro    | 200     |
| DELETE | `/clients/:id`  | Excluir cliente       | 200     |

**POST /clients**

```json
{ "name": "Maria Silva", "email": "maria@email.com", "password": "senha12345" }
```

Resposta `201`:

```json
{ "id": 1, "name": "Maria Silva", "email": "maria@email.com", "created_at": "2026-11-27 19:00:00" }
```

Regras: `name` 2–100 caracteres; `email` válido e único; `password` 8–128 caracteres. A senha **não** é retornada em nenhuma resposta.

**PUT /clients/:id** — aceita qualquer combinação de `name`, `email` e `password` (ao menos um).

### Produtos (Fake Store API)

| Método | Endpoint          | Descrição                                          |
|--------|-------------------|----------------------------------------------------|
| GET    | `/products`       | Listar produtos (filtro opcional `?category=...`)  |
| GET    | `/products/:id`   | Consultar produto específico                       |
| GET    | `/categories`     | Listar categorias                                  |

Os dados são obtidos em tempo real da API externa, sem cadastrar produtos no banco local.

### Favoritos

| Método | Endpoint                               | Descrição                          | Sucesso |
|--------|----------------------------------------|------------------------------------|---------|
| POST   | `/clients/:id/favorites`               | Adicionar produto aos favoritos    | 201     |
| GET    | `/clients/:id/favorites`               | Listar favoritos do cliente        | 200     |
| DELETE | `/clients/:id/favorites/:productId`    | Remover produto dos favoritos      | 200     |

**POST /clients/:id/favorites**

```json
{ "productId": 3 }
```

O produto é validado na Fake Store API antes de ser salvo. A resposta inclui o registro e os dados do produto. O `GET` devolve cada favorito com o objeto `product` completo.

### Códigos de status utilizados

| Código | Quando                                                              |
|--------|---------------------------------------------------------------------|
| 200    | Consulta, atualização ou exclusão bem-sucedida                      |
| 201    | Recurso criado                                                      |
| 400    | ID inválido ou JSON malformado                                      |
| 404    | Cliente, produto, favorito ou rota não encontrados                  |
| 409    | E-mail já cadastrado ou produto já favoritado                       |
| 422    | Dados enviados não passaram na validação                            |
| 500    | Erro interno                                                        |
| 502    | Fake Store API indisponível                                         |

## Exemplos com curl

```bash
URL=https://api-clientes-favoritos.SEU-USUARIO.workers.dev

# Cadastrar cliente
curl -X POST $URL/clients -H "Content-Type: application/json" \
  -d '{"name":"Maria Silva","email":"maria@email.com","password":"senha12345"}'

# Listar produtos e categorias
curl $URL/products
curl $URL/categories

# Favoritar o produto 3 para o cliente 1
curl -X POST $URL/clients/1/favorites -H "Content-Type: application/json" -d '{"productId":3}'

# Favoritar de novo -> 409
curl -i -X POST $URL/clients/1/favorites -H "Content-Type: application/json" -d '{"productId":3}'

# Listar e remover favoritos
curl $URL/clients/1/favorites
curl -X DELETE $URL/clients/1/favorites/3
```

## Checklist de testes (Postman)

- [ ] Cadastro de clientes
- [ ] Consulta de clientes
- [ ] Atualização e exclusão de clientes
- [ ] Consulta de produtos na API externa
- [ ] Consulta de categorias
- [ ] Adição de produtos aos favoritos
- [ ] Consulta dos favoritos de um cliente
- [ ] Remoção de produtos favoritos
- [ ] Tentativa de favoritar o mesmo produto duas vezes (esperado: 409)
- [ ] Persistência dos dados no banco de dados

## Estrutura do projeto

```
├── src/index.ts       # rotas, validação, hash de senha e integração com a Fake Store API
├── schema.sql         # tabelas clients e favorites
├── wrangler.jsonc     # configuração do Worker e binding do D1
├── package.json
└── tsconfig.json
```

## Autor

Marcos Vinicius — Sistema de Informação
# api-clientes-favoritos
