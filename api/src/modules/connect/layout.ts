/**
 * Layout HTML server-side de las páginas hospedadas de onboarding
 * (/connect/:channel/:token). Sin framework: una página, marca Melonhelp,
 * responsive. Los providers arman su contenido con `renderPage`.
 */
const MELON = '#a0c64f';
const RIND = '#002c2b';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
}

export function renderPage(o: PageOptions): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)} · Melonhelp Channels</title>
${o.refreshSeconds ? `<meta http-equiv="refresh" content="${o.refreshSeconds}">` : ''}
<style>
  :root{--melon:${MELON};--rind:${RIND};--ink:#081c15;--fg:#3d4465;--muted:#767c91;--bg:#f1f1f1;--card:#fff;--border:#e6e8ee}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink)}
  .wrap{min-height:100svh;display:grid;place-items:center;padding:24px}
  .card{width:100%;max-width:520px;background:var(--card);border:1px solid var(--border);border-radius:18px;box-shadow:0 0 40px rgba(82,63,105,.08);overflow:hidden}
  .top{height:6px;background:var(--melon)}
  .in{padding:30px 34px}
  .brand{display:flex;align-items:center;gap:10px;color:var(--rind);font-weight:700;letter-spacing:.2px;margin-bottom:22px}
  .brand .dot{width:12px;height:12px;border-radius:50%;background:var(--melon)}
  .kicker{font-size:12px;text-transform:uppercase;letter-spacing:.8px;color:var(--muted);margin-bottom:6px}
  h1{font-size:22px;margin:0 0 10px;color:var(--rind)}
  p{line-height:1.6;color:var(--fg);margin:0 0 14px}
  .btn{display:inline-block;background:var(--melon);color:var(--rind);font-weight:700;text-decoration:none;padding:12px 20px;border-radius:12px;border:0;cursor:pointer;font-size:15px}
  .btn:hover{background:#8eb344}.btn.secondary{background:#fff;border:1px solid var(--border);color:var(--fg)}
  .muted{color:var(--muted);font-size:12.5px}
  .ok{color:#21b731}.err{color:#ff2625}
  ul.steps{padding-left:18px;color:var(--fg);line-height:1.7}
  .spinner{width:22px;height:22px;border:3px solid #e8f1d0;border-top-color:var(--melon);border-radius:50%;animation:s 1s linear infinite;display:inline-block;vertical-align:middle;margin-right:10px}
  @keyframes s{to{transform:rotate(360deg)}}
  .foot{padding:14px 34px;border-top:1px solid var(--border);font-size:12px;color:var(--muted)}
</style></head>
<body><div class="wrap"><div class="card"><div class="top"></div><div class="in">
  <div class="brand"><span class="dot"></span>Melonhelp Channels</div>
  ${o.channelLabel || o.tenantName ? `<div class="kicker">${esc([o.channelLabel, o.tenantName].filter(Boolean).join(' · '))}</div>` : ''}
  <h1>${esc(o.heading)}</h1>
  ${o.bodyHtml}
</div><div class="foot">Conexión segura operada por Melonhelp. Tus credenciales se guardan cifradas y solo se usan para recibir y responder mensajes.</div></div></div></body></html>`;
}

export function renderResultPage(result: { status: 'connected' | 'failed'; connectionId?: string; reason?: string }): string {
  if (result.status === 'connected') {
    return renderPage({
      title: 'Conectado',
      heading: '¡Listo! El canal quedó conectado',
      bodyHtml: `<p class="ok">✔ Conexión activa${result.connectionId ? ` <span class="muted">(${esc(result.connectionId)})</span>` : ''}.</p><p>Ya podés cerrar esta ventana y volver a la aplicación.</p>`,
    });
  }
  return renderPage({
    title: 'No se pudo conectar',
    heading: 'No pudimos completar la conexión',
    bodyHtml: `<p class="err">✖ ${esc(result.reason ?? 'connect_failed')}</p><p>Volvé a la aplicación e intentá de nuevo. Si el problema persiste, contactá a soporte.</p>`,
  });
}

export function renderErrorPage(reason: string, hint?: string): string {
  return renderPage({
    title: 'Link inválido',
    heading: 'Este link ya no es válido',
    bodyHtml: `<p class="err">${esc(reason)}</p><p>${esc(hint ?? 'El link de conexión venció o ya fue usado. Generá uno nuevo desde la aplicación.')}</p>`,
  });
}

export { esc };
