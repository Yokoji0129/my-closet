import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { categories, colors, occasions, seasons } from '../src/options.js'

const deriveKey = promisify(scrypt)
const sessionSeconds = 60 * 60 * 24 * 7
const digest = (token) => createHash('sha256').update(token).digest('hex')

class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function readBody(request, limit = 16_384) {
  if (request.headers['content-type'] !== 'application/json') {
    throw new ApiError(415, 'JSON形式で送信してください。')
  }

  let size = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      request.resume()
      throw new ApiError(413, '入力が長すぎます。')
    }
    chunks.push(chunk)
  }

  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw new ApiError(400, '入力を読み取れませんでした。')
  }
}

export function createApi() {
  const dataDirectory = new URL('../data/', import.meta.url)
  mkdirSync(dataDirectory, { recursive: true })
  const photosDirectory = new URL('photos/', dataDirectory)
  mkdirSync(photosDirectory, { recursive: true })
  const photoFile = (name) => new URL(name, photosDirectory)
  function removePhoto(name) {
    if (!name) return
    try {
      unlinkSync(photoFile(name))
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(error)
    }
  }
  const db = new DatabaseSync(new URL('closet.sqlite', dataDirectory))
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, salt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES local_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES local_users(id),
      name TEXT NOT NULL, category TEXT NOT NULL, color TEXT NOT NULL, season TEXT NOT NULL,
      brand TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      photo TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS items_owner ON items(owner);
    CREATE TABLE IF NOT EXISTS outfits (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES local_users(id),
      name TEXT NOT NULL, occasion TEXT NOT NULL DEFAULT '普段着',
      notes TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outfits_owner ON outfits(owner);
    CREATE TABLE IF NOT EXISTS outfit_items (
      outfit_id TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      PRIMARY KEY (outfit_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS outfit_items_item ON outfit_items(item_id);
  `)

  const outfitItems = db.prepare('SELECT item_id FROM outfit_items WHERE outfit_id = ? ORDER BY rowid')
  const ownedOutfit = db.prepare('SELECT * FROM outfits WHERE id = ? AND owner = ?')
  const listOutfits = db.prepare('SELECT * FROM outfits WHERE owner = ? ORDER BY created_at DESC, id')
  const ownedItem = db.prepare('SELECT id FROM items WHERE id = ? AND owner = ?')
  const clearOutfit = db.prepare('DELETE FROM outfit_items WHERE outfit_id = ?')
  const addOutfitItem = db.prepare('INSERT INTO outfit_items (outfit_id, item_id) VALUES (?, ?)')
  const serializeOutfit = (outfit) => ({
    ...outfit,
    itemIds: outfitItems.all(outfit.id).map((row) => row.item_id),
  })

  return async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    const method = request.method
    const secure = request.socket.encrypted ? '; Secure' : ''
    const sessionCookie = (token, age) =>
      `closet_session=${token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`
    const reply = (status, body) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      response.end(JSON.stringify(body))
    }

    try {
      const token = request.headers.cookie?.match(/(?:^|;\s*)closet_session=([a-f0-9]{64})(?:;|$)/)?.[1]
      const now = Math.floor(Date.now() / 1000)
      const user = token && db.prepare(`
        SELECT u.id, u.username FROM local_sessions s JOIN local_users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?
      `).get(digest(token), now)

      if (method === 'GET' && path === '/session') return reply(200, { user: user || null })
      if (method === 'POST' && path === '/logout') {
        await readBody(request)
        if (token) db.prepare('DELETE FROM local_sessions WHERE token_hash = ?').run(digest(token))
        response.setHeader('Set-Cookie', sessionCookie('', 0))
        return reply(200, { user: null })
      }
      if (method === 'POST' && ['/register', '/login'].includes(path)) {
        const body = await readBody(request)
        const username = typeof body.username === 'string' ? body.username.trim() : ''
        const password = typeof body.password === 'string' ? body.password : ''
        if (!username || username.length > 30 || password.length < 8 || password.length > 128) {
          throw new ApiError(400, 'ユーザー名は1〜30文字、パスワードは8〜128文字で入力してください。')
        }

        let account = db.prepare('SELECT * FROM local_users WHERE username = ?').get(username)
        if (path === '/register') {
          if (account) throw new ApiError(409, 'このユーザー名はすでに使われています。')
          const salt = randomBytes(16).toString('hex')
          const key = await deriveKey(password, salt, 64)
          const id = randomUUID()
          const result = db.prepare('INSERT INTO local_users VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING')
            .run(id, username, key.toString('hex'), salt)
          if (!result.changes) throw new ApiError(409, 'このユーザー名はすでに使われています。')
          account = { id, username }
        } else {
          const key = await deriveKey(password, account?.salt ?? 'missing-account', 64)
          if (!account || !timingSafeEqual(key, Buffer.from(account.password_hash, 'hex'))) {
            throw new ApiError(401, 'ユーザー名またはパスワードが違います。')
          }
        }

        const newToken = randomBytes(32).toString('hex')
        db.prepare('DELETE FROM local_sessions WHERE expires_at <= ? OR token_hash = ?')
          .run(now, token ? digest(token) : '')
        db.prepare('INSERT INTO local_sessions VALUES (?, ?, ?)').run(digest(newToken), account.id, now + sessionSeconds)
        response.setHeader('Set-Cookie', sessionCookie(newToken, sessionSeconds))
        return reply(path === '/register' ? 201 : 200, { user: { id: account.id, username: account.username } })
      }

      if (!user) throw new ApiError(401, 'ログインしてください。')
      const favoriteRoute = path.match(/^\/(items|outfits)\/([a-f0-9-]{36})\/favorite$/)
      if (favoriteRoute && method === 'PUT') {
        const { favorite } = await readBody(request)
        if (typeof favorite !== 'boolean') throw new ApiError(400, 'お気に入りの状態を指定してください。')
        const [, kind, id] = favoriteRoute
        const statement = kind === 'items'
          ? 'UPDATE items SET favorite = ? WHERE id = ? AND owner = ? RETURNING favorite'
          : 'UPDATE outfits SET favorite = ? WHERE id = ? AND owner = ? RETURNING favorite'
        const row = db.prepare(statement).get(Number(favorite), id, user.id)
        if (!row) throw new ApiError(404, '対象が見つかりません。')
        return reply(200, { favorite: row.favorite })
      }
      if (path === '/outfits' && method === 'GET') {
        return reply(200, { outfits: listOutfits.all(user.id).map(serializeOutfit) })
      }
      const outfitId = path.match(/^\/outfits\/([a-f0-9-]{36})$/)?.[1]
      if (outfitId && method === 'DELETE') {
        await readBody(request)
        const result = db.prepare('DELETE FROM outfits WHERE id = ? AND owner = ?').run(outfitId, user.id)
        if (!result.changes) throw new ApiError(404, 'コーデが見つかりません。')
        return reply(200, { id: outfitId })
      }
      const creatingOutfit = path === '/outfits' && method === 'POST'
      if (creatingOutfit || (outfitId && method === 'PUT')) {
        const body = await readBody(request)
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const notes = typeof body.notes === 'string' ? body.notes.trim() : ''
        const occasion = body.occasion ?? '普段着'
        const { itemIds } = body
        if (!name || name.length > 60) throw new ApiError(400, 'コーデの名前は1〜60文字で入力してください。')
        if (!occasions.includes(occasion)) throw new ApiError(400, '着る場面を選んでください。')
        if (notes.length > 1000) throw new ApiError(400, 'メモは1000文字以内で入力してください。')
        if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 8 ||
            new Set(itemIds).size !== itemIds.length ||
            itemIds.some((id) => typeof id !== 'string')) {
          throw new ApiError(400, '重複しない服を1〜8着選んでください。')
        }
        const id = creatingOutfit ? randomUUID() : outfitId
        let outfit
        db.exec('BEGIN IMMEDIATE')
        try {
          if (!creatingOutfit && !ownedOutfit.get(id, user.id)) {
            throw new ApiError(404, 'コーデが見つかりません。')
          }
          if (itemIds.some((itemId) => !ownedItem.get(itemId, user.id))) {
            throw new ApiError(400, '一覧にある自分の服を選び直してください。')
          }
          if (creatingOutfit) {
            db.prepare('INSERT INTO outfits (id, owner, name, occasion, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
              .run(id, user.id, name, occasion, notes, new Date().toISOString())
          } else {
            db.prepare('UPDATE outfits SET name = ?, occasion = ?, notes = ? WHERE id = ? AND owner = ?')
              .run(name, occasion, notes, id, user.id)
            clearOutfit.run(id)
          }
          for (const itemId of itemIds) addOutfitItem.run(id, itemId)
          outfit = serializeOutfit(ownedOutfit.get(id, user.id))
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return reply(creatingOutfit ? 201 : 200, { outfit })
      }
      if (path === '/items' && method === 'GET') {
        const items = db.prepare('SELECT * FROM items WHERE owner = ? ORDER BY created_at DESC, id').all(user.id)
        return reply(200, { items })
      }
      const itemRoute = path.match(/^\/items\/([a-f0-9-]{36})(\/photo)?$/)
      if (itemRoute && itemRoute[2] && method === 'GET') {
        const item = db.prepare('SELECT photo FROM items WHERE id = ? AND owner = ?').get(itemRoute[1], user.id)
        if (!item?.photo) throw new ApiError(404, '写真が見つかりません。')
        const image = readFileSync(photoFile(item.photo))
        response.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        return response.end(image)
      }
      const itemId = itemRoute && !itemRoute[2] ? itemRoute[1] : null
      if (itemId && method === 'DELETE') {
        await readBody(request)
        const deleted = db.prepare('DELETE FROM items WHERE id = ? AND owner = ? RETURNING photo').get(itemId, user.id)
        if (!deleted) throw new ApiError(404, '服が見つかりません。')
        removePhoto(deleted.photo)
        return reply(200, { id: itemId })
      }
      const creating = path === '/items' && method === 'POST'
      if (creating || (itemId && method === 'PUT')) {
        const body = await readBody(request, 7_010_000)
        const previous = creating ? null : db.prepare('SELECT photo FROM items WHERE id = ? AND owner = ?').get(itemId, user.id)
        if (!creating && !previous) throw new ApiError(404, '服が見つかりません。')
        const field = (key) => typeof body[key] === 'string' ? body[key].trim() : ''
        const name = field('name')
        const category = field('category')
        const color = field('color')
        const season = field('season')
        const brand = field('brand')
        const notes = field('notes')
        if (!name || name.length > 60) throw new ApiError(400, '服の名前は1〜60文字で入力してください。')
        if (!categories.includes(category) || !colors.includes(color) || !seasons.includes(season)) {
          throw new ApiError(400, 'カテゴリー・色・季節を選んでください。')
        }
        if (brand.length > 60 || notes.length > 1000) {
          throw new ApiError(400, 'ブランドは60文字、メモは1000文字以内で入力してください。')
        }
        const id = creating ? randomUUID() : itemId
        const previousPhoto = previous?.photo ?? ''
        let photo = body.removePhoto === true ? '' : previousPhoto
        let uploadedPhoto = ''
        if (body.image !== undefined) {
          if (typeof body.image !== 'string' || !body.image.startsWith('data:image/jpeg;base64,')) {
            throw new ApiError(400, '写真の形式を確認してください。')
          }
          const image = Buffer.from(body.image.slice('data:image/jpeg;base64,'.length), 'base64')
          if (image.length > 5_000_000) throw new ApiError(413, '保存する写真は5MB以内にしてください。')
          if (image.length < 5 || image[0] !== 255 || image[1] !== 216 || image.at(-2) !== 255 || image.at(-1) !== 217) {
            throw new ApiError(400, '写真を読み取れませんでした。')
          }
          uploadedPhoto = `${randomUUID()}.jpg`
          writeFileSync(photoFile(uploadedPhoto), image, { flag: 'wx' })
          photo = uploadedPhoto
        }
        try {
          const item = creating
            ? db.prepare(`
                INSERT INTO items (id, owner, name, category, color, season, brand, notes, photo, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
              `).get(id, user.id, name, category, color, season, brand, notes, photo, new Date().toISOString())
            : db.prepare(`
                UPDATE items SET name = ?, category = ?, color = ?, season = ?, brand = ?, notes = ?, photo = ?
                WHERE id = ? AND owner = ? RETURNING *
              `).get(name, category, color, season, brand, notes, photo, id, user.id)
          if (photo !== previousPhoto) removePhoto(previousPhoto)
          return reply(creating ? 201 : 200, { item })
        } catch (error) {
          removePhoto(uploadedPhoto)
          throw error
        }
      }
      throw new ApiError(404, '指定された処理が見つかりません。')
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error)
      reply(error.status ?? 500, { error: error instanceof ApiError ? error.message : '保存または読み込みに失敗しました。' })
    }
  }
}
