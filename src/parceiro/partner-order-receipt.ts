import type { PoolClient } from 'pg';
import type { PartnerContext } from './auth.js';
import { partnerActor } from './actor.js';
import { receiptSource } from './sale-attribution.js';

export class ReceiptConflict extends Error {
  readonly code = 'partner_receipt_conflict';
  constructor() { super('O recebimento existente diverge do pedido. Confira o financeiro antes de finalizar.'); }
}

type Order = { customer_id: string | null; customer_name: string | null; source_tag: string | null };

// O pedido já está bloqueado na transação que efetiva a entrega ou a retirada.
// Manter as chaves antigas e aceitar apenas títulos da mesma venda, loja, origem e valor.
export async function recordOrderReceipt(
  client: PoolClient, ctx: PartnerContext, id: string, order: Order,
  kind: 'delivery' | 'pickup', amount: string | number, method: string | null,
) {
  const delivery = kind === 'delivery';
  const key = 'order:' + id + (delivery ? ':receivable' : ':pickup-receivable');
  const source = receiptSource(order.source_tag);
  const label = delivery ? 'Entrega' : 'Retirada';
  const note = delivery ? 'Entrega paga no recebimento' : 'Retirada paga no balcão';
  const result = await client.query(
    `INSERT INTO finance.partner_receivables AS prior (
       environment,unit_id,customer_id,customer_name,description,source_tag,amount,
       due_date,status,received_at,payment_method,notes,created_by,idempotency_key,source_order_id
     ) VALUES ($1,$2,$3,$4,$5,$12,$6,NULL,'received',now(),$7,$8,$9,$10,$11)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
     DO UPDATE SET status='received',received_at=now(),
                   payment_method=COALESCE(EXCLUDED.payment_method,prior.payment_method)
       WHERE prior.environment=EXCLUDED.environment AND prior.unit_id=EXCLUDED.unit_id
         AND prior.source_order_id=EXCLUDED.source_order_id AND prior.deleted_at IS NULL
         AND prior.status='open' AND prior.amount=EXCLUDED.amount
         AND COALESCE(prior.source_tag,'porta')=EXCLUDED.source_tag
         AND NOT EXISTS (SELECT 1 FROM finance.partner_receivable_events e
                          WHERE e.environment=prior.environment AND e.receivable_id=prior.id)
         AND NOT EXISTS (SELECT 1 FROM finance.partner_receivable_installments i
                          WHERE i.receivable_id=prior.id AND i.deleted_at IS NULL)`,
    [ctx.environment,ctx.unitId,order.customer_id,order.customer_name,label+' '+id.slice(0,8),
      amount,method,note+' — pedido '+id.slice(0,8),partnerActor(ctx),key,id,source],
  );
  if (result.rowCount === 1) return;
  // Se já foi recebido, comprovar a correspondência sem recriar a entrada de caixa.
  const previous = await client.query(
    `SELECT 1 FROM finance.partner_receivables
       WHERE environment=$1 AND unit_id=$2 AND source_order_id=$3 AND idempotency_key=$4
         AND amount=$5 AND COALESCE(source_tag,'porta')=$6 AND status='received'
         AND received_at IS NOT NULL AND deleted_at IS NULL`,
    [ctx.environment,ctx.unitId,id,key,amount,source],
  );
  if (previous.rowCount !== 1) throw new ReceiptConflict();
}
