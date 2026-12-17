import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import './build.mjs'

const mime = { '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.html':'text/html', '.json':'application/json' }
const port = Number(process.env.PORT || 4173)
createServer(async (req, res) => {
  const route = new URL(req.url, 'http://localhost').pathname
  const file = route === '/' ? 'index.html' : route.slice(1)
  try {
    if (!/^[\w-]+\.[a-z]+$/.test(file)) throw Error()
    const bytes = await readFile('dist/' + file)
    res.writeHead(200, { 'Content-Type': (mime[extname(file)] || 'text/plain') + '; charset=utf-8', 'Cache-Control':'no-store' })
    res.end(bytes)
  } catch {
    res.writeHead(404).end('File unavailable.')
  }
}).listen(port, '127.0.0.1', () => console.log('ProofAtlas at http://127.0.0.1:' + port))
