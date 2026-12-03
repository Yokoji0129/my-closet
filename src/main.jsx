import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { categories, colors, occasions, seasons } from './options.js'
import './style.css'

async function api(path, body, method = 'POST') {
  const response = await fetch(`/api/${path}`, body === undefined ? {} : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function SelectField({ name, label, options, value }) {
  return (
    <label>{label}
      <select name={name} defaultValue={value ?? ""} required>
        <option value="" disabled>選択してください</option>
        {options.map((option) => <option key={option}>{option}</option>)}
      </select>
    </label>
  )
}

async function preparePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('写真はJPEG・PNG・WebPから選んでください。')
  }
  if (file.size > 10_000_000) throw new Error('元の写真は10MB以内にしてください。')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('写真を読み取れませんでした。')
  })
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const image = canvas.toDataURL('image/jpeg', 0.85)
    if (image.length > 6_666_691) throw new Error('縮小後の写真は5MB以内にしてください。')
    return image
  } finally {
    bitmap.close()
  }
}

function ItemPhoto({ item, decorative = false }) {
  return (
    <div className="item-photo">
      {item.photo
        ? <img src={`/api/items/${item.id}/photo?v=${item.photo}`} alt={decorative ? '' : item.name} loading="lazy" />
        : <span>写真なし</span>}
    </div>
  )
}

function RelatedOutfits({ outfits, item, onSelect }) {
  const related = outfits.filter((outfit) => outfit.itemIds.includes(item.id))
  if (!related.length) return <p className="mt-2 text-sm text-stone-600">この服を使ったコーデはまだありません。</p>
  return (
    <ul className="mt-3 flex flex-wrap gap-2">
      {related.map((outfit) => (
        <li key={outfit.id}>
          <button className="secondary" onClick={() => onSelect(outfit)}>{outfit.name}</button>
        </li>
      ))}
    </ul>
  )
}

function FavoriteButton({ entry, busy, onToggle }) {
  return (
    <button type="button" className="favorite-button" aria-pressed={Boolean(entry.favorite)}
      aria-label={`${entry.name}のお気に入り`} disabled={busy} onClick={() => onToggle(entry)}>
      <span aria-hidden="true">{entry.favorite ? '★' : '☆'}</span> お気に入り
    </button>
  )
}

function Guide() {
  const steps = [
    ['服を登録する', '「服の一覧」で「＋ 服を追加」を押します。名前・カテゴリー・色・季節を入力して保存します。写真は任意です。'],
    ['コーデを作る', '服の名前を押して詳細を開き、「この服を使う」を選びます。服を1〜8着選び、コーデ名と着る場面を入れて保存します。'],
    ['保存したコーデを見返す', '「コーデ一覧」や服の詳細から見返せます。よく使う服やコーデは「☆ お気に入り」を押すと、まとめて確認できます。'],
  ]
  return (
    <ol className="mt-6 grid gap-4 md:grid-cols-3">
      {steps.map(([title, description], index) => (
        <li key={title} className="panel guide-step">
          <span className="category-tag">手順 {index + 1}</span>
          <h2 className="mt-4 text-xl font-semibold">{title}</h2>
          <p className="mt-3 text-sm leading-relaxed text-stone-700">{description}</p>
        </li>
      ))}
    </ol>
  )
}

function App() {
  const [user, setUser] = useState(null)
  const [items, setItems] = useState([])
  const [outfits, setOutfits] = useState([])
  const [tab, setTab] = useState('items')
  const [itemDetail, setItemDetail] = useState(null)
  const [outfitDetail, setOutfitDetail] = useState(null)
  const [outfitDraft, setOutfitDraft] = useState(null)
  const [selected, setSelected] = useState([])
  const [mode, setMode] = useState('login')
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [filters, setFilters] = useState({})
  const [removePhoto, setRemovePhoto] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function loadCloset() {
    const [wardrobe, looks] = await Promise.all([api('items'), api('outfits')])
    setItems(wardrobe.items)
    setOutfits(looks.outfits)
  }

  useEffect(() => {
    async function restore() {
      try {
        const session = await api('session')
        if (session.user) {
          await loadCloset()
          setUser(session.user)
        }
      } catch (failure) {
        setError(failure.message)
      } finally {
        setLoading(false)
      }
    }
    restore()
  }, [])

  async function run(action) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  function submitAuth(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    run(async () => {
      const session = await api(mode, fields)
      await loadCloset()
      setUser(session.user)
    })
  }

  function openEditor(item = {}) {
    setError('')
    setRemovePhoto(false)
    setEditing(item)
  }

  function saveItem(event) {
    event.preventDefault()
    const { photo, ...fields } = Object.fromEntries(new FormData(event.currentTarget))
    run(async () => {
      const image = photo.size ? await preparePhoto(photo) : undefined
      const path = editing.id ? `items/${editing.id}` : 'items'
      const { item } = await api(path, { ...fields, image, removePhoto }, editing.id ? 'PUT' : 'POST')
      setItems((current) => editing.id
        ? current.map((entry) => entry.id === item.id ? item : entry)
        : [item, ...current])
      if (!editing.id) setFilters({})
      setEditing(null)
    })
  }

  function navigate(next) {
    setError('')
    setTab(next)
    setEditing(null)
    setItemDetail(null)
    setOutfitDetail(null)
    setOutfitDraft(null)
  }

  function openOutfit(outfit = {}, initialItems = []) {
    setError('')
    setOutfitDraft(outfit)
    setSelected(outfit.itemIds ?? initialItems)
  }

  function viewOutfit(outfit) {
    navigate('outfits')
    setOutfitDetail(outfit.id)
  }

  function saveOutfit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    run(async () => {
      const id = outfitDraft.id
      const { outfit } = await api(id ? `outfits/${id}` : 'outfits',
        { ...fields, itemIds: selected }, id ? 'PUT' : 'POST')
      setOutfits((current) => id
        ? current.map((entry) => entry.id === id ? outfit : entry)
        : [outfit, ...current])
      viewOutfit(outfit)
    })
  }

  function toggleFavorite(kind, entry) {
    run(async () => {
      const { favorite } = await api(`${kind}/${entry.id}/favorite`, { favorite: !entry.favorite }, 'PUT')
      const update = kind === 'items' ? setItems : setOutfits
      update((current) => current.map((record) => record.id === entry.id ? { ...record, favorite } : record))
    })
  }

  function viewItem(item) {
    navigate('items')
    setItemDetail(item.id)
  }

  const activeItem = items.find((item) => item.id === itemDetail)
  const activeOutfit = outfits.find((outfit) => outfit.id === outfitDetail)
  const showWardrobe = tab === 'items' && !outfitDraft
  const itemById = new Map(items.map((item) => [item.id, item]))
  const title = outfitDraft ? (outfitDraft.id ? 'コーデを編集' : 'コーデを作成')
    : showWardrobe ? (editing ? (editing.id ? '服を編集' : '服を登録') : activeItem ? '服の詳細' : '服の一覧')
    : tab === 'favorites' ? 'お気に入り'
    : tab === 'guide' ? '使い方ガイド'
    : activeOutfit ? 'コーデの詳細' : 'コーデ一覧'

  const keyword = filters.search?.trim().toLocaleLowerCase() ?? ''
  const visibleItems = items.filter((item) =>
    [item.name, item.brand].some((value) => value.toLocaleLowerCase().includes(keyword)) &&
    ['category', 'color', 'season'].every((key) => !filters[key] || item[key] === filters[key])
  )
  if (filters.sort === 'name') visibleItems.sort((a, b) => a.name.localeCompare(b.name, 'ja'))

  return (
    <div className="min-h-screen">
      <header className="masthead">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <span className="brand">My<span className="brand-accent">.</span> Closet</span>
          {user && <div className="flex min-w-0 items-center gap-3 text-sm">
            <span className="truncate">{user.username}</span>
            <button className="secondary shrink-0" disabled={busy} onClick={() => run(async () => {
              await api('logout', {})
              setItems([])
              setOutfits([])
              navigate('items')
              setUser(null)
              setEditing(null)
              setFilters({})
              setMode('login')
            })}>ログアウト</button>
          </div>}
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
        {loading ? <p role="status">読み込み中…</p> : !user ? (
          <section className="panel auth-panel mx-auto max-w-md">
            <h1>{mode === 'login' ? 'ログイン' : '新規登録'}</h1>
            {error && <p className="error" role="alert">{error}</p>}
            <form key={mode} onSubmit={submitAuth} className="mt-6 grid gap-4">
              <fieldset disabled={busy} className="grid gap-4">
                <label>ユーザー名<input name="username" autoComplete="username" maxLength={30} required /></label>
                <label>パスワード<input name="password" type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={8} maxLength={128} required /></label>
                {mode === 'register' && <p className="text-sm text-stone-600">パスワードは8文字以上で入力してください。</p>}
                <button className="primary mt-2" type="submit">{mode === 'login' ? 'ログイン' : 'アカウントを作成'}</button>
              </fieldset>
            </form>
            <button className="mt-5 text-sm font-semibold underline underline-offset-4" disabled={busy} onClick={() => {
              setError('')
              setMode(mode === 'login' ? 'register' : 'login')
            }}>{mode === 'login' ? 'アカウントを新規登録' : 'ログインに戻る'}</button>
          </section>
        ) : (
          <>
            <nav aria-label="クローゼット" className="mb-5 flex flex-wrap gap-2">
              {[
                ['items', '服の一覧'], ['outfits', 'コーデ一覧'],
                ['favorites', 'お気に入り'], ['guide', '使い方ガイド'],
              ].map(([key, label]) => (
                <button key={key} className={tab === key ? 'primary' : 'secondary'} disabled={busy}
                  aria-current={tab === key ? 'page' : undefined} onClick={() => navigate(key)}>{label}</button>
              ))}
            </nav>
            <section className="closet-banner">
              <div className="relative">
                <h1>{title}</h1>
                {showWardrobe && !activeItem && !editing && <p className="mt-3 text-sm">{items.length} 着</p>}
              </div>
              {showWardrobe && !activeItem && !editing && <button className="primary relative" disabled={busy} onClick={() => openEditor()}>＋ 服を追加</button>}
              {tab === 'outfits' && !activeOutfit && !outfitDraft && items.length > 0 &&
                <button className="primary relative" disabled={busy} onClick={() => openOutfit()}>＋ コーデを作成</button>}
            </section>
            {error && !removing && <p className="error" role="alert">{error}</p>}
            {tab === 'guide' ? <Guide /> : tab === 'favorites' ? (
              <div className="mt-6 grid gap-6">
                {[
                  { kind: 'items', title: '服', entries: items, view: viewItem, cover: (item) => item },
                  { kind: 'outfits', title: 'コーデ', entries: outfits, view: viewOutfit,
                    cover: (outfit) => outfit.itemIds.map((id) => itemById.get(id)).find((item) => item?.photo) },
                ].map(({ kind, title, entries, view, cover }) => {
                  const favorites = entries.filter((entry) => entry.favorite)
                  return (
                    <section className="panel" key={kind}>
                      <h2 className="text-xl font-semibold">{title}</h2>
                      {favorites.length ? (
                        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                          {favorites.map((entry) => (
                            <li className="item-card" key={entry.id}>
                              <button className="block w-full text-left" onClick={() => view(entry)} disabled={busy}>
                                <ItemPhoto item={cover(entry) ?? {}} decorative />
                                <span className="block break-words px-4 pt-4 font-semibold">{entry.name}</span>
                              </button>
                              <div className="p-4">
                                <FavoriteButton entry={entry} busy={busy} onToggle={(record) => toggleFavorite(kind, record)} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : <p className="mt-3 text-sm text-stone-600">お気に入りの{title}はまだありません。</p>}
                    </section>
                  )
                })}
              </div>
            ) : outfitDraft ? (
              <form className="panel mt-6" onSubmit={saveOutfit}>
                <fieldset disabled={busy} className="grid gap-4">
                  <label>コーデの名前<input name="name" defaultValue={outfitDraft.name} maxLength={60} required /></label>
                  <SelectField name="occasion" label="着る場面" options={occasions} value={outfitDraft.occasion ?? '普段着'} />
                  <label>メモ（任意）<textarea name="notes" defaultValue={outfitDraft.notes} rows={3} maxLength={1000} /></label>
                  <fieldset>
                    <legend className="font-semibold">使う服を選ぶ（1〜8着）</legend>
                    <p aria-live="polite" className="my-2 text-sm">{selected.length} / 8 着選択中</p>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {items.map((item) => {
                        const checked = selected.includes(item.id)
                        return (
                          <label className="outfit-choice" key={item.id}>
                            <ItemPhoto item={item} decorative />
                            <span className="flex items-center gap-2 p-3">
                              <input type="checkbox" className="w-auto accent-[#304b3c]" checked={checked}
                                disabled={!checked && selected.length >= 8}
                                onChange={() => setSelected((current) => checked
                                  ? current.filter((id) => id !== item.id)
                                  : [...current, item.id])} />
                              <span className="min-w-0 break-words">{item.name}</span>
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  </fieldset>
                  <div className="flex flex-wrap gap-3">
                    <button className="primary" type="submit" disabled={selected.length === 0}>保存する</button>
                    <button className="secondary" type="button" onClick={() => {
                      setError('')
                      setOutfitDraft(null)
                    }}>キャンセル</button>
                  </div>
                </fieldset>
              </form>
            ) : !showWardrobe ? (
              activeOutfit ? (
                <section className="panel mt-6">
                  <button className="secondary" onClick={() => navigate('outfits')}>コーデ一覧に戻る</button>
                  <h2 className="mt-5 break-words text-2xl font-semibold">{activeOutfit.name}</h2>
                  <p className="mt-2 text-sm">{activeOutfit.occasion}</p>
                  {activeOutfit.notes && <p className="mt-3 whitespace-pre-wrap break-words">{activeOutfit.notes}</p>}
                  <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {activeOutfit.itemIds.map((id) => {
                      const item = itemById.get(id)
                      return item && <li className="item-card" key={id}>
                        <ItemPhoto item={item} decorative />
                        <p className="break-words p-3 text-sm font-semibold">{item.name}</p>
                      </li>
                    })}
                  </ul>
                  {!activeOutfit.itemIds.length && <p className="mb-4 text-sm">このコーデに服がありません。編集から服を選び直せます。</p>}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <FavoriteButton entry={activeOutfit} busy={busy} onToggle={(entry) => toggleFavorite('outfits', entry)} />
                    <button className="secondary" onClick={() => openOutfit(activeOutfit)}>編集</button>
                    <button className="secondary delete-button" onClick={() => {
                      setError('')
                      setRemoving({ ...activeOutfit, kind: 'outfits' })
                    }}>削除</button>
                  </div>
                </section>
              ) : outfits.length ? (
                <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {outfits.map((outfit) => (
                    <li className="item-card" key={outfit.id}>
                      <button className="block w-full text-left" onClick={() => viewOutfit(outfit)}>
                        <div className="grid grid-cols-2 bg-[#e7ebdf]">
                          {outfit.itemIds.slice(0, 4).map((id) => {
                            const item = itemById.get(id)
                            return item && <ItemPhoto item={item} decorative key={id} />
                          })}
                        </div>
                        <span className="block p-5">
                          <span className="category-tag">{outfit.occasion}</span>
                          <span className="mt-3 block break-words text-xl font-semibold">{outfit.name}</span>
                          <span className="mt-2 block text-sm">{outfit.itemIds.length} 着</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="panel empty-state mt-6 text-center">
                  <p>まだコーデがありません。</p>
                  {!items.length && <button className="secondary mt-4" onClick={() => {
                    navigate('items')
                    openEditor()
                  }}>服を追加</button>}
                </div>
              )
            ) : editing ? (
              <form className="panel mt-6 max-w-2xl" onSubmit={saveItem}>
                <fieldset disabled={busy} className="grid gap-4">
                  {editing.photo && !removePhoto && <div className="max-w-44"><ItemPhoto item={editing} /></div>}
                  <label>写真（任意）
                    <input name="photo" type="file" accept="image/jpeg,image/png,image/webp" />
                    <span className="text-xs text-stone-600">JPEG・PNG・WebP、10MB以内</span>
                  </label>
                  {editing.photo && <label className="flex items-center gap-2">
                    <input className="w-auto" type="checkbox" checked={removePhoto} onChange={(event) => setRemovePhoto(event.target.checked)} />
                    現在の写真を削除
                  </label>}
                  <label>服の名前<input name="name" defaultValue={editing.name} maxLength={60} required /></label>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <SelectField name="category" label="カテゴリー" options={categories} value={editing.category} />
                    <SelectField name="color" label="色" options={colors} value={editing.color} />
                    <SelectField name="season" label="季節" options={seasons} value={editing.season} />
                  </div>
                  <label>ブランド（任意）<input name="brand" defaultValue={editing.brand} maxLength={60} /></label>
                  <label>メモ（任意）<textarea name="notes" defaultValue={editing.notes} rows={3} maxLength={1000} /></label>
                  <div className="mt-2 flex flex-wrap gap-3">
                    <button className="primary" type="submit">保存する</button>
                    <button className="secondary" type="button" onClick={() => {
                      setError('')
                      setEditing(null)
                    }}>一覧に戻る</button>
                  </div>
                </fieldset>
              </form>
            ) : activeItem ? (
              <section className="panel mt-6">
                <button className="secondary mb-4" onClick={() => setItemDetail(null)}>服の一覧に戻る</button>
                <div className="grid gap-5 sm:grid-cols-2">
                  <div className="overflow-hidden rounded-xl"><ItemPhoto item={activeItem} /></div>
                  <div>
                    <span className="category-tag">{activeItem.category}</span>
                    <h2 className="mt-3 break-words text-2xl font-semibold">{activeItem.name}</h2>
                    <p className="mt-2 text-sm">{activeItem.color} ・ {activeItem.season}</p>
                    {activeItem.brand && <p className="mt-3 break-words">{activeItem.brand}</p>}
                    {activeItem.notes && <p className="mt-3 whitespace-pre-wrap break-words">{activeItem.notes}</p>}
                    <div className="mt-5 flex flex-wrap gap-2">
                      <button className="primary" disabled={busy} onClick={() => openOutfit({}, [activeItem.id])}>この服を使う</button>
                      <FavoriteButton entry={activeItem} busy={busy} onToggle={(entry) => toggleFavorite('items', entry)} />
                    </div>
                  </div>
                </div>
                <h3 className="mt-6 text-lg font-semibold">この服を使ったコーデ</h3>
                <RelatedOutfits outfits={outfits} item={activeItem} onSelect={viewOutfit} />
              </section>
            ) : (
              <>
                {items.length > 0 && (
                  <div className="filter-bar mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <label>検索<input placeholder="服の名前・ブランド" value={filters.search ?? ''} onChange={(event) => setFilters({ ...filters, search: event.target.value })} /></label>
                    {[
                      ['category', 'カテゴリー', categories],
                      ['color', '色', colors],
                      ['season', '季節', seasons],
                    ].map(([key, label, options]) => (
                      <label key={key}>{label}
                        <select value={filters[key] ?? ''} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
                          <option value="">すべて</option>
                          {options.map((option) => <option key={option}>{option}</option>)}
                        </select>
                      </label>
                    ))}
                    <label>並べ替え<select value={filters.sort ?? 'recent'} onChange={(event) => setFilters({ ...filters, sort: event.target.value })}>
                      <option value="recent">新しい順</option><option value="name">名前順</option>
                    </select></label>
                  </div>
                )}
                {visibleItems.length === 0 ? (
                  <div className="panel empty-state mt-6 text-center">
                    <h2 className="text-lg font-semibold">{items.length ? '条件に合う服がありません' : 'まだ服が登録されていません'}</h2>
                    {items.length > 0 && <button className="secondary mt-4" onClick={() => setFilters({})}>絞り込みを解除</button>}
                  </div>
                ) : (
                  <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    {visibleItems.map((item) => (
                      <li className="item-card min-w-0" key={item.id}>
                        <ItemPhoto item={item} />
                        <div className="p-5">
                          <span className="category-tag">{item.category}</span>
                          <h2 className="mt-3 break-words text-xl font-semibold">
                            <button className="text-left underline decoration-stone-300 underline-offset-4" onClick={() => viewItem(item)}>{item.name}</button>
                          </h2>
                          <p className="mt-2 text-sm text-stone-700">{item.color} ・ {item.season}</p>
                          {item.brand && <p className="mt-3 break-words text-sm">{item.brand}</p>}
                          {item.notes && <p className="mt-3 whitespace-pre-wrap break-words text-sm text-stone-600">{item.notes}</p>}
                          <div className="mt-4 flex flex-wrap gap-2">
                            <FavoriteButton entry={item} busy={busy} onToggle={(entry) => toggleFavorite('items', entry)} />
                            <button className="secondary" disabled={busy} onClick={() => openEditor(item)}>編集</button>
                            <button className="secondary delete-button" disabled={busy} onClick={() => {
                              setError('')
                              setRemoving(item)
                            }}>削除</button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {removing && (
              <dialog aria-labelledby="delete-title" ref={(element) => {
                if (element && !element.open) element.showModal()
              }} onCancel={(event) => {
                event.preventDefault()
                if (!busy) setRemoving(null)
              }}>
                <h2 id="delete-title" className="text-xl font-semibold">{removing.kind === 'outfits' ? 'コーデ' : '服'}を削除しますか？</h2>
                <p className="mt-3 break-words">{removing.name}</p>
                {error && <p className="error" role="alert">{error}</p>}
                <div className="mt-5 flex flex-wrap gap-3">
                  <button autoFocus className="secondary" disabled={busy} onClick={() => {
                    setError('')
                    setRemoving(null)
                  }}>キャンセル</button>
                  <button className="primary danger" disabled={busy} onClick={() => run(async () => {
                    const { id, kind } = removing
                    await api(`${kind ?? 'items'}/${id}`, {}, 'DELETE')
                    if (kind === 'outfits') {
                      setOutfits((current) => current.filter((outfit) => outfit.id !== id))
                      setOutfitDetail(null)
                    } else {
                      setItems((current) => current.filter((item) => item.id !== id))
                      setOutfits((current) => current.map((outfit) => ({
                        ...outfit, itemIds: outfit.itemIds.filter((itemId) => itemId !== id),
                      })))
                    }
                    setRemoving(null)
                  })}>削除する</button>
                </div>
              </dialog>
            )}
          </>
        )}
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
