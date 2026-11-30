import { Hono } from 'hono'
import type { Context } from 'hono'
import { cors } from 'hono/cors'

type Bindings = { DB: D1Database }
type Ctx = Context<{ Bindings: Bindings }>

const FAKE_STORE_URL = 'https://fakestoreapi.com'

const app = new Hono<{ Bindings: Bindings }>()

// CORS habilitado (necessário para o front-end opcional)
app.use('*', cors())

// ---------------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------------

class UpstreamError extends Error {}

const json = (c: Ctx, body: unknown, status: 200 | 201 | 400 | 404 | 409 | 422 | 500 | 502 = 200) =>
  c.json(body as object, status)

const errorResponse = (c: Ctx, status: 400 | 404 | 409 | 422 | 500 | 502, message: string, details?: string[]) =>
  c.json({ error: message, ...(details ? { details } : {}) }, status)

async function readJson(c: Ctx): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function parseId(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function validateClient(body: Record<string, unknown>, partial: boolean) {
  const errors: string[] = []
  const { name, email, password } = body

  if (!partial || name !== undefined) {
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
      errors.push('name deve ser um texto com 2 a 100 caracteres')
    }
  }
  if (!partial || email !== undefined) {
    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim()) || email.length > 254) {
      errors.push('email deve ser um e-mail válido')
    }
  }
  if (!partial || password !== undefined) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      errors.push('password deve ter entre 8 e 128 caracteres')
    }
  }
  if (partial && name === undefined && email === undefined && password === undefined) {
    errors.push('informe ao menos um campo para atualizar: name, email ou password')
  }
  return errors
}

// ---------------------------------------------------------------------------
// Hash de senha (PBKDF2-SHA256 via Web Crypto — nativo do Workers)
// Formato armazenado: pbkdf2$<iterações>$<salt base64>$<hash base64>
// ---------------------------------------------------------------------------

const PBKDF2_ITERATIONS = 100_000 // limite máximo suportado pelo Workers

const toBase64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  bytes.forEach((b) => (bin += String.fromCharCode(b)))
  return btoa(bin)
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  )
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(bits)}`
}

// ---------------------------------------------------------------------------
// Fake Store API
// ---------------------------------------------------------------------------

async function fetchFakeStore(path: string): Promise<any | null> {
  let res: Response
  try {
    res = await fetch(`${FAKE_STORE_URL}${path}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'api-clientes-favoritos/1.0' },
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit)
  } catch {
    throw new UpstreamError('Falha ao conectar na Fake Store API')
  }
  if (!res.ok) throw new UpstreamError(`Fake Store API respondeu ${res.status}`)

  const text = await res.text()
  if (!text) return null // a Fake Store API devolve corpo vazio quando o id não existe
  try {
    return JSON.parse(text)
  } catch {
    throw new UpstreamError('Resposta inválida da Fake Store API')
  }
}

// ---------------------------------------------------------------------------
// Raiz
// ---------------------------------------------------------------------------

app.get('/', (c) =>
  c.json({
    name: 'API de Clientes e Produtos Favoritos',
    endpoints: [
      'POST|GET /clients',
      'GET|PUT|DELETE /clients/:id',
      'GET /products  (?category=)',
      'GET /products/:id',
      'GET /categories',
      'POST|GET /clients/:id/favorites',
      'DELETE /clients/:id/favorites/:productId',
    ],
  }),
)

// ---------------------------------------------------------------------------
// 3.1 Clientes
// ---------------------------------------------------------------------------

const CLIENT_FIELDS = 'id, name, email, created_at'

app.post('/clients', async (c) => {
  const body = await readJson(c)
  if (!body) return errorResponse(c, 400, 'Corpo da requisição deve ser um JSON válido')

  const errors = validateClient(body, false)
  if (errors.length) return errorResponse(c, 422, 'Dados inválidos', errors)

  const name = (body.name as string).trim()
  const email = (body.email as string).trim().toLowerCase()
  const passwordHash = await hashPassword(body.password as string)

  try {
    const created = await c.env.DB.prepare(
      `INSERT INTO clients (name, email, password_hash) VALUES (?, ?, ?) RETURNING ${CLIENT_FIELDS}`,
    )
      .bind(name, email, passwordHash)
      .first()
    return json(c, created, 201)
  } catch (e) {
    if (String(e).includes('UNIQUE constraint failed')) {
      return errorResponse(c, 409, 'Já existe um cliente com este e-mail')
    }
    throw e
  }
})

app.get('/clients', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${CLIENT_FIELDS} FROM clients ORDER BY id`).all()
  return c.json(results)
})

app.get('/clients/:id', async (c) => {
  const id = parseId(c.req.param('id'))
  if (!id) return errorResponse(c, 400, 'ID de cliente inválido')

  const client = await c.env.DB.prepare(`SELECT ${CLIENT_FIELDS} FROM clients WHERE id = ?`).bind(id).first()
  if (!client) return errorResponse(c, 404, 'Cliente não encontrado')
  return c.json(client)
})

app.put('/clients/:id', async (c) => {
  const id = parseId(c.req.param('id'))
  if (!id) return errorResponse(c, 400, 'ID de cliente inválido')

  const body = await readJson(c)
  if (!body) return errorResponse(c, 400, 'Corpo da requisição deve ser um JSON válido')

  const errors = validateClient(body, true)
  if (errors.length) return errorResponse(c, 422, 'Dados inválidos', errors)

  const existing = await c.env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(id).first()
  if (!existing) return errorResponse(c, 404, 'Cliente não encontrado')

  const sets: string[] = []
  const values: unknown[] = []
  if (body.name !== undefined) {
    sets.push('name = ?')
    values.push((body.name as string).trim())
  }
  if (body.email !== undefined) {
    sets.push('email = ?')
    values.push((body.email as string).trim().toLowerCase())
  }
  if (body.password !== undefined) {
    sets.push('password_hash = ?')
    values.push(await hashPassword(body.password as string))
  }

  try {
    const updated = await c.env.DB.prepare(
      `UPDATE clients SET ${sets.join(', ')} WHERE id = ? RETURNING ${CLIENT_FIELDS}`,
    )
      .bind(...values, id)
      .first()
    return c.json(updated)
  } catch (e) {
    if (String(e).includes('UNIQUE constraint failed')) {
      return errorResponse(c, 409, 'Já existe um cliente com este e-mail')
    }
    throw e
  }
})

app.delete('/clients/:id', async (c) => {
  const id = parseId(c.req.param('id'))
  if (!id) return errorResponse(c, 400, 'ID de cliente inválido')

  // Remove os favoritos explicitamente e depois o cliente, de forma atômica
  const [, result] = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM favorites WHERE client_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM clients WHERE id = ?').bind(id),
  ])
  if (!result.meta.changes) return errorResponse(c, 404, 'Cliente não encontrado')
  return c.json({ message: 'Cliente excluído com sucesso' })
})

// ---------------------------------------------------------------------------
// 3.2 Produtos e categorias (Fake Store API)
// ---------------------------------------------------------------------------

app.get('/products', async (c) => {
  const category = c.req.query('category')
  const path = category ? `/products/category/${encodeURIComponent(category)}` : '/products'
  const products = await fetchFakeStore(path)
  return c.json(products ?? [])
})

app.get('/products/:id', async (c) => {
  const id = parseId(c.req.param('id'))
  if (!id) return errorResponse(c, 400, 'ID de produto inválido')

  const product = await fetchFakeStore(`/products/${id}`)
  if (!product) return errorResponse(c, 404, 'Produto não encontrado')
  return c.json(product)
})

app.get('/categories', async (c) => c.json(await fetchFakeStore('/products/categories')))

// ---------------------------------------------------------------------------
// 3.3 Favoritos
// ---------------------------------------------------------------------------

async function clientExists(c: Ctx, id: number) {
  return !!(await c.env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(id).first())
}

app.post('/clients/:id/favorites', async (c) => {
  const clientId = parseId(c.req.param('id'))
  if (!clientId) return errorResponse(c, 400, 'ID de cliente inválido')

  const body = await readJson(c)
  if (!body) return errorResponse(c, 400, 'Corpo da requisição deve ser um JSON válido')

  const raw = body.productId ?? body.product_id
  const productId = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    return errorResponse(c, 422, 'Dados inválidos', ['productId deve ser um número inteiro positivo'])
  }

  if (!(await clientExists(c, clientId))) return errorResponse(c, 404, 'Cliente não encontrado')

  // Confirma que o produto existe na Fake Store API
  const product = await fetchFakeStore(`/products/${productId}`)
  if (!product) return errorResponse(c, 404, 'Produto não encontrado na Fake Store API')

  try {
    const favorite = await c.env.DB.prepare(
      'INSERT INTO favorites (client_id, product_id) VALUES (?, ?) RETURNING id, client_id, product_id, created_at',
    )
      .bind(clientId, productId)
      .first()
    return json(c, { ...favorite, product }, 201)
  } catch (e) {
    if (String(e).includes('UNIQUE constraint failed')) {
      return errorResponse(c, 409, 'Este produto já está nos favoritos do cliente')
    }
    throw e
  }
})

app.get('/clients/:id/favorites', async (c) => {
  const clientId = parseId(c.req.param('id'))
  if (!clientId) return errorResponse(c, 400, 'ID de cliente inválido')
  if (!(await clientExists(c, clientId))) return errorResponse(c, 404, 'Cliente não encontrado')

  const { results } = await c.env.DB.prepare(
    'SELECT id, client_id, product_id, created_at FROM favorites WHERE client_id = ? ORDER BY id',
  )
    .bind(clientId)
    .all<{ id: number; client_id: number; product_id: number; created_at: string }>()

  // Enriquece com os dados do produto vindos da API externa (uma única requisição, em cache)
  const products: any[] = results.length ? ((await fetchFakeStore('/products')) ?? []) : []
  const byId = new Map(products.map((p) => [p.id, p]))

  return c.json(results.map((f) => ({ ...f, product: byId.get(f.product_id) ?? null })))
})

app.delete('/clients/:id/favorites/:productId', async (c) => {
  const clientId = parseId(c.req.param('id'))
  const productId = parseId(c.req.param('productId'))
  if (!clientId || !productId) return errorResponse(c, 400, 'ID de cliente ou de produto inválido')
  if (!(await clientExists(c, clientId))) return errorResponse(c, 404, 'Cliente não encontrado')

  const result = await c.env.DB.prepare('DELETE FROM favorites WHERE client_id = ? AND product_id = ?')
    .bind(clientId, productId)
    .run()
  if (!result.meta.changes) return errorResponse(c, 404, 'Este produto não está nos favoritos do cliente')
  return c.json({ message: 'Produto removido dos favoritos' })
})

// ---------------------------------------------------------------------------
// Tratamento de erros globais
// ---------------------------------------------------------------------------

app.notFound((c) => errorResponse(c, 404, 'Rota não encontrada'))

app.onError((err, c) => {
  if (err instanceof UpstreamError) {
    return errorResponse(c, 502, 'Não foi possível consultar a Fake Store API no momento')
  }
  console.error(err)
  return errorResponse(c, 500, 'Erro interno do servidor')
})

export default app
