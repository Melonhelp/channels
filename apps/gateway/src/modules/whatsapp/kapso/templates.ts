/**
 * Plantillas (message templates) de WhatsApp Cloud API vía Kapso.
 *
 * Se crean por WABA (business account) del cliente y las aprueba Meta (~24h).
 * Sirven para INICIAR o REABRIR conversación fuera de la ventana de 24h (dentro
 * de la ventana se responde texto libre, gratis).
 *
 * Categoría UTILITY = transaccional (la más barata y la correcta para avisos de
 * ticket). MARKETING es más cara y para promociones.
 */
import type { Connection } from '@prisma/client';

import { AppError } from '../../../shared/errors';

import { createTemplate, listTemplates, type CreateTemplatePayload, type KapsoTemplate } from './client';
import { kapsoMetaOf } from './provider';

/** Ejemplos listos para crear con un click. Params posicionales: {{1}}=nombre, {{2}}=nro de ticket. */
export interface ExampleTemplate {
  key: string;
  title: string;
  description: string;
  payload: CreateTemplatePayload;
}

function utility(
  key: string,
  title: string,
  description: string,
  name: string,
  body: string,
  example: string[],
): ExampleTemplate {
  return {
    key,
    title,
    description,
    payload: {
      name,
      category: 'UTILITY',
      language: 'es',
      parameter_format: 'POSITIONAL',
      components: [{ type: 'BODY', text: body, example: { body_text: [example] } }],
    },
  };
}

export const EXAMPLE_TEMPLATES: ExampleTemplate[] = [
  utility(
    'ticket_creado',
    'Ticket creado',
    'Confirma la recepción cuando se abre un ticket nuevo.',
    'ticket_creado',
    'Hola {{1}} 👋 Recibimos tu mensaje y creamos el ticket #{{2}}. Te respondemos por aquí a la brevedad.',
    ['María', '1234'],
  ),
  utility(
    'ticket_resuelto',
    'Ticket resuelto',
    'Avisa que el ticket se cerró e invita a reabrir.',
    'ticket_resuelto',
    'Hola {{1}}, tu ticket #{{2}} fue resuelto ✅. Si necesitas algo más, responde este mensaje y lo reabrimos.',
    ['María', '1234'],
  ),
  utility(
    'nueva_respuesta',
    'Nueva respuesta',
    'Notifica que el agente respondió (para reabrir la conversación fuera de las 24h).',
    'nueva_respuesta',
    'Hola {{1}}, tienes una nueva respuesta en tu ticket #{{2}}. Responde por aquí para continuar la conversación.',
    ['María', '1234'],
  ),
  utility(
    'recordatorio_pendiente',
    'Recordatorio pendiente',
    'Recontacta cuando esperamos respuesta del cliente.',
    'recordatorio_pendiente',
    'Hola {{1}}, seguimos atentos a tu ticket #{{2}}. ¿Podemos ayudarte con algo más para resolverlo?',
    ['María', '1234'],
  ),
];

/** WABA de la conexión (sin él la línea todavía no está resuelta en Kapso). */
function requireWaba(conn: Connection): string {
  if (conn.provider !== 'KAPSO') throw new AppError('BAD_REQUEST', 'templates_only_for_kapso');
  const wabaId = kapsoMetaOf(conn).wabaId;
  if (!wabaId) throw new AppError('BAD_REQUEST', 'connection_not_active');
  return wabaId;
}

export async function listTemplatesForConnection(conn: Connection): Promise<KapsoTemplate[]> {
  return listTemplates(requireWaba(conn));
}

/** Crea un template desde un ejemplo del catálogo, o desde un payload propio. */
export async function createTemplateForConnection(
  conn: Connection,
  input: { exampleKey?: string; payload?: CreateTemplatePayload },
): Promise<KapsoTemplate> {
  const wabaId = requireWaba(conn);

  let payload = input.payload;
  if (input.exampleKey) {
    const ex = EXAMPLE_TEMPLATES.find((t) => t.key === input.exampleKey);
    if (!ex) throw new AppError('NOT_FOUND', 'example_template_not_found');
    payload = ex.payload;
  }
  if (!payload) throw new AppError('BAD_REQUEST', 'template_payload_required');

  return createTemplate(wabaId, payload);
}
