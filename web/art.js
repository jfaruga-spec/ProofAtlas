const icons = {
  paths: '<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 15.5v-7M6 15c0-6 12 0 12-6.5"/>',
  problems: '<circle cx="8.5" cy="12" r="7"/><circle cx="15.5" cy="12" r="7"/>',
  map: '<circle cx="6" cy="16" r="3"/><circle cx="18" cy="17" r="3"/><circle cx="13" cy="5" r="3"/><path d="m8 13 3-5m4 0 2 6m-8 2 6 1"/>',
  tasks: '<rect x="4" y="4" width="16" height="17" rx="3"/><rect x="9" y="2" width="6" height="4" rx="1" fill="white"/><path d="m8 13 3 3 5-6"/>',
  repo: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18"/>',
  book: '<path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>',
  github: '<path fill="currentColor" stroke="none" d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.8-.25.8-.56v-2.17c-3.24.71-3.92-1.37-3.92-1.37-.52-1.36-1.29-1.71-1.29-1.71-1.05-.73.08-.71.08-.71 1.17.08 1.78 1.21 1.78 1.21 1.04 1.79 2.73 1.27 3.4.97.1-.76.4-1.27.74-1.56-2.58-.29-5.3-1.3-5.3-5.75 0-1.27.46-2.31 1.2-3.13-.12-.3-.52-1.48.12-3.09 0 0 .99-.32 3.2 1.19a11 11 0 0 1 5.84 0c2.22-1.51 3.2-1.19 3.2-1.19.64 1.61.24 2.8.12 3.09.75.82 1.2 1.86 1.2 3.13 0 4.46-2.72 5.45-5.31 5.74.43.36.79 1.07.79 2.16v3.19c0 .31.21.67.8.56A11.6 11.6 0 0 0 12 .7Z"/>',
  agent: '<rect x="3" y="7" width="18" height="13" rx="4"/><path d="M12 3v4M9 12v3m6-3v3M1 12v3m22-3v3"/><circle cx="12" cy="3" r="1"/>',
  engine: '<path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5Z"/><path d="m8 11 3 3 5-6"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  minus: '<path d="M4 12h16"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  filter: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  fit: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5"/><circle cx="12" cy="12" r="4"/>',
  expand: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  close: '<path d="m5 5 14 14m0-14L5 19"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 15H3V3h12v1"/>',
  edit: '<path d="m4 16 12-12q2-2 4 0t0 4L8 20l-5 1Z"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>'
}
export function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
}

// A decorative wireframe sphere, separate from the proof graph.
export function orbit() {
  const mesh = []
  for (let angle = -75; angle <= 75; angle += 15) {
    const t = angle * Math.PI / 180
    mesh.push(`<ellipse rx="${Math.cos(t)*76}" ry="${Math.cos(t)*21}" cy="${Math.sin(t)*73}"/>`)
  }
  for (let angle = 0; angle < 180; angle += 15) {
    mesh.push(`<ellipse rx="76" ry="76" transform="matrix(${Math.cos(angle*Math.PI/180)} ${Math.sin(angle*Math.PI/180)*.276} 0 .961 0 0)"/>`)
  }
  return `<svg class="orbit" viewBox="0 0 350 220" fill="none" aria-hidden="true">
    <g transform="translate(175 110)" stroke="#24241d">
      <g transform="rotate(-24)"><ellipse rx="149" ry="37" stroke-dasharray="4 5"/>
        <circle cx="-149" r="5" fill="#22221c"/><circle cx="148" cy="-4" r="7" fill="#ffdb34" stroke-width="1.5"/></g>
      <ellipse rx="124" ry="48" transform="rotate(32)" stroke-dasharray="2 4"/>
      <g transform="rotate(-21)"><circle r="76" fill="#ffdc40" stroke-width="1.8"/>
        <g stroke-width=".66" opacity=".46">${mesh.join('')}</g></g>
      <g transform="rotate(-24)"><path d="M-149 0a149 37 0 0 0 298 0" stroke-width="1.6"/>
        <circle cx="-85" cy="30.3" r="7" fill="#fafaf8" stroke-width="1.6"/>
        <circle cx="53" cy="34.5" r="6" fill="#1e201a"/></g>
      <g transform="rotate(32)"><path d="M-124 0a124 48 0 0 0 248 0" stroke-width="1.25"/>
        <circle cx="119" cy="13.5" r="5" fill="#ffdc40" stroke-width="1.5"/></g>
      <circle cx="-112" cy="-64" r="5" fill="#fdfdfa" stroke-width="1.4"/>
      <g stroke-width="1.85">
        <path d="M-112-64 -51-28 -18-50 26-30 51-65 M-51-28 -12 3 26-30 62 10 M-12 3 -32 45 14 51 62 10 M-32 45 -68 62 M14 51 94 74"/>
        <g fill="#22221c"><circle cx="-51" cy="-28" r="5.6"/><circle cx="-18" cy="-50" r="4.6"/><circle cx="26" cy="-30" r="6"/><circle cx="-32" cy="45" r="5"/></g>
        <g fill="#fff"><circle cx="-12" cy="3" r="7"/><circle cx="51" cy="-65" r="5"/><circle cx="14" cy="51" r="6.5"/><circle cx="62" cy="10" r="5"/><circle cx="94" cy="74" r="5"/></g>
      </g>
      <path d="M-151-20h10m-5-5v10M89-84h10m-5-5v10M134 42h9m-4.5-4.5v9M-48 94h8m-4-4v8" stroke-width="1.3"/>
    </g></svg>`
}
