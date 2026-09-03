/**
 * Layout HTML server-side de las páginas hospedadas de onboarding
 * (/connect/:channel/:token). Sin framework: una página, responsive.
 *
 * La marca es del INTEGRADOR, no la nuestra: `theme` (colores estilo Kapso +
 * brandName/logoUrl) y `language` ('es'|'en'|'pt') llegan del setup link o del
 * suscriptor. Sin theme se usa la paleta Melonhelp.
 */
import type { SetupLanguage, SetupTheme } from '../../core/setup.service';

const MELON = '#a0c64f';
const RIND = '#002c2b';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Solo colores CSS simples: nada que pueda romper el atributo/hoja de estilo. */
function color(value: string | undefined, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  return /^(#[0-9a-f]{3,8}|rgb\(\s*[\d\s,.%]+\)|rgba\(\s*[\d\s,.%]+\)|hsl\(\s*[\d\s,.%]+\)|[a-z]{3,20})$/i.test(v)
    ? v
    : fallback;
}

function safeUrl(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  return /^https:\/\/[^\s"'<>]+$/i.test(value.trim()) ? value.trim() : null;
}

// ── i18n del chrome compartido ──────────────────────────────────────────────

interface Strings {
  brand: string;
  secureFooter: string;
  connectedTitle: string;
  connectedHeading: string;
  connectedBody: string;
  connectedHint: string;
  failedTitle: string;
  failedHeading: string;
  failedHint: string;
  invalidTitle: string;
  invalidHeading: string;
  invalidHint: string;
  alreadyTitle: string;
  alreadyHeading: string;
  alreadyBody: string;
}

const STRINGS: Record<SetupLanguage, Strings> = {
  es: {
    brand: 'Channels',
    secureFooter: 'Conexión segura. Tus credenciales se guardan cifradas y solo se usan para recibir y responder mensajes.',
    connectedTitle: 'Conectado',
    connectedHeading: '¡Listo! El canal quedó conectado',
    connectedBody: 'Conexión activa',
    connectedHint: 'Ya podés cerrar esta ventana y volver a la aplicación.',
    failedTitle: 'No se pudo conectar',
    failedHeading: 'No pudimos completar la conexión',
    failedHint: 'Volvé a la aplicación e intentá de nuevo. Si el problema persiste, contactá a soporte.',
    invalidTitle: 'Link inválido',
    invalidHeading: 'Este link ya no es válido',
    invalidHint: 'El link de conexión venció o fue revocado. Generá uno nuevo desde la aplicación.',
    alreadyTitle: 'Ya conectado',
    alreadyHeading: 'Este canal ya está conectado',
    alreadyBody: 'Este link ya se usó para conectar el canal. No hace falta hacer nada más.',
  },
  en: {
    brand: 'Channels',
    secureFooter: 'Secure connection. Your credentials are stored encrypted and only used to receive and send messages.',
    connectedTitle: 'Connected',
    connectedHeading: "You're all set — the channel is connected",
    connectedBody: 'Connection active',
    connectedHint: 'You can close this window and go back to the app.',
    failedTitle: "Couldn't connect",
    failedHeading: "We couldn't finish the connection",
    failedHint: 'Go back to the app and try again. If it keeps failing, contact support.',
    invalidTitle: 'Invalid link',
    invalidHeading: 'This link is no longer valid',
    invalidHint: 'The connection link expired or was revoked. Generate a new one from the app.',
    alreadyTitle: 'Already connected',
    alreadyHeading: 'This channel is already connected',
    alreadyBody: 'This link was already used to connect the channel. Nothing else to do.',
  },
  pt: {
    brand: 'Channels',
    secureFooter: 'Conexão segura. Suas credenciais são armazenadas criptografadas e usadas apenas para receber e enviar mensagens.',
    connectedTitle: 'Conectado',
    connectedHeading: 'Pronto! O canal foi conectado',
    connectedBody: 'Conexão ativa',
    connectedHint: 'Você já pode fechar esta janela e voltar ao aplicativo.',
    failedTitle: 'Não foi possível conectar',
    failedHeading: 'Não conseguimos concluir a conexão',
    failedHint: 'Volte ao aplicativo e tente de novo. Se continuar falhando, fale com o suporte.',
    invalidTitle: 'Link inválido',
    invalidHeading: 'Este link não é mais válido',
    invalidHint: 'O link de conexão expirou ou foi revogado. Gere um novo no aplicativo.',
    alreadyTitle: 'Já conectado',
    alreadyHeading: 'Este canal já está conectado',
    alreadyBody: 'Este link já foi usado para conectar o canal. Não há mais nada a fazer.',
  },
};

export function stringsFor(language?: SetupLanguage | string | null): Strings {
  const key = (language ?? 'es') as SetupLanguage;
  return STRINGS[key] ?? STRINGS.es;
}

export interface PageOptions {
  title: string;
  heading: string;
  /** HTML ya escapado/confiable. */
  bodyHtml: string;
  /** Segundos para auto-refresh (polling de activación). */
  refreshSeconds?: number;
  /** Nombre del cliente (tenant) para el encabezado. */
  tenantName?: string;
  channelLabel?: string;
  /** Marca del integrador (setup link o suscriptor). */
  theme?: SetupTheme | null;
  language?: SetupLanguage | string | null;
}

export function renderPage(o: PageOptions): string {
  const t = o.theme ?? {};
  const s = stringsFor(o.language);
  const lang = (o.language ?? 'es') as string;
  const brand = typeof t.brandName === 'string' && t.brandName.trim() ? t.brandName.trim() : `Melonhelp ${s.brand}`;
  const logo = safeUrl(t.logoUrl);

  const vars = [
    `--primary:${color(t.primaryColor, MELON)}`,
    `--primary-fg:${color(t.primaryForegroundColor, RIND)}`,
    `--bg:${color(t.backgroundColor, '#f1f1f1')}`,
    `--ink:${color(t.textColor, '#081c15')}`,
    `--muted:${color(t.mutedTextColor, '#767c91')}`,
    `--card:${color(t.cardColor, '#ffffff')}`,
    `--soft:${color(t.mutedColor, '#f6f7f9')}`,
    `--border:${color(t.borderColor, '#e6e8ee')}`,
    `--secondary:${color(t.secondaryColor, '#ffffff')}`,
    `--secondary-fg:${color(t.secondaryForegroundColor, '#3d4465')}`,
    `--danger:${color(t.destructiveColor, '#ff2625')}`,
    `--danger-fg:${color(t.destructiveForegroundColor, '#ffffff')}`,
    `--fg:${color(t.secondaryForegroundColor, '#3d4465')}`,
  ].join(';');

  return `<!doctype html>
<html lang="${esc(lang.slice(0, 2))}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)} · ${esc(brand)}</title>
${o.refreshSeconds ? `<meta http-equiv="refresh" content="${o.refreshSeconds}">` : ''}
<style>
  :root{${vars}}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink)}
  .wrap{min-height:100svh;display:grid;place-items:center;padding:24px}
  .card{width:100%;max-width:520px;background:var(--card);border:1px solid var(--border);border-radius:18px;box-shadow:0 0 40px rgba(82,63,105,.08);overflow:hidden}
  .top{height:6px;background:var(--primary)}
  .in{padding:30px 34px}
  .brand{display:flex;align-items:center;gap:10px;color:var(--ink);font-weight:700;letter-spacing:.2px;margin-bottom:22px}
  .brand .dot{width:12px;height:12px;border-radius:50%;background:var(--primary)}
  .brand img{height:26px;width:auto;display:block}
  .kicker{font-size:12px;text-transform:uppercase;letter-spacing:.8px;color:var(--muted);margin-bottom:6px}
  h1{font-size:22px;margin:0 0 10px;color:var(--ink)}
  p{line-height:1.6;color:var(--fg);margin:0 0 14px}
  .btn{display:inline-block;background:var(--primary);color:var(--primary-fg);font-weight:700;text-decoration:none;padding:12px 20px;border-radius:12px;border:0;cursor:pointer;font-size:15px}
  .btn:hover{filter:brightness(.94)}.btn.secondary{background:var(--secondary);border:1px solid var(--border);color:var(--secondary-fg)}
  .muted{color:var(--muted);font-size:12.5px}
  .ok{color:#21b731}.err{color:var(--danger)}
  ul.steps{padding-left:18px;color:var(--fg);line-height:1.7}
  .spinner{width:22px;height:22px;border:3px solid var(--soft);border-top-color:var(--primary);border-radius:50%;animation:s 1s linear infinite;display:inline-block;vertical-align:middle;margin-right:10px}
  @keyframes s{to{transform:rotate(360deg)}}
  .foot{padding:14px 34px;border-top:1px solid var(--border);font-size:12px;color:var(--muted)}
</style></head>
<body><div class="wrap"><div class="card"><div class="top"></div><div class="in">
  <div class="brand">${logo ? `<img src="${esc(logo)}" alt="${esc(brand)}">` : `<span class="dot"></span>${esc(brand)}`}</div>
  ${o.channelLabel || o.tenantName ? `<div class="kicker">${esc([o.channelLabel, o.tenantName].filter(Boolean).join(' · '))}</div>` : ''}
  <h1>${esc(o.heading)}</h1>
  ${o.bodyHtml}
</div><div class="foot">${esc(s.secureFooter)}</div></div></div></body></html>`;
}

export interface ChromeOptions {
  theme?: SetupTheme | null;
  language?: SetupLanguage | string | null;
  tenantName?: string;
}

export function renderResultPage(
  result: { status: 'connected' | 'failed'; connectionId?: string; reason?: string },
  chrome: ChromeOptions = {},
): string {
  const s = stringsFor(chrome.language);
  if (result.status === 'connected') {
    return renderPage({
      ...chrome,
      title: s.connectedTitle,
      heading: s.connectedHeading,
      bodyHtml: `<p class="ok">✔ ${esc(s.connectedBody)}${result.connectionId ? ` <span class="muted">(${esc(result.connectionId)})</span>` : ''}.</p><p>${esc(s.connectedHint)}</p>`,
    });
  }
  return renderPage({
    ...chrome,
    title: s.failedTitle,
    heading: s.failedHeading,
    bodyHtml: `<p class="err">✖ ${esc(result.reason ?? 'connect_failed')}</p><p>${esc(s.failedHint)}</p>`,
  });
}

export function renderErrorPage(reason: string, hint?: string, chrome: ChromeOptions = {}): string {
  const s = stringsFor(chrome.language);
  return renderPage({
    ...chrome,
    title: s.invalidTitle,
    heading: s.invalidHeading,
    bodyHtml: `<p class="err">${esc(reason)}</p><p>${esc(hint ?? s.invalidHint)}</p>`,
  });
}

/** Link ya usado: no es un error, el canal está conectado. */
export function renderAlreadyConnectedPage(connectionId: string | null, chrome: ChromeOptions = {}): string {
  const s = stringsFor(chrome.language);
  return renderPage({
    ...chrome,
    title: s.alreadyTitle,
    heading: s.alreadyHeading,
    bodyHtml: `<p class="ok">✔ ${esc(s.alreadyBody)}${connectionId ? ` <span class="muted">(${esc(connectionId)})</span>` : ''}</p><p>${esc(s.connectedHint)}</p>`,
  });
}

export { esc };
