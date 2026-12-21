export function source(photo) {
  return photo.src
}

async function requestBooks(options, path = '/api/books') {
  const response = await fetch(path, { cache: 'no-store', ...options }).catch(() => {
    throw new Error('Could not connect to saved books. Please try again.')
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(data?.error || (response.status === 413
      ? 'The photos are too large. Choose less than 100 MiB.'
      : 'Could not access saved books. Please try again.'))
  }
  if (!data) throw new Error('Could not access saved books. Please try again.')
  return data
}

export async function remoteBooks() {
  const books = await requestBooks()
  if (!Array.isArray(books)) throw new Error('Could not load saved books.')
  return books.map(book => ({ ...book, remote: true }))
}

async function photoYear(file) {
  if (file) {
    try {
      const { parse } = await import('/exifr.js')
      const tags = await parse(file, ['DateTimeOriginal', 'CreateDate'])
      const year = (tags?.DateTimeOriginal || tags?.CreateDate)?.getFullYear()
      if (year > 0 && year <= 9999) return year
    } catch { /* Metadata is optional. */ }
    if (file.lastModified) return new Date(file.lastModified).getFullYear()
  }
  return new Date().getFullYear()
}

export async function createBook({ name, color, photos, id }) {
  if (photos.reduce((total, photo) => total + photo.size, 0) >= 100 * 1024 * 1024) {
    throw new Error('Choose photos totaling less than 100 MiB.')
  }
  for (const photo of photos) {
    try { (await createImageBitmap(photo)).close() }
    catch { throw new Error('Cannot open '+photo.name+'. Choose a different photo.') }
  }
  const year = await photoYear(photos[0])
  const body = new FormData()
  body.set('name', name)
  body.set('year', String(year))
  body.set('color', color)
  for (const file of photos) body.append('photos', file)
  const book = await requestBooks({ method: 'POST', headers: { 'X-Photos': '1' }, body }, id ? '/api/books/'+id : '/api/books')
  return { ...book, remote: true }
}

export async function renameBook(book, name) {
  const saved = await requestBooks({ method: 'PATCH', headers: { 'X-Photos': '1' }, body: name }, '/api/books/' + book.id)
  return saved.name
}

export async function getBook(id) {
  if (!id) return null
  return (await remoteBooks()).find(book => book.id === id) || null
}
