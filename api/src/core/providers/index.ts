/**
 * Registro de providers. Cada módulo de provider exporta su `ChannelProvider`.
 * Se registran todos; `enabled()` decide si operan (y si sus webhooks aceptan).
 */
import { evolutionProvider } from '../../modules/whatsapp/evolution/provider';
import { kapsoProvider } from '../../modules/whatsapp/kapso/provider';
import { instagramProvider } from '../../modules/instagram/provider';
import { slackProvider } from '../../modules/slack/provider';
import { resendProvider } from '../../modules/email/provider';

import { registerProvider } from './registry';

let done = false;

export function registerAllProviders(): void {
  if (done) return;
  done = true;
  for (const p of [kapsoProvider, evolutionProvider, instagramProvider, slackProvider, resendProvider]) {
    registerProvider(p);
  }
}
