import type { Page } from '@playwright/test';
import { test, expect, startGame, state, setPiece, setBoard, setLevelWords, drop, LIST, simularKerux, keruxPedidos, modoKerux, simularGoogle, googlePedidos } from './helpers';
import { ADS, KERUX } from '../../config/ads';

// Kerux Ads no Letris (PR #26). Dois modos (config/ads.ts):
// - fallback (atual, PR #33): o Google tenta antes e o Kerux entra quando ele
//   não tem anúncio; sem anúncio do Google, o jogo pausa o Google por um tempo;
// - principal: o Kerux entrega direto, sem chamar o Google.
// Nos testes o Google está bloqueado (script que não carrega), a menos que o
// teste use simularGoogle().
// O intervalo entre telas cheias é cadastrado no Kerux (posição), não no jogo.

// Tempo do AdSense desistir (4 s) + do sdk.js do Kerux desistir (3 s)
const ADS_E_SDK_MS = 7_500;

async function gameOver(page: Page) {
  await startGame(page);
  await setLevelWords(page, LIST);
  await setBoard(page, Array(19).fill('ZZZZ.ZZZZZ'));
  await drop(page);
  await expect(page.getByRole('button', { name: 'Jogar de novo' })).toBeVisible({ timeout: 5_000 });
}

async function bateMeta(page: Page) {
  await startGame(page);
  await setLevelWords(page, LIST);
  await setBoard(page, ['LU........', 'RIO.......', 'SAL.......', 'TIA.......', 'REI.......']);
  await setPiece(page, 'A', 2);
  await drop(page);
}

test('o Google tenta antes e o Kerux entra quando ele não tem anúncio (PR #33)', () => {
  expect(KERUX?.modo).toBe('fallback');
  expect(ADS.pausaGoogleMin).toEqual({ silencio: 300, semAnuncio: 60, banner: 60 });
});

test.describe('Kerux principal (sem esperar o Google)', () => {
  test.beforeEach(async ({ page }) => {
    await modoKerux(page, 'principal');
  });

  test('banner: Kerux na hora, sem o bloco do AdSense, com a configuração do jogo', async ({ page }) => {
    await simularKerux(page);
    await gameOver(page);
    // Sem os 4 s de espera do AdSense
    await expect(page.getByTestId('kerux-banner').getByRole('img', { name: `Kerux ${KERUX!.posicoes.banner}` })).toBeVisible({ timeout: 2_500 });
    await expect(page.locator('ins.adsbygoogle')).toHaveCount(0);
    await expect(page.getByText('Espaço do anúncio')).toHaveCount(0);

    const kerux = await keruxPedidos(page);
    expect(kerux?.pedidos).toEqual(['fim-de-fase']);
    // O intervalo de cada posição vem do Kerux; o jogo não passa intervalo próprio
    expect(kerux?.config).toEqual({ site: 'letris', chave: KERUX!.chave, idioma: 'pt' });
  });

  test('banner: Kerux sem campanha → espaço reservado', async ({ page }) => {
    await simularKerux(page, { anuncio: false });
    await gameOver(page);
    await expect(page.getByText('Espaço do anúncio')).toBeVisible({ timeout: 2_500 });
  });

  test('banner: Kerux fora do ar (script bloqueado) → espaço reservado, sem erro', async ({ page }) => {
    // Sem simularKerux: o helper bloqueia tudo fora do localhost
    await gameOver(page);
    await expect(page.getByText('Espaço do anúncio')).toBeVisible({ timeout: 4_000 });
    await expect(page.getByTestId('kerux-banner').locator('[data-kerux]')).toHaveCount(0);
  });

  test('fim de nível: tela cheia do Kerux sem esperar o Google, e o resumo só depois de fechar', async ({ page }) => {
    await simularKerux(page);
    await bateMeta(page);
    const telaCheia = page.locator('[data-kerux-tela-cheia]');
    // Brilho (~0,9 s) + comemoração (~1,6 s), sem os 3 s do Google
    await expect(telaCheia.getByRole('img', { name: `Kerux ${KERUX!.posicoes.telaCheia}` })).toBeVisible({ timeout: 4_000 });
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toHaveCount(0);

    await telaCheia.getByRole('button', { name: 'Fechar' }).click();
    await expect(telaCheia).toHaveCount(0);
    await page.getByRole('button', { name: 'Próximo nível' }).click();
    await expect.poll(async () => (await state(page)).level).toBe(2);
  });

  test('fim de nível: Kerux sem campanha (ou dentro do intervalo da posição) → resumo direto', async ({ page }) => {
    await simularKerux(page, { anuncio: false });
    await bateMeta(page);
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toBeVisible({ timeout: 4_000 });
    expect((await keruxPedidos(page))?.pedidos).toContain('entre-fases');
    await expect(page.locator('[data-kerux-tela-cheia]')).toHaveCount(0);
  });

  test('jogar de novo: tela cheia do Kerux e, ao fechar, partida nova', async ({ page }) => {
    await simularKerux(page);
    await gameOver(page);
    await page.getByRole('button', { name: 'Jogar de novo' }).click();
    const telaCheia = page.locator('[data-kerux-tela-cheia]');
    await expect(telaCheia.getByRole('button', { name: 'Fechar' })).toBeVisible({ timeout: 3_000 });
    await telaCheia.getByRole('button', { name: 'Fechar' }).click();
    await expect.poll(async () => (await state(page)).gameOver).toBe(false);
    expect((await state(page)).score).toBe(0);
  });

  for (const { width, height } of [{ width: 390, height: 844 }, { width: 390, height: 660 }, { width: 375, height: 560 }]) {
    test(`tela cheia do Kerux cabe inteira em ${width}×${height}, em 9:16`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await simularKerux(page);
      await bateMeta(page);
      const anuncio = page.locator('[data-kerux-tela-cheia] [data-kerux]');
      await expect(anuncio).toBeVisible({ timeout: 4_000 });
      const caixa = await anuncio.boundingBox();
      expect(caixa).not.toBeNull();
      expect(caixa!.x).toBeGreaterThanOrEqual(0);
      expect(caixa!.y).toBeGreaterThanOrEqual(0);
      expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(width + 1);
      expect(caixa!.y + caixa!.height).toBeLessThanOrEqual(height + 1);
      expect(caixa!.width / caixa!.height).toBeCloseTo(9 / 16, 2);
    });
  }
});

/** Pausa do Google guardada no aparelho (lib/ads.ts) */
const pausa = (page: Page, chave: 'googlePause' | 'googleBannerPause') =>
  page.evaluate(k => JSON.parse(localStorage.getItem(`letris:${k}`) ?? 'null'), chave) as Promise<{ until: number; reason: string } | null>;

/** Minutos que faltam na pausa */
const minutos = (p: { until: number } | null) => (p ? Math.round((p.until - Date.now()) / 60_000) : 0);

const eventos = (page: Page) =>
  page.evaluate(() => (window.dataLayer ?? []).map(a => Array.from(a as ArrayLike<unknown>))
    .filter(a => a[0] === 'event' && a[1] === 'ad_google_result').map(a => a[2] as Record<string, unknown>));

test.describe('Kerux fallback: o Google tenta antes, com pausa quando não tem anúncio (PR #33)', () => {
  test.use({ consent: 'granted' });
  test.beforeEach(async ({ page }) => {
    await simularKerux(page);
  });

  test('intervalo: Google em silêncio (conta não liberada) → Kerux depois de 3 s e pausa de 5 h', async ({ page }) => {
    await simularGoogle(page, { intervalo: 'silencio' });
    await bateMeta(page);
    const telaCheia = page.locator('[data-kerux-tela-cheia]');
    await expect(telaCheia.getByRole('img', { name: `Kerux ${KERUX!.posicoes.telaCheia}` })).toBeVisible({ timeout: 8_000 });
    expect(await googlePedidos(page)).toEqual(['next:fim-de-nivel']);
    const p = await pausa(page, 'googlePause');
    expect(p?.reason).toBe('silence');
    expect(minutos(p)).toBe(300);
    expect(await eventos(page)).toContainEqual(expect.objectContaining({ format: 'adBreak', placement: 'fim-de-nivel', result: 'silence' }));
  });

  test('intervalo: Google sem anúncio → Kerux na hora e pausa de 1 h', async ({ page }) => {
    await simularGoogle(page, { intervalo: 'semAnuncio' });
    await bateMeta(page);
    await expect(page.locator('[data-kerux-tela-cheia] [data-kerux]')).toBeVisible({ timeout: 4_000 });
    const p = await pausa(page, 'googlePause');
    expect(p?.reason).toBe('noAdPreloaded');
    expect(minutos(p)).toBe(60);
    expect(await eventos(page)).toContainEqual(expect.objectContaining({ result: 'no_ad', status: 'noAdPreloaded' }));
  });

  test('intervalo: limite de frequência do Google → Kerux, sem pausa', async ({ page }) => {
    await simularGoogle(page, { intervalo: 'limite' });
    await bateMeta(page);
    await expect(page.locator('[data-kerux-tela-cheia] [data-kerux]')).toBeVisible({ timeout: 4_000 });
    expect(await pausa(page, 'googlePause')).toBeNull();
    expect(await eventos(page)).toContainEqual(expect.objectContaining({ result: 'frequency_capped' }));
  });

  test('intervalo: Google mostrou → sem Kerux e direto ao resumo', async ({ page }) => {
    await simularGoogle(page, { intervalo: 'mostra' });
    await bateMeta(page);
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toBeVisible({ timeout: 4_000 });
    expect((await keruxPedidos(page))?.pedidos ?? []).not.toContain('entre-fases');
    expect(await pausa(page, 'googlePause')).toBeNull();
    expect(await eventos(page)).toContainEqual(expect.objectContaining({ result: 'shown', status: 'viewed' }));
  });

  test('intervalo: com o Google em pausa → nem pergunta ao Google e o Kerux entra na hora', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('letris:googlePause', JSON.stringify({ until: Date.now() + 3_600_000, reason: 'silence' })));
    await simularGoogle(page, { intervalo: 'silencio' });
    await bateMeta(page);
    // Brilho (~0,9 s) + comemoração (~1,6 s), sem os 3 s de espera pelo Google
    await expect(page.locator('[data-kerux-tela-cheia] [data-kerux]')).toBeVisible({ timeout: 4_000 });
    expect(await googlePedidos(page)).toEqual([]);
  });

  test('intervalo: pausa vencida → volta a perguntar ao Google', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('letris:googlePause', JSON.stringify({ until: Date.now() - 1_000, reason: 'silence' })));
    await simularGoogle(page, { intervalo: 'mostra' });
    await bateMeta(page);
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toBeVisible({ timeout: 4_000 });
    expect(await googlePedidos(page)).toContain('next:fim-de-nivel');
  });

  test('intervalo: script do Google bloqueado → Kerux sem esperar e sem pausa guardada', async ({ page }) => {
    // Sem simularGoogle: o helper bloqueia o script do Google
    await bateMeta(page);
    await expect(page.locator('[data-kerux-tela-cheia] [data-kerux]')).toBeVisible({ timeout: 4_000 });
    expect(await pausa(page, 'googlePause')).toBeNull();
  });

  test('banner: AdSense vazio → Kerux no lugar e pausa de 1 h no banner', async ({ page }) => {
    await simularGoogle(page, { banner: 'vazio' });
    await gameOver(page);
    await expect(page.locator('ins.adsbygoogle')).toHaveCount(1);
    await expect(page.getByTestId('kerux-banner').getByRole('img', { name: `Kerux ${KERUX!.posicoes.banner}` })).toBeVisible({ timeout: 8_000 });
    expect((await keruxPedidos(page))?.pedidos).toContain('fim-de-fase');
    const p = await pausa(page, 'googleBannerPause');
    expect(p?.reason).toBe('unfilled');
    expect(minutos(p)).toBe(60);
  });

  test('banner: com o banner do Google em pausa → sem o bloco do AdSense, Kerux na hora', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('letris:googleBannerPause', JSON.stringify({ until: Date.now() + 3_600_000, reason: 'unfilled' })));
    await simularGoogle(page, { banner: 'vazio' });
    await gameOver(page);
    await expect(page.getByTestId('kerux-banner').getByRole('img', { name: `Kerux ${KERUX!.posicoes.banner}` })).toBeVisible({ timeout: 2_500 });
    await expect(page.locator('ins.adsbygoogle')).toHaveCount(0);
    expect(await googlePedidos(page)).not.toContain('banner');
  });

  test('banner: AdSense preenchido → anúncio do Google, sem Kerux e sem pausa', async ({ page }) => {
    await simularGoogle(page, { banner: 'cheio' });
    await gameOver(page);
    await expect(page.locator('ins.adsbygoogle')).toBeVisible({ timeout: 4_000 });
    expect((await keruxPedidos(page))?.pedidos ?? []).not.toContain('fim-de-fase');
    expect(await pausa(page, 'googleBannerPause')).toBeNull();
  });
});

test.describe('Kerux fallback (quando o Google for liberado)', () => {
  test.beforeEach(async ({ page }) => {
    await modoKerux(page, 'fallback');
  });

  test('banner: AdSense vazio → Kerux no lugar', async ({ page }) => {
    await simularKerux(page);
    await simularGoogle(page, { banner: 'vazio' });
    await gameOver(page);
    await expect(page.locator('ins.adsbygoogle')).toHaveCount(1);
    await expect(page.getByTestId('kerux-banner').getByRole('img', { name: `Kerux ${KERUX!.posicoes.banner}` })).toBeVisible({ timeout: 8_000 });
    expect((await keruxPedidos(page))?.pedidos).toContain('fim-de-fase');
  });

  test('banner: Kerux fora do ar → espaço reservado, sem erro', async ({ page }) => {
    await gameOver(page);
    await page.waitForTimeout(ADS_E_SDK_MS);
    await expect(page.getByText('Espaço do anúncio')).toBeVisible();
  });

  test('fim de nível: Google sem intervalo → tela cheia do Kerux, e o resumo só depois de fechar', async ({ page }) => {
    await simularKerux(page);
    await bateMeta(page);
    const telaCheia = page.locator('[data-kerux-tela-cheia]');
    await expect(telaCheia.getByRole('img', { name: `Kerux ${KERUX!.posicoes.telaCheia}` })).toBeVisible({ timeout: 8_000 });
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toHaveCount(0);
    await telaCheia.getByRole('button', { name: 'Fechar' }).click();
    await expect(page.getByRole('button', { name: 'Próximo nível' })).toBeVisible();
  });
});
