import { test as base, expect, type Page } from '@playwright/test';

// Base dos testes do jogo:
// - bloqueia tudo que sai do localhost (AdSense, Analytics): o teste não
//   depende de internet e simula o anúncio do Google sem preencher
// - falha o teste se houver erro de JavaScript ou violação da CSP
// - por padrão já responde "Recusar" no aviso de cookies

export interface GameState {
  level: number;
  score: number;
  lines: number;
  phase: 'playing' | 'ending' | 'splash' | 'summary';
  paused: boolean;
  gameOver: boolean;
  levelWords: string[];
  found: string[];
  fallMs: number;
  piece: { x: number; y: number; letters: string[][] } | null;
  board: string[];
}

type Options = { consent: 'granted' | 'denied' | null; controlMode: 'buttons' | 'gestures'; tutorialSeen: boolean };
type Fixtures = { externalRequests: string[] };

export const test = base.extend<Options & Fixtures>({
  consent: ['denied', { option: true }],
  controlMode: ['buttons', { option: true }],
  // Os tutoriais da primeira partida (Clássico e Encaixe) já vistos (os testes deles usam false)
  tutorialSeen: [true, { option: true }],
  // auto: o bloqueio vale em TODO teste, mesmo nos que não usam a lista.
  // Sem isso (PR #26), os testes acessavam a internet de verdade: na CI
  // carregavam o AdSense e o Kerux de produção e contavam impressões reais.
  externalRequests: [async ({ page }, use) => {
    const requests: string[] = [];
    await page.route(url => !['localhost', '127.0.0.1'].includes(url.hostname), route => {
      requests.push(route.request().url());
      return route.abort();
    });
    await use(requests);
  }, { auto: true }],
  page: async ({ page, consent, controlMode, tutorialSeen }, use) => {
    const problems: string[] = [];
    page.on('pageerror', e => problems.push(`erro de JavaScript: ${e.message}`));
    page.on('console', msg => {
      if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) problems.push(`CSP: ${msg.text()}`);
    });
    await page.addInitScript(({ consent, controlMode, tutorialSeen }) => {
      // try: páginas internas do navegador (ex.: erro de rede no teste
      // offline) não deixam ler o armazenamento e não devem contar como erro
      try {
        if (sessionStorage.getItem('letris:test-init')) return; // só na primeira carga
        sessionStorage.setItem('letris:test-init', '1');
        if (consent) localStorage.setItem('letris:consent', JSON.stringify(consent));
        localStorage.setItem('letris:controlMode', JSON.stringify(controlMode));
        if (tutorialSeen) {
          localStorage.setItem('letris:tutorialDone', 'true');
          localStorage.setItem('letris:tutorialDone:encaixe', 'true');
        }
      } catch {
        // sem armazenamento nesta página
      }
    }, { consent, controlMode, tutorialSeen });
    await use(page);
    expect(problems, 'a página não pode ter erros de JavaScript nem de CSP').toEqual([]);
  },
});

export { expect };

/** Abre o jogo, toca em JOGAR e espera a primeira peça. */
export async function startGame(page: Page) {
  await page.goto('/');
  await chooseGame(page, 'classic');
  await page.getByRole('button', { name: /JOGAR/ }).click();
  await skipIntro(page);
}

/** Na tela de escolha (primeira tela), toca no cartão do jogo (vale em qualquer idioma) */
export async function chooseGame(page: Page, mode: 'classic' | 'encaixe' = 'classic') {
  await page.getByTestId(`mode-${mode}`).click();
}

/**
 * Pula a tela com as palavras do nível (5 s antes das peças caírem) e espera
 * o nível começar. Usar depois de JOGAR e de "Próximo nível".
 */
export async function skipIntro(page: Page) {
  await expect.poll(() => page.evaluate(() => typeof (window as any).__letris?.skipIntro)).toBe('function');
  await page.evaluate(() => (window as any).__letris.skipIntro());
  await expect.poll(() => state(page).then(s => s.phase === 'playing' && s.piece !== null)).toBe(true);
}

export const state = (page: Page) =>
  page.evaluate(() => (window as any).__letris.state() as GameState);

/** Monta o tabuleiro: cada string é uma linha, alinhadas ao fundo; "." = vazio. */
export const setBoard = (page: Page, rows: string[]) =>
  page.evaluate(rows => (window as any).__letris.setBoard(rows), rows);

/** Troca a peça atual por uma peça horizontal com as letras dadas. */
export const setPiece = (page: Page, letters: string, x: number, y = 0) =>
  page.evaluate(([letters, x, y]) => (window as any).__letris.setPiece(letters, x, y), [letters, x, y] as const);

/** Troca a lista de palavras do nível (as únicas que valem). */
export const setLevelWords = (page: Page, words: string[]) =>
  page.evaluate(words => (window as any).__letris.setLevelWords(words), words);

/** Solta a peça (barra de espaço). */
export const drop = (page: Page) => page.keyboard.press('Space');

export const LIST = ['LUA', 'RIO', 'SAL', 'TIA', 'REI', 'MAR'];

/**
 * Simula o Kerux Ads (sdk.js, API e CDN) seguindo a API pública do SDK
 * (docs/integracao.md do kerux-ads). Com `anuncio: false`, o Kerux não tem
 * campanha: chama aoFechar na hora e resolve false. Registra em
 * window.__kerux a configuração e as posições pedidas.
 */
export async function simularKerux(page: Page, { anuncio = true } = {}) {
  const sdk = `
    window.__kerux = { config: null, pedidos: [] };
    window.Kerux = {
      init: function (config) {
        window.__kerux.config = config;
        return {
          mostrar: function (posicao, el, op) {
            op = op || {};
            window.__kerux.pedidos.push(posicao);
            if (!${anuncio}) { if (op.aoFechar) op.aoFechar(); return Promise.resolve(false); }
            return fetch('https://kerux.kingdomapps.net/v1/serve?pos=' + posicao).then(function () {
              var raiz = document.createElement('div');
              raiz.setAttribute('data-kerux', posicao);
              raiz.style.cssText = 'position:relative;width:100%;height:100%';
              var a = document.createElement('a');
              a.href = 'https://vitrine.kingdomapps.net';
              a.target = '_blank';
              a.style.cssText = 'display:block;width:100%;height:100%';
              var img = document.createElement('img');
              img.src = 'https://kerux-cdn.kingdomapps.net/pecas/1/1-teste.png';
              img.alt = 'Kerux ' + posicao;
              img.style.cssText = 'width:100%;height:100%';
              a.appendChild(img);
              raiz.appendChild(a);
              if (op.aoFechar) {
                var b = document.createElement('button');
                b.textContent = '×';
                b.setAttribute('aria-label', 'Fechar');
                b.style.cssText = 'position:absolute;top:4px;right:4px';
                b.onclick = function () { raiz.remove(); op.aoFechar(); };
                raiz.appendChild(b);
              }
              el.appendChild(raiz);
              return true;
            });
          }
        };
      }
    };`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  await page.route('https://kerux.kingdomapps.net/sdk.js', route =>
    route.fulfill({ contentType: 'application/javascript', body: sdk }));
  await page.route('https://kerux.kingdomapps.net/v1/**', route =>
    route.fulfill({ contentType: 'application/json', body: '{}', headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route('https://kerux-cdn.kingdomapps.net/**', route =>
    route.fulfill({ contentType: 'image/png', body: png }));
}

/** O que o jogo pediu ao Kerux simulado. */
export const keruxPedidos = (page: Page) =>
  page.evaluate(() => (window as any).__kerux as { config: Record<string, unknown>; pedidos: string[] } | undefined);

/** Troca o modo do Kerux só neste teste (gancho do build E2E, ver lib/kerux.ts). */
export const modoKerux = (page: Page, modo: 'principal' | 'fallback') =>
  page.addInitScript(m => { (window as any).__letrisKeruxModo = m; }, modo);

/**
 * Simula o script do Google (adsbygoogle.js) carregado, como no site.
 * - `intervalo`: o que o adBreak responde: 'silencio' (nada, como a conta
 *   ainda não liberada para jogos H5), 'semAnuncio' (noAdPreloaded),
 *   'limite' (frequencyCapped) ou 'mostra' (beforeAd + viewed);
 * - `banner`: 'vazio' (data-ad-status="unfilled"), 'cheio' ("filled") ou
 *   'silencio' (não marca nada).
 * Registra em window.__google os pedidos ('next:<nome>', 'banner').
 */
export async function simularGoogle(
  page: Page,
  { intervalo = 'silencio', banner = 'vazio' }: { intervalo?: 'silencio' | 'semAnuncio' | 'limite' | 'mostra'; banner?: 'vazio' | 'cheio' | 'silencio' } = {},
) {
  const js = `(function () {
    var INTERVALO = ${JSON.stringify(intervalo)}, BANNER = ${JSON.stringify(banner)};
    var q = window.adsbygoogle || [];
    window.__google = { pedidos: [] };
    function handle(o) {
      if (!o || typeof o !== 'object') return;
      if (o.type) {
        window.__google.pedidos.push(o.type + ':' + o.name);
        if (INTERVALO === 'silencio') return;
        setTimeout(function () {
          if (INTERVALO === 'mostra') {
            if (o.beforeAd) o.beforeAd();
            if (o.afterAd) o.afterAd();
            if (o.adBreakDone) o.adBreakDone({ breakType: o.type, breakName: o.name, breakStatus: 'viewed' });
          } else if (o.adBreakDone) {
            o.adBreakDone({ breakType: o.type, breakName: o.name, breakStatus: INTERVALO === 'limite' ? 'frequencyCapped' : 'noAdPreloaded' });
          }
        }, 50);
        return;
      }
      if (o.preloadAdBreaks || o.sound) return; // adConfig
      window.__google.pedidos.push('banner');
      var ins = document.querySelector('ins.adsbygoogle:not([data-ad-status])');
      if (!ins || BANNER === 'silencio') return;
      setTimeout(function () { ins.setAttribute('data-ad-status', BANNER === 'cheio' ? 'filled' : 'unfilled'); }, 50);
    }
    var antes = q.slice();
    q.push = function () { for (var i = 0; i < arguments.length; i++) handle(arguments[i]); return 0; };
    q.loaded = true;
    window.adsbygoogle = q;
    antes.forEach(handle);
  })();`;
  await page.route(url => url.hostname === 'pagead2.googlesyndication.com' && url.pathname.endsWith('/adsbygoogle.js'),
    route => route.fulfill({ contentType: 'application/javascript', body: js }));
}

/** O que o jogo pediu ao Google simulado. */
export const googlePedidos = (page: Page) =>
  page.evaluate(() => ((window as any).__google?.pedidos ?? []) as string[]);
