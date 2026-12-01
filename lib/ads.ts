import { ADS, KERUX, adsEnabled } from '../config/ads';
import { track } from './analytics';
import { getLanguage } from './i18n';
import { keruxModo, keruxTelaCheia } from './kerux';
import { KEYS, load, save } from './storage';

// Integração com a Ad Placement API do AdSense (anúncios para jogos HTML5)
// e com os banners display. Os dois usam o mesmo script adsbygoogle.js.
// Docs: https://developers.google.com/ad-placement

declare global {
  interface Window {
    adsbygoogle?: unknown[] & { requestNonPersonalizedAds?: 0 | 1 };
  }
}

let initialized = false;
/** Script do Google: carregando, carregou ou falhou (bloqueador, offline) */
let script: 'loading' | 'ok' | 'failed' = 'loading';

function push(config: unknown) {
  (window.adsbygoogle = window.adsbygoogle || []).push(config);
}

/**
 * Sem consentimento, o AdSense só mostra anúncios não personalizados
 * (vale para os pedidos feitos depois desta chamada).
 */
export function setAdsPersonalized(personalized: boolean) {
  window.adsbygoogle = window.adsbygoogle || [];
  window.adsbygoogle.requestNonPersonalizedAds = personalized ? 0 : 1;
}

/** Carrega o script do AdSense uma vez. Sem `client` configurado, não faz nada. */
export function initAds() {
  if (!adsEnabled || initialized) return;
  initialized = true;

  const tag = document.createElement('script');
  tag.async = true;
  tag.crossOrigin = 'anonymous';
  tag.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADS.client}`;
  tag.dataset.adFrequencyHint = ADS.frequencyHint;
  if (ADS.testMode) tag.dataset.adbreakTest = 'on';
  tag.onload = () => { script = 'ok'; };
  tag.onerror = () => { script = 'failed'; };
  document.head.appendChild(tag);

  // adConfig: pré-carrega os anúncios entre rodadas; o jogo não tem som
  push({ preloadAdBreaks: 'on', sound: 'off' });
}

// ---------- Pausa no Google ----------
// Quando o Google não mostra anúncio, o jogo passa um tempo indo direto ao
// Kerux (ADS.pausaGoogleMin), para o jogador não esperar à toa. A pausa fica
// guardada no aparelho; o script que nem carregou vale só até reabrir o jogo.

type Pause = { until: number; reason: string };

const paused = (key: string) => {
  const pause = load<Pause | null>(key, null);
  return pause !== null && Date.now() < pause.until;
};

const pause = (key: string, minutes: number, reason: string) =>
  save(key, { until: Date.now() + minutes * 60_000, reason } satisfies Pause);

/** Vale a pena pedir ao Google? (banner = o bloco display; senão, o intervalo entre rodadas) */
export function googleAvailable(kind: 'adBreak' | 'banner'): boolean {
  if (!adsEnabled || keruxModo() === 'principal') return false;
  if (kind === 'banner' && ADS.bannerSlot === '') return false;
  if (!KERUX) return true; // sem Kerux não há para onde ir: sempre tenta o Google
  if (script === 'failed') return false;
  return !paused(kind === 'banner' ? KEYS.googleBannerPause : KEYS.googlePause);
}

/** Resultado de cada pedido ao Google, para as métricas (evento ad_google_result) */
function result(format: 'adBreak' | 'banner', placement: string, outcome: string, status = '') {
  track('ad_google_result', { format, placement, result: outcome, status });
}

/** O banner do Google ficou vazio (ou não respondeu): pausa o banner */
export function bannerUnfilled(timedOut: boolean) {
  if (!KERUX) return;
  if (script === 'failed') {
    result('banner', 'fim-de-fase', 'script_blocked');
    return;
  }
  pause(KEYS.googleBannerPause, ADS.pausaGoogleMin.banner, timedOut ? 'timeout' : 'unfilled');
  result('banner', 'fim-de-fase', 'no_ad', timedOut ? 'timeout' : 'unfilled');
}

export function bannerFilled() {
  result('banner', 'fim-de-fase', 'shown');
}

/**
 * Intervalo entre rodadas: resolve quando o jogo pode seguir.
 * - Kerux principal: mostra direto a tela cheia do Kerux, que o jogador fecha.
 * - Kerux fallback: pede antes ao Google (adBreak type 'next'), a menos que
 *   ele esteja em pausa; se não mostrar nada, o Kerux mostra a tela cheia dele.
 * O intervalo mínimo entre telas cheias é cadastrado no Kerux (posição).
 */
export async function adBreakNext(name: string): Promise<void> {
  if (!googleAvailable('adBreak') || !(await googleAdBreak(name))) await keruxTelaCheia(getLanguage());
}

/** Resolve `true` se o Google mostrou um anúncio. */
function googleAdBreak(name: string): Promise<boolean> {
  return new Promise(resolve => {
    let finished = false;
    let started = false;
    const finish = (shown: boolean) => {
      if (!finished) {
        finished = true;
        resolve(shown);
      }
    };

    try {
      push({
        type: 'next',
        name,
        beforeAd: () => { started = true; track('ad_break_shown', { placement: name }); },
        afterAd: () => {},
        // breakStatus: viewed/dismissed = mostrou; frequencyCapped = limite
        // normal (sem pausa); o resto (noAdPreloaded, notReady, timeout,
        // error, other) = sem anúncio, pausa curta
        adBreakDone: (info?: { breakStatus?: string }) => {
          if (finished) return;
          const status = info?.breakStatus ?? '';
          const shown = started || status === 'viewed' || status === 'dismissed';
          if (shown) result('adBreak', name, 'shown', status);
          else if (status === 'frequencyCapped') result('adBreak', name, 'frequency_capped', status);
          else {
            if (KERUX) pause(KEYS.googlePause, ADS.pausaGoogleMin.semAnuncio, status || 'no_ad');
            result('adBreak', name, 'no_ad', status);
          }
          finish(shown);
        },
      });
    } catch {
      finish(false);
    }

    // Nada começou a tempo: script bloqueado, ainda carregando, ou o Google em
    // silêncio (conta ainda não liberada para jogos H5: pausa longa)
    setTimeout(() => {
      if (started || finished) return;
      if (script === 'ok') {
        if (KERUX) pause(KEYS.googlePause, ADS.pausaGoogleMin.silencio, 'silence');
        result('adBreak', name, 'silence');
      } else {
        result('adBreak', name, script === 'failed' ? 'script_blocked' : 'script_loading');
      }
      finish(false);
    }, ADS.adBreakTimeoutMs);
  });
}

/** Preenche um <ins class="adsbygoogle"> recém-montado. */
export function fillBanner() {
  try {
    push({});
  } catch {
    // bloqueador ou script indisponível: o espaço fica vazio
  }
}
