import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { PartnerContext } from './auth.js';
import type { RegisterPartnerSaleInput } from './queries.js';
import { partnerActor } from './actor.js';

// O recebível aceita um conjunto menor de origens que os pedidos históricos.
export function receiptSource(source: string | null): string {
  if (source === '2w' || source === 'walkin_balcao' || source === 'walkin_telefone') return source;
  return !source || source === 'porta' ? 'porta' : 'outro';
}

export const saleErrors: ReadonlyMap<string, number> = new Map([
  ['partner_sale_price_forbidden', 403], ['partner_sale_source_forbidden', 403], ['partner_sale_source_reason_required', 400],
  ['partner_sale_seller_forbidden', 403], ['partner_sale_seller_ineligible', 400],
  ['partner_sale_seller_immutable', 409], ['partner_sale_conflict', 409],
]);

// Apenas o lançamento humano passa por aqui. O bot tem seu próprio comando.
export function validateAttribution(ctx: PartnerContext, input: RegisterPartnerSaleInput) {
  if (input.seller_token_id && (input.source_tag === '2w'
      || input.fulfillment_mode !== 'pickup' || input.payment_status === 'receivable'
      || input.payment_method?.trim().toLowerCase() === 'a receber')) {
    throw new Error('partner_sale_seller_ineligible');
  }
  if (input.source_tag === '2w') {
    if (ctx.role !== 'owner') throw new Error('partner_sale_source_forbidden');
    const reason = input.source_reason?.trim();
    if (!reason || reason.length < 5 || reason.length > 240) {
      throw new Error('partner_sale_source_reason_required');
    }
  }
}

// Campos explícitos e ordem estável. Não gravar o conteúdo da venda nos logs.
export function saleRequestHash(ctx: PartnerContext, input: RegisterPartnerSaleInput): string {
  const data = [
    ctx.environment, ctx.unitId, ctx.tokenId, input.seller_token_id ?? null,
    input.source_tag ?? 'porta', input.source_reason?.trim() || null,
    input.customer_id, input.customer_name?.trim(), input.customer_phone?.trim(),
    input.customer_cpf, input.notes?.trim(), input.payment_method?.trim(),
    input.payment_status ?? 'received', input.received_amount, input.receivable_due_date,
    input.receivable_installments ?? 1, input.fulfillment_mode, input.delivery_address?.trim(),
    input.discount_amount ?? 0, input.freight_amount ?? 0,
    input.items.map(i => [i.partner_stock_id, i.quantity, i.unit_price,
      i.reference_unit_price, i.discount_amount ?? 0]),
  ];
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

// Após a trava da chave, antes de alterar cliente, consultar preço ou baixar estoque.
export async function replaySale(
  client: PoolClient, ctx: PartnerContext, key: string, hash: string,
): Promise<string | undefined> {
  const { rows } = await client.query<{ id: string; sale_request_hash: string | null; operator_token_id: string | null }>(
    `SELECT id,sale_request_hash,operator_token_id FROM commerce.partner_orders
       WHERE environment=$1 AND unit_id=$2 AND idempotency_key=$3`,
    [ctx.environment, ctx.unitId, key],
  );
  if (!rows[0]) return;
  // Tentativas antigas sem resumo só podem ser recuperadas pela consulta por chave.
  if (rows[0].operator_token_id !== ctx.tokenId || rows[0].sale_request_hash !== hash) {
    throw new Error('partner_sale_conflict');
  }
  return rows[0].id;
}

export async function auditAttribution(
  client: PoolClient, ctx: PartnerContext, input: RegisterPartnerSaleInput, orderId: string,
) {
  if (!input.seller_token_id && input.source_tag !== '2w') return;
  await client.query(
    `INSERT INTO audit.events
       (environment,domain,entity_table,entity_id,event_type,actor_label,payload_after)
     VALUES ($1,'partner_orders','commerce.partner_orders',$2,$3,$4,$5::jsonb)`,
    [ctx.environment, orderId,
      input.seller_token_id ? 'partner_sale_seller_assigned' : 'partner_sale_manual_network',
      partnerActor(ctx), JSON.stringify({
        unit_id: ctx.unitId, operator_token_id: ctx.tokenId,
        seller_token_id: input.seller_token_id, source_tag: input.source_tag ?? 'porta',
        source_reason: input.source_tag === '2w' ? input.source_reason?.trim() : undefined,
      })],
  );
}
