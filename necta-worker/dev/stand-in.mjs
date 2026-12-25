// A stand-in for NECTA's results servers, for tests and the local proof. Nothing here is reachable from the Worker's own code.
export const ADDRESS = 'https://matokeo.necta.go.tz/results/2031/csee/index.htm';
const HOSTS = ['matokeo.necta.go.tz', 'onlinesys.necta.go.tz'];
const row = (cells) => `<TR>${cells.map((c) => `<TD><FONT FACE="Arial"><P>${c}</FONT></TD>`).join('')}</TR>`;
const CLASS = ['I', 'II', 'III', 'IV', '0'].map((d, i) => [`000${i + 1}`, i % 2 ? 'M' : 'F', String(7 + i * 7), d, `CIV - '${'ABCDF'[i]}' B/MATH - '${'BCDFF'[i]}'`]);
export function schoolPage(code, { blank = false, layout = '' } = {}) {
  const head = ['CNO', 'SEX', 'AGGT', layout === 'new' ? 'DARAJA' : 'DIV', 'DETAILED SUBJECTS'];
  return `<HTML><H3>${code} STAND-IN SECONDARY SCHOOL</H3>${blank ? '' : `<TABLE>${row(['SEX', 'I', 'II', 'III', 'IV', '0'])}${row(['F', '1', '0', '1', '0', '1'])}${row(['M', '0', '1', '0', '1', '0'])}${row(['T', '1', '1', '1', '1', '1'])}</TABLE>`}<TABLE>${row(head)}${blank ? '' : CLASS.map((p) => row([`${code}/${p[0]}`, ...p.slice(1)])).join('')}</TABLE></HTML>`;
}

/** { fetch, log, on, answer, downAt: [after n requests, until time] }. */
export function standIn({ schools = 40, blank = 0, notFound = 0, moveAfter = Infinity, broken = '', growTo = 0, growAt = Infinity, layout = '', now = Date.now, delay = 0 } = {}) {
  const code = (i) => `S${1001 + i}`;
  const me = {
    log: [], on: null, answer: null, downAt: null, fix() { broken = ''; blank = 0; notFound = 0; },
    async fetch(input, init = {}) {
      const url = new URL(String(input));
      const l = { n: me.log.length + 1, at: now(), url: url.pathname, host: url.hostname, agent: new Headers(init.headers).get('user-agent') };
      me.log.push(l);
      if (me.on) await me.on(l);
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const own = me.answer?.(l); // a test's own answer to this request
      if (own) return own;
      if (me.downAt && l.n > me.downAt[0] && now() < me.downAt[1]) return new Response('Gateway time-out', { status: 504 });
      if (url.hostname !== HOSTS[l.n > moveAfter ? 1 : 0]) return new Response('Not found', { status: 404 });
      const file = url.pathname.split('/').pop();
      const count = l.n > growAt && growTo ? growTo : schools;
      if (file === 'index.htm') return new Response(Array.from({ length: count }, (_, i) => `<A HREF="results/${code(i).toLowerCase()}.htm">${code(i)} STAND-IN</A>`).join('\n'));
      if (file === broken) return new Response('x', { status: 500 });
      const i = Number(/^s(\d+)\.htm$/.exec(file)?.[1]) - 1001;
      if (!(i >= 0 && i < count) || i >= count - notFound) return new Response('Not found', { status: 404 });
      return new Response(schoolPage(code(i), { blank: i < blank, layout }));
    },
  };
  return me;
}
