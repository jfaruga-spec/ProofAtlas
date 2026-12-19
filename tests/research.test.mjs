import test from 'node:test'
import assert from 'node:assert/strict'
import { renderResearch } from '../web/research.js'
import { filterReports, publishedReports } from '../web/tasks.js'

test('completed work is searchable by problem, subproblem, assignment and answer without creating nodes', () => {
  const atlas = {problems:[{id:'p',name:'Hodge'}],subproblems:[{id:'s',problemId:'p',name:'K3'}],nodes:[]}
  const report = {id:'a',scopeId:'s',queue:'search',title:'Self-product',statement:'Find references',answer:'Algebraic cycles'}
  const items = publishedReports(atlas,[report,{...report,id:'b',scopeId:'p',queue:'calculate'},
    {...report,id:'c',answer:''},{...report,id:'d',scopeId:'missing'}])
  assert.equal(items.length,2)
  assert.deepEqual(filterReports(items,{problemId:'p',search:'hodge'}),items)
  for (const search of ['K3','SELF-PRODUCT','references','cycles']) {
    assert.deepEqual(filterReports(items,{search,lane:'search'}).map(x=>x.id),['a'])
  }
  assert.deepEqual(filterReports(items,{problemId:'s',lane:'calculate'}),[])
  assert.deepEqual(atlas.nodes,[])
})

test('research notes render headings, readable comparison tables and references', () => {
  const html = renderResearch([
    '# Hodge classes on a K3 square', '',
    'The quotient is **E / (ℚ·id)**.',
    'See [Lemma 1.2](https://arxiv.org/pdf/2203.09778#page=4).', '',
    '| E | Dimension |', '|---|---:|', '| ℚ | 0 |', '| ℚ(√d) | 1 |',
    '## Algebraicity', '- First case', '- Second case'
  ].join('\r\n'))
  assert.match(html, /^<h2>Hodge classes on a K3 square<\/h2>/)
  assert.ok(html.includes('<p>The quotient is <strong>E / (ℚ·id)</strong>. See <a'))
  assert.ok(html.includes('href="https://arxiv.org/pdf/2203.09778#page=4" target="_blank" rel="noopener noreferrer">Lemma 1.2</a>.'))
  assert.ok(html.includes('<th scope="col">Dimension</th>'))
  assert.ok(html.includes('<tbody><tr><td>ℚ</td><td>0</td></tr><tr><td>ℚ(√d)</td><td>1</td></tr></tbody>'))
  assert.ok(html.endsWith('<h3>Algebraicity</h3>\n<ul><li>First case</li><li>Second case</li></ul>'))
})

test('calculations preserve code, lists and plain links', () => {
  const html = renderResearch([
    '## Method', '1. Use `x < 3`', '2. Compute', '```js',
    '  x = "**abc**"', '<br>', '```', '## Result', 'Source https://example.org/a?x=1&y=2.'
  ].join('\n'))
  assert.ok(html.includes('<ol><li>Use <code>x &lt; 3</code></li><li>Compute</li></ol>'))
  assert.ok(html.includes('<pre><code>  x = &quot;**abc**&quot;\n&lt;br&gt;</code></pre>'))
  assert.ok(html.includes('href="https://example.org/a?x=1&amp;y=2"'))
  assert.ok(html.endsWith('y=2</a>.</p>'))
})

test('untrusted report data cannot introduce HTML, unsafe links or arbitrary attributes', () => {
  const html = renderResearch([
    '# <script>alert(1)</script>', '<img src=x onerror=alert()>',
    '[x](javascript:alert(1)) [y](data:text/html,test) [z](//example.org)',
    '[attr](https://example.org/" onmouseover="evil) [bad](https://?)',
    '| Header | Link |', '|---|---|', '| <svg> | [<b>](https://example.org/test_(1)) |',
    '```', '</code><script>1</script>'
  ].join('\n'))
  assert.doesNotMatch(html, /<(script|svg|img|b)>?|<[^>]*\sonmouseover="/i)
  assert.equal((html.match(/<a /g) || []).length, 1)
  assert.ok(html.includes('href="https://example.org/test_(1)"'))
  assert.ok(html.includes('&lt;b&gt;</a>'))
  assert.ok(html.includes('&lt;/code&gt;&lt;script&gt;1&lt;/script&gt;'))
})
