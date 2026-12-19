// Reports are public contributions. Escape every text fragment and emit only
// the small set of elements used by Search and Calculate notes.
const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}
const escape = text => text.replace(/[&<>"']/g, ch => entities[ch])

function inline(text) {
  const tokens = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\[\]\n]+)\]\((https?:\/\/(?:[^()\s<>"`]|\([^()\s<>"`]*\))+)\)|(?<!\S)https?:\/\/[^\s<>"`]+/gi
  let html = '', start = 0
  for (const match of text.matchAll(tokens)) {
    const [raw, code, bold, label, url] = match
    html += escape(text.slice(start, match.index))
    start = match.index + raw.length
    if (code) html += '<code>'+escape(code)+'</code>'
    else if (bold) html += '<strong>'+escape(bold)+'</strong>'
    else {
      let end = raw.length
      if (!url) while (end && '.,;:!?)]'.includes(raw[end-1])) end--
      const href = url || raw.slice(0,end)
      if (!URL.canParse(href)) html += escape(raw)
      else {
        html += '<a href="'+escape(href)+'" target="_blank" rel="noopener noreferrer">'+escape(label || href)+'</a>'
        if (!url) html += escape(raw.slice(href.length))
      }
    }
  }
  return html + escape(text.slice(start))
}

const cells = line => line.replace(/^\||\|$/g, '').split('|').map(s => s.trim())
const row = (values, tag) => '<tr>'+values.map(value =>
  '<'+tag+(tag==='th'?' scope="col"':'')+'>'+inline(value)+'</'+tag+'>').join('')+'</tr>'

export function renderResearch(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let paragraph = []
  function flush() {
    if (paragraph.length) blocks.push('<p>'+inline(paragraph.join(' '))+'</p>')
    paragraph = []
  }
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].trim()
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    const item = /^([-*+]|\d+\.)\s+(.+)$/.exec(line)
    const header = line.includes('|') && cells(line)
    const rule = header && cells((lines[i+1] || '').trim())
    if (!line) flush()
    else if (/^```[\w.+-]*$/.test(line)) {
      flush()
      const code = []
      while (++i<lines.length && lines[i].trim()!=='```') code.push(lines[i])
      blocks.push('<pre><code>'+escape(code.join('\n'))+'</code></pre>')
    } else if (heading) {
      flush()
      const level = Math.min(6, heading[1].length+1)
      blocks.push('<h'+level+'>'+inline(heading[2])+'</h'+level+'>')
    } else if (header && header.length>1 && rule.length===header.length && rule.every(c=>/^:?-{3,}:?$/.test(c))) {
      flush()
      i++
      const rows = []
      while (lines[i+1]?.includes('|')) {
        const values = cells(lines[i+1].trim())
        if (values.length!==header.length) break
        rows.push(row(values,'td'))
        i++
      }
      blocks.push('<div class="research-table"><table><thead>'+row(header,'th')+
        '</thead><tbody>'+rows.join('')+'</tbody></table></div>')
    } else if (item) {
      flush()
      const ordered = item[1].endsWith('.')
      const tag = ordered ? 'ol' : 'ul'
      const marker = ordered ? /^\d+\.\s+(.+)$/ : /^[-*+]\s+(.+)$/
      const items = [item[2]]
      let next
      while ((next = marker.exec(lines[i+1]?.trim() || ''))) {
        items.push(next[1])
        i++
      }
      blocks.push('<'+tag+'>'+items.map(value=>'<li>'+inline(value)+'</li>').join('')+'</'+tag+'>')
    } else paragraph.push(line)
  }
  flush()
  return blocks.join('\n')
}
